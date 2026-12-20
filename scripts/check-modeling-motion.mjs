/** Fixed-step temporal regression, independent of the static head grid and browser clocks. */
import assert from 'node:assert/strict';
import { gridFixture } from '../tests/modeling-grid-fixture.mjs';
import { defaultParameterValues } from '@standrig/core/parameters';
import { resolvePhysicsFrame, applyPhysicsParameterOffsets } from '@standrig/core/evaluator';
import { runPhysicsTemporalQa } from '@standrig/core/physicsQa';
import { projectHeadXYMeshes } from '@standrig/core/headXYQa';
const { original, reload } = gridFixture();
const frames = 420,
  dt = 1 / 60;
function sample(rig) {
  rig.parts[0].role = 'hair-side';
  rig.parts[0].roleStatus = 'confirmed';
  rig.physics = {
    enabled: true,
    chains: [
      {
        id: 'swing',
        name: 'Swing',
        enabled: true,
        targetPartIds: [],
        sourceParameters: [{ parameter: 'ParamAngleX', scale: 1 / 40 }],
        output: { property: 'rotation', scale: 0 },
        gravity: 0,
        wind: 0,
        mass: 1,
        stiffness: 42,
        damping: 12,
        parameterOutput: { parameter: 'ParamEyeBallY', scale: 0.6, min: -1, max: 1 },
      },
    ],
  };
  const audit = runPhysicsTemporalQa(rig, frames, dt);
  assert.ok(audit.finite && audit.changedOutputs && audit.issues.length === 0, JSON.stringify(audit));
  const state = new Map(),
    defaults = defaultParameterValues(rig);
  const result = [];
  let maxStep = 0,
    peak = 0;
  for (let frame = 0; frame < frames; frame++) {
    const t = Math.min(1, frame / 180);
    const values = { ...defaults, ParamAngleX: 40 * Math.sin(2 * Math.PI * t) };
    const output = resolvePhysicsFrame(rig, values, state, dt, frame * dt);
    const amount = output.parameterOffsets.ParamEyeBallY;
    assert.ok(Number.isFinite(amount));
    peak = Math.max(peak, Math.abs(amount));
    const xy = projectHeadXYMeshes(
      rig,
      rig.parts,
      applyPhysicsParameterOffsets(values, output.parameterOffsets),
    ).mesh.get('eye');
    assert.ok(xy?.every(Number.isFinite));
    if (frame)
      for (let i = 0; i < xy.length; i += 2)
        maxStep = Math.max(maxStep, Math.hypot(xy[i] - result.at(-1)[i], xy[i + 1] - result.at(-1)[i + 1]));
    result.push(xy);
  }
  const residual = Math.max(...result.at(-1).map((v, i) => Math.abs(v - result[0][i])));
  assert.ok(peak > 0.1 && residual < 0.001 && maxStep < 1);
  return { result, maxStep, residual, peak };
}
const a = sample(original),
  b = sample(reload);
let maxError = 0;
for (let f = 0; f < frames; f++)
  for (let i = 0; i < b.result[f].length; i++) {
    const v = a.result[f],
      expected = i < v.length ? v[i] : v[i - 8] * 0.75 + v[i - 2] * 0.25;
    maxError = Math.max(maxError, Math.abs(expected - b.result[f][i]));
  }
assert.ok(maxError <= 0.001);
console.log(JSON.stringify({ frames, dt, maxError, residual: b.residual, maxStep: b.maxStep, peak: b.peak }));
