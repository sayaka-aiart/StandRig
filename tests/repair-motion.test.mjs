import { operationSchema } from '@standrig/contracts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, op, pairedEyes } from './modeling-fixture.mjs';
import { auditHeadXY } from '@standrig/core/headXYQa';
import { createRectArtMesh } from '@standrig/core/artMesh';
import { executeModelingOperation as execute } from '@standrig/core/modelingOps';
import { observeMesh } from '@standrig/core/meshObservation';
function pop() {
  const r = fixture(),
    m = (r.parts[0].artMesh = createRectArtMesh(100, 100, { preset: 'eye', columns: 2, rows: 2 }));
  m.enabled = true;
  m.multiBindings = [
    {
      parameters: ['ParamAngleX', 'ParamAngleY'],
      additive: true,
      keyforms: [-30, 0, 15, 30].flatMap((x) =>
        [-30, -15, 0, 30].map((y) => ({
          inputs: { ParamAngleX: x, ParamAngleY: y },
          offsets: x === 15 && y === -15 ? [{ vertexId: 'v-1-1', x: 16, y: 0 }] : [],
        })),
      ),
    },
  ];
  return r;
}
const cmd = op({ type: 'repair-local', issueType: 'auto', pose: {} });
test('P8 motion-only jump discovered and smoothed between nine fixed poses with replay', () => {
  const r = pop(),
    original = structuredClone(r);
  const scan = (samples) => auditHeadXY(r, { samples, includeHalf: true, partIds: ['eye'] });
  assert.ok(scan(9).jumpCount > 0);
  assert.equal(scan(9).distortionCount, 0);
  const dry = execute(r, cmd, { dryRun: true });
  assert.deepEqual(r, original);
  assert.equal(dry.details.issueType, 'jump');
  const report = execute(r, cmd).details;
  assert.equal(report.accepted, true, JSON.stringify(report.attempts));
  assert.equal(report.after.jumps, 0);
  for (const n of [9, 17, 33]) assert.ok(scan(n).pass);
  for (const ParamAngleX of [-30, 0, 30])
    for (const ParamAngleY of [-30, 0, 30]) {
      const pose = { ParamAngleX, ParamAngleY };
      assert.deepEqual(observeMesh(r, 'eye', pose).vertices, observeMesh(original, 'eye', pose).vertices);
    }
  execute(original, operationSchema.parse(report.after.replay));
  assert.deepEqual(original, r);
  const ready = structuredClone(r);
  assert.equal(execute(r, cmd).details.accepted, false);
  assert.deepEqual(ready, r);
});
test('P8 explicitly supplied pose, pin and invisible candidate are protected', () => {
  const r = pop(),
    pose = { ParamAngleX: 15, ParamAngleY: -15 };
  const command = op({ ...cmd.action, pose });
  assert.equal(execute(r, command, { dryRun: true }).details.accepted, true);
  const repairScore = (d) => ({ visiblePixels: d.parts[0].artMesh.multiBindings.length > 1 ? 0 : 500 });
  assert.equal(execute(r, command, { repairScore }).details.accepted, false);
  r.parts[0].artMesh.generator.quality = { pinnedVertexIds: ['v-1-1'] };
  const orig = structuredClone(r);
  assert.equal(execute(r, command).details.accepted, false);
  assert.deepEqual(r, orig);
});
test('P8 relative seam drift across held-out midpoints, with unchanged peer and rest', () => {
  const r = pairedEyes(),
    p = r.parts[0];
  p.artMesh.bindings = [
    {
      parameter: 'ParamEyeLOpen',
      additive: true,
      keys: [
        { input: 0, offsets: [{ vertexId: 'v-1-1', x: 5, y: 1 }] },
        { input: 1, offsets: [] },
      ],
    },
  ];
  const original = structuredClone(r);
  const action = {
    type: 'repair-local',
    issueType: 'connection',
    pose: { ParamEyeLOpen: 0 },
    parameter: 'ParamEyeLOpen',
    connection: { peerPartId: 'peer', vertexId: 'v-1-1', peerVertexId: 'v-1-1', maxDriftPx: 0.25 },
  };
  const result = execute(r, operationSchema.parse(op(action))).details;
  assert.equal(result.accepted, true, JSON.stringify(result.attempts));
  assert.ok(result.before.driftPx > 5 && result.after.driftPx <= 0.25);
  assert.deepEqual(r.parts[1], original.parts[1]);
  assert.deepEqual(observeMesh(r, 'eye', {}).vertices, observeMesh(original, 'eye', {}).vertices);
  assert.throws(
    () => execute(r, op({ ...action, connection: { ...action.connection, peerPartId: 'absent' } })),
    /connection/,
  );
});

test('P8 tiny combined compression is relieved on candidate knots only, protecting anchors', async () => {
  const { relieveCompression } = await import('@standrig/core/motionRepair');
  const { auditRigArtMeshDistortion: audit } = await import('@standrig/core/artMeshDistortion');
  const r = fixture(),
    p = r.parts[0],
    m = p.artMesh;
  m.bindings = [];
  const v = { ParamAngleX: 15, ParamAngleY: 0 };
  const keys = Array.from({ length: 289 }, (_, i) => ({
    inputs: { ParamAngleX: ((i % 17) - 8) * 3.75, ParamAngleY: (Math.floor(i / 17) - 8) * 3.75 },
    offsets: i === 148 ? ['v-1-0', 'v-1-1'].map((vertexId) => ({ vertexId, x: 0, y: -75.2 })) : [],
  }));
  m.multiBindings = [
    { parameters: ['ParamAngleX', 'ParamAngleY'], additive: true, layerId: 'repair.head-xy', keyforms: keys },
  ];
  assert.ok(audit(r, v).maxCompressionRatio > 4);
  assert.ok(relieveCompression(r, p, [v], new Set(), () => {}) > 0);
  assert.ok(audit(r, v).pass);
  assert.ok(keys.every((k, i) => i === 148 || k.offsets.length === 0));
});
