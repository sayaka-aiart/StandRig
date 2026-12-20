// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_HAIR_VOLUME, hairVolume, hairVolumeKeys } from "./headHairVolume.js";
import { DEFAULT_FAR_LOCK_SETBACK, isHeadHair } from "./headHair.js";
import { DEFAULT_HEAD_PLACEMENT, headPlacement, validHeadPlacement } from "./headPlacement.js";
import type { HeadAttachment, HeadFit } from "./illustrationHead.js";

export const headScopes = ["all", "withoutSides", "face"] as const;
export type HeadScope = typeof headScopes[number];

export function inHeadScope(kind: HeadAttachment, scope: HeadScope): boolean {
  if (scope === "face") return !isHeadHair(kind) && kind !== "ornament";
  return scope === "all" || kind !== "sideHair";
}

// A transferable profile contains no registration data. In particular the
// measured surface and landmark coordinates always belong to the target.
export const DEFAULT_HEAD_SHAPE = {
  ...DEFAULT_HEAD_PLACEMENT, ...DEFAULT_HAIR_VOLUME,
  depth: 1, noseDepth: 1, jaw: 0, farLockSetback: DEFAULT_FAR_LOCK_SETBACK,
  lockCurve: 1, smoothLocks: true
};
export type HeadShape = Omit<typeof DEFAULT_HEAD_SHAPE, "pitchPivotY"> & { pitchPivotY?: number };
export interface HeadPreset extends HeadShape {
  format: "standrig.head-preset";
  version: 1;
  scope: HeadScope;
  shade: boolean;
}

export function makeHeadPreset(fit: Pick<HeadFit, keyof HeadShape> = DEFAULT_HEAD_SHAPE,
    shade = false, scope: HeadScope = "all"): HeadPreset {
  const { depth, noseDepth, jaw, farLockSetback = DEFAULT_FAR_LOCK_SETBACK,
    lockCurve = 1, smoothLocks = true } = fit;
  return { format: "standrig.head-preset", version: 1, scope, shade,
    ...headPlacement(fit), ...hairVolume(fit), depth, noseDepth, jaw, farLockSetback, lockCurve, smoothLocks };
}

const inRange = (x: number, min: number, max: number) => Number.isFinite(x) && x >= min && x <= max;
export function validHeadShape(shape: HeadShape): boolean {
  return validHeadPlacement(shape) && hairVolumeKeys.every(key => inRange(shape[key], 0, 1)) && inRange(shape.depth, .6, 1.35) && inRange(shape.noseDepth, 0, 1.8) &&
    inRange(shape.jaw, -.18, .18) && inRange(shape.farLockSetback, 0, 1) &&
    inRange(shape.lockCurve, 0, 1) && typeof shape.smoothLocks === "boolean";
}

export function readHeadPreset(value: unknown): HeadPreset {
  const raw = value as HeadPreset;
  // Version 1 presets written before the cap controls reproduce the original projection.
  const p = raw && { ...raw, ...hairVolume(raw, true) };
  if (p?.format !== "standrig.head-preset" || p.version !== 1 ||
      !headScopes.includes(p.scope) || typeof p.shade !== "boolean" || !validHeadShape(p)) {
    throw Error("頭部XYのプリセットを確認してください。「設定を書き出す」で保存したJSONを選びます。");
  }
  // Rebuild from the allowlist even if the input contains extra fields.
  return makeHeadPreset(p, p.shade, p.scope);
}

export function applyHeadPreset(target: HeadFit, preset: HeadPreset): HeadFit {
  const { depth, noseDepth, jaw, farLockSetback, lockCurve, smoothLocks, ...rest } = readHeadPreset(preset);
  return { ...target, ...headPlacement(rest), ...hairVolume(rest), depth, noseDepth, jaw, farLockSetback, lockCurve, smoothLocks };
}
