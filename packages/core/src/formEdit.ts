import { validateExtendedShape } from './extendedBlendShape.js';
import type { ModelingOperationAction } from './operationRegistry.js';
import type { RigDocument, RigPart, RigArtMeshVertexOffset, ParameterValues } from './types.js';
import { fixedIds } from './meshObservation.js';

export interface FormRef {
  partId: string;
  inputs: ParameterValues;
  layerId?: string;
  channel: 'offsets' | 'rotation';
}
type Offset = RigArtMeshVertexOffset;
type Action = Extract<ModelingOperationAction, { destination: FormRef }>;
export function formOwner(doc: RigDocument, id: string) {
  const p = doc.parts.find((x) => x.id === id);
  if (!p?.artMesh?.enabled) throw Error('Missing ArtMesh ' + id);
  return p as RigPart & { artMesh: NonNullable<RigPart['artMesh']> };
}
function find(doc: RigDocument, ref: FormRef) {
  const p = formOwner(doc, ref.partId),
    m = p.artMesh,
    axes = Object.keys(ref.inputs);
  if (
    !axes.length ||
    axes.length > 3 ||
    axes.some((k) => !doc.parameters.some((d) => d.id === k && ref.inputs[k] >= d.min && ref.inputs[k] <= d.max))
  )
    throw Error('Invalid form inputs');
  const id = axes[0],
    value = ref.inputs[id];
  const multi = m.multiBindings?.find(
    (b) =>
      b.layerId === ref.layerId &&
      b.parameters.length === axes.length &&
      axes.every((k) => b.parameters.includes(k)),
  );
  const keys =
    axes.length > 1
      ? multi?.keyforms.filter((k) => axes.every((a) => k.inputs[a] === ref.inputs[a]))
      : ref.layerId
        ? m.blendShapes?.filter((s) => s.id === ref.layerId && s.parameter === id && s.targetInput === value)
        : m.bindings
            ?.filter((b) => !b.layerId && b.parameter === id)
            .flatMap((b) => b.keys.filter((k) => k.input === value));
  if ((keys?.length ?? 0) > 1) throw Error('AMBIGUOUS_MAPPING key');
  return { p, m, key: keys?.[0], multi, axes, id, value };
}
export function writeForm(doc: RigDocument, ref: FormRef, offsets: Offset[], overwrite = false) {
  const { p, m, key, multi, axes, id, value } = find(doc, ref);
  if (key && !overwrite) throw Error('LOCKED_TARGET explicit overwrite required');
  const fixed = fixedIds(doc, p);
  for (const v of fixed) {
    const a = offsets.find((o) => o.vertexId === v),
      b = key?.offsets.find((o) => o.vertexId === v);
    if ((a?.x ?? 0) !== (b?.x ?? 0) || (a?.y ?? 0) !== (b?.y ?? 0)) throw Error('LOCKED_TARGET ' + v);
  }
  if (offsets.some((o) => !Number.isFinite(o.x) || !Number.isFinite(o.y))) throw Error('Nonfinite form');
  if (key) {
    key.offsets = offsets;
    return;
  }
  if (!ref.layerId?.trim()) throw Error('New form requires layerId');
  if (axes.length === 1) {
    const neutralInput = doc.parameters.find((d) => d.id === id)!.default;
    if (value === neutralInput || m.blendShapes?.some((b) => b.id === ref.layerId))
      throw Error('AMBIGUOUS_MAPPING neutral or duplicate layer');
    (m.blendShapes ??= []).push({
      id: ref.layerId,
      parameter: id,
      neutralInput,
      targetInput: value,
      additive: true,
      offsets,
    });
  } else {
    const parameters = axes as [string, string] | [string, string, string];
    if (!multi && m.multiBindings?.some((b) => b.layerId === ref.layerId)) throw Error('AMBIGUOUS_MAPPING layer');
    const grid = multi ?? { parameters, layerId: ref.layerId, additive: true, keyforms: [] };
    if (!multi) (m.multiBindings ??= []).push(grid);
    const neutral = Object.fromEntries(axes.map((k) => [k, doc.parameters.find((d) => d.id === k)!.default]));
    if (axes.every((k) => neutral[k] === ref.inputs[k])) throw Error('Neutral layer would move rest pose');
    grid.keyforms.push({ inputs: { ...ref.inputs }, offsets });
    for (let i = 0; i < 1 << axes.length; i++) {
      const inputs = Object.fromEntries(axes.map((k, j) => [k, i & (1 << j) ? ref.inputs[k] : neutral[k]]));
      if (!grid.keyforms.some((f) => axes.every((k) => f.inputs[k] === inputs[k])))
        grid.keyforms.push({ inputs, offsets: [] });
    }
  }
}
// Degrees on a named PartBlendShape use the same weight sampler and evaluator as legacy playback.
function rotationForms(doc: RigDocument, a: Action) {
  if (
    a.space !== 'local' ||
    ('pairs' in a && a.pairs) ||
    ('axisU' in a && a.axisU !== undefined)
  )
    throw Error('UNSUPPORTED_FEATURE rotation mapping');
  const lookup = (r: FormRef) => {
    const part = doc.parts.find((p) => p.id === r.partId),
      axes = Object.keys(r.inputs);
    if (!part || !r.layerId || axes.length !== 1) throw Error('Expected named single-axis part rotation');
    const parameter = axes[0],
      targetInput = r.inputs[parameter],
      def = doc.parameters.find((d) => d.id === parameter);
    if (!def || !Number.isFinite(targetInput) || targetInput < def.min || targetInput > def.max)
      throw Error('Invalid rotation input');
    const matches = part.blendShapes?.filter((x) => x.id === r.layerId) ?? [],
      shape = matches[0];
    if (matches.length > 1 || (shape && (shape.parameter !== parameter || shape.targetInput !== targetInput)))
      throw Error('AMBIGUOUS_MAPPING mismatched layer');
    return { part, shape, parameter, targetInput, neutralInput: def.default, id: r.layerId };
  };
  const read = (r: FormRef) => {
    const value = lookup(r).shape?.transform.rotation;
    if (value === undefined) throw Error('Missing source rotation');
    return value;
  };
  const write = (r: FormRef, rotation: number) => {
    const { part, shape, id, parameter, targetInput, neutralInput } = lookup(r);
    if (shape && !a.overwrite) throw Error('LOCKED_TARGET rotation overwrite');
    const updated = {
      ...(shape ?? { kind: 'part' as const, id, parameter, targetInput, neutralInput }),
      transform: { ...shape?.transform, rotation },
    };
    validateExtendedShape(updated, doc, part.id);
    if (shape) shape.transform = updated.transform;
    else (part.blendShapes ??= []).push(updated);
  };
  const sign = 'angleSign' in a ? (a.angleSign ?? -1) : -1;
  const amount = 'amount' in a ? a.amount : 1;
  if (Math.abs(sign) !== 1 || !Number.isFinite(amount) || (a.type !== 'form-scale' && (amount < 0 || amount > 1)))
    throw Error('Invalid rotation blend');
  const x = a.type === 'form-reset' ? read(a.destination) : read(a.source),
    y = 'other' in a ? read(a.other) : 0;
  let rotation = x,
    paired: number | undefined;
  switch (a.type) {
    case 'form-average': {
      if (!amount) return { unchanged: true };
      if (
        a.destination.partId === a.otherDestination.partId &&
        a.destination.layerId === a.otherDestination.layerId
      )
        throw Error('AMBIGUOUS_MAPPING identical outputs');
      const mid = (x + sign * y) / 2;
      rotation = x + amount * (mid - x);
      paired = y + amount * (sign * mid - y);
      write(a.otherDestination, paired);
      break;
    }
    case 'form-reset':
      rotation = 0;
      break;
    case 'form-mirror':
      rotation = sign * x;
      break;
    case 'form-scale':
      rotation = amount * x;
      break;
    case 'form-subtract':
      rotation = x - y;
      break;
    case 'form-blend':
      rotation = x + amount * (y - x);
      break;
  }
  write(a.destination, rotation);
  return { channel: 'rotation', unit: 'degrees', rotation, paired };
}
export function forms(doc: RigDocument, a: Action) {
  const refs = [
    a.destination,
    ...('source' in a ? [a.source] : []),
    ...('other' in a ? [a.other] : []),
    ...(a.type === 'form-average' ? [a.otherDestination] : []),
  ];
  if (refs.some((r) => r.channel !== a.destination.channel))
    throw Error('UNSUPPORTED_FEATURE mixed form channels');
  if (a.destination.channel === 'rotation') return rotationForms(doc, a);
  if ('angleSign' in a && a.angleSign !== undefined) throw Error('angleSign requires rotation');
  const out = find(doc, a.destination);
  if (a.type === 'form-reset') {
    if (!out.key) throw Error('Missing reset key');
    writeForm(doc, a.destination, [], a.overwrite);
    return { reset: true };
  }
  const src = find(doc, a.source);
  if (!src.key) throw Error('Missing source key');
  const secondary = 'other' in a ? find(doc, a.other) : undefined;
  if (secondary && !secondary.key) throw Error('Missing second form');
  const amount = 'amount' in a ? a.amount : 1;
  if (!Number.isFinite(amount) || (a.type !== 'form-scale' && (amount < 0 || amount > 1)))
    throw Error('Invalid blend amount');
  if (a.type === 'form-average' && !amount) return { unchanged: true };
  const mirror = a.type === 'form-average' || a.type === 'form-mirror';
  const other = a.type === 'form-average' ? find(doc, a.otherDestination) : undefined;
  const second: Offset[] = [],
    used = new Set<string>();
  const read = (k: { offsets: Offset[] }, id: string) =>
    k.offsets.find((v) => v.vertexId === id) ?? { x: 0, y: 0 };
  const same =
    src.m.vertices.length === out.m.vertices.length && src.m.triangles.join() === out.m.triangles.join();
  const mapped = out.m.vertices.map((v, i) => {
    const id = v.id,
      s = src.m.vertices[i];
    if (!s || !same) throw Error('AMBIGUOUS_MAPPING matching vertex layout required');
    let { x, y } = read(src.key!, s.id);
    if (mirror) {
      const rhs = secondary ?? src;
      const matches = rhs.m.vertices.filter((q) =>
        a.pairs
          ? a.pairs[id] === q.id
          : Math.abs(q.u + v.u - 2 * (a.axisU ?? 0.5)) < 1e-6 && Math.abs(q.v - v.v) < 1e-6,
      );
      if (matches.length !== 1 || used.has(matches[0].id)) throw Error('AMBIGUOUS_MAPPING reflection ' + id);
      const q = matches[0],
        r = read(rhs.key!, q.id);
      used.add(q.id);
      if (a.type === 'form-mirror') {
        x = -r.x;
        y = r.y;
      } else {
        if (!other?.m.vertices.some((v) => v.id === q.id)) throw Error('Missing paired destination');
        const dx = ((x + r.x) * amount) / 2,
          dy = ((y - r.y) * amount) / 2;
        x -= dx;
        y -= dy;
        second.push({ vertexId: q.id, x: r.x - dx, y: r.y + dy });
      }
    } else if (a.type === 'form-scale') {
      x *= amount;
      y *= amount;
    } else if (secondary) {
      const vertex = secondary.m.vertices[i];
      if (!vertex) throw Error('Missing blend correspondence');
      const r = read(secondary.key!, vertex.id);
      if (a.type === 'form-subtract') {
        x -= r.x;
        y -= r.y;
      } else {
        x += (r.x - x) * amount;
        y += (r.y - y) * amount;
      }
    }
    return { vertexId: id, x, y };
  });
  if (
    other &&
    a.type === 'form-average' &&
    a.destination.partId === a.otherDestination.partId &&
    a.destination.layerId === a.otherDestination.layerId &&
    JSON.stringify(a.destination.inputs) === JSON.stringify(a.otherDestination.inputs)
  )
    throw Error('AMBIGUOUS_MAPPING identical outputs');
  if (other && second.length !== other.m.vertices.length) throw Error('Unmapped paired vertices');
  writeForm(doc, a.destination, mapped, a.overwrite);
  if (a.type === 'form-average') writeForm(doc, a.otherDestination, second, a.overwrite);
  return {
    mapped: mapped.length,
    correspondence: 'indices',
    unmapped: [],
    extrapolation: 0,
    space: a.space,
  };
}
