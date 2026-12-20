import { evaluateDeformers, identityMatrix, invertMatrix, multiplyMatrices } from './evaluator.js';
import { defaultParameterValues } from './parameters.js';
import { frameAt, projector, inverseDelta } from './depthProjection.js';
import { writeForm } from './formEdit.js';
import { DEFAULT_TRANSFORM } from './types.js';
import { projectHeadXYMeshes } from './headXYQa.js';
import { fixedIds } from './meshObservation.js';
import type { ModelingOperation, ModelingOperationTarget } from './modelingOps.js';
import type { RigDocument, ParameterValues, RigDeformer } from './types.js';

type Action = Extract<
  ModelingOperation['action'],
  { type: 'parameter-edit' | 'parameter-key-edit' | 'arc-bake' | 'deformer-subtree' | 'glue-edit' }
>;
function parameterEdit(r: RigDocument, a: Extract<Action, { type: 'parameter-edit' }>) {
  const d = r.parameters.find((p) => p.id === a.parameterId),
    id = a.parameterId,
    to = a.newId ?? id;
  if (
    !d ||
    !to.trim() ||
    ['__proto__', 'constructor', 'prototype'].includes(to) ||
    (id !== to && r.parameters.some((p) => p.id === to))
  )
    throw Error('Unknown or duplicate parameter');
  const [lo, mid, hi] = a.range ?? [d.min, d.default, d.max];
  if (
    !(lo <= mid && mid <= hi && lo < hi) ||
    (d.min === d.default) !== (lo === mid) ||
    (d.default === d.max) !== (mid === hi)
  )
    throw Error('Invalid or incompatible one-sided range');
  const map = (v: number) => {
    if (!a.range) return v;
    const out =
      v === d.default
        ? mid
        : v < d.default
          ? mid + ((v - d.default) * (mid - lo)) / (d.default - d.min)
          : mid + ((v - d.default) * (hi - mid)) / (d.max - d.default);
    if (!Number.isFinite(out)) throw Error('UNSUPPORTED_FEATURE outside one-sided range');
    return out;
  };
  let count = 0;
  // Visit typed parameter fields only, never rename arbitrary IDs or strings.
  const walk = (value: unknown, field = ''): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const child of value) walk(child, field);
      return;
    }
    const obj = value as Record<string, unknown>;
    if (
      ['inputs', 'values', 'previewParams', 'parameterValues'].includes(field) &&
      Object.hasOwn(obj, id) &&
      typeof obj[id] === 'number'
    ) {
      if (id !== to && Object.hasOwn(obj, to)) throw Error('Parameter map collision');
      const v = map(obj[id]);
      delete obj[id];
      obj[to] = v;
      count++;
    }
    if (Array.isArray(obj.parameters) && obj.parameters.includes(id)) {
      if (to !== id && obj.parameters.includes(to)) throw Error('Parameter grid collision');
      obj.parameters = obj.parameters.map((k) => (k === id ? to : k));
      count++;
    }
    if (obj.Id === id && ['Parameters', 'Targets'].includes(field)) {
      obj.Id = to;
      count++;
      if (typeof obj.Value === 'number') {
        if (field === 'Parameters' && obj.Blend !== 'Overwrite') {
          if (obj.Blend === 'Multiply' && mid !== d.default)
            throw Error('UNSUPPORTED_FEATURE multiply expression');
          if (obj.Blend !== 'Multiply') obj.Value = map(d.default + obj.Value) - mid;
        } else obj.Value = map(obj.Value);
      }
    }
    if (obj.parameter === id) {
      obj.parameter = to;
      count++;
      for (const key of ['neutralInput', 'targetInput', 'open', 'closed'])
        if (typeof obj[key] === 'number') obj[key] = map(obj[key]);
      for (const list of [obj.keys, obj.curve])
        if (Array.isArray(list)) {
          const seen = new Set<number>();
          for (const k of list)
            if (typeof k.input === 'number') {
              k.input = map(k.input);
              if (!Number.isFinite(k.input) || seen.has(k.input)) throw Error('Key collision');
              seen.add(k.input);
            }
        }
      if (a.range && typeof obj.scale === 'number') {
        const scale = (hi - lo) / (d.max - d.min);
        if (Math.abs((d.default - d.min) * scale - (mid - lo)) > 1e-9 || mid !== d.default * scale)
          throw Error('UNSUPPORTED_FEATURE nonlinear driver remap');
        obj.scale =
          field === 'parameterOutput' || field === 'outputs' || field === 'mappings'
            ? obj.scale * scale
            : obj.scale / scale;
        for (const k of ['min', 'max', 'offset']) if (typeof obj[k] === 'number') obj[k] = map(obj[k]);
      }
    }
    for (const k of ['yawParameter', 'pitchParameter'])
      if (obj[k] === id) {
        obj[k] = to;
        count++;
        const cap = k === 'yawParameter' ? 'maxYaw' : 'maxPitch';
        if (a.range && typeof obj[cap] === 'number') obj[cap] = map(obj[cap]);
      }
    for (const [k, v] of Object.entries(obj)) walk(v, k);
  };
  const affected: string[] = [];
  if (id !== to || a.range) {
    for (const p of [...r.parts, ...(r.deformers ?? [])]) {
      const n = count;
      walk(p);
      if (n !== count) {
        if (
          p.locked ||
          r.symmetry?.protectedPartIds.includes(p.id) ||
          r.symmetry?.protectedDeformerIds.includes(p.id) ||
          !('drawOrder' in p ? a.allowPartIds : a.allowDeformerIds).includes(p.id)
        )
          throw Error('LOCKED_TARGET ' + p.id);
        affected.push(p.id);
      }
    }
    walk(r.physics);
    walk(r.glue);
    walk(r.tracking);
    walk(r.facialPresets);
    // Only model channels have damping and smoothing. Audio channels keep their own IDs and ranges.
    for (const { setting } of r.facialPresets?.motionSync?.profiles ?? []) {
      for (const rows of Object.values(setting)) {
        if (!Array.isArray(rows)) continue;
        for (const row of rows) {
          if (row.Id !== id || typeof row.Damper !== 'number' || typeof row.Smooth !== 'number') continue;
          Object.assign(row, { Id: to, Min: lo, Max: hi });
          count++;
        }
      }
    }
    walk(r.metadata?.deformationPaths);
    walk(r.metadata?.phonemeReferences);
    walk(r.metadata?.previewParams, 'previewParams');
  }
  Object.assign(d, { id: to, min: lo, default: mid, max: hi });
  if (a.label !== undefined) d.label = a.label;
  if (a.group !== undefined) d.group = a.group;
  return { compatibility: { [id]: to }, referencesUpdated: count, affected };
}

function tree(
  r: RigDocument,
  a: Extract<Action, { type: 'deformer-subtree' }>,
  target: ModelingOperationTarget,
  poses: ParameterValues[],
) {
  const all = r.deformers ?? [],
    root = all.find((d) => d.id === a.deformerId);
  if (
    !root ||
    root.locked ||
    r.symmetry?.protectedDeformerIds.includes(root.id) ||
    !target.deformerIds?.includes(root.id)
  )
    throw Error('LOCKED_TARGET deformer');
  const nodes = [root];
  for (const n of nodes)
    for (const d of all)
      if (d.parentId === n.id) {
        if (nodes.includes(d)) throw Error('DEPENDENCY_CYCLE ' + d.id);
        nodes.push(d);
      }
  const ids = nodes.map((x) => x.id),
    parent = all.find((x) => x.id === a.parentId);
  if (a.parentId && (!parent || ids.includes(a.parentId)))
    throw Error('DEPENDENCY_CYCLE ' + ids.join(' -> ') + ' -> ' + a.parentId);
  const refs = r.parts.filter(
    (p) =>
      (p.deformerId && ids.includes(p.deformerId)) ||
      p.artMesh?.skinning?.joints.some((j) => ids.includes(j.deformerId)) ||
      nodes.some((d) => d.targetPartIds?.includes(p.id)),
  );
  // Descendant parts inherit their parent's world motion even without a direct assignment.
  for (const owner of refs)
    for (const p of r.parts) if (p.parentId === owner.id && !refs.includes(p)) refs.push(p);
  if (a.external === 'duplicate' && a.mode !== 'clone')
    throw Error('UNSUPPORTED_FEATURE duplicate requires clone');
  const drivers = r.physics.chains.filter((c) => c.targetDeformerIds?.some((id) => ids.includes(id)));
  if (a.external === 'reject' && (refs.length || drivers.length)) throw Error('UNMAPPED_REFERENCE external');
  if (a.mode === 'clone') {
    if (!a.prefix) throw Error('Missing ID prefix');
    const map = Object.fromEntries(ids.map((id) => [id, a.prefix + id]));
    if (all.some((d) => Object.values(map).includes(d.id))) throw Error('Duplicate deformer');
    const copies = new Map<string, string>(),
      clonedGlue: string[] = [],
      clonedChains: string[] = [];
    if (a.external === 'duplicate') {
      for (const p of refs) {
        if (!target.partIds?.includes(p.id) || p.locked || r.symmetry?.protectedPartIds.includes(p.id))
          throw Error('LOCKED_TARGET ' + p.id);
        if (
          r.metadata?.deformationPaths?.some((x) => x.partId === p.id) ||
          r.symmetry?.links.some((l) => l.targetId === p.id || l.sourceId === p.id)
        )
          throw Error('UNMAPPED_REFERENCE generated or symmetry ' + p.id);
        const id = a.prefix + p.id;
        if (r.parts.some((x) => x.id === id)) throw Error('Duplicate part ' + id);
        copies.set(p.id, id);
      }
      const remap = (id: string) => copies.get(id) ?? id;
      const def = (id: string) => (Object.hasOwn(map, id) ? map[id] : id);
      for (const p of refs) {
        const item = structuredClone(p);
        item.id = remap(p.id);
        if (item.parentId) item.parentId = remap(item.parentId);
        if (item.deformerId) item.deformerId = def(item.deformerId);
        if (item.clip?.maskPartId) item.clip.maskPartId = remap(item.clip.maskPartId);
        if (item.clip?.maskPartIds) item.clip.maskPartIds = item.clip.maskPartIds.map(remap);
        if (item.clippingBaseId) item.clippingBaseId = remap(item.clippingBaseId);
        if (item.rasterMaskPartId) item.rasterMaskPartId = remap(item.rasterMaskPartId);
        const link = item.artMesh?.linkedBlend;
        if (link) {
          if (link.owners.some((k) => !copies.has(k)))
            throw Error('UNMAPPED_REFERENCE external blend peer ' + p.id);
          link.owners = link.owners.map(remap);
        }
        const skin = item.artMesh?.skinning;
        if (skin) {
          for (const j of skin.joints) j.deformerId = def(j.deformerId);
          for (const list of Object.values(skin.vertexWeights))
            for (const w of list) w.deformerId = def(w.deformerId);
        }
        r.parts.push(item);
      }
      for (const g of [...(r.glue ?? [])]) {
        if (!copies.has(g.partAId) && !copies.has(g.partBId)) continue;
        const id = a.prefix + g.id;
        if (!copies.has(g.partAId) || !copies.has(g.partBId) || r.glue!.some((x) => x.id === id))
          throw Error('UNMAPPED_REFERENCE stitch ' + g.id);
        const copy = { ...structuredClone(g), id, partAId: remap(g.partAId), partBId: remap(g.partBId) };
        delete copy.sourceCandidateId;
        for (const s of copy.blendShapes ?? []) s.glueId = id;
        r.glue!.push(copy);
        clonedGlue.push(id);
      }
      for (const c of [...r.physics.chains]) {
        if (!drivers.includes(c) && !c.targetPartIds.some((id) => copies.has(id))) continue;
        const id = a.prefix + c.id;
        if (c.parameterOutput || c.xpbd?.spatial?.outputs?.length || r.physics.chains.some((x) => x.id === id))
          throw Error('UNMAPPED_REFERENCE chain ' + c.id);
        const clone = structuredClone(c);
        clone.id = id;
        clone.targetPartIds = c.targetPartIds.filter((k) => copies.has(k)).map(remap);
        clone.targetDeformerIds = c.targetDeformerIds?.filter((k) => ids.includes(k)).map(def);
        r.physics.chains.push(clone);
        clonedChains.push(id);
      }
    }
    for (const d of nodes)
      all.push({
        ...structuredClone(d),
        id: map[d.id],
        parentId: d === root ? (a.parentId === undefined ? d.parentId : a.parentId) : map[d.parentId!],
        targetPartIds: (d.targetPartIds ?? []).flatMap((id) => (copies.has(id) ? [copies.get(id)!] : [])),
      });
    return { idMap: map, partIdMap: Object.fromEntries(copies), clonedGlue, clonedChains };
  }
  if (
    nodes.some(
      (n) => n.locked || r.symmetry?.protectedDeformerIds.includes(n.id) || !target.deformerIds?.includes(n.id),
    ) ||
    refs.some((p) => p.locked || r.symmetry?.protectedPartIds.includes(p.id) || !target.partIds?.includes(p.id))
  )
    throw Error('LOCKED_TARGET subtree dependencies');
  if (a.mode === 'delete') {
    if (
      refs.length ||
      drivers.length ||
      r.symmetry?.links.some((l) => ids.includes(l.sourceId) || ids.includes(l.targetId))
    )
      throw Error('UNMAPPED_REFERENCE subtree');
    r.deformers = all.filter((x) => !ids.includes(x.id));
    return { removed: ids };
  }
  if (a.mode === 'merge') {
    if (
      !parent ||
      parent.locked ||
      !target.deformerIds?.includes(parent.id) ||
      drivers.length ||
      refs.some((p) => p.artMesh?.skinning) ||
      r.symmetry
    )
      throw Error('UNMAPPED_REFERENCE merge');
    const data = ({ id, name, targetPartIds, ...rest }: RigDeformer) => JSON.stringify(rest);
    if (data(root) !== data(parent)) throw Error('UNSUPPORTED_FEATURE nonidentical transforms');
    for (const p of refs) if (p.deformerId === root.id) p.deformerId = parent.id;
    for (const n of nodes) if (n.parentId === root.id) n.parentId = parent.id;
    parent.targetPartIds = [...new Set([...(parent.targetPartIds ?? []), ...(root.targetPartIds ?? [])])];
    r.deformers = all.filter((x) => x !== root);
    return { idMap: { [root.id]: parent.id } };
  }
  const defaults = defaultParameterValues(r),
    samples = [{ ...defaults, ...a.pose }, ...poses];
  const projected = samples.map((v) => projectHeadXYMeshes(r, refs, v).mesh);
  const before = samples.map((v) => evaluateDeformers(all, v).get(root.id)!);
  const base = parent ? evaluateDeformers(all, samples[0]).get(parent.id) : undefined;
  const b = base?.matrix ?? identityMatrix(),
    t = before[0];
  const nonlinear = !!(t.warp || t.sharedWarps?.length || base?.warp || base?.sharedWarps?.length);
  if (
    (nonlinear && !a.correctionLayer) ||
    !t.visible ||
    (base && !base.visible) ||
    Math.abs(b.a * b.d - b.b * b.c) < 1e-9
  )
    throw Error('UNSUPPORTED_FEATURE warp or singular parent');
  let m = multiplyMatrices(invertMatrix(b), t.matrix);
  let helperId: string | undefined;
  root.parentId = parent?.id ?? null;
  if (Math.abs(m.a * m.c + m.b * m.d) > 1e-7) {
    if (!a.compensatorId?.trim() || all.some((d) => d.id === a.compensatorId))
      throw Error('UNSUPPORTED_FEATURE shear needs a unique compensatorId');
    // Factor the local linear map into two ordinary rotate/scale nodes.
    // The outer axes diagonalize M M^T. The inner basis is then orthogonal.
    const angle = 0.5 * Math.atan2(2 * (m.a * m.b + m.c * m.d), m.a * m.a + m.c * m.c - m.b * m.b - m.d * m.d);
    const c = Math.cos(angle),
      s = Math.sin(angle);
    const scaleX = Math.hypot(c * m.a + s * m.b, c * m.c + s * m.d),
      scaleY = Math.hypot(c * m.b - s * m.a, c * m.d - s * m.c);
    if (Math.min(scaleX, scaleY) < 0.001) throw Error('UNSUPPORTED_FEATURE singular basis');
    helperId = a.compensatorId;
    const outer = { a: c * scaleX, b: s * scaleX, c: -s * scaleY, d: c * scaleY, e: 0, f: 0 };
    all.push({
      id: helperId,
      name: 'Parent compensation',
      kind: 'group',
      visible: true,
      parentId: root.parentId,
      origin: { x: 0, y: 0 },
      transform: { ...DEFAULT_TRANSFORM, scaleX, scaleY, rotation: (angle * 180) / Math.PI },
      targetPartIds: [],
    });
    root.parentId = helperId;
    m = multiplyMatrices(invertMatrix(outer), m);
  }
  const sx = Math.hypot(m.a, m.b),
    sy = (m.a * m.d - m.b * m.c) / sx;
  if (sx < 0.001 || sy < 0.001) throw Error('UNSUPPORTED_FEATURE singular transform');
  const { x, y } = root.origin;
  const next = {
    x: m.e - x + m.a * x + m.c * y,
    y: m.f - y + m.b * x + m.d * y,
    rotation: (Math.atan2(m.b, m.a) * 180) / Math.PI,
    scaleX: sx,
    scaleY: sy,
    opacity: t.opacity / (base?.opacity ?? 1),
  };
  for (const k of Object.keys(next) as (keyof typeof next)[]) root.transform[k] += next[k] - t.pose[k];
  const errors = samples.map((v, i) => {
    const state = evaluateDeformers(all, v).get(root.id)!;
    return Math.max(
      Math.abs(state.opacity - before[i].opacity),
      ...(['a', 'b', 'c', 'd', 'e', 'f'] as const).map((k) => Math.abs(state.matrix[k] - before[i].matrix[k])),
    );
  });
  if (!Number.isFinite(errors[0]) || errors[0] > 1e-6)
    throw Error('QA_REGRESSION cannot preserve parent transform');
  const corrected: string[] = [];
  if (nonlinear) {
    const frame = frameAt(r, samples[0]);
    const inputs = Object.fromEntries(Object.entries(a.pose ?? {}).filter(([k, v]) => v !== defaults[k]));
    for (const part of refs) {
      if (part.kind === 'group') continue;
      const xy = projected[0].get(part.id),
        mesh = part.artMesh;
      if (
        !xy ||
        !mesh?.enabled ||
        part.artPaths?.length ||
        mesh.linkedBlend ||
        r.glue?.some((g) => [g.partAId, g.partBId].includes(part.id))
      )
        throw Error('UNMAPPED_REFERENCE nonlinear parent ' + part.id);
      const view = projector(r, part, frame);
      const offsets = view.vertices
        .map((v, i) => inverseDelta(v, view.project, { x: xy[2 * i], y: xy[2 * i + 1] }))
        .filter((o) => Math.hypot(o.x, o.y) > 1e-8);
      if (!offsets.length) continue;
      const layerId = a.correctionLayer!;
      if (
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(layerId) ||
        [...(mesh.bindings ?? []), ...(mesh.multiBindings ?? [])].some((b) => b.layerId === layerId) ||
        mesh.blendShapes?.some((s) => s.id === layerId)
      )
        throw Error('LOCKED_TARGET nonlinear correction layer');
      if (Object.keys(inputs).length)
        writeForm(r, { partId: part.id, inputs, layerId, channel: 'offsets' }, offsets);
      else {
        const fixed = fixedIds(r, part),
          driver = r.parameters.find((d) => d.min < d.max);
        if (!driver || offsets.some((o) => fixed.has(o.vertexId)))
          throw Error('LOCKED_TARGET nonlinear neutral correction');
        (mesh.bindings ??= []).push({
          parameter: driver.id,
          additive: true,
          layerId,
          keys: [driver.min, driver.max].map((input) => ({ input, offsets: structuredClone(offsets) })),
        });
      }
      corrected.push(part.id);
    }
  }
  const worldErrors = samples.map((v, i) => {
    const next = projectHeadXYMeshes(r, refs, v).mesh;
    let max = 0;
    for (const part of refs) {
      const x = projected[i].get(part.id),
        y = next.get(part.id);
      if (!x && !y) continue;
      if (!x || !y || x.length !== y.length) throw Error('QA_REGRESSION lost ' + part.id);
      for (let k = 0; k < x.length; k += 2) max = Math.max(max, Math.hypot(x[k] - y[k], x[k + 1] - y[k + 1]));
    }
    return max;
  });
  if (!worldErrors.every(Number.isFinite) || worldErrors[0] > 0.001) throw Error('QA_REGRESSION world position');
  return { errors, worldErrors, helperId, corrected, affected: refs.map((p) => p.id) };
}

export function structure(
  r: RigDocument,
  a: Action,
  target: ModelingOperationTarget,
  poses: ParameterValues[] = [],
) {
  if (a.type === 'parameter-edit') return parameterEdit(r, a);
  if (a.type === 'deformer-subtree') return tree(r, a, target, poses);
  if (a.type === 'glue-edit') {
    const g = r.glue?.find((x) => x.id === a.glueId);
    if (!g || g.mode !== 'stitch') throw Error('Missing stitch');
    const owners = [g.partAId, g.partBId].map((id) => r.parts.find((p) => p.id === id));
    for (const p of owners)
      if (!p || p.locked || r.symmetry?.protectedPartIds.includes(p.id) || !target.partIds?.includes(p.id))
        throw Error('LOCKED_TARGET stitch');
    const pairs = (g.vertexPairs ?? []).filter((p) => !a.remove?.some(([x, y]) => p.a === x && p.b === y));
    for (const [x, y] of a.remove ?? [])
      if (!g.vertexPairs?.some((p) => p.a === x && p.b === y)) throw Error('UNMAPPED_REFERENCE stitch removal');
    for (const { pin, ...p } of a.pairs) {
      const i = pairs.findIndex((k) => k.a === p.a && k.b === p.b);
      if (i < 0) pairs.push({ ...p });
      else Object.assign(pairs[i], p);
      const item = i < 0 ? pairs[pairs.length - 1] : pairs[i];
      if (pin === 'release') delete item.pin;
      else if (pin) item.pin = pin;
      if ((item.influence ?? 1) < 0 || (item.influence ?? 1) > 1) throw Error('Invalid influence');
      if ([item.restDx, item.restDy].some((x) => x !== undefined && (!Number.isFinite(x) || Math.abs(x) > 4096)))
        throw Error('Invalid rest offset');
    }
    for (const k of ['a', 'b'] as const)
      if (new Set(pairs.map((p) => p[k])).size !== pairs.length)
        throw Error('AMBIGUOUS_MAPPING duplicate stitch endpoint');
    const s = a.smoothing ?? 0,
      f = a.falloff ?? 0;
    if ([s, f, a.strength ?? g.strength].some((x) => x < 0 || x > 1) || pairs.length > 256)
      throw Error('Invalid stitch settings');
    const w = pairs.map((p) => p.weight ?? g.weightB / (g.weightA + g.weightB || 1));
    for (const [i, p] of pairs.entries()) {
      for (const [j, v] of [p.a, p.b].entries()) {
        const part = owners[j]!;
        if (
          !part.artMesh?.vertices.some((x) => x.id === v) ||
          (fixedIds(r, part).has(v) && (p.pin ? (p.pin === 'a' ? 0 : 1) : w[i]) !== j)
        )
          throw Error('LOCKED_TARGET or unknown stitch ' + v);
      }
      if (w[i] < 0 || w[i] > 1) throw Error('Invalid weight');
      if (s || f)
        p.weight =
          0.5 +
          ((1 - s) * w[i] + (s * ((w[i - 1] ?? w[i]) + (w[i + 1] ?? w[i]))) / 2 - 0.5) *
            (1 - f * Math.abs((2 * i) / Math.max(1, pairs.length - 1) - 1));
      for (const [j, v] of [p.a, p.b].entries())
        if (fixedIds(r, owners[j]!).has(v) && (p.pin ? (p.pin === 'a' ? 0 : 1) : (p.weight ?? w[i])) !== j)
          throw Error('LOCKED_TARGET smoothed stitch');
    }
    g.vertexPairs = pairs;
    g.strength = a.strength ?? g.strength;
    return { pairs: pairs.length };
  }
  const deformer = a.type === 'parameter-key-edit' && a.ownerKind === 'deformer';
  const p = deformer ? r.deformers?.find((x) => x.id === a.ownerId) : r.parts.find((p) => p.id === a.ownerId),
    d = r.parameters.find((x) => x.id === a.parameterId);
  if (
    !p ||
    !(deformer ? target.deformerIds : target.partIds)?.includes(p.id) ||
    p.locked ||
    (deformer ? r.symmetry?.protectedDeformerIds : r.symmetry?.protectedPartIds)?.includes(p.id) ||
    !d
  )
    throw Error('LOCKED_TARGET or missing owner');
  const bindings = (p.bindings ??= []);
  if (a.type === 'parameter-key-edit') {
    if (a.input < d.min || a.input > d.max) throw Error('Input out of range');
    let b = bindings.find((b) => b.parameter === d.id && b.property === a.property);
    if (!b) {
      b = { parameter: d.id, property: a.property, keys: [] };
      bindings.push(b);
    }
    if (a.rebind) {
      const to = r.parameters.find((x) => x.id === a.rebind);
      if (
        !to ||
        a.input < to.min ||
        a.input > to.max ||
        bindings.some((k) => k.property === a.property && k.parameter === to.id) ||
        b.keys.some((k) => k.input < to.min || k.input > to.max)
      )
        throw Error('Key collision');
      b.parameter = to.id;
    }
    const i = b.keys.findIndex((k) => k.input === a.input);
    if (a.value === null) {
      if (i < 0) throw Error('Missing key');
      b.keys.splice(i, 1);
      if (!b.keys.length) bindings.splice(bindings.indexOf(b), 1);
    } else if (i < 0) b.keys.push({ input: a.input, value: a.value });
    else b.keys[i].value = a.value;
    b.keys.sort((x, y) => x.input - y.input);
    return { keys: b.keys.length };
  }
  if (
    !(a.radius > 0 && a.tolerance > 0) ||
    bindings.some((b) => b.parameter === d.id && ['x', 'y'].includes(b.property))
  )
    throw Error('Invalid arc or existing binding');
  const [start, end] = a.angles,
    sign = a.direction === 'cw' ? 1 : -1;
  const sweep = (x: number, y: number) => sign * ((((sign * (y - x)) % 360) + 360) % 360 || 360);
  const middle = a.midpoint ?? start + sweep(start, end) / 2;
  const first = sweep(start, middle),
    last = sweep(middle, end);
  if (a.speedTolerance !== undefined && (!a.periodic || a.speedTolerance <= 0))
    throw Error('Invalid periodic speed tolerance');
  const n = Math.max(
    a.speedTolerance
      ? Math.ceil((2 * a.radius * ((Math.abs(first) * Math.PI) / 180) ** 2) / ((d.max - d.min) * a.speedTolerance))
      : 1,
    Math.ceil(
      ((Math.max(Math.abs(first), Math.abs(last)) * Math.PI) / 180) * Math.sqrt(a.radius / (8 * a.tolerance)),
    ),
  );
  if (n > 1024) throw Error('BUDGET_EXCEEDED arc keys');
  const points = Array.from({ length: 2 * n + 1 }, (_, i) => {
    const rad = ((start + first * Math.min(1, i / n) + last * Math.max(0, i / n - 1)) * Math.PI) / 180;
    return {
      input: d.min + ((d.max - d.min) * i) / (2 * n),
      x: a.center[0] + a.radius * Math.cos(rad),
      y: a.center[1] + a.radius * Math.sin(rad),
    };
  });
  const [u, v] = points,
    w = points.at(-2)!,
    z = points.at(-1)!;
  const gap = Math.hypot(z.x - u.x, z.y - u.y),
    speedGap = Math.hypot(v.x - u.x - z.x + w.x, v.y - u.y - z.y + w.y) / (v.input - u.input);
  if (
    a.periodic &&
    (gap > a.tolerance || Math.abs(first - last) > 1e-6 || speedGap > (a.speedTolerance ?? Infinity))
  )
    throw Error('Discontinuous periodic arc');
  for (const property of ['x', 'y'] as const)
    bindings.push({
      property,
      parameter: d.id,
      interpolation: 'linear',
      additive: true,
      keys: points.map((p) => ({ input: p.input, value: p[property] })),
    });
  return {
    gap,
    speedGap,
    keys: points.length,
    errorBound: (a.radius * ((Math.max(Math.abs(first), Math.abs(last)) * Math.PI) / 180 / n) ** 2) / 8,
  };
}
