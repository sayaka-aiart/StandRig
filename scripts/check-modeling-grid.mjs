/** Optional extended preservation sweep on an affine synthetic fixture. Run after npm run build. */
import assert from 'node:assert/strict';
import { projectHeadXYMeshes } from '@standrig/core/headXYQa';
import { EvaluationCache, withEvaluationCache } from '@standrig/core/evaluationCache';
import { renderRigPixels, loadRenderAssets } from '@standrig/core/serverRenderer';
import { defaultParameterValues } from '@standrig/core/parameters';

import { gridFixture } from '../tests/modeling-grid-fixture.mjs';
const { original, reload, trial } = gridFixture();
const cache = new EvaluationCache(),
  defaults = defaultParameterValues(original);
let count = 0,
  maxError = 0,
  maxCacheError = 0,
  cpuPoses = 0,
  pixelChanges = 0,
  outsideChanges = 0;
const assets = await loadRenderAssets(original, '.');
const project = (r, values) => projectHeadXYMeshes(r, r.parts, values).mesh.get('eye');
const render = async (r, values) =>
  (
    await renderRigPixels(
      r,
      '.',
      {
        width: 128,
        height: 128,
        fitPadding: 0,
        transparent: true,
        stageRect: { x: 0, y: 0, width: 128, height: 128 },
        set: 'single',
        partIds: [],
        focusParts: false,
        forceParts: false,
        physics: false,
        physicsTime: 0,
        physicsSteps: 0,
        values,
      },
      assets,
    )
  ).image.data;
for (let x = -40; x <= 40; x += 10)
  for (let y = -30; y <= 30; y += 7.5) {
    const pose = { ...defaults, ParamAngleX: x, ParamAngleY: y };
    for (const eye of [0, 0.5, 1])
      for (const mouth of [-1, 0, 1])
        for (const smile of [0, 1])
          for (const gx of [-1, 0, 1])
            for (const gy of [-1, 0, 1]) {
              const values = {
                ...pose,
                ParamEyeLOpen: eye,
                ParamMouthForm: mouth,
                ParamEyeLSmile: smile,
                ParamEyeBallX: gx,
                ParamEyeBallY: gy,
              };
              const a = project(original, values),
                b = project(reload, values),
                warm = withEvaluationCache(cache, () => project(reload, values));
              for (let j = 0; j < b.length; j++) {
                const expected = j < a.length ? a[j] : a[j - 8] * 0.75 + a[j - 2] * 0.25;
                maxError = Math.max(maxError, Math.abs(expected - b[j]));
                maxCacheError = Math.max(maxCacheError, Math.abs(warm[j] - b[j]));
              }
              count++;
            }
    const u = await render(original, pose),
      v = await render(reload, pose);
    cpuPoses++;
    for (let i = 0; i < u.length; i += 4)
      if (u[i] !== v[i] || u[i + 1] !== v[i + 1] || u[i + 2] !== v[i + 2] || u[i + 3] !== v[i + 3]) {
        pixelChanges++;
        const col = (i / 4) % 128,
          row = Math.floor(i / 512);
        if (col < 7 || row < 7 || col > 121 || row > 121) outsideChanges++;
      }
  }
console.log(
  JSON.stringify({
    count,
    cpuPoses,
    maxError,
    maxCacheError,
    pixelChanges,
    outsideChanges,
    operationError: trial.details.maxError,
  }),
);
assert.equal(count, 13122);
assert.equal(cpuPoses, 81);
assert.ok(maxError <= 0.001);
assert.ok(maxCacheError <= 0.001);
assert.equal(outsideChanges, 0);
assert.equal(pixelChanges, 0);
