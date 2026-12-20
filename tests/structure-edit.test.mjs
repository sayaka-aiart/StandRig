import { exportMotionSync } from '@standrig/core/motionSync';
import { expressionDocumentSchema } from '@standrig/contracts';
import { projectHeadXYMeshes } from '@standrig/core/headXYQa';
import { defaultParameterValues } from '@standrig/core/parameters';
import { collectGlueStitchPairs } from '@standrig/core/glueVertex';
import { packRigDocument } from '@standrig/core/packedRig';
import { migrateRigDocument } from '@standrig/core/migration';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, op } from './modeling-fixture.mjs';
import { DEFAULT_TRANSFORM } from '@standrig/core/types';
import { executeModelingOperation as execute } from '@standrig/core/modelingOps';
import { resolveArtMesh } from '@standrig/core/artMesh';
test('P5 normalized range and reference migration, rejected scope, key and arc', () => {
  const r = fixture(),
    m = r.parts[0].artMesh;
  m.bindings[0].parameter = 'ParamAngleX';
  m.bindings[0].keys[1].input = 30;
  const a = {
    type: 'parameter-edit',
    parameterId: 'ParamAngleX',
    range: [-45, 0, 45],
    newId: 'Yaw',
    allowPartIds: [],
    allowDeformerIds: [],
  };
  const sample = (values) => resolveArtMesh(r.parts[0], 100, 100, values).vertices;
  const before = sample({ ParamAngleX: 15 });
  assert.throws(() => execute(r, op(a)), /LOCKED/);
  a.allowPartIds.push('eye');
  execute(r, op(a));
  assert.deepEqual(sample({ Yaw: 22.5 }), before);
  const key = {
    type: 'parameter-key-edit',
    parameterId: 'Yaw',
    ownerId: 'eye',
    input: 0,
    value: 5,
    property: 'x',
  };
  execute(r, op(key));
  execute(r, op({ ...key, value: null }));
  const details = execute(
    r,
    op({
      type: 'arc-bake',
      parameterId: 'Yaw',
      ownerId: 'eye',
      center: [0, 0],
      angles: [0, 360],
      radius: 10,
      tolerance: 0.001,
      direction: 'cw',
      periodic: true,
    }),
  ).details;
  assert.ok(details.gap < 1e-6 && details.errorBound <= 0.001);
});
test('P5 isolated clone, reparent and cycle rejection', () => {
  const r = fixture();
  r.deformers = ['a', 'b'].map((id, i) => ({
    id,
    name: id,
    kind: 'group',
    parentId: null,
    visible: true,
    origin: { x: 0, y: 0 },
    transform: { ...DEFAULT_TRANSFORM, x: 5 * i, rotation: i * 20 },
  }));
  const run = (mode, extra = {}) =>
    execute(r, {
      ...op({ type: 'deformer-subtree', deformerId: 'a', mode, external: 'preserve', ...extra }),
      target: { deformerIds: ['a'] },
    });
  run('clone', { prefix: 'new-' });
  r.deformers[2].transform.x = 99;
  assert.equal(r.deformers[0].transform.x, 0);
  assert.throws(() => run('reparent', { parentId: 'a' }), /CYCLE/);
  assert.ok(run('reparent', { parentId: 'b' }).details.errors[0] < 1e-6);
});
test('P5 stitch endpoints and zero strength', () => {
  const r = fixture();
  r.parts.push({ ...structuredClone(r.parts[0]), id: 'arm' });
  r.glue = [{ id: 'g', mode: 'stitch', partAId: 'eye', partBId: 'arm', weightA: 1, weightB: 1, strength: 1 }];
  const action = { type: 'glue-edit', glueId: 'g', pairs: [{ a: 'v-0-0', b: 'v-0-0', weight: 0.5 }], strength: 0 };
  const cmd = op(action);
  assert.throws(() => execute(r, cmd), /LOCKED/);
  cmd.target.partIds.push('arm');
  execute(r, cmd);
  assert.equal(r.glue[0].strength, 0);
  assert.equal(r.glue[0].vertexPairs.length, 1);
});

const def = (id, parentId = null) => ({
  id,
  name: id,
  parentId,
  kind: 'group',
  visible: true,
  origin: { x: 0, y: 0 },
  transform: { ...DEFAULT_TRANSFORM },
});
test('P5.1 duplicate external part, mask, physics and nested references with isolated deformation keys', () => {
  const r = fixture(),
    base = r.parts[0];
  base.deformerId = 'child';
  r.parts.push({ ...structuredClone(base), id: 'mask' });
  base.clip = { mode: 'alpha', maskPartId: 'mask' };
  r.deformers = [def('head'), { ...def('child', 'head'), targetPartIds: ['eye', 'mask'] }];
  r.physics.chains.push({
    id: 'swing',
    targetPartIds: [],
    targetDeformerIds: ['child'],
    sourceParameters: [],
    enabled: false,
  });
  const cmd = {
    ...op({ type: 'deformer-subtree', mode: 'clone', deformerId: 'head', prefix: 'b-', external: 'duplicate' }),
    target: { partIds: ['eye', 'mask'], deformerIds: ['head', 'child'] },
  };
  const report = execute(r, cmd).details;
  assert.equal(report.partIdMap.eye, 'b-eye');
  assert.equal(r.parts[2].clip.maskPartId, 'b-mask');
  assert.equal(r.parts[2].deformerId, 'b-child');
  assert.deepEqual(r.physics.chains[1].targetDeformerIds, ['b-child']);
  assert.equal(r.deformers[3].parentId, 'b-head');
  const key = {
    type: 'parameter-key-edit',
    ownerId: 'b-child',
    ownerKind: 'deformer',
    parameterId: 'ParamAngleX',
    input: 15,
    property: 'rotation',
    value: 11,
  };
  execute(r, { ...op(key), target: { deformerIds: ['b-child'] } });
  assert.equal(r.deformers[3].bindings[0].keys[0].value, 11);
  assert.equal(r.deformers[1].bindings, undefined);
});
test('P5.4 sleeve and arm under different parents, zero/partial/full influence and pin release survive saving', () => {
  let r = fixture();
  const left = r.parts[0];
  left.artMesh.bindings = [];
  left.deformerId = 'armParent';
  const right = { ...structuredClone(left), id: 'sleeve', deformerId: 'sleeveParent' };
  right.transform.x += 6;
  r.parts.push(right);
  r.deformers = [
    def('armParent'),
    {
      ...def('sleeveParent'),
      bindings: [
        {
          parameter: 'ParamAngleX',
          property: 'rotation',
          keys: [
            { input: 0, value: 0 },
            { input: 30, value: 10 },
          ],
        },
      ],
    },
  ];
  r.glue = [
    {
      id: 'g',
      name: 'g',
      mode: 'stitch',
      status: 'active',
      enabled: true,
      partAId: 'eye',
      partBId: 'sleeve',
      weightA: 1,
      weightB: 1,
      strength: 1,
      priority: 0,
    },
  ];
  const patch = (pair) =>
    execute(r, {
      ...op({ type: 'glue-edit', glueId: 'g', pairs: [{ a: 'v-0-0', b: 'v-0-0', ...pair }] }),
      target: { partIds: ['eye', 'sleeve'] },
    });
  const read = (x) => {
    const m = projectHeadXYMeshes(r, r.parts, { ...defaultParameterValues(r), ParamAngleX: x }).mesh;
    return [m.get('eye'), m.get('sleeve')];
  };
  patch({ influence: 0, pin: 'a', restDx: 2, restDy: 1 });
  const [a, b] = read(15);
  assert.ok(Math.abs(b[0] - a[0] - 2) > 0.1);
  patch({ influence: 0.5 });
  assert.ok(Math.abs(read(15)[1][0] - (b[0] + a[0] + 2) / 2) < 0.001);
  patch({ influence: 1 });
  r = migrateRigDocument(JSON.parse(JSON.stringify(packRigDocument(r))));
  for (const angle of [0, 15, 30, 15, 0]) {
    const [u, v] = read(angle);
    assert.equal(u[0], a[0]);
    assert.ok(Math.abs(v[0] - u[0] - 2) < 0.001 && Math.abs(v[1] - u[1] - 1) < 0.001);
  }
  patch({ pin: 'release' });
  assert.equal(collectGlueStitchPairs(r)[0].weight, 0.5);
});
test('P5.3 periodic arc meets its chord and measured speed tolerances', () => {
  const r = fixture();
  const result = execute(
    r,
    op({
      type: 'arc-bake',
      ownerId: 'eye',
      parameterId: 'ParamAngleX',
      angles: [30, 390],
      direction: 'cw',
      radius: 8,
      center: [4, 7],
      periodic: true,
      tolerance: 0.005,
      speedTolerance: 0.01,
    }),
  ).details;
  assert.ok(result.gap < 1e-6 && result.speedGap <= 0.01 && result.errorBound <= 0.005);
});

test('P5.2 range migration includes draw order, expression, mouth reference, tracking, physics and constraints', () => {
  const r = fixture(),
    p = r.parts[0],
    id = 'ParamAngleX';
  p.drawOrderBinding = { parameters: [id], keyforms: [{ inputs: { [id]: 30 }, value: 1 }] };
  p.artMesh.blendShapes = [{ id: 'follow', parameter: id, neutralInput: 0, targetInput: 30, offsets: [] }];
  p.artMesh.constraints = [
    { id: 'rule', shapeIds: ['follow'], parameter: id, enabled: true, curve: [{ input: 30, limit: 1 }] },
  ];
  r.metadata.phonemeReferences = {
    version: 1,
    sourceTags: [],
    runtimePolicy: 'hidden-runtime',
    targets: [{ partId: 'eye', compare: { parameterValues: { [id]: -15 } } }],
  };
  r.facialPresets = {
    version: 1,
    expressions: [
      {
        id: 'look',
        name: 'Look',
        document: { Type: expressionDocumentSchema.shape.Type.value, Parameters: [{ Id: id, Value: 10, Blend: 'Overwrite' }] },
      },
    ],
    visemes: { mode: 'pose', presets: [{ id: 'A', values: { [id]: 8 } }] },
  };
  const [setting] = exportMotionSync(r).Settings;
  r.facialPresets.motionSync = { profiles: [{ id: 'main', name: 'Main', setting }] };
  const audio = structuredClone(setting.AudioParameters);
  r.tracking = { mappings: [{ parameter: id, scale: 2, offset: 1 }] };
  r.physics.chains = [{ sourceParameters: [{ parameter: id, scale: 3 }], targetPartIds: ['eye'] }];
  const a = {
    type: 'parameter-edit',
    parameterId: id,
    newId: 'Yaw',
    range: [-45, 0, 45],
    allowPartIds: ['eye'],
    allowDeformerIds: [],
  };
  const report = execute(r, op(a)).details;
  assert.equal(report.compatibility[id], 'Yaw');
  assert.equal(r.parts[0].drawOrderBinding.keyforms[0].inputs.Yaw, 45);
  assert.equal(r.parts[0].artMesh.constraints[0].curve[0].input, 45);
  assert.equal(r.parts[0].artMesh.blendShapes[0].targetInput, 45);
  assert.equal(r.facialPresets.expressions[0].document.Parameters[0].Value, 15);
  assert.equal(r.facialPresets.visemes.presets[0].values.Yaw, 12);
  const [updated] = exportMotionSync(r).Settings;
  const channel = Object.values(updated).filter(Array.isArray).flat().find((row) => row.Id === 'Yaw');
  assert.deepEqual([channel.Min, channel.Max], [-45, 45]);
  assert.deepEqual(updated.AudioParameters, audio);
  assert.deepEqual(updated.Mappings[0].Targets[0], { Id: 'Yaw', Value: 12 });
  assert.equal(r.metadata.phonemeReferences.targets[0].compare.parameterValues.Yaw, -22.5);
  assert.equal(r.tracking.mappings[0].scale, 3);
  assert.equal(r.physics.chains[0].sourceParameters[0].scale, 2);
});

test('P5 reparent across shear or invertible warp preserves projected geometry without replacing authored keys', () => {
  for (const kind of ['shear', 'warp']) {
    const r = fixture(),
      p = r.parts[0],
      original = structuredClone(p.artMesh.bindings);
    p.deformerId = 'root';
    const parent = def('parent');
    r.deformers = [def('root'), parent];
    if (kind === 'shear') Object.assign(parent.transform, { scaleX: 1.7, scaleY: 0.65, rotation: 32 });
    else {
      parent.kind = 'warp';
      parent.warp = {
        enabled: true,
        grid: { columns: 2, rows: 2 },
        bendX: 0.04,
        bendY: 0.03,
        taperX: 0.04,
        taperY: 0,
      };
    }
    const cmd = op({
      type: 'deformer-subtree',
      mode: 'reparent',
      deformerId: 'root',
      parentId: 'parent',
      external: 'preserve',
    });
    cmd.target.deformerIds = ['root'];
    const before = structuredClone(r);
    assert.throws(() => execute(r, cmd), /UNSUPPORTED_FEATURE/);
    assert.deepEqual(r, before);
    Object.assign(cmd.action, { compensatorId: 'basis', correctionLayer: 'parentCorrection' });
    const report = execute(r, cmd, { poses: [{ ...defaultParameterValues(r), ParamEyeLOpen: 0.5 }] }).details;
    assert.ok(report.worldErrors[0] < 0.001 && report.worldErrors.length === 2);
    if (kind === 'shear') assert.equal(report.helperId, 'basis');
    else assert.deepEqual(report.corrected, ['eye']);
    assert.deepEqual(r.parts[0].artMesh.bindings[0], original[0]);
  }
});
