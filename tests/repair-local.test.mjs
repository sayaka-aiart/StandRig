import { operationSchema } from '@standrig/contracts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, op } from './modeling-fixture.mjs';
import { executeModelingOperation as execute } from '@standrig/core/modelingOps';
import { observeMesh } from '@standrig/core/meshObservation';
const action = {
  type: 'repair-local',
  issueType: 'inversion',
  pose: { ParamEyeLOpen: 0 },
  parameter: 'ParamEyeLOpen',
};
test('P8 closed-only inversion, identical resting geometry and untouched mouth', () => {
  const r = fixture();
  r.parts.push({ ...structuredClone(r.parts[0]), id: 'mouth' });
  r.parts[1].artMesh.bindings = [];
  const before = structuredClone(r),
    open = observeMesh(r, 'eye', { ParamEyeLOpen: 1 });
  const trial = execute(r, op(action), { dryRun: true });
  assert.deepEqual(r, before);
  assert.equal(trial.details.accepted, true);
  const report = execute(r, op(action)).details;
  const replay = structuredClone(before);
  execute(replay, operationSchema.parse(report.after.replay));
  assert.deepEqual(observeMesh(replay, 'eye', action.pose).vertices, observeMesh(r, 'eye', action.pose).vertices);
  assert.equal(report.selected, trial.details.selected);
  assert.equal(report.headPoses, 243);
  assert.deepEqual(r.parts[1], before.parts[1]);
  assert.deepEqual(r.parameters, before.parameters);
  assert.deepEqual(r.parts[0].artMesh.bindings, before.parts[0].artMesh.bindings);
  assert.deepEqual(observeMesh(r, 'eye', { ParamEyeLOpen: 1 }).vertices, open.vertices);
  assert.ok(observeMesh(r, 'eye', action.pose).triangles.every((t) => !t.issue));
});
test('P8 coverage, exhausted budget, off-stage and locked targets never auto-repair', () => {
  const r = fixture(),
    before = structuredClone(r),
    region = { x: 1, y: 2, width: 3, height: 4 };
  assert.deepEqual(execute(r, op({ ...action, issueType: 'coverage', region })).details.requiredArtwork, region);
  assert.throws(() => execute(r, op({ ...action, candidates: 9 })), /BUDGET/);
  assert.deepEqual(r, before);
  r.parts[0].transform.x = 1000;
  assert.throws(() => execute(r, op(action)), /off stage/);
  r.parts[0].locked = true;
  assert.throws(() => execute(r, op(action)), /LOCKED/);
});

test('P8.1 discover the owner, expression and driver without labeling the defect', () => {
  const r = fixture();
  const mouth = { ...structuredClone(r.parts[0]), id: 'mouth' };
  mouth.artMesh.bindings = [];
  r.parts.unshift(mouth);
  const cmd = op({ type: 'repair-local', issueType: 'auto', pose: {} });
  cmd.target.partIds = ['mouth', 'eye'];
  const report = execute(r, cmd).details;
  assert.equal(report.partId, 'eye');
  assert.equal(report.issueType, 'inversion');
  assert.equal(report.parameter, 'ParamEyeLOpen');
  assert.equal(report.pose.ParamEyeLOpen, 0);
  assert.ok(report.discoveryPoses >= 243 && report.driverChecks[0].removed > 0);
  assert.equal(report.accepted, true);
  assert.ok(report.attempts.length <= 8);
  assert.deepEqual(r.parts[0], mouth);
});
test('P8.2 expression interference uses a cap only at the blink, not a replacement manual key', () => {
  const r = fixture(),
    m = r.parts[0].artMesh;
  m.bindings[0].keys[0].offsets[0].y = -45;
  m.blendShapes = [
    {
      id: 'smile',
      parameter: 'ParamEyeLSmile',
      neutralInput: 0,
      targetInput: 1,
      offsets: [{ vertexId: 'v-1-1', x: 0, y: -70 }],
    },
  ];
  const original = structuredClone(r);
  const pose = { ParamEyeLOpen: 0, ParamEyeLSmile: 1 };
  const report = execute(r, op({ type: 'repair-local', issueType: 'auto', pose })).details;
  assert.equal(report.issueType, 'interference');
  assert.equal(report.accepted, true);
  assert.equal(report.after.replay.action.type, 'blend-constraint-set');
  assert.deepEqual(r.parts[0].artMesh.bindings, m.bindings);
  const open = { ...pose, ParamEyeLOpen: 1 };
  assert.deepEqual(observeMesh(r, 'eye', open).vertices, observeMesh(original, 'eye', open).vertices);
});
test('P8.2 baked curve is diagnosed and replayed as update plus bake from the original', () => {
  const r = fixture();
  r.parts[0].artMesh.bindings = [];
  const line = (y) => [0, 1, 2, 3].map((i) => ({ x: (i * 100) / 3, y }));
  const run = (type, args) => execute(r, op({ type: 'deform-path-' + type, pathId: 'lid', ...args }));
  run('create', { rest: line(100) });
  run('bind', { vertexIds: ['v-1-1'], radius: 10 });
  run('update', { poseId: 'blink', inputs: action.pose, curve: line(-10) });
  run('bake', { poseId: 'blink' });
  const before = structuredClone(r);
  const result = execute(r, op({ type: 'repair-local', issueType: 'auto', pose: action.pose })).details;
  assert.equal(result.issueType, 'curve');
  assert.equal(result.accepted, true);
  for (const cmd of [result.after.prepare, result.after.replay]) execute(before, operationSchema.parse(cmd));
  assert.deepEqual(JSON.parse(JSON.stringify(r)), JSON.parse(JSON.stringify(before)));
});

test('P8 joint closure key is found, corrected and replayed without altering either input alone', () => {
  const r = fixture(),
    m = r.parts[0].artMesh;
  m.bindings = [];
  m.multiBindings = [
    {
      parameters: ['ParamEyeLOpen', 'ParamMouthForm'],
      additive: true,
      layerId: 'authored',
      keyforms: [0, 1].flatMap((x) =>
        [0, 1].map((y) => ({
          inputs: { ParamEyeLOpen: x, ParamMouthForm: y },
          offsets: x === 0 && y === 1 ? [{ vertexId: 'v-1-1', x: 0, y: -110 }] : [],
        })),
      ),
    },
  ];
  const original = structuredClone(r);
  const result = execute(r, op({ type: 'repair-local', issueType: 'auto', pose: {} })).details;
  assert.equal(result.accepted, true, JSON.stringify(result).slice(0, 800));
  assert.equal(result.after.replay.action.type, 'form-scale');
  assert.deepEqual(result.pose, { ParamEyeLOpen: 0, ParamMouthForm: 1 });
  assert.deepEqual(r.parts[0].artMesh.multiBindings[0], original.parts[0].artMesh.multiBindings[0]);
  for (const values of [{ ParamEyeLOpen: 0 }, { ParamMouthForm: 1 }, {}])
    assert.deepEqual(observeMesh(r, 'eye', values).vertices, observeMesh(original, 'eye', values).vertices);
  execute(original, operationSchema.parse(result.after.replay));
  assert.deepEqual(r, original);
});
test('P8 a candidate disappearing at the intermediate pose cannot pass even with a visible neutral and target', () => {
  const r = fixture(),
    before = structuredClone(r);
  const repairScore = (candidate, id, pose) => ({
    visiblePixels: pose.ParamEyeLOpen === 0.5 && candidate.parts[0].artMesh.blendShapes?.length ? 0 : 42,
  });
  const result = execute(r, op(action), { repairScore }).details;
  assert.equal(result.accepted, false);
  assert.ok(result.attempts.some((a) => a.rejected === 'pose regression'));
  assert.deepEqual(r, before);
});
