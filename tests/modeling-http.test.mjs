import { encodePng } from '@standrig/core/png';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createLocalService } from '../apps/service/dist/service.js';
import { fixture, qa, op } from './modeling-fixture.mjs';
test('observe and transact through HTTP and actual stdio MCP', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'standrig-edit-'));
  const service = await createLocalService({ dataDir: dir, port: 0 });
  const client = new Client({ name: 'edit-test', version: '1' });
  try {
    const call = async (route, body) => {
      const res = await fetch(
        service.url + '/api/' + route,
        body
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            }
          : {},
      );
      return { status: res.status, ...(await res.json()) };
    };
    const tx = (body) => call('modeling/transaction', body);
    const initial = (await call('context')).context.revision;
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [path.resolve('packages/mcp/src/cli.mjs')],
        env: { ...process.env, STANDRIG_URL: service.url },
      }),
    );
    const invoke = async (name, args) =>
      (await client.callTool({ name: 'standrig_' + name, arguments: args })).structuredContent;
    const model = fixture();
    Object.assign(model.parts[0], {
      role: 'eye-left',
      roleStatus: 'confirmed',
    });
    const imported = await tx({
      kind: 'import',
      rig: model,
      expectedRevision: initial,
      qa,
      commit: true,
    });
    assert.equal(imported.committed, true, JSON.stringify(imported).slice(0, 800));
    const expectedRevision = imported.revisionAfter;
    const file = () => readFile(path.join(dir, 'public/rig.json'), 'utf8'),
      original = await file();
    const args = { partId: 'eye', values: { ParamEyeLOpen: 0 } };
    const obs = await call('modeling/observe', args);
    assert.equal(obs.triangles[0].issue, 'inverted');
    assert.deepEqual((await invoke('observe', args)).triangles, obs.triangles);
    assert.equal((await invoke('observe', { action: 'transform' })).actions[0].input.additionalProperties, false);
    const preview = await tx({
      expectedRevision,
      qa,
      operations: [op({ type: 'transform', property: 'x', operator: 'add', value: 3 })],
      compare: { ...args, values: {}, solo: true },
    });
    assert.ok(preview.comparison.changedPixels > 0);
    assert.equal(await file(), original);
    assert.equal((await call('context')).context.revision, expectedRevision);
    const action = {
      type: 'artmesh-split-edge',
      edge: [0, 3],
      t: 0.5,
      expectedTopologyHash: obs.topologyHash,
    };
    const input = {
      expectedRevision,
      qa,
      commit: false,
      operations: [op(action)],
    };
    const dry = await tx(input);
    assert.equal(dry.ok, true, JSON.stringify(dry).slice(0, 500));
    assert.equal((await invoke('modeling_transaction', input)).candidateHash, dry.candidateHash);
    assert.equal(
      (
        await tx({
          ...input,
          operations: [op(action), op(action, 'stale')],
          commit: true,
        })
      ).committed,
      false,
    );
    for (const patch of [{ t: null }, { t: 0 }, { t: 1 }, { typo: 1 }, { edge: [1, 1] }])
      assert.equal(
        (
          await tx({
            ...input,
            operations: [op({ ...action, ...patch })],
            commit: true,
          })
        ).committed,
        false,
      );
    assert.equal((await tx({ ...input, commit: true, expectedCandidateHash: 'wrong' })).status, 409);
    assert.equal(
      (
        await tx({
          ...input,
          commit: true,
          qa: { ...qa, width: 120 },
          expectedCandidateHash: dry.candidateHash,
        })
      ).status,
      409,
    );
    assert.equal(await file(), original);
    const saves = await Promise.all(
      [1, 2].map(() =>
        tx({
          ...input,
          commit: true,
          expectedCandidateHash: dry.candidateHash,
        }),
      ),
    );
    assert.deepEqual(saves.map((s) => s.status).sort(), [200, 409]);
    const saved = saves.find((s) => s.committed);
    const bundle = await call('bundle');
    assert.equal(bundle.rig.parts[0].artMesh.vertices.length, 5);
    const restored = await call('checkpoints/restore', {
      id: saved.rollbackCheckpoint.id,
      expectedRevision: saved.revisionAfter,
    });
    assert.equal(restored.revision, expectedRevision);
    assert.deepEqual(JSON.parse(await file()), JSON.parse(original));
    const request = (operations) => ({
      operations,
      expectedRevision,
      qa,
      commit: false,
    });
    const ref = {
      partId: 'eye',
      channel: 'offsets',
      inputs: { ParamEyeLOpen: 0 },
    };
    const line = (y) => [0, 1, 2, 3].map((i) => ({ x: (i * 100) / 3, y }));
    const combined = request(
      [
        {
          type: 'form-scale',
          source: ref,
          destination: { ...ref, layerId: 'extra' },
          space: 'local',
          amount: 0.1,
        },
        { type: 'deform-path-create', pathId: 'upper', rest: line(0) },
        {
          type: 'deform-path-bind',
          pathId: 'upper',
          radius: 20,
          vertexIds: ['v-0-0', 'v-0-1'],
        },
        {
          type: 'deform-path-update',
          pathId: 'upper',
          poseId: 'smile',
          inputs: { ParamMouthForm: 1 },
          curve: line(4),
        },
        { type: 'deform-path-bake', pathId: 'upper', poseId: 'smile' },
        {
          type: 'blend-constraint-set',
          rule: {
            id: 'cap',
            shapeIds: ['extra'],
            enabled: true,
            parameter: 'ParamMouthForm',
            curve: [
              { input: 0, limit: 1 },
              { input: 1, limit: 0.2 },
            ],
          },
        },
        {
          type: 'parameter-edit',
          parameterId: 'ParamAngleX',
          range: [-45, 0, 45],
          allowPartIds: ['eye'],
          allowDeformerIds: [],
        },
      ].map((a, i) => op(a, String(i))),
    );
    const combinedTrial = await invoke('modeling_transaction', combined);
    assert.equal(combinedTrial?.ok, true, JSON.stringify(combinedTrial)?.slice(0, 500));
    const composite = await tx({
      ...combined,
      commit: true,
      expectedCandidateHash: combinedTrial.candidateHash,
    });
    assert.equal(composite.committed, true, JSON.stringify(composite).slice(0, 400));
    const loaded = JSON.parse(await file());
    assert.equal(loaded.metadata.deformationPaths.length, 1);
    assert.equal(loaded.parameters.find((p) => p.id === 'ParamAngleX').max, 45);
    assert.equal(
      (
        await call('modeling/observe', {
          partId: 'eye',
          values: { ParamMouthForm: 1, ParamEyeLOpen: 0 },
        })
      ).weights.find((s) => s.id === 'extra').weight,
      0.2,
    );
    assert.equal(
      (
        await call('checkpoints/restore', {
          id: composite.rollbackCheckpoint.id,
          expectedRevision: composite.revisionAfter,
        })
      ).revision,
      expectedRevision,
    );
    // Image staging must not depend on a transient URL or a server-side draft.
    const data = new Uint8ClampedArray(40000).fill(255);
    data[0] = 8;
    const source = {
      format: 'png',
      partId: 'eye',
      base64: Buffer.from(encodePng({ width: 100, height: 100, data })).toString('base64'),
    };
    const run = (action, extra = {}) => ({
      expectedRevision,
      qa,
      operations: [op(action)],
      commit: false,
      ...extra,
    });
    const diff = await invoke('modeling_transaction', run({ type: 'artwork-diff', source }));
    const remap = {
      type: 'artwork-remap',
      source,
      diffHash: diff.operationResults[0].details.diffHash,
      assignments: [{ incomingId: 'eye', partId: 'eye' }],
    };
    const imageTrial = await tx(run(remap, { compare: { partId: 'eye', values: {} } }));
    assert.equal(imageTrial.ok, true, JSON.stringify(imageTrial).slice(0, 400));
    assert.ok(imageTrial.comparison.changedPixels > 0);
    assert.deepEqual(JSON.parse(await file()), JSON.parse(original));
    const changed = await tx(
      run(remap, {
        commit: true,
        expectedCandidateHash: imageTrial.candidateHash,
      }),
    );
    assert.equal(changed.committed, true, JSON.stringify(changed).slice(0, 500));
    assert.ok((await call('bundle')).rig.assets.some((x) => x.src.endsWith(source.base64)));
    assert.equal(
      (
        await call('checkpoints/restore', {
          id: changed.rollbackCheckpoint.id,
          expectedRevision: changed.revisionAfter,
        })
      ).revision,
      expectedRevision,
    );
    const repair = {
      type: 'repair-local',
      issueType: 'inversion',
      pose: args.values,
      parameter: 'ParamEyeLOpen',
    };
    const samples = {
      ...qa,
      poseSamples: [
        { poseId: 'open', values: { ParamEyeLOpen: 1 } },
        { poseId: 'half', values: { ParamEyeLOpen: 0.5 } },
        { poseId: 'closed', values: args.values },
      ],
    };
    const referencePng = Buffer.from(
      encodePng({ width: 128, height: 128, data: new Uint8ClampedArray(128 * 128 * 4).fill(255) }),
    ).toString('base64');
    const auto = run({ type: 'repair-local', issueType: 'auto', pose: {}, referencePng }, { qa: samples });
    const autoHttp = await tx(auto);
    const autoMcp = await invoke('modeling_transaction', auto);
    assert.equal(autoHttp.ok, true, JSON.stringify(autoHttp).slice(0, 500));
    assert.equal(autoHttp.candidateHash, autoMcp.candidateHash);
    const autoReport = autoHttp.operationResults[0].details;
    assert.equal(autoReport.parameter, 'ParamEyeLOpen');
    assert.ok(autoReport.attempts.every((k) => Number.isFinite(k.referenceError)));
    assert.ok(autoReport.after.referenceError < autoReport.before.referenceError);
    assert.equal(autoReport.after.checkedSoloPoses, 3);
    const missing = await tx(run({ type: 'repair-local', issueType: 'coverage', pose: {}, referencePng }));
    assert.equal(missing.ok, false);
    assert.ok(missing.operationResults[0].details.requiredArtwork.width > 0);
    assert.equal(await file(), original);
    const proposal = await invoke('modeling_transaction', run(repair, { qa: samples }));
    assert.equal(proposal.ok, true, JSON.stringify(proposal).slice(0, 700));
    assert.ok(proposal.coverage.before > 0 && proposal.coverage.after > 0);
    assert.equal((await tx(run(repair, { qa: samples, commit: true }))).status, 400);
    const applied = await tx(
      run(
        { ...repair, autoCommit: true },
        {
          qa: samples,
          commit: true,
          expectedCandidateHash: proposal.candidateHash,
        },
      ),
    );
    assert.equal(applied.committed, true, JSON.stringify(applied).slice(0, 500));
    const check = await call('modeling/observe', args);
    assert.ok(check.triangles.every((t) => !t.issue));
    assert.equal((await call('qa/check', samples)).ok, true);
    assert.equal(
      (
        await call('checkpoints/restore', {
          id: applied.rollbackCheckpoint.id,
          expectedRevision: applied.revisionAfter,
        })
      ).revision,
      expectedRevision,
    );
    assert.deepEqual(JSON.parse(await file()), JSON.parse(original));
    const invisible = fixture();
    // Keep the scene visible so ordinary full-region QA alone cannot catch the missing eye.
    invisible.assets.push({ ...invisible.assets[0], id: 'visible' });
    invisible.parts.push({
      ...structuredClone(invisible.parts[0]),
      id: 'face',
      assetId: 'visible',
      drawOrder: -1,
      artMesh: undefined,
    });
    invisible.assets[0].src =
      'data:image/png;base64,' +
      Buffer.from(
        encodePng({
          width: 100,
          height: 100,
          data: new Uint8ClampedArray(40000),
        }),
      ).toString('base64');
    const transparent = await tx({
      kind: 'import',
      rig: invisible,
      expectedRevision,
      qa,
      commit: true,
    });
    assert.equal(transparent.committed, true, JSON.stringify(transparent).slice(0, 400));
    const untouched = await file();
    const denied = await tx(run(repair, { expectedRevision: transparent.revisionAfter, qa: samples }));
    assert.equal(denied.ok, false);
    assert.equal(denied.coverage.before, 0);
    assert.equal(denied.operationResults[0].details.accepted, false);
    assert.match(denied.operationGateIssues[0].reason, /undrawn/);
    const rejected = await tx(
      run(
        { ...repair, autoCommit: true },
        {
          commit: true,
          expectedRevision: transparent.revisionAfter,
          qa: samples,
          expectedCandidateHash: denied.candidateHash,
        },
      ),
    );
    assert.equal(rejected.status, 422);
    assert.equal(await file(), untouched);
  } finally {
    await client.close();
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});
