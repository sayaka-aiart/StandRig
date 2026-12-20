import type { RigArtMesh, ParameterValues, RigPart, RigArtMeshBlendShape } from './types.js';
import { sampleArtMeshBlendShapeWeight } from './artMeshBlendShape.js';
export interface BlendRule {
  id: string;
  shapeIds: string[];
  enabled: boolean;
  parameter?: string;
  driverShapeId?: string;
  channel?: 'x' | 'y';
  signed?: boolean;
  curve?: { input: number; limit: number }[];
  group?: string;
  exclusive?: boolean;
  total?: number;
}
export function checkRules(mesh: RigArtMesh, params: Set<string>) {
  const ids = new Set<string>(),
    groups = new Map<string, string>(),
    members = new Map<string, string>();
  if ((mesh.constraints?.length ?? 0) > 2048) throw Error('BUDGET_EXCEEDED blend rules');
  for (const r of mesh.constraints ?? []) {
    if (
      !r.id ||
      ids.has(r.id) ||
      typeof r.enabled !== 'boolean' ||
      !r.shapeIds?.length ||
      new Set(r.shapeIds).size !== r.shapeIds.length
    )
      throw Error('Invalid constraint ID or shapes');
    ids.add(r.id);
    if (
      (!r.group && !r.curve) ||
      (!r.group && (r.total !== undefined || r.exclusive !== undefined)) ||
      (r.total !== undefined && (!Number.isFinite(r.total) || r.total < 0))
    )
      throw Error('Invalid group');
    if (
      (r.channel !== undefined && !['x', 'y'].includes(r.channel)) ||
      (r.signed !== undefined && typeof r.signed !== 'boolean')
    )
      throw Error('Invalid blend channel');
    if (r.curve || r.parameter || r.driverShapeId) {
      if (
        !!r.parameter === !!r.driverShapeId ||
        (r.parameter && !params.has(r.parameter)) ||
        (r.driverShapeId && !mesh.blendShapes?.some((s) => s.id === r.driverShapeId)) ||
        !r.curve?.length ||
        r.curve.some(
          (p, i) =>
            !Number.isFinite(p.input) ||
            !Number.isFinite(p.limit) ||
            p.limit < 0 ||
            (i > 0 && p.input <= r.curve![i - 1].input),
        )
      )
        throw Error('Invalid cap curve');
    }
    for (const id of r.shapeIds) {
      if (mesh.blendShapes?.filter((b) => b.id === id).length !== 1) throw Error('UNMAPPED_REFERENCE ' + id);
      if (!r.group) continue;
      const config = JSON.stringify([!!r.exclusive, r.total]);
      if (
        (groups.has(r.group) && groups.get(r.group) !== config) ||
        (members.has(id) && members.get(id) !== r.group)
      )
        throw Error('Overlapping or inconsistent groups');
      groups.set(r.group, config);
      members.set(id, r.group);
    }
  }
  for (const channel of ['x', 'y'] as const)
    orderRules((mesh.constraints ?? []).filter((r) => !r.channel || r.channel === channel));
}
function orderRules(rules: BlendRule[]) {
  const byShape = new Map<string, BlendRule[]>();
  let count = 0;
  for (const r of rules)
    for (const id of r.shapeIds) {
      if (++count > 100000) throw Error('BUDGET_EXCEEDED rule references');
      const list = byShape.get(id) ?? [];
      list.push(r);
      byShape.set(id, list);
    }
  const ordered = new Map<string, BlendRule[]>(),
    active = new Set<string>();
  const visit = (id: string) => {
    if (ordered.has(id)) return;
    if (active.has(id)) throw Error('DEPENDENCY_CYCLE ' + [...active, id].join(' -> '));
    if (active.size > 256) throw Error('BUDGET_EXCEEDED constraint depth');
    active.add(id);
    const rs = byShape.get(id) ?? [];
    for (const rule of rs) if (rule.driverShapeId) visit(rule.driverShapeId);
    active.delete(id);
    ordered.set(id, rs);
  };
  for (const id of byShape.keys()) visit(id);
  return ordered;
}
function cap(curve: NonNullable<BlendRule['curve']>, input: number) {
  const i = curve.findIndex((k) => input <= k.input);
  if (i <= 0) return curve[i < 0 ? curve.length - 1 : 0].limit;
  if (input === curve[i].input) return curve[i].limit;
  const a = curve[i - 1],
    b = curve[i];
  return a.limit + ((b.limit - a.limit) * (input - a.input)) / (b.input - a.input);
}
function channelWeights(m: RigArtMesh, values: ParameterValues, channel: 'x' | 'y') {
  const rules = (m.constraints ?? [])
    .filter((r) => r.enabled && (!r.channel || r.channel === channel))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const order = orderRules(rules);
  const entries = (m.blendShapes ?? []).map((s) => {
    const input = values[s.parameter] ?? s.neutralInput;
    const reversed =
      (input - s.neutralInput) * (s.targetInput - s.neutralInput) < 0 && order.get(s.id)?.some((r) => r.signed);
    const raw = reversed
      ? -sampleArtMeshBlendShapeWeight(s, 2 * s.neutralInput - input)
      : sampleArtMeshBlendShapeWeight(s, input);
    return { id: s.id, raw, weight: raw, group: undefined as string | undefined, applied: [] as string[] };
  });
  const byId = new Map(entries.map((x) => [x.id, x]));
  const groups = new Map<string, BlendRule>();
  for (const [id, rs] of order) {
    const e = byId.get(id);
    if (!e) throw Error('UNMAPPED_REFERENCE shape ' + id);
    for (const r of rs) {
      e.applied.push(r.id);
      if (r.curve) {
        const drive = r.driverShapeId ? byId.get(r.driverShapeId)!.weight : (values[r.parameter!] ?? 0);
        e.weight = Math.sign(e.raw) * Math.min(Math.abs(e.weight), cap(r.curve, drive));
      }
      if (r.group) {
        e.group = r.group;
        groups.set(e.group, r);
      }
    }
  }
  for (const [group, r] of groups) {
    const list = entries
      .filter((x) => x.group === group)
      .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || (a.id < b.id ? -1 : 1));
    if (r.exclusive) for (const x of list.slice(1)) x.weight = 0;
    const sum = list.reduce((s, x) => s + Math.abs(x.weight), 0);
    if (r.total !== undefined && sum > r.total) for (const x of list) x.weight *= r.total / sum;
  }
  return entries;
}

function localWeights(m: RigArtMesh, values: ParameterValues) {
  const x = channelWeights(m, values, 'x');
  const y = m.constraints?.some((r) => r.enabled && r.channel) ? channelWeights(m, values, 'y') : x;
  return x.map((v, i) => ({
    ...v,
    applied: [...new Set([...v.applied, ...y[i].applied])].sort(),
    channels: { x: v.weight, y: y[i].weight },
    rawChannels: { x: v.raw, y: y[i].raw },
  }));
}

// Resolve shared weights from a compact, validated snapshot so all render paths,
// including callers that only own a single part, use the same source curves.
export interface LinkedBlend {
  owners: string[];
  shapes: RigArtMeshBlendShape[];
  localRules: BlendRule[];
  rules: BlendRule[];
}
function compile(parts: RigPart[], rules: BlendRule[]) {
  const sorted = parts.slice().sort((a, b) => (a.id < b.id ? -1 : 1));
  if (
    parts.length > 32 ||
    new Set(parts.map((p) => p.id)).size !== parts.length ||
    parts.some((p) => !p.artMesh?.enabled)
  )
    throw Error('UNMAPPED_REFERENCE shared blend owners');
  const shapes = sorted.flatMap((p) => (p.artMesh!.blendShapes ?? []).map((s) => ({ ...s, offsets: [] })));
  if (shapes.length > 1024 || new Set(shapes.map((s) => s.id)).size !== shapes.length)
    throw Error('AMBIGUOUS_MAPPING shared shape IDs');
  const localRules = sorted.flatMap((p) => p.artMesh!.constraints ?? []);
  return { owners: sorted.map((p) => p.id), shapes, localRules, rules };
}
function flattened(m: RigArtMesh, link: LinkedBlend) {
  return {
    ...m,
    linkedBlend: undefined,
    blendShapes: link.shapes,
    constraints: [...link.localRules, ...link.rules],
  };
}
export function validateLinks(parts: RigPart[], params: Set<string>) {
  const checked = new Set<string>();
  for (const p of parts) {
    const link = p.artMesh?.linkedBlend;
    if (!link || checked.has(p.id)) continue;
    if (
      !Array.isArray(link.owners) ||
      link.owners.length < 2 ||
      link.owners.length > 32 ||
      !link.rules?.length ||
      !link.owners.includes(p.id)
    )
      throw Error('Invalid shared blend owners');
    const owners = parts.filter((x) => link.owners.includes(x.id));
    if (owners.length !== link.owners.length) throw Error('UNMAPPED_REFERENCE missing shared owner');
    const data = JSON.stringify(compile(owners, link.rules));
    for (const owner of owners) {
      if (JSON.stringify(owner.artMesh?.linkedBlend) !== data)
        throw Error('UNMAPPED_REFERENCE stale blend inputs ' + owner.id);
      checked.add(owner.id);
    }
    checkRules(flattened(p.artMesh!, link), params);
  }
}
function sharedScope(parts: RigPart[]) {
  const current = parts[0].artMesh?.linkedBlend;
  const scope = parts.map((p) => p.id).sort();
  if (
    parts.some((p) => JSON.stringify(p.artMesh?.linkedBlend?.owners) !== JSON.stringify(current?.owners)) ||
    (current && JSON.stringify(current.owners) !== JSON.stringify(scope))
  )
    throw Error('LOCKED_TARGET shared owner scope');
  return current;
}
function installRules(parts: RigPart[], rules: BlendRule[], params: Set<string>) {
  const link = compile(parts, rules);
  checkRules(flattened(parts[0].artMesh!, link), params);
  for (const p of parts) {
    if (rules.length) p.artMesh!.linkedBlend = structuredClone(link);
    else delete p.artMesh!.linkedBlend;
  }
}

export function replaceSharedRules(parts: RigPart[], prefix: string, rules: BlendRule[], params: Set<string>) {
  const current = sharedScope(parts);
  installRules(parts, [...(current?.rules ?? []).filter((r) => !r.id.startsWith(prefix)), ...rules], params);
}

export function sharedRule(parts: RigPart[], id: string, rule: BlendRule | undefined, params: Set<string>) {
  const current = sharedScope(parts);
  const rules = (current?.rules ?? []).filter((b) => b.id !== id),
    before = current?.rules.find((b) => b.id === id);
  if (rule) rules.push(structuredClone(rule));
  else if (!before) throw Error('Unknown shared constraint');
  installRules(parts, rules, params);
  return before;
}
export function constrainedWeights(m: RigArtMesh, values: ParameterValues) {
  if (!m.linkedBlend) return localWeights(m, values);
  const evaluated = new Map(localWeights(flattened(m, m.linkedBlend), values).map((x) => [x.id, x]));
  return (m.blendShapes ?? []).map((s) => {
    const weight = evaluated.get(s.id);
    if (!weight) throw Error('UNMAPPED_REFERENCE ' + s.id);
    return weight;
  });
}
