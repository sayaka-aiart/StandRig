import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { executeModelingOperation } from '../packages/core/dist/modelingOps.js';
import { modelingPoseValuesForRig } from '../packages/core/dist/modeling.js';
import { DEFAULT_PARAMETERS, facePitchUpSign } from '../packages/core/dist/parameters.js';

const transpile = async file => ts.transpileModule(
  await readFile(new URL('../apps/preview/src/' + file, import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }
).outputText;
const moduleUrl = js => 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
const arkitModule = moduleUrl(await transpile('arkitParameters.ts'));
const js = (await transpile('parameterControls.ts'))
  .replace("'@standrig/core/parameters'", JSON.stringify(new URL('../packages/core/dist/parameters.js', import.meta.url).href))
  .replace("'./arkitParameters'", JSON.stringify(arkitModule));
const { padValue, padPatch, restorePads, mouthPadPoints } = await import(moduleUrl(js));
const { arkitParameters, missingARKitOperations } = await import(arkitModule);
const parameter = (id, min, max, step = 0.1) => ({ id, label: id, min, max, default: min, step });
const definitions = [parameter('x', -30, 30, 1), parameter('y', 0, 1, 0.01), parameter('z', -10, 10), parameter('w', 2, 4)];

test('XY coordinates respect asymmetric bounds, steps, vertical direction and atomic pairs', () => {
  assert.deepEqual(padPatch(definitions.slice(0, 2), 0, 0), { x: -30, y: 1 });
  assert.deepEqual(padPatch(definitions.slice(0, 2), 1, 1), { x: 30, y: 0 });
  assert.deepEqual(padPatch(definitions.slice(0, 2), 0.75, 0.25), { x: 15, y: 0.75 });
  assert.deepEqual(padPatch(definitions.slice(0, 2), -2, 4), { x: -30, y: 0 });
  assert.equal(padValue(definitions[1], 0.333), 0.33);
  assert.equal(padValue(parameter('uneven', 2, 3, 0.3), 1), 3);
  const pose = { x: 0, y: 0, z: 4, w: 3 };
  Object.assign(pose, padPatch([definitions[0], definitions[2]], 0.5, 0.1));
  assert.deepEqual(pose, { x: 0, y: 0, z: 8, w: 3 });
});

test('dragging above or below center matches the face pose in either rig convention', () => {
  const yaw = DEFAULT_PARAMETERS.find(parameter => parameter.id === 'ParamAngleX');
  const pitch = DEFAULT_PARAMETERS.find(parameter => parameter.id === 'ParamAngleY');
  for (const metadata of [undefined, { parameterConvention: 'cubism' }]) {
    const rig = { parameters: DEFAULT_PARAMETERS, metadata };
    const sign = facePitchUpSign(rig);
    const up = padPatch([yaw, pitch], 0.5, 0.25, sign);
    const down = padPatch([yaw, pitch], 0.5, 0.75, sign);
    assert.equal(up.ParamAngleY, sign * 15);
    assert.equal(down.ParamAngleY, -sign * 15);
    assert.equal(up.ParamAngleY, modelingPoseValuesForRig(rig, 'face-up').ParamAngleY);
    assert.equal(down.ParamAngleY, modelingPoseValuesForRig(rig, 'face-down').ParamAngleY);
    assert.equal(padPatch([pitch, yaw], 0.75, 0.5, sign).ParamAngleY, 15);
    const body = DEFAULT_PARAMETERS.find(parameter => parameter.id === 'ParamBodyAngleY');
    const eyes = DEFAULT_PARAMETERS.find(parameter => parameter.id === 'ParamEyeBallY');
    assert.equal(padPatch([yaw, body], 0.5, 0.25, sign).ParamBodyAngleY, sign * 15);
    assert.equal(padPatch([yaw, eyes], 0.5, 0.25, sign).ParamEyeBallY, sign * 0.5);
  }
});

test('four or more parameters survive persistence and axis changes with safe model reconciliation', () => {
  const group = { name: 'four axes', parameters: ['x', 'y', 'z', 'w'], axes: ['z', 'w'] };
  const original = JSON.stringify(group);
  assert.deepEqual(restorePads(JSON.parse(JSON.stringify([group])), definitions), [group]);
  assert.equal(JSON.stringify(group), original);
  const reconciled = restorePads([group], definitions.slice(0, 3));
  assert.deepEqual(reconciled, [{ name: group.name, parameters: ['x', 'y', 'z'], axes: ['z', 'x'] }]);
  assert.deepEqual(restorePads([{ ...group, axes: ['x', 'x'] }], definitions)[0].axes, ['x', 'y']);
  assert.deepEqual(restorePads([group], definitions.slice(0, 1)), []);
  assert.deepEqual(restorePads([null, {}, { name: 'invalid', parameters: [1, null, 'missing'] }], definitions), []);
  assert.deepEqual(restorePads([group, { ...group, name: 'duplicate' }], definitions), [group]);
  assert.deepEqual(restorePads({}, definitions), []);
});

test('the mouth pad gives saved vowel coordinates priority over Cubism Basic guides', () => {
  const form = parameter('ParamMouthForm', -1, 1);
  const open = parameter('ParamMouthOpenY', 0, 1);
  const guides = mouthPadPoints([form, open], undefined, true);
  assert.deepEqual(guides.map(({ id, values }) => [id, values.ParamMouthForm, values.ParamMouthOpenY]),
    [['A', 1, 1], ['I', 1, 0.5], ['U', -1, 0.5], ['O', -1, 1]]);
  assert.ok(guides.every(point => !point.registered));
  const saved = {
    mode: 'pose',
    presets: [
      { id: 'A', values: { ParamMouthForm: 0.23, ParamMouthOpenY: 0.78, ParamMouthRound: 0.42 } },
      { id: 'E', values: { ParamMouthForm: 0.48, ParamMouthOpenY: 0.63, ParamMouthRound: -0.3 } }
    ]
  };
  const original = JSON.stringify(saved);
  const registered = mouthPadPoints([open, form], saved, true).filter(point => point.registered);
  assert.deepEqual(registered.map(({ id, values }) => ({ id, values })), saved.presets);
  assert.equal(JSON.stringify(saved), original);
  assert.deepEqual(mouthPadPoints([form, open], { ...saved, mode: 'blend-shape' }, true), []);
  assert.deepEqual(mouthPadPoints([form, { ...open, id: 'ParamMouthOpen' }], undefined, false), []);
  assert.deepEqual(mouthPadPoints([form, { ...open, max: 0.7 }], undefined, true).map(point => point.id), ['I', 'U']);
});

test('imported mouth-pad points use their selected axes and only the imported shapes', () => {
  const form = parameter('ParamMouthForm', -1, 1);
  const open = parameter('ParamMouthOpenY', 0, 1);
  const vowel = parameter('ParamA', 0, 1);
  const basic = { mode: 'pose', presets: [{ id: 'E', values: { ParamMouthForm: -0.5, ParamMouthOpenY: 0.79 } }] };
  assert.deepEqual(mouthPadPoints([form, open], basic, true, true).map(point => point.id), ['E']);
  const custom = { mode: 'pose', presets: [{ id: 'A', values: { ParamA: 1, ParamMouthOpenY: 0.8 } }] };
  assert.deepEqual(mouthPadPoints([form, open], custom, true, true), []);
  assert.deepEqual(mouthPadPoints([vowel, open], custom, true, true)[0].values, custom.presets[0].values);
});

test('ARKit authoring prepares all 52 standard weights and preserves existing parameters', () => {
  assert.equal(new Set(arkitParameters.map(p => p.id)).size, 52);
  assert.ok(arkitParameters.every(p => p.min === 0 && p.max === 1 && p.default === 0));
  const existing = { ...arkitParameters[0], label: 'Custom left eye label' };
  const operations = missingARKitOperations([existing]);
  assert.equal(operations.length, 51);
  assert.ok(operations.every(op => op.action.parameter.id !== existing.id));
  assert.deepEqual(missingARKitOperations(arkitParameters), []);
  const model = { parameters: [existing] };
  for (const operation of operations) executeModelingOperation(model, operation, { dryRun: true });
  assert.deepEqual(model.parameters, [existing]);
  for (const operation of operations) executeModelingOperation(model, operation, { dryRun: false });
  assert.equal(model.parameters.length, 52);
  assert.deepEqual(model.parameters[0], existing);
});
