import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, op } from './modeling-fixture.mjs';
import { prepareArtwork } from '../apps/service/dist/application/prepareArtwork.js';
import { executeModelingOperation as execute } from '@standrig/core/modelingOps';
import { artworkPlan } from '@standrig/core/artworkRemap';
import { encodePng } from '@standrig/core/png';
import { writePsdUint8Array } from 'ag-psd';
test('P6 pixels, padding and stale source protection', async () => {
  for (const pad of [0, 5]) {
    const r = fixture(),
      w = 100 + pad,
      data = new Uint8ClampedArray(w * 100 * 4);
    for (let y = 0; y < 100; y++) for (let x = pad; x < w; x++) data.set([50, 60, 80, 255], 4 * (y * w + x));
    const source = {
      format: 'png',
      partId: 'eye',
      left: 14 - pad,
      base64: Buffer.from(encodePng({ width: w, height: 100, data })).toString('base64'),
    };
    const images = await prepareArtwork(r, source, '.', 'rev');
    assert.equal(
      execute(r, op({ type: 'artwork-diff', source }), { images }).details.rows[0].kind,
      pad ? 'padding-or-move' : 'pixels',
    );
    const action = { type: 'artwork-remap', source, assignments: [{ incomingId: 'eye', partId: 'eye' }] };
    assert.throws(() => execute(r, op(action), { images }), /STALE/);
    execute(r, op({ ...action, diffHash: images.diffHash }), { images });
    assert.equal(r.parts[0].artMesh.vertices[0].u, pad / w);
    assert.deepEqual(r.parts[0].artMesh.bindings, fixture().parts[0].artMesh.bindings);
  }
});
test('P6 PSD duplicate names, additions, missing mask retained, explicit choices required', async () => {
  const r = fixture();
  r.parts.push({ ...structuredClone(r.parts[0]), id: 'mask', name: 'Mask' });
  r.parts[0].rasterMaskPartId = 'mask';
  const children = ['Eye', 'Eye', 'Ribbon'].map((name) => ({
    name,
    left: 0,
    top: 0,
    imageData: { width: 8, height: 8, data: new Uint8ClampedArray(256).fill(255) },
  }));
  const source = {
    format: 'psd',
    base64: Buffer.from(
      writePsdUint8Array({ width: 128, height: 128, children }, { generateThumbnail: false }),
    ).toString('base64'),
  };
  const images = await prepareArtwork(r, source, '.', 'rev'),
    plan = artworkPlan(r, images.old, images.incoming);
  assert.ok(plan.rows.filter((x) => x.name === 'Eye').every((x) => x.ambiguous));
  assert.equal(plan.rows.length, 3);
  assert.ok(plan.missing.find((x) => x.partId === 'mask').references.maskedByThis.includes('eye'));
  const cmd = op({ type: 'artwork-remap', source, diffHash: images.diffHash, assignments: [] });
  assert.throws(() => execute(r, cmd, { images }), /AMBIGUOUS/);
  cmd.action.assignments = plan.rows.map((x) =>
    x.name === 'Ribbon'
      ? { incomingId: x.incomingId, newPartId: 'ribbon' }
      : { incomingId: x.incomingId, skip: true },
  );
  cmd.target.partIds.push('ribbon');
  execute(r, cmd, { images });
  assert.equal(r.parts[2].id, 'ribbon');
  assert.equal(r.parts[1].id, 'mask');
});

test('P6 explicit alpha fit remaps sparse keys and part placement across resized art', async () => {
  const r = fixture(),
    data = new Uint8ClampedArray(120 * 80 * 4).fill(255);
  const source = {
    format: 'png',
    partId: 'eye',
    left: 2,
    top: 3,
    base64: Buffer.from(encodePng({ width: 120, height: 80, data })).toString('base64'),
  };
  const images = await prepareArtwork(r, source, '.', 'rev');
  const action = {
    type: 'artwork-remap',
    source,
    diffHash: images.diffHash,
    assignments: [{ incomingId: 'eye', partId: 'eye' }],
  };
  assert.throws(() => execute(r, op(action), { images }), /contour/);
  action.assignments[0].fitAlpha = true;
  execute(r, op(action), { images });
  assert.equal(r.parts[0].artMesh.vertices[3].x, 120);
  assert.equal(r.parts[0].artMesh.bindings[0].keys[0].offsets[0].y, -88);
  assert.equal(r.parts[0].transform.x, 2);
});

test('P6.4 failed rig switch restores manifest bytes and removes only newly published PNGs', async () => {
  const { mkdtemp, rm, writeFile, readFile, readdir, mkdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { publishArtwork } = await import('../apps/service/dist/application/artworkPublication.js');
  const { externalizeRigAssets } = await import('@standrig/core/assetManifest');
  const root = await mkdtemp(join(tmpdir(), 'art-transaction-'));
  try {
    const ctx = { assetsDir: join(root, 'assets'), assetManifestPath: join(root, 'manifest.json') };
    await mkdir(ctx.assetsDir);
    const r = fixture();
    r.assets.push({
      ...r.assets[0],
      id: 'b',
      src:
        'data:image/png;base64,' +
        Buffer.from(encodePng({ width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) })).toString(
          'base64',
        ),
    });
    const prepared = await externalizeRigAssets(r),
      [first] = prepared.files;
    const keep = first[0].split('/').pop();
    await writeFile(join(ctx.assetsDir, keep), first[1]);
    const original = JSON.stringify({ format: 'standrig-assets', version: 1, entries: [] }, null, 4);
    await writeFile(ctx.assetManifestPath, original);
    await assert.rejects(
      publishArtwork(ctx, prepared, async () => {
        assert.equal((await readdir(ctx.assetsDir)).length, 2);
        throw Error('simulated rig rename failure');
      }),
      /simulated/,
    );
    assert.equal(await readFile(ctx.assetManifestPath, 'utf8'), original);
    assert.deepEqual(await readdir(ctx.assetsDir), [keep]);
    assert.deepEqual(await readFile(join(ctx.assetsDir, keep)), Buffer.from(first[1]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('P6.3 nonuniform fringe contour registration remaps keys while preserving unrelated eyes', async () => {
  const r = fixture(),
    p = r.parts[0];
  r.parts.push({ ...structuredClone(p), id: 'untouched' });
  const other = structuredClone(r.parts[1]);
  const { createRectArtMesh } = await import('@standrig/core/artMesh');
  p.artMesh = createRectArtMesh(100, 100, { preset: 'hair-root', columns: 2, rows: 1 });
  p.artMesh.bindings = [
    {
      parameter: 'ParamAngleX',
      keys: [
        { input: 0, offsets: [] },
        {
          input: 30,
          offsets: [
            { vertexId: p.artMesh.vertices[0].id, x: 4, y: 2 },
            { vertexId: p.artMesh.vertices[5].id, x: 4, y: 2 },
          ],
        },
      ],
    },
  ];
  const pixels = new Uint8ClampedArray(40000).fill(255);
  pixels[3] = 0;
  const source = {
    format: 'png',
    partId: 'eye',
    base64: Buffer.from(encodePng({ width: 100, height: 100, data: pixels })).toString('base64'),
  };
  const images = await prepareArtwork(r, source, '.', 'rev');
  const from = p.artMesh.vertices.map((v) => [v.u, v.v]),
    to = from.map(([u, v]) => [u === 0.5 ? 0.6 : u, v]);
  const assignment = {
    partId: 'eye',
    incomingId: 'eye',
    surface: { from, to, triangles: p.artMesh.triangles },
  };
  const action = { type: 'artwork-remap', source, diffHash: images.diffHash, assignments: [assignment] };
  const invalid = structuredClone(action);
  invalid.assignments[0].surface.to[1] = [0, 0];
  assert.throws(() => execute(r, op(invalid), { images }), /INVALID_TOPOLOGY/);
  execute(r, op(action), { images });
  assert.deepEqual(r.parts[1], other);
  assert.equal(r.parts[0].artMesh.vertices[1].x, 60);
  const [l, h] = r.parts[0].artMesh.bindings[0].keys[1].offsets;
  assert.ok(Math.abs(l.x - 4.8) < 1e-8 && Math.abs(h.x - 3.2) < 1e-8);
});

test('P6 PSD redraw, rename and regroup with layer IDs, scale, explicit remap and no ID-only match', async () => {
  const r = fixture(),
    p = r.parts[0];
  p.psdLayerId = 37;
  p.name = 'Original';
  p.artMesh.bindings = [];
  const layer = (name, id, left, dim) => {
    const data = new Uint8ClampedArray(4 * dim * dim).fill(255);
    for (let i = 0; i < dim; i++) {
      data[i * 4] = 70;
      data[i * 4 + 3] = i > dim / 2 ? 128 : 255;
    }
    return { id, name, left, top: left, imageData: { width: dim, height: dim, data } };
  };
  const bytes = writePsdUint8Array(
    {
      width: 256,
      height: 256,
      children: [
        layer('Ribbon', 22, 0, 10),
        { name: 'New group', children: [layer('Redrawn', 37, 28, 200)] },
      ],
    },
    { generateThumbnail: false },
  );
  const source = { format: 'psd', fitStage: true, base64: Buffer.from(bytes).toString('base64') };
  const images = await prepareArtwork(r, source, '.', 'rev');
  const plan = artworkPlan(r, images.old, images.incoming);
  const row = plan.rows.find((x) => x.name === 'Redrawn');
  assert.equal(row.psdLayerId, 37);
  assert.equal(row.stageScale, 0.5);
  assert.equal(row.candidates[0].partId, p.id);
  assert.ok(row.candidates[0].renamed && row.candidates[0].reparented);
  assert.ok(row.candidates[0].reasons.includes('registeredContour'));
  const unrelated = { ...images.incoming[0], psdLayerId: 37, id: p.id };
  assert.deepEqual(artworkPlan(r, images.old, [unrelated]).rows[0].candidates, []);
  const raw = await prepareArtwork(r, { ...source, fitStage: false }, '.', 'rev');
  assert.notEqual(raw.diffHash, images.diffHash);
  await assert.rejects(
    () => prepareArtwork({ ...r, stage: { width: 128, height: 100 } }, source, '.', 'rev'),
    /proportional/,
  );
  const assignments = images.incoming.map((x) =>
    x.id === row.incomingId
      ? { incomingId: x.id, partId: p.id, fitAlpha: true, preservePlacement: true }
      : { incomingId: x.id, skip: true },
  );
  const action = { type: 'artwork-remap', source, assignments, diffHash: images.diffHash };
  execute(r, op(action), { images });
  assert.equal(r.parts[0].psdLayerId, 37);
  assert.equal(r.parts[0].name, 'Original');
});
test('P6 parent-local placement and scale survive explicit texture resizing', async () => {
  const r = fixture(),
    p = r.parts[0];
  p.artMesh.bindings = [];
  p.transform.scaleX = 0.5;
  p.transform.scaleY = 0.65;
  p.transform.rotation = 22;
  p.bindings = [
    {
      property: 'scaleX',
      parameter: 'ParamAngleX',
      composition: 'multiply',
      keys: [
        { input: 0, value: 1.1 },
        { input: 30, value: 1.2 },
      ],
    },
  ];
  const { projectHeadXYMeshes } = await import('@standrig/core/headXYQa');
  const before = projectHeadXYMeshes(r, [p], {}).mesh.get('eye');
  const source = {
    format: 'png',
    partId: 'eye',
    left: 50,
    top: 50,
    base64: Buffer.from(
      encodePng({ width: 50, height: 50, data: new Uint8ClampedArray(10000).fill(255) }),
    ).toString('base64'),
  };
  const images = await prepareArtwork(r, source, '.', 'rev');
  const action = {
    type: 'artwork-remap',
    source,
    diffHash: images.diffHash,
    assignments: [{ incomingId: 'eye', partId: 'eye', preservePlacement: true }],
  };
  assert.throws(() => execute(r, op(action), { images }), /requires/);
  action.assignments[0].fitAlpha = true;
  execute(r, op(action), { images });
  assert.deepEqual(projectHeadXYMeshes(r, [r.parts[0]], {}).mesh.get('eye'), before);
});
