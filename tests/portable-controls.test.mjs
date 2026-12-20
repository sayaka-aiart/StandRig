import test from 'node:test';
import assert from 'node:assert/strict';
import { pairedEyes, op } from './modeling-fixture.mjs';
import { executeModelingOperation as execute } from '@standrig/core/modelingOps';
import { collectGlueStitchPairs } from '@standrig/core/glueVertex';
import { projectHeadXYMeshes } from '@standrig/core/headXYQa';
import { defaultParameterValues } from '@standrig/core/parameters';
import { packModelBundle, parseModelBundle, createModelBundle } from '@standrig/core/bundle';
import { migrateRigDocument } from '@standrig/core/migration';
import { portableBundle } from '../apps/service/dist/portableBundle.js';

test('portable export keeps v1 for ordinary meshes and rejects unknown bundle versions', () => {
  const rig = pairedEyes();
  const bundle = createModelBundle(rig);
  assert.equal(bundle.version, 1);
  assert.equal(parseModelBundle({ ...bundle, version: 3 }), undefined);
  assert.deepEqual(parseModelBundle(bundle).rig, rig);
});

test('portable stitches preserve pins, zero, fractional, mixed and animated influence', async () => {
  for (const [a, b] of [[0, 0], [0.5, 0.5], [1, 1], [0, 0.75], [1, 0.25]]) {
    const rig = pairedEyes();
    rig.parts[1].transform.x += 6;
    rig.glue = [{
      id: 'join', name: 'join', mode: 'stitch', enabled: true, status: 'active',
      partAId: 'eye', partBId: 'peer', weightA: 1, weightB: 1, strength: 1, priority: 0,
    }];
    execute(rig, {
      ...op({ type: 'glue-edit', glueId: 'join', pairs: [
        { a: 'v-0-0', b: 'v-0-0', influence: a, pin: 'a' },
        { a: 'v-0-1', b: 'v-0-1', influence: b, pin: 'b' },
      ] }),
      target: { partIds: ['eye', 'peer'] },
    });
    for (const animated of [false, true]) {
      if (animated) rig.glue[0].blendShapes = [{
        kind: 'glue', glueId: 'join', id: 'pull', parameter: 'ParamAngleX',
        neutralInput: 0, targetInput: 10, strength: -0.5,
      }];
      const original = structuredClone(rig);
      const bundle = await portableBundle(rig, process.cwd());
      assert.equal(bundle.version, 2);
      const restored = migrateRigDocument(parseModelBundle(JSON.parse(JSON.stringify(packModelBundle(bundle)))).rig);
      assert.deepEqual(rig, original);
      assert.deepEqual(restored.glue[0].vertexPairs, rig.glue[0].vertexPairs);
      for (const angle of [0, 5, 10]) {
        const values = { ...defaultParameterValues(rig), ParamAngleX: angle };
        const pairs = collectGlueStitchPairs(restored, values);
        const factor = animated ? 1 - angle / 20 : 1;
        assert.deepEqual(pairs.map(p => p.strength), [a * factor, b * factor]);
        assert.deepEqual(pairs.map(p => p.weight), [0, 1]);
        const pose = r => projectHeadXYMeshes(r, r.parts, values).mesh;
        assert.deepEqual(pose(restored), pose(rig));
      }
    }
  }
});
