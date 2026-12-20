// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { parseMotion, validateMotionParameters } from '@standrig/core/motion';
import { BODY_X_PARAMETER } from '@standrig/core/bodyProjection';
import { loadBodyPlan, readLayers, hash } from './body-x/input.mjs';
import { buildGLB } from './body-x/geometry.mjs';
import { runTransaction } from './body-x/service.mjs';

const string = { type: 'string' };
const help = `npm run body:x -- --inspect source.psd
npm run body:x -- --plan body.json --out NEW_DIRECTORY [--psd source.psd] [--phase fit|geometry|dry|import]
Default: dry. Import writes a separate workspace under NEW_DIRECTORY. See docs/BODY-X.md.`;

async function viewer(payload) {
  const { build } = await import('vite');
  const dir = new URL('./body-x/', import.meta.url);
  const template = await readFile(new URL('preview.html', dir), 'utf8');
  const result = await build({
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: 'error',
    root: fileURLToPath(dir),
    build: {
      write: false,
      target: 'es2022',
      lib: { entry: fileURLToPath(new URL('viewer.mjs', dir)), formats: ['iife'], name: 'BodyX' },
      minify: true
    }
  });
  const chunks = [result].flat().flatMap((b) => b.output);
  if (chunks.length !== 1 || chunks[0].type !== 'chunk' || chunks[0].imports.length)
    throw Error('Could not build standalone body preview');
  const data = gzipSync(JSON.stringify(payload), { level: 4 }).toString('base64');
  const code = chunks[0].code.replace(/<\/script/gi, '<\\/script');
  return template.replace(/\b(PAYLOAD|VIEWER)\b/g, (slot) => (slot === 'PAYLOAD' ? data : code));
}
function motion(rig) {
  const keys = Array.from({ length: 201 }, (_, i) => ({
    time: i / 20,
    value: +(40 * Math.sin((i * Math.PI) / 100)).toFixed(4)
  }));
  const clip = parseMotion({
    format: 'standrig-motion',
    version: 1,
    name: 'Body X ±40°',
    duration: 10,
    tracks: [{ parameter: BODY_X_PARAMETER, keys }]
  });
  validateMotionParameters(clip, rig.parameters);
  return clip;
}
async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean' },
      inspect: string,
      plan: string,
      out: string,
      psd: string,
      phase: { type: 'string', default: 'dry' }
    }
  });
  if (values.help) {
    console.log(help);
    return;
  }
  if (values.inspect) {
    console.log(JSON.stringify((await readLayers(values.inspect, true)).inventory, null, 2));
    return;
  }
  const { phase } = values;
  if (!values.plan || !values.out || !['fit', 'geometry', 'dry', 'import'].includes(phase)) throw Error(help);
  const out = resolve(values.out);
  const input = await loadBodyPlan(values.plan, values.psd);
  const { plan, fit, measurement, inventory, scale } = input;
  // Exclusive creation prevents accidental writes to an existing StandRig workspace.
  await mkdir(out);
  const write = (file, data) => writeFile(join(out, file), data, { flag: 'wx' });
  const json = (file, value) => write(file, JSON.stringify(value) + '\n');
  await json('Body.json', fit);
  await write('Body.glb', buildGLB(fit.sections));
  await json('measure.json', measurement);
  if (inventory) await json('inventory.json', inventory);
  const report = { phase, out, sections: fit.sections.length };
  if (phase !== 'fit') {
    const { buildBodyRig } = await import('./body-x/rig.mjs');
    const { rig, geometry, depth } = buildBodyRig(input);
    await json('geometry.json', geometry);
    await json('depth.json', depth);
    report.parts = rig.assets.length;
    report.vertices = Object.values(geometry).reduce((a, t) => a + t.vertices, 0);
    if (phase === 'dry' || phase === 'import') {
      const { packed, ...checked } = await runTransaction(rig, out, phase === 'import');
      Object.assign(report, checked);
      if (packed) {
        const model = JSON.stringify(packed);
        await write('Body-X.srig', model);
        report.modelSha256 = hash(model);
        await json('Body-X.standrig-motion.json', motion(rig));
        await write('Body-X.html', await viewer({ body: fit, bundle: packed, neck: plan.neck, scale }));
      }
    }
  }
  console.log(JSON.stringify(report, null, 2));
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
