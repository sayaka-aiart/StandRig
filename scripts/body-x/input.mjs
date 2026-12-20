// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { initializeCanvas, readPsd } from 'ag-psd';
import { PNG } from 'pngjs';
import { bodyXPlan } from '@standrig/contracts/body-x';
import { fitBody, neckY, soleY } from '@standrig/core/bodySections';

export const hash = (data) => createHash('sha256').update(data).digest('hex');
const json = async (p) => JSON.parse((await readFile(p, 'utf8')).replace(/^\uFEFF/, ''));
const roundEven = (x) => (Math.abs(x % 1) === 0.5 ? 2 * Math.round(x / 2) : Math.round(x));

export async function readLayers(filename, inventoryOnly = false) {
  const raw = await readFile(filename);
  if (raw.length < 6 || raw.toString('ascii', 0, 4) !== '8BPS' || raw.readUInt16BE(4) !== 1)
    throw Error('Expected a layered PSD (not PSB)');
  initializeCanvas(
    () => {
      throw Error('Only raster layers are supported');
    },
    (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
  );
  const psd = readPsd(raw, {
    useImageData: true,
    skipLayerImageData: inventoryOnly,
    skipCompositeImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true
  });
  const layers = [],
    images = new Map();
  function walk(group, prefix = '', hidden = false, needsComposite = false) {
    for (const item of group.children ?? []) {
      const { name, left, top, right, bottom, opacity = 1, blendMode = 'normal' } = item;
      const complex =
        needsComposite ||
        !!(item.mask || item.realMask || item.clipping || item.vectorMask || item.effects || item.adjustment);
      if (item.children) {
        walk(
          item,
          prefix + name + '/',
          hidden || !!item.hidden,
          complex || opacity !== 1 || !['pass through', 'normal'].includes(blendMode)
        );
        continue;
      }
      const id = layers.length;
      layers.push({
        id,
        name,
        group: prefix,
        left,
        top,
        right,
        bottom,
        hidden: hidden || !!item.hidden,
        opacity,
        blend: blendMode,
        needsComposite: complex
      });
      if (item.imageData) images.set(id, item.imageData);
    }
  }
  walk(psd);
  if (layers.filter((q) => q.right > q.left && q.bottom > q.top).length < 2)
    throw Error('Expected at least two raster layers in the PSD');
  return { inventory: { width: psd.width, height: psd.height, hash: hash(raw), layers }, images };
}

function median(a) {
  a.sort((x, y) => x - y);
  return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2;
}
function measure(images, ids, y, stat, neckX, scale) {
  const left = [],
    right = [];
  for (const id of ids) {
    const entry = images.get(id);
    if (!entry) throw Error('Unknown measurement layer: ' + id);
    const {
      image,
      at: [l, t],
      factor
    } = entry;
    const { width, height, data } = image;
    const row = roundEven(y * factor) - t;
    if (row < 0 || row >= height) continue;
    for (let r = Math.max(0, row - 2); r <= Math.min(row + 2, height - 1); r++) {
      let a = 0,
        b = width;
      while (a < b && data[4 * (r * width + a) + 3] < 128) a++;
      if (a === b) continue;
      while (b > a && data[4 * (r * width + b - 1) + 3] < 128) b--;
      left.push(((l + a) / factor - neckX) * scale);
      right.push(((l + b) / factor - neckX) * scale);
    }
  }
  if (!left.length) return undefined;
  if (stat === 'half') return (Math.max(...right) - Math.min(...left)) / 2;
  return median(left.map((l, i) => (stat === 'width' ? right[i] - l : Math.abs(right[i] + l) / 2)));
}

export async function loadBodyPlan(file, psdFile) {
  const home = path.dirname(path.resolve(file)),
    source = await readFile(file);
  const plan = bodyXPlan.parse(JSON.parse(source.toString('utf8').replace(/^\uFEFF/, '')));
  const [width, height] = plan.canvas,
    [cx, cy] = plan.neck,
    scale = (soleY - neckY) / (plan.sole[1] - cy);
  const resolve = (f) => path.resolve(home, f);
  const psd = psdFile ? await readLayers(psdFile) : undefined;
  if (psd && plan.sourceSha256 && plan.sourceSha256 !== psd.inventory.hash) throw Error('Different PSD revision');
  const factor = psd ? psd.inventory.width / width : 1;
  if (psd && psd.inventory.height / height !== factor) throw Error('PSD and canvas aspect ratios differ');
  if (plan.targetManifest) {
    const manifestPath = resolve(plan.targetManifest),
      m = await json(manifestPath);
    if (!m.sourceSha256 || m.sourceSha256 !== (psd?.inventory.hash ?? plan.sourceSha256))
      throw Error('Reference source mismatch');
    for (const name of ['face.png', 'full.png', 'joins.png']) {
      if (
        hash(await readFile(path.join(path.dirname(manifestPath), name))) !==
        (m.hashes?.[name] ?? m.hashes?.['targets/' + name])
      )
        throw Error('Reference changed: ' + name);
    }
  }
  const layers = new Map(),
    masks = new Map(),
    inputs = { plan: hash(source), psd: psd?.inventory.hash, layers: {} };
  function raster(i) {
    const image = psd?.images.get(i),
      q = psd?.inventory.layers[i];
    if (!image || !(image.data instanceof Uint8ClampedArray || image.data instanceof Uint8Array))
      throw Error('No 8-bit raster at PSD index ' + i + ' (check --psd)');
    return { image, at: [q.left, q.top], factor };
  }
  for (const [id, t] of Object.entries(plan.layers)) {
    let entry;
    if (t.psdId !== undefined) {
      if (factor !== 1) throw Error('For psdId use the original canvas size');
      entry = raster(t.psdId);
      const layer = psd.inventory.layers[t.psdId];
      if (
        layer.needsComposite ||
        !['normal', 'multiply', 'screen', 'overlay', 'soft light', 'color dodge', 'linear dodge'].includes(
          layer.blend
        )
      )
        throw Error(id + ': prepare a composited PNG for masks, effects or unsupported blending');
      t.name ??= layer.name;
      t.opacity ??= layer.opacity;
      t.blend ??= layer.blend === 'linear dodge' ? 'additive' : layer.blend.replaceAll(' ', '-');
    } else {
      const bytes = await readFile(resolve(t.file));
      const image = PNG.sync.read(bytes);
      if (!t.at && (width !== image.width || height !== image.height))
        throw Error(id + ' needs its [left,top] offset');
      entry = { image, at: t.at ?? [0, 0], factor: 1 };
      inputs.layers[id] = hash(bytes);
    }
    layers.set(id, entry);
    masks.set(id, entry);
  }
  for (const [id, i] of Object.entries(plan.measurePsd)) {
    const t = plan.layers[id];
    if (!t || !(t.sourceIds ?? [t.psdId]).includes(i)) throw Error('Measurement PSD ID mismatch: ' + id);
    if (psd) masks.set(id, raster(i));
  }
  const scan = (ids, y, mode) => measure(masks, ids, (y - neckY) / scale + cy, mode, cx, scale);
  const evidence = {},
    values = Object.create(null);
  for (const [key, [ids, y, mode, gain]] of Object.entries(plan.measures)) {
    const raw = scan(ids, y, mode);
    if (raw === undefined) throw Error('No opaque pixels for ' + key + ' at height ' + y);
    evidence[key] = { layers: ids, at: y, stat: mode, value: raw, factor: gain };
    values[key] = roundEven(raw * gain);
  }
  for (const [key, p] of Object.entries(plan.paired)) {
    const depth = ((p.right - p.left) * (p.units ?? 1)) / (2 * Math.sin((p.angle * Math.PI) / 180));
    values[key] = roundEven(depth);
    evidence[key] = { pairedDepth: depth };
  }
  if (plan.preset) {
    const preset = await json(resolve(plan.preset));
    if (preset.format !== 'body-fit' || preset.version !== 1 || !preset.body)
      throw Error('Expected a Body.json preset');
    Object.assign(values, preset.body);
  }
  const fit = fitBody({ ...values, ...plan.overrides });
  for (const p of Object.values(plan.profiles)) {
    if (p.type !== 'sections' || !p.mask) continue;
    for (const row of p.rows) {
      const w = scan(p.mask, row[0], 'half');
      if (w !== undefined && w > 0.7 * row[3] && w < 1.3 * row[3]) row[3] = w * 0.65 + row[3] * 0.35;
    }
  }
  return {
    plan,
    fit,
    scale,
    layers,
    inventory: psd?.inventory,
    measurement: { values: fit.body, evidence, inputs }
  };
}
