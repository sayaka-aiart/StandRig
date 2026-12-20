import { expressionDocumentSchema } from '@standrig/contracts';
import { packRigDocument } from '@standrig/core/packedRig';
import { migrateRigDocument } from '@standrig/core/migration';
import { validateRig } from '@standrig/core/inspect';
import { FacialController } from '@standrig/runtime/facial';
import { defaultParameterValues } from '@standrig/core/parameters';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, op } from './modeling-fixture.mjs';
import { executeModelingOperation as execute } from '@standrig/core/modelingOps';
import { resolveArtMesh } from '@standrig/core/artMesh';
import { createModelBundle, packModelBundle, parseModelBundle } from '@standrig/core/bundle';
import { constrainedWeights } from '@standrig/core/blendRules';
import { EvaluationCache, withEvaluationCache } from '@standrig/core/evaluationCache';
function roundTrip(rig) {
  const bundle = createModelBundle(rig);
  assert.equal(bundle.version, 2);
  const reopened = parseModelBundle(JSON.parse(JSON.stringify(packModelBundle(bundle)))).rig;
  assert.deepEqual(reopened, JSON.parse(JSON.stringify(rig)));
  return reopened;
}

test('P4 caps only upper lid, proportional group, no order dependency or cache discrepancy', () => {
  const r = fixture(),
    m = r.parts[0].artMesh;
  m.bindings = [];
  m.blendShapes = ['lid', 'mouth'].map((id, i) => ({
    id,
    parameter: i ? 'ParamAngleY' : 'ParamAngleX',
    targetInput: 10,
    neutralInput: 0,
    offsets: [{ vertexId: m.vertices[i].id, x: 10, y: 0 }],
  }));
  const set = (rule) => execute(r, op({ type: 'blend-constraint-set', rule: { enabled: true, ...rule } }));
  set({
    id: 'cap',
    shapeIds: ['lid'],
    parameter: 'ParamEyeLOpen',
    curve: [
      { input: 0, limit: 0.2 },
      { input: 1, limit: 1 },
    ],
  });
  const values = { ParamAngleX: 8, ParamAngleY: 7, ParamEyeLOpen: 0 };
  const sample = () => resolveArtMesh(r.parts[0], 100, 100, values);
  assert.equal(sample().vertices[0].x, 2);
  assert.equal(sample().vertices[1].x, 107);
  assert.deepEqual(withEvaluationCache(new EvaluationCache(), sample), sample());
  const reopened = roundTrip(r);
  assert.equal(resolveArtMesh(reopened.parts[0], 100, 100, values).vertices[0].x, 2);
  set({ id: 'group', shapeIds: ['lid', 'mouth'], group: 'expressions', total: 1 });
  values.ParamEyeLOpen = 1;
  const weights = () => constrainedWeights(r.parts[0].artMesh, values).map((w) => w.weight);
  assert.ok(Math.abs(weights()[0] - 8 / 15) < 1e-9);
  assert.ok(Math.abs(weights()[1] - 7 / 15) < 1e-9);
  const before = weights();
  r.parts[0].artMesh.constraints.reverse();
  assert.deepEqual(weights(), before);
  assert.throws(() => set({ id: 'duplicate', shapeIds: ['lid'], group: 'other', total: 1 }), /Overlapping/);
  const inspect = execute(r, op({ type: 'blend-constraint-inspect', values }));
  assert.equal(inspect.details.weights[0].raw, 0.8);
  for (const ruleId of ['cap', 'group']) execute(r, op({ type: 'blend-constraint-remove', ruleId }));
  assert.equal(sample().vertices[0].x, 8);
  assert.equal(createModelBundle(r).version, 1);
});

test('P4.3 runtime expression and viseme preserve simultaneous ARKit jaw input and cap only the closed lid', () => {
  const r = fixture(),
    m = r.parts[0].artMesh;
  r.parameters.push({ id: 'ParamARKitJawOpen', label: 'Jaw', default: 0, min: 0, max: 1, step: 0.01 });
  m.bindings = [];
  m.blendShapes = ['ParamEyeLSmile', 'ParamMouthOpen', 'ParamARKitJawOpen'].map((parameter, i) => ({
    id: ['lid', 'vowel', 'jaw'][i],
    parameter,
    neutralInput: 0,
    targetInput: 1,
    offsets: [{ vertexId: m.vertices[i].id, x: 10, y: 0 }],
  }));
  r.facialPresets = {
    version: 1,
    expressions: [
      {
        id: 'smile',
        name: 'Smile',
        document: {
          Type: expressionDocumentSchema.shape.Type.value,
          FadeInTime: 0,
          FadeOutTime: 0,
          Parameters: [{ Id: 'ParamEyeLSmile', Value: 0.9, Blend: 'Overwrite' }],
        },
      },
    ],
    visemes: {
      mode: 'pose',
      fadeInTime: 0,
      fadeOutTime: 0,
      presets: [
        { id: 'A', values: { ParamMouthOpen: 1 } },
        { id: 'Silence', values: { ParamMouthOpen: 0 } },
      ],
    },
  };
  execute(
    r,
    op({
      type: 'blend-constraint-set',
      rule: {
        id: 'cap',
        enabled: true,
        parameter: 'ParamEyeLOpen',
        shapeIds: ['lid'],
        curve: [
          { input: 0, limit: 0.2 },
          { input: 1, limit: 1 },
        ],
      },
    }),
  );
  const face = new FacialController(r);
  face.command({ action: 'expression', id: 'smile' }, 0);
  face.command({ action: 'viseme', id: 'A' }, 0);
  for (const opened of [1, 0, 1]) {
    const values = face.evaluate(
      { ...defaultParameterValues(r), ParamARKitJawOpen: 0.7, ParamEyeLOpen: opened },
      1,
    );
    const mesh = resolveArtMesh(r.parts[0], 100, 100, values);
    assert.deepEqual(
      mesh.vertices.slice(0, 3).map((v) => v.x),
      [opened ? 9 : 2, 110, 7],
    );
  }
});

test('P4 signed per-axis caps, driver graph, cycle rollback and stable exclusive tie', () => {
  const r = fixture(),
    m = r.parts[0].artMesh;
  m.bindings = [];
  m.blendShapes = ['z', 'a'].map((id, i) => ({
    id,
    parameter: i ? 'ParamAngleY' : 'ParamAngleX',
    neutralInput: 0,
    targetInput: 10,
    offsets: [{ vertexId: m.vertices[i].id, x: 10, y: 20 }],
  }));
  const set = (rule) => execute(r, op({ type: 'blend-constraint-set', rule: { enabled: true, ...rule } }));
  const curve = [
    { input: 0, limit: 0 },
    { input: 1, limit: 1 },
  ];
  set({ id: 'y', channel: 'y', signed: true, shapeIds: ['z'], driverShapeId: 'a', curve });
  const values = { ParamAngleX: -10, ParamAngleY: 4 };
  const mesh = () => r.parts[0].artMesh;
  assert.deepEqual(constrainedWeights(mesh(), values)[0].channels, { x: 0, y: -0.4 });
  const v = resolveArtMesh(r.parts[0], 100, 100, values).vertices[0];
  assert.equal(v.x, 0);
  assert.equal(v.y, -8);
  const original = structuredClone(r);
  assert.throws(() => set({ id: 'cycle', shapeIds: ['a'], driverShapeId: 'z', curve }), /DEPENDENCY_CYCLE/);
  assert.deepEqual(r, original);
  set({ id: 'exclusive', shapeIds: ['a', 'z'], group: 'pair', exclusive: true });
  const weights = () =>
    Object.fromEntries(
      constrainedWeights(mesh(), { ParamAngleX: 10, ParamAngleY: 10 }).map((x) => [x.id, x.weight]),
    );
  assert.deepEqual(weights(), { a: 1, z: 0 });
  mesh().blendShapes.reverse();
  assert.deepEqual(weights(), { a: 1, z: 0 });
});

test('P4 two owners share a total, roundtrip weight sources, reject stale peers and restore local weights', () => {
  let r = fixture();
  r.parts.push({ ...structuredClone(r.parts[0]), id: 'lip' });
  r.parts.forEach((p, i) => {
    p.artMesh.bindings = [];
    p.artMesh.blendShapes = [
      {
        id: 'expression' + i,
        parameter: i ? 'ParamAngleY' : 'ParamAngleX',
        targetInput: 10,
        neutralInput: 0,
        offsets: [{ vertexId: 'v-0-0', x: 15, y: 0 }],
      },
    ];
  });
  const apply = (a) => execute(r, { ...op(a), target: { partIds: ['lip', 'eye'] } });
  apply({
    type: 'blend-constraint-set',
    rule: { id: 'both', enabled: true, shapeIds: ['expression0', 'expression1'], group: 'combined', total: 1 },
  });
  const values = { ParamAngleX: 8, ParamAngleY: 7 };
  r = migrateRigDocument(JSON.parse(JSON.stringify(packRigDocument(r))));
  assert.ok(validateRig(r).ok, JSON.stringify(validateRig(r).issues));
  const positions = () => r.parts.map((p) => resolveArtMesh(p, 100, 100, values).vertices[0].x);
  const weighted = positions();
  assert.deepEqual(weighted, [0.8 * (1 / 1.5) * 15, 0.7 * (1 / 1.5) * 15]);
  assert.ok(Math.abs(weighted[0] - 8) < 1e-12 && Math.abs(weighted[1] - 7) < 1e-12);
  roundTrip(r);
  const broken = structuredClone(r);
  broken.parts[1].artMesh.blendShapes[0].targetInput = 20;
  assert.equal(validateRig(broken).ok, false);
  assert.throws(() => execute(r, op({ type: 'blend-constraint-remove', ruleId: 'both' })), /Unknown/);
  apply({ type: 'blend-constraint-remove', ruleId: 'both' });
  assert.deepEqual(positions(), [12, 10.5]);
});
