import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visualAudit } from '@standrig/core/visualAudit';
import { qaSchema } from '@standrig/contracts';
import { runQaCheck } from '@standrig/core/qaCheck';
import { runServiceQa } from '../apps/service/dist/qaRunner.js';
import { fixture } from './modeling-fixture.mjs';

function frame() {
  const data = new Uint8ClampedArray(4 * 32 * 32);
  for (let y = 4; y < 26; y++) for (let x = 4; x < 20; x++) data.set([25, 50, 150, 255], 4 * (32 * y + x));
  return { width: 32, height: 32, data };
}
const limits = { minHolePixels: 6, minIslandPixels: 6 };
const samples = ['neutral', 'half', 'right'].map((poseId, i) => ({
  poseId,
  values: { ParamAngleX: i * 15 },
}));
const rule = {
  before: 'neutral',
  mid: 'half',
  after: 'right',
  maxCentroidErrorPx: 1,
  maxExcursionRatio: 0.01,
};
const check = (a, b, c, options = { ...limits, transitions: [rule] }) => {
  const audit = visualAudit(options, samples, a),
    entries = samples.map(({ poseId }) => ({ poseId, issues: [], pass: true }));
  [a, b, c].forEach((im, i) => audit.observe(entries[i], im));
  audit.finish(entries);
  return entries[1];
};
test('visual QA distinguishes new holes and islands from stable cutouts and canvas background', () => {
  const a = frame(),
    b = frame();
  for (let y = 10; y < 14; y++)
    for (let x = 10; x < 14; x++) {
      b.data[(32 * y + x) * 4 + 3] = 0;
      b.data[(32 * y + x + 15) * 4 + 3] = 255;
    }
  const report = check(a, b, a);
  assert.equal(report.visual.newHole.pixels, 16);
  assert.equal(report.visual.newIsland.pixels, 16);
  assert.ok(report.issues.includes('visual-hole') && report.issues.includes('visual-detachment'));
  assert.equal(check(b, b, b).pass, true);
  const edge = frame();
  for (let y = 0; y < 9; y++) for (let x = 10; x < 14; x++) edge.data[(32 * y + x) * 4 + 3] = 0;
  assert.equal(check(a, edge, a, limits).visual.holes, 0);
});
test('visual QA locates colour pops without centroid drift and ignores RGB under transparent pixels', () => {
  const a = frame(),
    b = frame();
  b.data[0] = 255;
  assert.equal(check(a, b, a).pass, true);
  for (let i = 0; i < b.data.length; i += 4) b.data[i] = 200;
  const report = check(a, b, a);
  assert.deepEqual(report.issues, ['visual-midpoint-change']);
  assert.equal(report.visual.transitions[0].centroidErrorPx, 0);
  assert.throws(
    () => visualAudit({ ...limits, transitions: [{ ...rule, mid: 'missing' }] }, samples, a),
    /transition/,
  );
  assert.throws(
    () =>
      visualAudit(
        { ...limits, transitions: [rule] },
        [samples[0], { poseId: 'half', values: { ParamAngleX: 10 } }, samples[2]],
        a,
      ),
    /midpoint/,
  );
  assert.throws(() => visualAudit({ ...limits, minHolePixels: 0 }, samples, a), /limits/);
});
test('rendered motion with clean triangle metrics fails only at the intermediate pose on both execution paths', async () => {
  const r = fixture(),
    p = r.parts[0];
  p.artMesh.bindings = [];
  p.bindings = [
    {
      parameter: 'ParamAngleX',
      property: 'x',
      additive: true,
      keys: [
        { input: 0, value: 0 },
        { input: 15, value: 12 },
        { input: 30, value: 0 },
      ],
    },
  ];
  const request = { poseSamples: samples, regions: ['full'], physics: false, width: 120, height: 120 };
  const ordinary = await runQaCheck(r, '.', request);
  assert.equal(ordinary.ok, true);
  assert.equal(ordinary.entries[0].visual, undefined);
  const checked = qaSchema.parse({ ...request, visual: { ...limits, transitions: [rule] } });
  const serial = await runQaCheck(r, '.', checked);
  assert.equal(serial.ok, false);
  assert.deepEqual(
    serial.failed.map((x) => x.poseId),
    ['half'],
  );
  assert.ok(serial.failed[0].issues.includes('visual-centroid-jump'));
  assert.ok(serial.failed[0].artMeshDistortion.pass);
  assert.equal(serial.failureRegions[0].imageRequest.values.ParamAngleX, 15);
  const parallel = await runServiceQa(r, '.', checked, { workers: 2 });
  assert.deepEqual(parallel.entries, serial.entries);
  assert.equal(parallel.ok, false);
  const cached = await runQaCheck(r, '.', checked);
  assert.equal(cached.cache, 'hit');
  assert.deepEqual(cached.failed, serial.failed);
});

test('visual QA reports only pixels of the same hole still uncovered by the composite and retains the finding', () => {
  const a = frame(),
    b = frame(),
    c = frame();
  for (let y = 10; y < 14; y++)
    for (let x = 10; x < 14; x++) {
      b.data[(32 * y + x) * 4 + 3] = 0;
      if (x === 11) c.data[(32 * y + x) * 4 + 3] = 0;
    }
  const audit = visualAudit(limits, samples, a);
  const entry = { poseId: 'half', issues: [], pass: true };
  audit.observe(entry, b);
  audit.verifyComposite(entry, b, c);
  assert.equal(entry.visual.newHole.pixels, 16);
  assert.equal(entry.visual.compositeUncoveredPixels, 4);
  assert.equal(entry.pass, false);
  audit.verifyComposite(entry, b, a);
  assert.equal(entry.visual.compositeUncoveredPixels, 0);
  assert.equal(entry.pass, false);
});
test('visual QA reports a constant-speed roll arc alongside the original straight midpoint error', () => {
  const frames = [
    [26, 16],
    [23, 23],
    [16, 26],
  ].map(([x, y]) => {
    const data = new Uint8ClampedArray(32 * 32 * 4);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) data[4 * ((y + j) * 32 + x + i) + 3] = 255;
    return { width: 32, height: 32, data };
  });
  const poses = samples.map((s, i) => ({ ...s, values: { ParamAngleZ: i * 45 } }));
  const audit = visualAudit({ ...limits, transitions: [rule] }, poses, frames[0]);
  const entries = poses.map((s) => ({ ...s, issues: [], pass: true }));
  frames.forEach((f, i) => audit.observe(entries[i], f));
  audit.finish(entries);
  const q = entries[1].visual.transitions[0];
  assert.ok(q.centroidErrorPx > 2 && q.rollArcErrorPx < 0.11);
  assert.equal(entries[1].pass, false);
});

test('visual QA adjudicates all covered holes only with complete opacity, without clearing other issues', () => {
  const a = frame(),
    b = frame();
  for (let y = 6; y < 10; y++) for (let x = 6; x < 10; x++) b.data[(32 * y + x) * 4 + 3] = 0;
  for (let y = 18; y < 21; y++) for (let x = 12; x < 15; x++) b.data[(32 * y + x) * 4 + 3] = 0;
  const run = (alpha, rawFindings = false, issues = []) => {
    const audit = visualAudit({ ...limits, rawFindings }, samples, a),
      e = { poseId: 'half', issues, pass: true },
      c = frame();
    c.data[(32 * 19 + 13) * 4 + 3] = alpha;
    audit.observe(e, b);
    audit.verifyComposite(e, b, c);
    audit.finish([e]);
    return e;
  };
  const ok = run(255);
  assert.equal(ok.visual.checkedHoles, 2);
  assert.equal(ok.visual.newHole.pixels, 16);
  assert.ok(ok.pass);
  assert.deepEqual(run(255, false, ['triangle-inverted']).issues, ['triangle-inverted']);
  assert.deepEqual(run(254).issues, ['visual-hole']);
  assert.equal(run(0).visual.compositeUncoveredPixels, 1);
  assert.deepEqual(run(255, true).issues, ['visual-hole']);
  const audit = visualAudit(limits, samples, a),
    e = { poseId: 'half', issues: [], pass: true };
  audit.observe(e, b);
  audit.finish([e]);
  assert.equal(e.pass, false);
});
test('visual QA verifies observed rigid roll and rejects a shifted midpoint or a non-rotating silhouette', () => {
  const angles = [0, 30, 60],
    poses = angles.map((v, i) => ({ poseId: samples[i].poseId, values: { ParamAngleZ: v } }));
  function oval(deg, dx, rigid) {
    const a = (deg * Math.PI) / 180,
      x0 = 80 + 47 * Math.cos(a) + dx,
      y0 = 80 + 47 * Math.sin(a);
    const data = new Uint8ClampedArray(160 * 160 * 4),
      cs = Math.cos(rigid ? a : 0),
      sn = Math.sin(rigid ? a : 0);
    for (let y = 0; y < 160; y++)
      for (let x = 0; x < 160; x++) {
        const u = cs * (x - x0) + sn * (y - y0),
          v = cs * (y - y0) - sn * (x - x0);
        if ((u / 19) ** 2 + (v / 8) ** 2 < 1) data[(y * 160 + x) * 4 + 3] = 255;
      }
    return { width: 160, height: 160, data };
  }
  const run = (dx, rigid, rawFindings = false) => {
    const frames = angles.map((a, i) => oval(a, i === 1 ? dx : 0, rigid)),
      entries = poses.map((s) => ({ ...s, issues: [], pass: true }));
    const audit = visualAudit(
      { ...limits, rawFindings, transitions: [{ ...rule, maxCentroidErrorPx: 2, maxExcursionRatio: 1 }] },
      poses,
      frames[0],
    );
    frames.forEach((a, i) => audit.observe(entries[i], a));
    audit.finish(entries);
    return entries[1];
  };
  const ok = run(0, true);
  assert.ok(ok.visual.transitions[0].verifiedRoll);
  assert.ok(ok.pass);
  for (const e of [run(3, true), run(0, false), run(0, true, true)])
    assert.ok(e.issues.includes('visual-centroid-jump'));
});

test('visual QA checks actual composite contribution and preserves unrelated issues on workers', async () => {
  const r = fixture(),
    p = r.parts[0];
  p.artMesh.bindings = [];
  r.parts.push({ ...structuredClone(p), id: 'cover', drawOrder: 1 });
  const check = qaSchema.parse({
    poses: ['neutral'],
    regions: ['full'],
    width: 128,
    height: 128,
    physics: false,
    visual: { ...limits, requiredPartIds: ['eye'] },
  });
  const blocked = await runQaCheck(r, '.', check);
  assert(!blocked.ok);
  assert.deepEqual(blocked.failed[0].visual.contributions, [{ partId: 'eye', pixels: 0 }]);
  assert(blocked.failed[0].issues.includes('visual-no-contribution'));
  const worker = await runServiceQa(r, '.', check, { workers: 2 });
  assert.deepEqual(worker.entries, blocked.entries);
  const explicit = {
    ...check,
    poses: undefined,
    poseSamples: [{ poseId: 'sample', values: { ParamAngleX: 5 } }],
  };
  const local = await runQaCheck(r, '.', explicit);
  const service = await runServiceQa(r, '.', explicit, { workers: 2 });
  assert.deepEqual(service.entries, local.entries);
  assert.equal(service.renderedCount, local.renderedCount);
  assert.equal(worker.renderedCount, blocked.renderedCount);
  r.parts[1].visible = false;
  const live = await runQaCheck(r, '.', check);
  assert(live.ok);
  assert(live.entries[0].visual.contributions[0].pixels > 0);
  for (const requiredPartIds of [[], ['absent'], ['eye', 'eye']])
    await assert.rejects(
      runQaCheck(r, '.', { ...check, visual: { ...limits, requiredPartIds } }),
      /required parts/,
    );
  await assert.rejects(runQaCheck(r, '.', { ...check, regions: ['full', 'face'] }), /required parts/);
});

test('Japanese ankle knots, seams and cuffs do not frame the face, eyes, hair or neck', async () => {
  const { detailRegionDefinitionsForRig } = await import('@standrig/core/detailRegions');
  const r = fixture();
  r.stage = { width: 3600, height: 6200 };
  const p = r.parts[0];
  p.name = '左目と首の輪郭';
  p.transform.x = 1650;
  p.transform.y = 800;
  const regions = (d) =>
    detailRegionDefinitionsForRig(d).filter((x) => ['face', 'eyes', 'hair-roots', 'neck'].includes(x.id));
  const original = regions(r);
  for (const [i, name] of [
    '画面右足首・結び目',
    '袖口',
    '服の継ぎ目',
    '手首',
    '腕の縫い目',
    '裾の折り目',
  ].entries())
    r.parts.push({ ...structuredClone(p), id: 'other' + i, name, transform: { ...p.transform, y: 5400 } });
  assert.deepEqual(regions(r), original);
  r.parts[1].name = '結び目・右目の光';
  assert(
    regions(r)
      .find((d) => d.id === 'eyes')
      .partIds.includes('other0'),
  );
});
