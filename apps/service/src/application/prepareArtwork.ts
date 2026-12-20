import { frameAt } from '@standrig/core/depthProjection';
import { transformMatrixPoint } from '@standrig/core/evaluator';
import { defaultParameterValues } from '@standrig/core/parameters';
import { initializeCanvas } from 'ag-psd';
import { createRigFromPsdFile } from '@standrig/core/importers';
import { encodePng, type RgbaImage } from '@standrig/core/png';
import { downsampleRgbaImage } from '@standrig/core/serverRenderer';
import { decodeTexturePng } from '@standrig/core/serverPng';
import type { RigDocument, RigPart } from '@standrig/core/types';
import type { ArtworkInput, Layer } from '@standrig/core/artworkRemap';
import { assetHash, pngBytes } from '../assetStorage.js';

// Node adapter for the existing PSD importer. No browser canvas or temporary file.
function canvas(width: number, height: number) {
  if (width * height > 67108864) throw Error('BUDGET_EXCEEDED layer pixels');
  let pixels: RgbaImage = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  return {
    width,
    height,
    getContext: () => ({
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: (data: RgbaImage) => {
        pixels = data;
      },
      getImageData: (x: number, y: number, w: number, h: number) =>
        w === 1 && h === 1
          ? { width: 1, height: 1, data: pixels.data.subarray(4 * (y * width + x), 4 * (y * width + x) + 4) }
          : pixels,
    }),
    toDataURL: () => 'data:image/png;base64,' + Buffer.from(encodePng(pixels)).toString('base64'),
  } as unknown as HTMLCanvasElement;
}
function layer(
  p: RigPart,
  bytes: Buffer,
  parent: string,
  left?: number,
  top?: number,
  stageScale = 1,
): Layer {
  const original = decodeTexturePng(bytes);
  const { width, height, data } =
    stageScale === 1
      ? original
      : downsampleRgbaImage(
          original,
          Math.max(1, Math.round(original.width * stageScale)),
          Math.max(1, Math.round(original.height * stageScale)),
        );
  if (stageScale !== 1) bytes = Buffer.from(encodePng({ width, height, data }));
  let l = width,
    t = height,
    r = -1,
    b = -1;
  for (let i = 0; i < width * height; i++)
    if (data[4 * i + 3]) {
      const x = i % width,
        y = Math.floor(i / width);
      l = Math.min(l, x);
      t = Math.min(t, y);
      r = Math.max(r, x);
      b = Math.max(b, y);
    }
  const alpha = Buffer.alloc(8 + Math.max(0, r - l + 1) * Math.max(0, b - t + 1));
  alpha.writeUInt32LE(Math.max(0, r - l + 1));
  alpha.writeUInt32LE(Math.max(0, b - t + 1), 4);
  for (let y = t; y <= b; y++)
    for (let x = l; x <= r; x++) alpha[8 + (y - t) * (r - l + 1) + x - l] = data[4 * (y * width + x) + 3];
  const grid = new Float64Array(64),
    counts = new Uint32Array(64);
  for (let y = t; y <= b; y++)
    for (let x = l; x <= r; x++) {
      const i = Math.floor((8 * (x - l)) / (r - l + 1)) + 8 * Math.floor((8 * (y - t)) / (b - t + 1));
      grid[i] += data[4 * (y * width + x) + 3];
      counts[i]++;
    }
  const silhouette = r < l ? [] : Array.from(grid, (v, i) => Math.round(v / Math.max(1, counts[i])));
  const sha256 = assetHash(bytes);
  return {
    id: p.id,
    psdLayerId: p.psdLayerId,
    visible: p.visible,
    opacity: p.transform.opacity,
    stageScale,
    silhouette,
    name: p.name,
    parent,
    role: p.role,
    width,
    height,
    left: left ?? (p.transform.x - p.transform.pivotX * original.width) * stageScale,
    top: top ?? (p.transform.y - p.transform.pivotY * original.height) * stageScale,
    bounds: { left: l, top: t, width: Math.max(0, r - l + 1), height: Math.max(0, b - t + 1) },
    pixels: assetHash(Buffer.from(data.buffer, data.byteOffset, data.byteLength)),
    alpha: assetHash(alpha),
    asset: {
      id: 'art-' + sha256,
      name: p.name,
      type: 'image',
      width,
      height,
      src: 'data:image/png;base64,' + bytes.toString('base64'),
      sha256,
    },
  };
}
export async function prepareArtwork(r: RigDocument, source: ArtworkInput, dir: string, revision: string) {
  const bytes = Buffer.from(source.base64, 'base64');
  if (!bytes.length || bytes.length > 134217728 || bytes.toString('base64') !== source.base64)
    throw Error('Invalid artwork or BUDGET_EXCEEDED');
  async function layers(doc: RigDocument, only?: string, scale = 1) {
    const rows: Layer[] = [];
    const frame =
      doc === r && source.format === 'psd' ? frameAt(doc, defaultParameterValues(doc)) : undefined;
    for (const p of doc.parts)
      if (p.assetId && (!only || p.id === only)) {
        const asset = doc.assets.find((x) => x.id === p.assetId)!;
        const names: string[] = [],
          seen = new Set<string>();
        let cursor = p.parentId;
        while (cursor) {
          if (seen.has(cursor)) throw Error('DEPENDENCY_CYCLE ' + cursor);
          seen.add(cursor);
          const group = doc.parts.find((x) => x.id === cursor);
          if (!group) throw Error('UNMAPPED_REFERENCE ' + cursor);
          names.unshift(group.name);
          cursor = group.parentId;
        }
        const parent = names.length ? JSON.stringify(names) : '';
        const entry = layer(p, await pngBytes(asset, dir), parent, undefined, undefined, scale);
        const state = frame?.parts.get(p.id);
        if (state) {
          const b = entry.bounds;
          const points = [0, 1].flatMap((i) =>
            [0, 1].map((j) =>
              transformMatrixPoint(
                state.matrix,
                b.left + i * b.width - state.pose.pivotX * entry.width,
                b.top + j * b.height - state.pose.pivotY * entry.height,
              ),
            ),
          );
          const xs = points.map((t) => t.x),
            ys = points.map((t) => t.y);
          const left = Math.min(...xs),
            top = Math.min(...ys);
          entry.stageBox = { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
        }
        rows.push(entry);
      }
    return rows;
  }
  const old = await layers(r, source.format === 'png' ? source.partId : undefined);
  let incoming: Layer[];
  if (source.format === 'psd') {
    if (bytes.length < 26 || bytes.readUInt32BE(14) * bytes.readUInt32BE(18) > 67108864)
      throw Error('BUDGET_EXCEEDED PSD');
    let pixelBudget = 134217728;
    initializeCanvas((width, height) => {
      pixelBudget -= width * height;
      if (pixelBudget < 0) throw Error('BUDGET_EXCEEDED PSD layer allocation');
      return canvas(width, height);
    });
    const parsed = await createRigFromPsdFile(new File([new Uint8Array(bytes)], 'incoming.psd'));
    let scale = 1;
    if (source.fitStage) {
      scale = r.stage.width / parsed.stage.width;
      if (!(scale > 0 && scale <= 1) || Math.abs(r.stage.height / parsed.stage.height - scale) > 1e-9)
        throw Error('UNMAPPED_REFERENCE fitStage needs a proportional, non-enlarged stage');
    }
    incoming = await layers(parsed, undefined, scale);
  } else {
    const p = r.parts.find((x) => x.id === source.partId);
    if (!p || !old[0]) throw Error('Missing image part');
    incoming = [layer(p, bytes, old[0].parent, source.left ?? old[0].left, source.top ?? old[0].top)];
  }
  const diffHash = assetHash(
    Buffer.from(
      JSON.stringify([
        revision,
        assetHash(bytes),
        source.format === 'psd' && !!source.fitStage,
        ...[...old, ...incoming].map((x) => [x.id, x.pixels, x.left, x.top]),
      ]),
    ),
  );
  return { old, incoming, diffHash };
}
