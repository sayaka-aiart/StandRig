// SPDX-License-Identifier: Apache-2.0
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createLocalService } from '../../apps/service/dist/service.js';
import { resolvePartDrawOrder } from '@standrig/core/drawOrder';
import { BODY_X_PARAMETER } from '@standrig/core/bodyProjection';
import { createModelBundle, packModelBundle, parseModelBundle } from '@standrig/core/bundle';

export function qaAngles(rig) {
  const angles = new Set(Array.from({ length: 81 }, (_, i) => i - 40));
  const parts = rig.parts.filter((p) => p.assetId);
  const stops = new Set([-40, 0, 40]);
  for (const part of parts) {
    for (const key of part.drawOrderBinding?.keyforms ?? []) stops.add(key.inputs[BODY_X_PARAMETER]);
  }
  // Between consecutive order keys, each pair's draw-order difference is linear.
  // A crossing need not be at a key or halfway between two keys.
  const breaks = [...stops].sort((a, b) => a - b);
  const orders = breaks.map((x) => parts.map((part) => resolvePartDrawOrder(part, { [BODY_X_PARAMETER]: x })));
  for (let k = 1; k < breaks.length; k++) {
    const lo = breaks[k - 1],
      hi = breaks[k];
    const a = orders[k - 1],
      b = orders[k];
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        const before = a[i] - a[j],
          after = b[i] - b[j];
        if (before * after < 0) stops.add(lo + ((hi - lo) * before) / (before - after));
      }
    }
  }
  const switches = [...stops].sort((a, b) => a - b);
  for (const [i, x] of switches.entries()) {
    angles.add(x);
    if (i) angles.add(x - Math.min(0.01, (x - switches[i - 1]) / 2));
    if (i + 1 < switches.length) angles.add(x + Math.min(0.01, (switches[i + 1] - x) / 2));
  }
  return [...angles].sort((a, b) => a - b);
}
function sample(angles) {
  return {
    poseSamples: angles.map((x, i) => ({ poseId: 'body' + i, values: { [BODY_X_PARAMETER]: x } })),
    regions: ['full'],
    width: 135,
    height: 240,
    physics: false,
    checkTriangleDistortion: true
  };
}

// Never bind to the user's running editor. The caller has exclusively created out.
export async function runTransaction(rig, out, save) {
  const service = await createLocalService({ port: 0, dataDir: join(out, 'workspace'), qaWorkers: 2 });
  try {
    const base = 'http://127.0.0.1:' + service.httpServer.address().port + '/api/';
    async function api(route, request, report) {
      const response = await fetch(base + route, {
        method: request ? 'POST' : 'GET',
        headers: request ? { 'content-type': 'application/json' } : undefined,
        body: request ? JSON.stringify(request) : undefined,
        redirect: 'error'
      });
      const data = await response.json();
      if (report) await writeFile(join(out, report + '.json'), JSON.stringify(data));
      if (!response.ok || data.ok === false)
        throw Error(route + ' failed (' + response.status + '): ' + (data.error ?? 'see ' + report + '.json'));
      return data;
    }
    const { context } = await api('context');
    if (context.summary.counts.assets !== 0) throw Error('Expected an empty output workspace');
    const angles = qaAngles(rig);
    const tx = { kind: 'import', expectedRevision: context.revision, rig, qa: sample(angles) };
    const check = async (commit) => {
      const r = await api('modeling/transaction', { ...tx, commit }, commit ? 'committed' : 'dry');
      if (
        !r.ok ||
        r.committed !== commit ||
        !r.validation?.ok ||
        !r.qa?.ok ||
        !r.physicsSafety?.pass ||
        r.operationGateIssues?.length ||
        r.operationResults?.some((item) => item.skipped?.length)
      )
        throw Error('Import validation failed');
      return r;
    };
    const dry = await check(false);
    const changes = await api('changes?since=' + encodeURIComponent(context.revision));
    if (changes.changed || changes.resyncRequired) throw Error('Workspace changed after dry run');
    const result = { revision: dry.revisionAfter, samples: angles.length, committed: false };
    if (!save) return result;
    const committed = await check(true);
    if (committed.revisionAfter !== dry.revisionAfter) throw Error('Saved revision differs from the dry run');
    const hashes = Object.fromEntries(dry.qa.entries.map((e) => [e.poseId + ':' + e.region, e.baselineHash]));
    const golden = await api('qa/check', { ...tx.qa, expectedHashes: hashes }, 'golden');
    if (
      golden.entries.length !== angles.length ||
      golden.entries.some((e) => !e.baselineHash || e.baselineHash !== hashes[e.poseId + ':' + e.region])
    )
      throw Error('Saved renders differ from the dry run');
    const b = await api('bundle');
    const parsed = parseModelBundle(b.bundle ?? b);
    if (!parsed || parsed.rig.assets.some((a) => !a.src.startsWith('data:image/png;base64,')))
      throw Error('Bundle is missing embedded images');
    const packed = packModelBundle(createModelBundle(parsed.rig));
    const reopened = parseModelBundle(packed);
    if (reopened?.rig.assets.length !== rig.assets.length) throw Error('Failed to reopen body model');
    return { ...result, committed: true, packed };
  } finally {
    await service.close();
  }
}
