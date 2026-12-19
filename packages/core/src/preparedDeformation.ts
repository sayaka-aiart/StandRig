// SPDX-License-Identifier: Apache-2.0
import { sampleArtMeshBlendShapeWeight } from "./artMeshBlendShape.js";
import type { ParameterValues, RigArtMesh, RigSharedWarpField } from "./types.js";

type Control = RigSharedWarpField["controlPoints"][number];
type Axis = { parameter: string; inputs: number[]; index: number };
type Offset = { x: number; y: number };

// Only an owned EvaluationCache may retain these plans and scratch buffers.
// Oversized or unsupported layouts use the ordinary samplers without truncation.
export function prepareLinearControls(field: RigSharedWarpField) {
  if (field.controlPoints.length > 4096) return;
  const axes = new Map<string, Axis>();
  const records: number[] = [];
  for (const [point, control] of field.controlPoints.entries()) {
    if (!Number.isFinite(control.offsetX) || !Number.isFinite(control.offsetY)) return;
    for (const binding of (control.bindings ?? []).slice(0, 16)) {
      const { keys, property, parameter } = binding;
      if (binding.additive === false || binding.curve ||
          (binding.interpolation && binding.interpolation !== "linear") ||
          (property !== "offsetX" && property !== "offsetY") || typeof parameter !== "string" ||
          !keys.length || records.length + 3 + keys.length > 1_000_000) return;
      const inputs: number[] = [];
      for (const key of keys) {
        if (!Number.isFinite(key.input) || !Number.isFinite(key.value) ||
            (inputs.length && key.input <= inputs[inputs.length - 1])) return;
        inputs.push(key.input);
      }
      const id = JSON.stringify([parameter, inputs]);
      let axis = axes.get(id);
      if (!axis) {
        axis = { parameter, inputs, index: 3 * axes.size };
        axes.set(id, axis);
      }
      // Each channel stores its destination, span index, key count and output values.
      records.push(point * 2 + (property === "offsetY" ? 1 : 0), axis.index, keys.length);
      for (const key of keys) records.push(key.value);
    }
  }
  if (!axes.size) return;
  const channels = Float64Array.from(records);
  const layout = [...axes.values()];
  const spans = new Float64Array(3 * layout.length);
  const xy = new Float64Array(2 * field.controlPoints.length);

  return (points: Control[], values: ParameterValues) => {
    // Search a common input axis once. At an exact interior key use the
    // interval to its left, matching sampleBinding's floating-point arithmetic.
    for (const { parameter, inputs, index } of layout) {
      const x = values[parameter] ?? 0;
      if (!Number.isFinite(x)) return false;
      const last = inputs.length - 1;
      if (x <= inputs[0] || x >= inputs[last]) {
        spans[index] = spans[index + 1] = x <= inputs[0] ? 0 : last;
      } else {
        let hi = 1;
        while (inputs[hi] < x) hi++;
        spans[index] = hi - 1;
        spans[index + 1] = hi;
        spans[index + 2] = (x - inputs[hi - 1]) / (inputs[hi] - inputs[hi - 1]);
      }
    }
    for (let i = 0; i < points.length; i++) {
      xy[2 * i] = points[i].offsetX;
      xy[2 * i + 1] = points[i].offsetY;
    }
    // Group only the searches. Keep all adds in the original binding order.
    for (let i = 0; i < channels.length;) {
      const dest = channels[i++], span = channels[i++], count = channels[i++];
      const lo = spans[span], hi = spans[span + 1], a = channels[i + lo];
      xy[dest] += lo === hi ? a : a + (channels[i + hi] - a) * spans[span + 2];
      i += count;
    }
    for (let i = 0; i < points.length; i++) {
      points[i].offsetX = xy[2 * i];
      points[i].offsetY = xy[2 * i + 1];
    }
    return true;
  };
}

// Called only after isValidArtMesh. Duplicate IDs within one shape require
// last-write-wins semantics, and replacements must clear earlier offsets.
export function prepareAdditiveShapes(mesh: RigArtMesh) {
  const shapes = mesh.blendShapes;
  if (!shapes?.length || shapes.length > 65_536) return;
  const slots = new Map<string, number>();
  let count = 0;
  for (const shape of shapes) {
    count += shape.offsets.length;
    if (shape.additive === false || count > 500_000) return;
    const seen = new Set<string>();
    for (const { vertexId } of shape.offsets) {
      if (typeof vertexId !== "string" || seen.has(vertexId)) return;
      seen.add(vertexId);
      if (!slots.has(vertexId)) slots.set(vertexId, 2 * slots.size);
    }
  }
  const ids = [...slots.keys()];
  const xy = new Float64Array(2 * ids.length);
  const deltas = new Float64Array(3 * count);
  let cursor = 0;
  for (const shape of shapes) {
    for (const delta of shape.offsets) {
      deltas[cursor++] = slots.get(delta.vertexId)!;
      deltas[cursor++] = delta.x;
      deltas[cursor++] = delta.y;
    }
  }

  return (offsets: Map<string, Offset>, values: ParameterValues) => {
    // Start from this frame's 1D and grid results, before surface composition.
    for (let i = 0; i < ids.length; i++) {
      const offset = offsets.get(ids[i]);
      xy[2 * i] = offset?.x ?? 0;
      xy[2 * i + 1] = offset?.y ?? 0;
    }
    let i = 0;
    for (const shape of shapes) {
      const input = values[shape.parameter] ?? shape.neutralInput;
      if (!Number.isFinite(input)) return false;
      const weight = sampleArtMeshBlendShapeWeight(shape, input);
      const end = i + 3 * shape.offsets.length;
      for (; i < end; i += 3) {
        const slot = deltas[i];
        xy[slot] += deltas[i + 1] * weight;
        xy[slot + 1] += deltas[i + 2] * weight;
      }
    }
    // Expose only fresh objects so future frames cannot mutate a saved pose.
    for (let j = 0; j < ids.length; j++) {
      offsets.set(ids[j], { x: xy[2 * j], y: xy[2 * j + 1] });
    }
    return true;
  };
}
