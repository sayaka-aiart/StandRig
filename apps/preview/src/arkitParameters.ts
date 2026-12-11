import type { ModelingOperation } from '@standrig/core/modelingOps';
import type { ParameterDefinition } from '@standrig/core/types';

// Apple ARFaceAnchor.BlendShapeLocation. Keep the ParamARKit IDs in sync with Connect.
const names = `
eyeBlinkLeft eyeLookDownLeft eyeLookInLeft eyeLookOutLeft eyeLookUpLeft eyeSquintLeft eyeWideLeft
eyeBlinkRight eyeLookDownRight eyeLookInRight eyeLookOutRight eyeLookUpRight eyeSquintRight eyeWideRight
jawForward jawLeft jawRight jawOpen
mouthClose mouthFunnel mouthPucker mouthLeft mouthRight mouthSmileLeft mouthSmileRight
mouthFrownLeft mouthFrownRight mouthDimpleLeft mouthDimpleRight mouthStretchLeft mouthStretchRight
mouthRollLower mouthRollUpper mouthShrugLower mouthShrugUpper mouthPressLeft mouthPressRight
mouthLowerDownLeft mouthLowerDownRight mouthUpperUpLeft mouthUpperUpRight
browDownLeft browDownRight browInnerUp browOuterUpLeft browOuterUpRight
cheekPuff cheekSquintLeft cheekSquintRight noseSneerLeft noseSneerRight tongueOut
`.trim().split(/\s+/);

export const arkitParameters: ParameterDefinition[] = names.map(name => ({
  id: 'ParamARKit' + name[0].toUpperCase() + name.slice(1),
  label: name,
  min: 0,
  max: 1,
  default: 0,
  step: 0.01,
  group: 'ARKit'
}));

export const arkitParameterIds: ReadonlySet<string> = new Set(arkitParameters.map(p => p.id));

export function missingARKitOperations(parameters: readonly ParameterDefinition[]): ModelingOperation[] {
  const existing = new Set(parameters.map(p => p.id));
  return arkitParameters.filter(p => !existing.has(p.id)).map(parameter => ({
    id: 'add-' + parameter.id,
    name: 'Add ' + parameter.label,
    target: {},
    action: { type: 'parameter-add', parameter }
  }));
}
