// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { writePsdUint8Array } from 'ag-psd';
import { fitBody, interpolate } from '@standrig/core/bodySections';
import { BODY_X_ANGLES, BODY_X_PARAMETER, bodySurfaces, projectBodyMesh } from '@standrig/core/bodyProjection';
import { parseModelBundle } from '@standrig/core/bundle';
import { parseMotion, sampleMotion } from '@standrig/core/motion';
import { bodyXPlan } from '@standrig/contracts/body-x';
import { qaAngles } from '../scripts/body-x/service.mjs';
import { loadBodyPlan } from '../scripts/body-x/input.mjs';
import { buildBodyRig } from '../scripts/body-x/rig.mjs';

const json = async (path) => JSON.parse(await readFile(path, 'utf8'));
const example = fileURLToPath(new URL('../templates/body-x.json', import.meta.url));
const cli = fileURLToPath(new URL('../scripts/body-x.mjs', import.meta.url));
const run = async (...args) => JSON.parse((await promisify(execFile)(process.execPath, [cli, ...args])).stdout);
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'standrig body '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const layer = (name, left, top, width, height, r) => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) data.set([r, 130, 178, 255], i);
    return { name, left, top, imageData: { width, height, data } };
  };
  const children = [
    layer('Left', 152, 245, 25, 358, 50),
    layer('Right', 183, 245, 25, 358, 100),
    { name: 'Jacket', children: [layer('Upper', 140, 133, 80, 98, 150), layer('Lower', 128, 211, 104, 87, 200)] }
  ];
  const file = join(dir, '衣装.psd');
  await writeFile(file, writePsdUint8Array({ width: 360, height: 640, children }, { generateThumbnail: false }));
  return { dir, file };
}

test('fitted surfaces share a shoulder, mirror the arms and let garments depart from the body', () => {
  const fit = fitBody({ armZ: 25 });
  assert.equal(fit.sections.length, 11);
  const surfaces = bodySurfaces(fit, {
    profiles: {
      panel: { type: 'plate', depth: 200 },
      sleeve: { type: 'join', start: 'armR', end: 'panel', blend: [650, 900] }
    }
  });
  const get = (id, x, y) => surfaces.get(id)(x, y);
  assert.deepEqual(get('torso', 160, 455), get('armR', 160, 455));
  assert.deepEqual(get('sleeve', 200, 650), get('armR', 200, 650));
  assert.equal(get('sleeve', 300, 900)[0], 200);
  const [z, c] = get('armL', -296, 728);
  assert.deepEqual([z, -c], get('armR', 296, 728).slice(0, 2));
  assert.throws(() => fitBody({ wrist: 0 }), /wrist/);
  assert.throws(() => fitBody({ invented: 1 }), /Unknown/);
  assert.throws(
    () =>
      interpolate([
        [1, 2],
        [1, 3]
      ]),
    /increasing/
  );
  assert.throws(() => bodySurfaces(fit, { profiles: { torso: { type: 'plate', depth: 1 } } }), /shadows/);
  assert.throws(
    () =>
      bodySurfaces(fit, {
        profiles: { a: { type: 'offset', base: 'b' }, b: { type: 'level', base: 'a', y: 10, spread: 1 } }
      }),
    /Cyclic/
  );
});

test('projection has stable topology, depth-dependent parallax and an interval foldover guard', () => {
  const mesh = {
    vertices: [
      [0, 0],
      [10, 0],
      [10, 10]
    ].map(([x, y], i) => ({ id: 'p' + i, x, y })),
    triangles: [0, 1, 2]
  };
  const project = (fn) => projectBodyMesh(mesh, [60, 10], [60, 10], 2, fn);
  const { binding, minimum } = project(() => [80, 0, 0, 0]);
  assert.deepEqual(
    binding.keys.map((k) => k.input),
    BODY_X_ANGLES
  );
  assert.ok(Math.abs(minimum - 1) < 1e-12);
  for (const key of binding.keys)
    for (const [i, v] of key.offsets.entries()) {
      assert.equal(v.vertexId, mesh.vertices[i].id);
      assert.ok(Math.abs(v.x - 40 * Math.sin((key.input * Math.PI) / 180)) <= 0.000051);
      assert.equal(v.y, 0);
    }
  assert.throws(() => project((x) => [3 * x, 0, 0, 0]), /certify triangle/);
  // Both axes reverse together between 0° and 11°. The area at each key
  // stays positive, yet it reaches zero during interpolation.
  assert.throws(() => project((x, y) => [-10 * x, 0, -10 * (y - 318), 0]), /certify triangle/);
  assert.throws(() => project(() => [NaN, 0, 0, 0]), /Non-finite/);
});

test('QA samples the actual draw-order crossing and either side of it', () => {
  const moving = {
    assetId: 'moving',
    drawOrder: 1,
    drawOrderBinding: {
      parameters: [BODY_X_PARAMETER],
      keyforms: [
        { inputs: { [BODY_X_PARAMETER]: 0 }, value: 1 },
        { inputs: { [BODY_X_PARAMETER]: 9 }, value: 5 }
      ]
    }
  };
  const angles = qaAngles({ parts: [moving, { assetId: 'fixed', drawOrder: 2 }] });
  assert.deepEqual(
    angles.filter((a) => a > 2 && a < 3),
    [2.24, 2.25, 2.26]
  );
  assert.equal(angles[0], -40);
  assert.equal(angles.at(-1), 40);
});

test('plan validates artwork identity, layer references, units and draw order before import', async (t) => {
  const { dir, file } = await fixture(t);
  const plan = await json(example);
  const temp = join(dir, 'plan.json');
  assert.equal(bodyXPlan.safeParse({ ...plan, sole: plan.neck }).success, false);
  const invalid = structuredClone(plan);
  invalid.layers.lower.order = [
    [1, 1],
    [0, 2]
  ];
  assert.equal(bodyXPlan.safeParse(invalid).success, false);
  await writeFile(temp, JSON.stringify({ ...plan, sourceSha256: '0'.repeat(64) }));
  await assert.rejects(loadBodyPlan(temp, file), /Different PSD revision/);
  plan.layers.lower.psdId = 9;
  await writeFile(temp, JSON.stringify(plan));
  await assert.rejects(loadBodyPlan(temp, file), /PSD index 9/);
  const input = await loadBodyPlan(example, file);
  // Prepared PNGs retain their original stage offsets and can use a
  // separate PSD layer for the opaque-width measurement.
  const prepared = await json(example);
  const source = buildBodyRig(input).rig.assets.find((a) => a.id === 'front-bodice');
  await writeFile(join(dir, 'prepared.png'), Buffer.from(source.src.split(',')[1], 'base64'));
  delete prepared.layers.bodice.psdId;
  Object.assign(prepared.layers.bodice, { file: 'prepared.png', at: [140, 133], sourceIds: [2] });
  prepared.measurePsd = { bodice: 2 };
  await writeFile(temp, JSON.stringify(prepared));
  const alternate = await loadBodyPlan(temp, file);
  assert.deepEqual(buildBodyRig(alternate).depth.bodice, buildBodyRig(input).depth.bodice);
  assert.equal(alternate.fit.body.chest, 133);
  input.plan.layers.lower.bind = 'missing';
  assert.throws(() => buildBodyRig(input), /unknown body surface/);
});

test('CLI imports the example from a layered PSD and reopens an editable, self-contained model', async (t) => {
  const { dir, file } = await fixture(t);
  const out = join(dir, 'output');
  const inventory = await run('--inspect', file);
  assert.deepEqual(
    inventory.layers.map((q) => q.name),
    ['Left', 'Right', 'Upper', 'Lower']
  );
  assert.equal(inventory.layers[2].group, 'Jacket/');
  const args = ['--plan', example, '--psd', file, '--out', out];
  const report = await run(...args, '--phase', 'import');
  assert.equal(report.committed, true);
  assert.equal(report.parts, 4);
  assert.ok(report.samples >= 81);
  const read = (name) => json(join(out, name));
  assert.equal((await read('measure.json')).values.chest, 133);
  assert.equal((await read('dry.json')).committed, false);
  assert.equal((await read('golden.json')).ok, true);
  const glb = await readFile(join(out, 'Body.glb'));
  assert.equal(glb.toString('ascii', 0, 4), 'glTF');
  assert.equal(glb.readUInt32LE(8), glb.length);
  const { rig } = parseModelBundle(await read('Body-X.srig'));
  assert.equal(rig.assets.length, 4);
  assert.ok(rig.assets.every((a) => a.src.startsWith('data:image/png;base64,')));
  const upper = rig.parts.find((p) => p.id === 'bodice');
  assert.equal(upper.transform.x, 140);
  assert.equal(upper.transform.y, 133);
  assert.equal(upper.name, 'Upper');
  const binding = upper.artMesh.bindings[0];
  assert.equal(binding.parameter, BODY_X_PARAMETER);
  assert.equal(binding.keys.length, 9);
  assert.ok(binding.keys[4].offsets.every((v) => !v.x && !v.y));
  assert.ok(binding.keys.at(-1).offsets.some((v) => v.x > 10));
  assert.equal(rig.parts.find((p) => p.id === 'leftLeg').drawOrderBinding.keyforms.length, 3);
  const clip = parseMotion(await read('Body-X.standrig-motion.json'));
  assert.equal(sampleMotion(clip, 2.5)[BODY_X_PARAMETER], 40);
  assert.equal(sampleMotion(clip, 7.5)[BODY_X_PARAMETER], -40);
  const html = await readFile(join(out, 'Body-X.html'), 'utf8');
  assert.doesNotMatch(html, /<script[^>]*\bsrc=|<link[^>]*\bhref=|>PAYLOAD<|>VIEWER</i);
  assert.match(html, /height:\s*var\(--stage-height\)/);
  await assert.rejects(run(...args), /EEXIST/);
  const dry = join(dir, 'dry');
  assert.equal((await run('--plan', example, '--psd', file, '--out', dry)).committed, false);
  assert.ok(!(await readdir(dry)).includes('Body-X.srig'));
});
