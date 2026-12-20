import { createHash } from 'node:crypto';
import { EvaluationCache, withEvaluationCache } from '@standrig/core/evaluationCache';
import { defaultParameterValues } from '@standrig/core/parameters';
import { renderRigToImage, loadRenderAssets } from '@standrig/core/serverRenderer';
import { decodeTexturePng } from '@standrig/core/serverPng';
import type { RigDocument } from '@standrig/core/types';
import type { RepairScorer } from '@standrig/core/repairLocal';

// One immutable CPU texture snapshot and identical solo camera for every proposal.
export async function prepareRepairScorer(
  r: RigDocument,
  dir: string,
  reference?: string,
): Promise<RepairScorer> {
  const { width, height } = r.stage;
  const bytes = reference === undefined ? undefined : Buffer.from(reference, 'base64');
  if (
    bytes &&
    (bytes.length < 33 ||
      bytes.length > 1048576 ||
      bytes.toString('base64') !== reference ||
      bytes.readUInt32BE(16) > 240 ||
      bytes.readUInt32BE(20) > 240)
  )
    throw Error('BUDGET_EXCEEDED reference PNG (maximum 240 x 240)');
  const target = bytes ? decodeTexturePng(bytes) : undefined;
  const assets = await loadRenderAssets(r, dir),
    defaults = defaultParameterValues(r);
  const scale = Math.min(1, 1024 / Math.max(width, height));
  const w = target?.width ?? Math.ceil(width * scale),
    h = target?.height ?? Math.ceil(height * scale);
  const ratio = Math.min(w / width, h / height);
  const cache = new EvaluationCache();
  // Only digests survive a frame. A different proposal always has a different
  // document identity, even when its parameter values are identical.
  const batch = new WeakMap<
    RigDocument,
    { pose: string; pixels: Map<string, { visiblePixels: number; rgbaHash: string }> }
  >();
  return (doc, id, pose, verifyMask) => {
    // Reference thumbnails must never reduce mask verification resolution.
    const widthPx = verifyMask ? Math.ceil(width * scale) : w;
    const heightPx = verifyMask ? Math.ceil(height * scale) : h;
    const values = { ...defaults, ...pose };
    const options = {
      width: widthPx,
      height: heightPx,
      values,
      stageRect: { x: 0, y: 0, width, height },
      fitPadding: 0,
      transparent: true,
      set: 'single' as const,
      focusParts: false,
      forceParts: false,
      partIds: [id],
      physics: false,
      physicsTime: 0,
      physicsSteps: 0,
    };
    if (verifyMask) {
      const key = JSON.stringify([values, verifyMask]);
      let measured = batch.get(doc);
      if (measured?.pose !== key) {
        const pixels = new Map<string, { visiblePixels: number; rgbaHash: string }>();
        withEvaluationCache(cache, () =>
          renderRigToImage(doc, assets, values, { ...options, partIds: verifyMask }, (name, image) => {
            let count = 0;
            for (let i = 3; i < image.data.length; i += 4) if (image.data[i]) count++;
            pixels.set(name, {
              visiblePixels: count,
              rgbaHash: createHash('sha256').update(image.data).digest('hex'),
            });
          }),
        );
        measured = { pose: key, pixels };
        batch.set(doc, measured);
      }
      return measured.pixels.get(id) ?? { visiblePixels: 0 };
    }
    const image = withEvaluationCache(cache, () => renderRigToImage(doc, assets, values, options));
    let count = 0,
      loss = 0,
      left = w,
      right = -1,
      top = h,
      bottom = -1;
    for (let i = 0; i < image.data.length; i += 4) {
      const alpha = image.data[i + 3];
      if (alpha) count++;
      if (!target) continue;
      const ref = target.data[i + 3];
      loss += Math.abs(alpha - ref);
      for (let c = 0; c < 3; c++)
        loss += Math.abs(image.data[i + c] * alpha - target.data[i + c] * ref) / 255;
      if (ref && !alpha) {
        const x = (i / 4) % w,
          y = Math.floor(i / 4 / w);
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
    const missing =
      right < 0
        ? undefined
        : {
            x: (left - w / 2) / ratio + width / 2,
            y: (top - h / 2) / ratio + height / 2,
            width: (right - left + 1) / ratio,
            height: (bottom - top + 1) / ratio,
          };
    return { visiblePixels: count, referenceError: target ? loss / (4 * w * h * 255) : undefined, missing };
  };
}
