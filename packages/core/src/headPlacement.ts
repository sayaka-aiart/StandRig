// SPDX-License-Identifier: Apache-2.0
import { HEAD_DEPTH } from "./headTemplate.js";
import type { HeadFit } from "./illustrationHead.js";

// Relative to the measured face, never to the document or its transparent margins.
export interface HeadPlacement {
  /** Forward reach at the chin, independent of the overall head thickness. */
  faceDepth?: number;
  /** Fraction of face width. Positive Z points toward the camera. */
  yawPivotZ?: number;
  /** Fraction down from the top of the skin. Older setups pivoted at the eyes. */
  pitchPivotY?: number;
}

export const DEFAULT_HEAD_PLACEMENT = { faceDepth: 1.3, yawPivotZ: -.052, pitchPivotY: .84 };

// Only a fresh fit gets the new defaults. Explicitly clear the automatic
// pitch height when applying a legacy preset to an already fitted drawing.
export function headPlacement({ faceDepth = 1, yawPivotZ = 0, pitchPivotY }: HeadPlacement) {
  return { faceDepth, yawPivotZ, pitchPivotY };
}

export function validHeadPlacement(settings: HeadPlacement) {
  const { faceDepth, yawPivotZ, pitchPivotY } = headPlacement(settings);
  return Number.isFinite(faceDepth) && faceDepth >= .7 && faceDepth <= 1.6 &&
    Number.isFinite(yawPivotZ) && Math.abs(yawPivotZ) <= .3 &&
    (pitchPivotY === undefined || (Number.isFinite(pitchPivotY) && pitchPivotY >= .2 && pitchPivotY <= 1.2));
}

export function headAxes(fit: HeadFit) {
  const { box, leftEye, rightEye } = fit;
  const eyes = ((leftEye.y + rightEye.y) * .5 - box.y) / box.height;
  const eye = Math.min(.78, Math.max(.22, eyes));
  const { yawPivotZ, pitchPivotY = eye } = headPlacement(fit);
  return { eye, pitchPivotY, y: box.y + pitchPivotY * box.height, z: yawPivotZ * box.width };
}

export function chinDepth(fit: HeadFit) {
  return HEAD_DEPTH[HEAD_DEPTH.length - 1][0] / 10000 * fit.box.width * .5 * fit.depth;
}
