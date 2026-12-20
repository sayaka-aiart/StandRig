import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeModelingOperation as execute } from '@standrig/core/modelingOps';
import { topologyHash } from '@standrig/core/meshObservation';
import { packRigDocument } from '@standrig/core/packedRig';
import { migrateRigDocument } from '@standrig/core/migration';
import { projectHeadXYMeshes } from '@standrig/core/headXYQa';
import { DEFAULT_TRANSFORM } from '@standrig/core/types';
import { op, fixture } from './modeling-fixture.mjs';
function apply(rig, action) {
  return execute(rig, op({ expectedTopologyHash: topologyHash(rig.parts[0].artMesh), ...action })).details;
}
const split = { type: 'artmesh-split-edge', edge: [0, 3], t: 0.5 };
for (const t of [0.25, 0.5, 0.75])
  test('P1 shared edge, sparse keys, XY, fixed, weighted, stitches, lossless reload ' + t, () => {
    const r = fixture(),
      m = r.parts[0].artMesh;
    m.generator.quality = { lockedVertexIds: ['v-0-0', 'v-1-1'] };
    m.multiBindings = [
      {
        parameters: ['ParamAngleX', 'ParamAngleY'],
        layerId: 'manual',
        keyforms: [0, 30].flatMap((x) =>
          [0, 30].map((y) => ({
            inputs: { ParamAngleX: x, ParamAngleY: y },
            offsets: [{ vertexId: 'v-1-1', x, y }],
          })),
        ),
      },
    ];
    m.blendShapes = [
      {
        id: 'smile',
        parameter: 'ParamMouthForm',
        neutralInput: 0,
        targetInput: 1,
        offsets: [{ vertexId: 'v-0-0', x: 5, y: 0 }],
      },
    ];
    r.deformers = ['root', 'middle', 'tip'].map((id) => ({
      id,
      name: id,
      kind: 'group',
      origin: { x: 0, y: 0 },
      visible: true,
      parentId: null,
      transform: { ...DEFAULT_TRANSFORM },
      targetPartIds: [],
    }));
    m.skinning = {
      version: 1,
      joints: r.deformers.map((d) => ({ deformerId: d.id, role: d.id })),
      vertexWeights: Object.fromEntries(
        m.vertices.map((v, i) => [v.id, [{ deformerId: i === 0 ? 'root' : 'tip', weight: 1 }]]),
      ),
    };
    r.parts.push({ ...structuredClone(r.parts[0]), id: 'base' });
    r.glue = [
      {
        id: 'seam',
        name: 'seam',
        status: 'active',
        mode: 'stitch',
        enabled: true,
        partAId: 'eye',
        partBId: 'base',
        vertexPairs: [{ a: 'v-0-0', b: 'v-0-0' }],
        weightA: 0.5,
        weightB: 0.5,
        strength: 1,
        priority: 0,
        debugVisible: false,
      },
    ];
    const original = structuredClone(r);
    const report = apply(r, { ...split, t }),
      n = r.parts[0].artMesh;
    assert.equal(n.vertices.length, 5);
    assert.equal(n.triangles.length, 12);
    assert.equal(n.vertices[4].u, t);
    assert.equal(n.vertices[4].y, 100 * t);
    assert.equal(n.bindings[0].keys[0].offsets.at(-1).y, -110 * t);
    assert.equal(n.multiBindings[0].keyforms.at(-1).offsets.at(-1).x, 30 * t);
    assert.equal(n.blendShapes[0].offsets.at(-1).x, 5 * (1 - t));
    assert.deepEqual(
      n.skinning.vertexWeights[n.vertices[4].id].map((w) => w.weight),
      [1 - t, t],
    );
    assert.equal(report.sources[0].fixed, true);
    assert.ok(report.maxError <= 0.001);
    assert.deepEqual(r.glue, original.glue);
    assert.deepEqual(r.parts[1], original.parts[1]);
    const reload = migrateRigDocument(JSON.parse(JSON.stringify(packRigDocument(r, 'lossless', 1))));
    for (const x of [0, 15, 30]) {
      const pose = { ParamAngleX: x, ParamAngleY: 15, ParamEyeLOpen: 0.75 };
      const coords = (d) => projectHeadXYMeshes(d, [d.parts[0]], pose).mesh.get('eye');
      assert.deepEqual(coords(reload), coords(r));
      assert.deepEqual(coords(reload).slice(0, 8), coords(original));
    }
  });
test('P1 boundaries, insertion, local removal, diagonal and failure atomicity', () => {
  const r = fixture(),
    bad = fixture();
  bad.parts[0].artMesh.triangles = [0, 3, 1, 0, 3, 2];
  assert.throws(() => apply(bad, split), /winding/);
  for (const patch of [
    { edge: [1, 2] },
    { edge: [0, 0] },
    { edge: [-1, 0] },
    { t: 0 },
    { t: 1 },
    { t: NaN },
    { expectedTopologyHash: 'old' },
  ]) {
    assert.throws(() => apply(r, { ...split, ...patch }));
    assert.deepEqual(r, fixture());
  }
  apply(r, { ...split, edge: [0, 1] });
  assert.equal(r.parts[0].artMesh.triangles.length, 9);
  const f = fixture();
  assert.throws(() => apply(f, { type: 'artmesh-flip-edge', edge: [0, 3] }), /QA_REGRESSION/);
  f.parts[0].artMesh.bindings = [];
  apply(f, { type: 'artmesh-flip-edge', edge: [0, 3] });
  assert.deepEqual(f.parts[0].artMesh.triangles, [1, 3, 2, 2, 0, 1]);
  const q = fixture();
  q.parts[0].artMesh.bindings[0].keys[0].offsets[0].y = -8;
  apply(q, { type: 'artmesh-insert-vertex', face: 0, barycentric: [0.25, 0.25, 0.5] });
  const action = { type: 'artmesh-remove-vertex', vertex: 4, keep: 0, faces: [0, 2, 3] };
  const mesh = q.parts[0].artMesh;
  mesh.generator.quality = { lockedVertexIds: [mesh.vertices[4].id] };
  assert.throws(() => apply(q, action), /protected/);
  mesh.generator.quality = {};
  apply(q, action);
  assert.equal(q.parts[0].artMesh.vertices.length, 4);
});

test('P1 split and merge compatible parts only', () => {
  const r = fixture(),
    sourceHash = topologyHash(r.parts[0].artMesh);
  const { topologyHash: hash, otherHash } = execute(
    r,
    op({ type: 'artmesh-split', sourceHash, newPartId: 'piece', faces: [1] }),
  ).details;
  const merge = op({ type: 'artmesh-merge', sourceHash: hash, otherHash, otherPartId: 'piece' });
  merge.target.partIds.push('piece');
  r.parts[1].drawOrder++;
  assert.throws(() => execute(r, merge), /incompatible/);
  r.parts[1].drawOrder--;
  const measured = execute(r, merge).details;
  assert.equal(measured.maxError, 0);
  assert.ok(measured.poses >= 3);
  assert.equal(r.parts.length, 1);
  assert.deepEqual(r.parts[0].artMesh.triangles, fixture().parts[0].artMesh.triangles);
});

test('P1 edge insertion, adjacent connect and region constraints', () => {
  const r = fixture();
  r.parts[0].artMesh.bindings = [];
  apply(r, { type: 'artmesh-connect', edge: [1, 2], faces: [0, 1] });
  apply(r, { type: 'artmesh-dissolve', edge: [1, 2] });
  const action = {
    type: 'artmesh-retriangulate',
    faces: [0, 1],
    triangles: [
      [1, 3, 2],
      [2, 0, 1],
    ],
    requiredEdges: [[0, 3]],
  };
  assert.throws(() => apply(r, action), /required/);
  apply(r, { ...action, requiredEdges: [[1, 2]] });
  apply(r, { type: 'artmesh-insert-vertex', face: 0, barycentric: [0.5, 0, 0.5] });
  assert.equal(r.parts[0].artMesh.triangles.length, 12);
  apply(r, { type: 'artmesh-subdivide', faces: [0, 2] });
  assert.equal(r.parts[0].artMesh.triangles.length, 24);
});

test('P1 preserve coverage only until an inserted vertex or its UV moves', async () => {
  const { coverageIndices } = await import('@standrig/core/refinementCoverage');
  const r = fixture(),
    before = r.parts[0].artMesh.triangles;
  apply(r, split);
  const m = r.parts[0].artMesh;
  assert.deepEqual(
    coverageIndices(m, (i) => m.vertices[i]),
    before,
  );
  m.vertices[4].u += 0.01;
  assert.deepEqual(
    coverageIndices(m, (i) => m.vertices[i]),
    m.triangles,
  );
  m.vertices[4].u = 0.5;
  assert.deepEqual(
    coverageIndices(m, (i) => ({ ...m.vertices[i], x: m.vertices[i].x + (i === 4 ? 1 : 0) })),
    m.triangles,
  );
});

test('P1 overlapping disconnected faces and non-manifold boundary fans abort without writes', () => {
  for (const pinched of [false, true]) {
    const r = fixture(),
      m = r.parts[0].artMesh;
    m.vertices.push(
      ...[
        [20, 5],
        [70, 5],
        [60, 40],
      ].map(([x, y], i) => ({ id: 'extra' + i, x, y, u: x / 100, v: y / 100 })),
    );
    m.triangles.push(pinched ? 0 : 4, 5, 6);
    const before = structuredClone(r);
    assert.throws(() => apply(r, split), pinched ? /non-manifold/ : /intersecting/);
    assert.deepEqual(r, before);
  }
});

test('P1.2 merge independent layouts, rename collisions, preserve sparse keys and remap authorized stitches', () => {
  const r = fixture(),
    left = r.parts[0],
    right = structuredClone(left);
  right.id = 'piece';
  r.parts.push(right);
  const m = left.artMesh,
    n = right.artMesh;
  m.generator.topology = n.generator.topology = 'alpha-contour';
  m.triangles = [0, 1, 3];
  n.triangles = [0, 3, 2];
  m.vertices.splice(2, 1);
  m.triangles = [0, 1, 2];
  n.vertices.splice(1, 1);
  n.triangles = [0, 2, 1];
  n.vertices[1].id = m.vertices[1].id;
  n.generator.quality = { lockedVertexIds: [n.vertices[1].id] };
  n.bindings[0].keys[0].offsets.push({ vertexId: n.vertices[1].id, x: 2, y: 0 });
  r.parts.push({ ...structuredClone(left), id: 'arm' });
  r.glue = [
    {
      id: 's',
      name: 's',
      status: 'disabled',
      enabled: false,
      mode: 'stitch',
      partAId: 'piece',
      partBId: 'arm',
      vertexPairs: [{ a: n.vertices[1].id, b: m.vertices[0].id }],
      weightA: 0.5,
      weightB: 0.5,
      strength: 1,
      priority: 0,
      debugVisible: false,
    },
  ];
  const merge = op({
    type: 'artmesh-merge',
    sourceHash: topologyHash(m),
    otherHash: topologyHash(n),
    otherPartId: 'piece',
  });
  merge.target.partIds.push('piece');
  const original = structuredClone(r);
  assert.throws(() => execute(r, merge), /UNMAPPED_REFERENCE.*s/);
  merge.action.allowGlueIds = ['s'];
  n.bindings[0].keys[0].offsets[0].y++;
  assert.throws(() => execute(r, merge), /weld key/);
  n.bindings[0].keys[0].offsets[0].y--;
  assert.deepEqual(r, original);
  const report = execute(r, merge).details;
  assert.equal(report.maxError, 0);
  assert.deepEqual(report.oldToNew, [[0], [3], [2]]);
  const reload = migrateRigDocument(JSON.parse(JSON.stringify(packRigDocument(r))));
  const result = reload.parts[0].artMesh;
  assert.equal(result.vertices.length, 4);
  assert.equal(reload.glue[0].partAId, 'eye');
  assert.equal(reload.glue[0].vertexPairs[0].a, result.vertices[3].id);
  assert.equal(result.generator.quality.lockedVertexIds[0], result.vertices[3].id);
  assert.equal(result.bindings[0].keys[0].offsets.find((o) => o.vertexId === result.vertices[3].id).x, 2);
});

test('P1.2 nonlinear parent fails closed when the projected midpoint drifts', () => {
  const r = fixture(),
    p = r.parts[0];
  p.deformerId = 'bend';
  p.artMesh.bindings = [];
  r.deformers = [
    {
      id: 'bend',
      name: 'bend',
      origin: { x: 0, y: 0 },
      kind: 'warp',
      visible: true,
      transform: { ...DEFAULT_TRANSFORM },
      targetPartIds: ['eye'],
      warp: { enabled: true, grid: { columns: 2, rows: 2 }, bendX: 0.04, bendY: 0.03, taperX: 0.04, taperY: 0 },
    },
  ];
  const original = structuredClone(r);
  assert.throws(
    () => apply(r, split),
    (error) => {
      assert.match(error.message, /^QA_REGRESSION /);
      const details = JSON.parse(error.message.slice('QA_REGRESSION '.length));
      assert.equal(details.partId, 'eye');
      assert.ok(Math.abs(details.maxError - 0.03) < 1e-9);
      return true;
    },
  );
  assert.deepEqual(r, original);
});
