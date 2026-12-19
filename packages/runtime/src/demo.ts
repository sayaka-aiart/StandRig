import { authoredParameterIds, parameterDefinitionsForRig, poseFromLegacyParameters, usesCubismParameters } from '@standrig/core/parameters';
import type { ParameterDefinition, ParameterValues, RigDocument } from '@standrig/core/types';
import { motionPreviewValues, type MotionPreviewMode, type MotionPreviewPointer } from './motionPreview.js';

/** Discover authored controls without traversing assets, metadata or physics outputs. */
export function demoParameters(rig: RigDocument): ParameterDefinition[] {
  const ids = authoredParameterIds(rig);
  const choreographed = new Set(['ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ', 'ParamBreath', 'ParamEyeBallX', 'ParamEyeBallY', 'ParamEyeLOpen', 'ParamEyeROpen', 'ParamEyeLSmile', 'ParamEyeRSmile', 'ParamMouthOpen', 'ParamMouthOpenY', 'ParamMouthForm', 'ParamMouthSmile', 'ParamMouthRound', 'ParamCheek']);
  return parameterDefinitionsForRig(rig).filter(p => ids.has(p.id) && choreographed.has(p.id) && p.max > p.min);
}

/** Keep the original choreography, clamped to each model's declared ranges. */
export function sampleDemo(parameters: ParameterDefinition[], base: ParameterValues, mode: MotionPreviewMode, elapsedSeconds: number, pointer: MotionPreviewPointer, rig: Pick<RigDocument, 'metadata'> = {}) {
  const legacyBase = usesCubismParameters(rig)
    ? { ...base, ParamMouthOpen: base.ParamMouthOpenY, ParamMouthForm: base.ParamMouthRound, ParamMouthSmile: base.ParamMouthForm }
    : base;
  const generated = poseFromLegacyParameters(rig, motionPreviewValues(legacyBase, mode, elapsedSeconds, pointer));
  const values = { ...base };
  for (const p of parameters) values[p.id] = Math.max(p.min, Math.min(p.max, generated[p.id] ?? base[p.id] ?? p.default));
  return values;
}
