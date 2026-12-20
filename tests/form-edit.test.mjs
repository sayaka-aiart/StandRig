import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeModelingOperation as execute } from '@standrig/core/modelingOps';
import { fixture, op } from './modeling-fixture.mjs';
const ref = (layerId) => ({ partId: 'eye', inputs: { ParamEyeLOpen: 0 }, channel: 'offsets', layerId });
const source = ref(undefined),
  space = 'local';
test('P2 mirror twice, sparse local deltas, overwrite guard and reset', () => {
  const r = fixture(),
    manual = structuredClone(r.parts[0].artMesh.bindings);
  const mirror = (source, destination) => execute(r, op({ type: 'form-mirror', source, destination, space }));
  mirror(source, ref('a'));
  mirror(ref('a'), ref('b'));
  assert.equal(r.parts[0].artMesh.blendShapes[1].offsets[3].y, -110);
  assert.throws(() => mirror(source, ref('a')), /overwrite/);
  execute(r, op({ type: 'form-reset', destination: ref('a'), space, overwrite: true }));
  assert.deepEqual(r.parts[0].artMesh.bindings, manual);
  assert.deepEqual(r.parts[0].artMesh.blendShapes[0].offsets, []);
});
test('P2 bilateral average from immutable originals, 0 to 100 percent', () => {
  for (const amount of [0, 0.25, 0.5, 0.75, 1]) {
    const r = fixture(),
      before = structuredClone(r);
    execute(
      r,
      op({
        type: 'form-average',
        source,
        other: source,
        amount,
        destination: ref('left'),
        otherDestination: ref('right'),
        space,
      }),
    );
    if (!amount) {
      assert.deepEqual(r, before);
      continue;
    }
    const [l, h] = r.parts[0].artMesh.blendShapes;
    assert.equal(l.offsets[3].y, -110 + 55 * amount);
    assert.equal(h.offsets.find((o) => o.vertexId === 'v-1-0').y, -55 * amount);
  }
});
test('P2 copy, scale, blend and subtract preserve sources', () => {
  for (const [type, y] of [
    ['form-copy', -110],
    ['form-scale', -55],
    ['form-blend', -110],
    ['form-subtract', 0],
  ]) {
    const r = fixture(),
      a = { type, source, destination: ref('out'), space };
    if (['form-blend', 'form-scale'].includes(type)) a.amount = 0.5;
    if (['form-blend', 'form-subtract'].includes(type)) a.other = source;
    execute(r, op(a));
    assert.equal(r.parts[0].artMesh.blendShapes[0].offsets[3].y, y);
  }
});

test('P2.2 angular form sign, simultaneous average and rotation-only reset', () => {
  const r = fixture(),
    p = r.parts[0];
  const rot = (id) => ({ ...ref(id), channel: 'rotation' });
  p.blendShapes = [
    {
      kind: 'part',
      id: 'L',
      parameter: 'ParamEyeLOpen',
      neutralInput: 1,
      targetInput: 0,
      transform: { x: 3, rotation: 24 },
    },
    {
      kind: 'part',
      id: 'R',
      parameter: 'ParamEyeLOpen',
      neutralInput: 1,
      targetInput: 0,
      transform: { rotation: -8 },
    },
  ];
  const apply = (a) => execute(r, op({ space, ...a }));
  const mirror = { type: 'form-mirror', source: rot('L'), destination: rot('mirror') };
  apply(mirror);
  const get = (id) => r.parts[0].blendShapes.find((s) => s.id === id).transform;
  assert.equal(get('mirror').rotation, -24);
  apply({ ...mirror, destination: rot('same'), angleSign: 1 });
  assert.equal(get('same').rotation, 24);
  const average = {
    type: 'form-average',
    source: rot('L'),
    other: rot('R'),
    destination: rot('L'),
    otherDestination: rot('R'),
    amount: 1,
  };
  assert.throws(() => apply(average), /overwrite/);
  apply({ ...average, overwrite: true });
  assert.equal(get('L').rotation, 16);
  assert.equal(get('R').rotation, -16);
  apply({ type: 'form-reset', destination: rot('L'), overwrite: true });
  assert.deepEqual(get('L'), { x: 3, rotation: 0 });
  assert.throws(() => apply({ ...mirror, source }), /mixed form/);
});
