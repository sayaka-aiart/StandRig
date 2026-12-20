import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './modeling-fixture.mjs';
import { observeMesh } from '@standrig/core/meshObservation';
import { compareMeshes } from '../apps/service/dist/application/observation.js';
test('P0: closed eye identifies inverted face, controls, adjacency and immutable pixels', async () => {
  const rig = fixture(),
    before = structuredClone(rig),
    values = { ParamEyeLOpen: 0 };
  const o = observeMesh(rig, 'eye', values);
  assert.equal(o.triangles[0].issue, 'inverted');
  assert.deepEqual(o.triangles[0].keyIndices, [0]);
  assert.deepEqual(o.edges.find((e) => e.faces.length === 2).edge, [0, 3]);
  assert.equal(observeMesh(rig, 'eye', { ParamEyeLOpen: 1 }, 1, 1).vertices.length, 1);
  const c = await compareMeshes(rig, before, '.', { partId: 'eye', values, solo: true, overlay: true });
  assert.equal(c.changedPixels, 0);
  assert.equal(c.before, c.after);
  assert.deepEqual(rig, before);
});
