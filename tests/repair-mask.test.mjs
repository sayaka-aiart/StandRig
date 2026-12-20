import { createHash } from 'node:crypto';
import { renderRigToImage, loadRenderAssets } from '@standrig/core/serverRenderer';
import { defaultParameterValues } from '@standrig/core/parameters';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { operationSchema } from '@standrig/contracts';
import { executeModelingOperation as execute } from '@standrig/core/modelingOps';
import { prepareRepairScorer } from '../apps/service/dist/application/repairEvidence.js';
import { fixture, op } from './modeling-fixture.mjs';
const base = {
  type: 'repair-local',
  issueType: 'inversion',
  pose: { ParamEyeLOpen: 0 },
  parameter: 'ParamEyeLOpen',
};
const command = operationSchema.parse(op({ ...base, maskPolicy: 'verify-dependents' }));
function masked(small = true) {
  const doc = fixture(),
    p = doc.parts[0];
  const child = {
    ...structuredClone(p),
    id: 'inside',
    drawOrder: 1,
    clip: { mode: 'alpha', maskPartId: p.id },
  };
  delete child.artMesh;
  if (small) Object.assign(child.transform, { x: 19, y: 55, scaleX: 0.08, scaleY: 0.08 });
  doc.parts.push(child);
  return doc;
}
test('mask repair requires explicit policy and observable service evidence, and leaves nested dependents untouched', async () => {
  const doc = masked();
  doc.parts.push({
    ...structuredClone(doc.parts[1]),
    id: 'nested',
    drawOrder: 2,
    clip: { mode: 'alpha', maskPartIds: ['inside', 'eye'] },
  });
  const original = structuredClone(doc);
  const repairScore = await prepareRepairScorer(doc, '.');
  assert.equal(execute(doc, op(base), { repairScore }).details.accepted, false);
  assert.equal(execute(doc, command).details.accepted, false);
  assert.equal(execute(doc, command, { repairScore: () => ({ visiblePixels: 1 }) }).details.accepted, false);
  assert.deepEqual(doc, original);
  const d = execute(doc, command, { repairScore }).details;
  assert.equal(d.accepted, true, JSON.stringify(d.attempts[0]));
  assert.deepEqual(d.after.maskEvidence.visible, ['inside', 'nested']);
  assert.equal(d.after.maskEvidence.comparisons, 6);
  assert.deepEqual(doc.parts.slice(1), original.parts.slice(1));
});
test('mask repair rejects changed, invisible, locked, cyclic or unresolved dependents without mutations', async () => {
  for (const state of ['changed', 'invisible', 'lock', 'cycle', 'missing', 'stack']) {
    const doc = masked(false),
      p = doc.parts[1];
    if (state === 'invisible') p.visible = false;
    if (state === 'lock') p.locked = true;
    if (state === 'cycle') doc.parts[0].clip = { mode: 'alpha', maskPartId: p.id };
    if (state === 'missing') p.clip = { mode: 'alpha', maskPartIds: ['eye', 'missing'] };
    if (state === 'stack') {
      delete p.clip;
      p.clippingBaseId = 'eye';
    }
    const original = structuredClone(doc);
    const repairScore = await prepareRepairScorer(doc, '.');
    const d = execute(doc, command, { repairScore }).details;
    assert.equal(d.accepted, false, state);
    assert.deepEqual(doc, original);
    if (state === 'changed') assert(d.attempts.some((x) => x.maskEvidence?.partId === 'inside'));
  }
});
test('shared mask renders match independent solo captures including inverse and opacity changes', async () => {
  const doc = masked(false);
  doc.parts[0].transform.opacity = 0.7;
  for (const [i, clip] of [
    { mode: 'alpha', maskPartIds: ['eye'], invert: true },
    { mode: 'alpha', maskPartId: 'eye', maskOpacity: 'ignore' },
    undefined,
  ].entries())
    doc.parts.push({ ...structuredClone(doc.parts[1]), id: 'other' + i, drawOrder: 2 + i, clip });
  const score = await prepareRepairScorer(doc, '.'),
    ids = doc.parts.slice(1).map((p) => p.id);
  const assets = await loadRenderAssets(doc, '.');
  for (const pose of [{ ParamEyeLOpen: 0 }, { ParamEyeLOpen: 1 }]) {
    const values = { ...defaultParameterValues(doc), ...pose };
    const batch = ids.map((id) => score(doc, id, pose, ids));
    for (const [i, id] of ids.entries()) {
      const independent = renderRigToImage(doc, assets, values, {
        ...doc.stage,
        values,
        stageRect: { x: 0, y: 0, ...doc.stage },
        fitPadding: 0,
        transparent: true,
        set: 'single',
        focusParts: false,
        forceParts: false,
        partIds: [id],
        physics: false,
        physicsSteps: 0,
        physicsTime: 0,
      });
      assert.equal(createHash('sha256').update(independent.data).digest('hex'), batch[i].rgbaHash);
    }
  }
});
