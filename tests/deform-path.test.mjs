import { topologyHash } from '@standrig/core/meshObservation';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, op } from './modeling-fixture.mjs';
import { executeModelingOperation as execute } from '@standrig/core/modelingOps';
import { createRectArtMesh, resolveArtMesh } from '@standrig/core/artMesh';
const line = (y) => [0, 1, 2, 3].map((i) => ({ x: (i * 100) / 3, y }));
for (const [id, dy] of [
  ['upper', 8],
  ['lower', -8],
  ['mouth', -6],
  ['hair', 12],
])
  test('P3 fixed ends, falloff and idempotent rebake ' + id, () => {
    const r = fixture();
    r.parts[0].artMesh = createRectArtMesh(100, 100, { preset: 'eye', columns: 2, rows: 2 });
    const run = (type, args) => execute(r, op({ type: 'deform-path-' + type, pathId: id, ...args }));
    assert.throws(() => run('create', { rest: Array(4).fill({ x: 0, y: 0 }) }), /tangent/);
    run('create', { rest: line(0) });
    run('bind', { vertexIds: r.parts[0].artMesh.vertices.map((v) => v.id), radius: 30, fixEnds: true });
    const curve = line(dy);
    if (id === 'hair') curve[1].y += 6;
    run('update', { poseId: 'pose', curve, inputs: { ParamEyeLOpen: 0 } });
    run('bake', { poseId: 'pose' });
    const before = JSON.stringify(r);
    run('bake', { poseId: 'pose' });
    assert.equal(JSON.stringify(r), before);
    const sample = (x) => resolveArtMesh(r.parts[0], 100, 100, { ParamEyeLOpen: x }).vertices;
    assert.equal(sample(0)[0].y, 0);
    assert.equal(sample(0)[4].y, 50);
    if (id !== 'hair') assert.ok(Math.abs(sample(0)[1].y - dy) < 1e-6);
    else assert.ok(sample(0)[1].y > dy);
    assert.equal(sample(1)[1].y, 0);
    run('unbind', { keepGenerated: false });
    assert.equal(sample(0)[1].y, 0);
  });

test('P1.2 nested edge splits follow a path through subsequent rebakes', () => {
  const r = fixture();
  r.parts[0].artMesh.bindings = [];
  const run = (type, args) => execute(r, op({ type: 'deform-path-' + type, pathId: 'mouth', ...args }));
  run('create', { rest: line(0) });
  run('bind', { vertexIds: ['v-0-0'], radius: 20 });
  const bake = (y) => {
    run('update', { poseId: 'smile', inputs: { ParamMouthForm: 1 }, curve: line(y) });
    run('bake', { poseId: 'smile' });
  };
  bake(8);
  for (const edge of [
    [0, 1],
    [0, 4],
  ])
    execute(
      r,
      op({ type: 'artmesh-split-edge', expectedTopologyHash: topologyHash(r.parts[0].artMesh), edge, t: 0.5 }),
    );
  bake(12);
  const vs = resolveArtMesh(r.parts[0], 100, 100, { ParamMouthForm: 1 }).vertices;
  assert.equal(vs[4].y, 6);
  assert.equal(vs[5].y, 9);
  assert.equal(r.parts[0].artMesh.blendShapes.length, 1);
});

test('P3 connected two-cubic lids meet at a seam under two axes and retain fixed segment after a crossing', () => {
  const r = fixture(),
    mesh = () => r.parts[0].artMesh;
  r.parts[0].artMesh = createRectArtMesh(100, 100, { preset: 'eye', columns: 4, rows: 2 });
  const commands = (id) => (type, options) =>
    execute(r, op({ type: 'deform-path-' + type, pathId: id, ...options }));
  const curves = (y) => [0, 1].map((k) => line(y).map((v) => ({ ...v, x: k * 50 + v.x / 2 })));
  const inputs = { ParamEyeLOpen: 0, ParamEyeLSmile: 1 };
  for (const [id, y] of [
    ['upper', 0],
    ['lower', 50],
  ]) {
    const run = commands(id),
      [rest, more] = curves(y);
    run('create', { rest, segments: [more] });
    run('bind', { vertexIds: mesh().vertices.map((v) => v.id), radius: 12, fixEnds: true });
    let [curve, next] = curves(25);
    assert.throws(() => run('update', { poseId: 'closed', curve, inputs }), /segment count/);
    run('update', { poseId: 'closed', curve, segments: [next], inputs });
    run('bake', { poseId: 'closed' });
    const before = structuredClone(r);
    run('bake', { poseId: 'closed' });
    assert.deepEqual(r, before);
  }
  const sample = (values) => resolveArtMesh(r.parts[0], 100, 100, values).vertices;
  const closed = sample(inputs);
  for (const i of [1, 2, 3, 6, 7, 8]) assert.ok(Math.abs(closed[i].y - 25) < 1e-6);
  assert.equal(closed[0].y, 0);
  assert.equal(closed[9].y, 50);
  assert.equal(sample({ ...inputs, ParamEyeLSmile: 0 })[2].y, 0);
  assert.equal(sample({ ...inputs, ParamEyeLOpen: 1 })[7].y, 50);
  const [curve, next] = curves(15);
  const run = commands('upper');
  const anchors = structuredClone(r.metadata.deformationPaths[0].anchors);
  next[1] = { x: -10, y: 55 };
  next[2] = { x: 0, y: -20 };
  run('update', { poseId: 'closed', curve, segments: [next], inputs });
  run('bake', { poseId: 'closed' });
  assert.deepEqual(r.metadata.deformationPaths[0].anchors, anchors);
  assert.ok(Math.abs(sample(inputs)[1].y - 15) < 1e-6);
  run('unbind', { keepGenerated: false });
  assert.equal(mesh().multiBindings.length, 1);
  commands('lower')('unbind', { keepGenerated: true });
  assert.equal(mesh().multiBindings.length, 1);
});
