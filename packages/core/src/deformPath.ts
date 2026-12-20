import { fixedIds, topologyHash } from './meshObservation.js';
import { formOwner, writeForm } from './formEdit.js';
import type { ModelingOperationAction } from './operationRegistry.js';
import type { ParameterValues, RigDocument } from './types.js';
type Point = { x: number; y: number };
export type Bezier = [Point, Point, Point, Point];
interface Anchor {
  id: string;
  segment?: number;
  ratio: number;
  along: number;
  normal: number;
  weight: number;
}
export interface DeformationPath {
  id: string;
  partId: string;
  order: number;
  rest: Bezier;
  segments?: Bezier[];
  hash?: string;
  anchors?: Anchor[];
  /** Derived offsets are recomputed after anchors, in vertex insertion order. */
  derived?: { id: string; parents: { id: string; weight: number }[] }[];
  poses: { id: string; inputs: ParameterValues; curve: Bezier; segments?: Bezier[]; layerId?: string }[];
}
function pathLayer(path: string, pose: string) {
  const id = 'path.' + path.length + '.' + path + '.' + pose;
  if (id.length > 80 || !/^[a-zA-Z0-9._-]+$/.test(id)) throw Error('Invalid path or pose id');
  return id;
}
function table([a, b, c, d]: Bezier) {
  // Test zeros of the exact quadratic derivative as well as sampled tangents.
  const derivative = (k: keyof Point) => [
    d[k] - 3 * c[k] + 3 * b[k] - a[k],
    2 * (c[k] - 2 * b[k] + a[k]),
    b[k] - a[k],
  ];
  const coeff = [derivative('x'), derivative('y')];
  for (const [u, v, w] of coeff) {
    const disc = v * v - 4 * u * w;
    const roots =
      Math.abs(u) < 1e-14 ? [-w / v] : [(-v + Math.sqrt(disc)) / (2 * u), (-v - Math.sqrt(disc)) / (2 * u)];
    if (roots.some((t) => t >= 0 && t <= 1 && coeff.every(([x, y, z]) => Math.abs((x * t + y) * t + z) < 1e-9)))
      throw Error('Degenerate path tangent');
  }
  let length = 0;
  const samples: Point[] = [];
  const nodes = Array.from({ length: 257 }, (_, i) => {
    const t = i / 256,
      u = 1 - t;
    const coord = (k: keyof Point) => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k];
    const delta = (k: keyof Point) =>
      3 * (u * u * (b[k] - a[k]) + 2 * u * t * (c[k] - b[k]) + t * t * (d[k] - c[k]));
    const x = coord('x'),
      y = coord('y'),
      dx = delta('x'),
      dy = delta('y'),
      n = Math.hypot(dx, dy);
    if (!Number.isFinite(n) || n < 1e-9) throw Error('Degenerate path tangent');
    if (i) length += Math.hypot(x - samples[i - 1].x, y - samples[i - 1].y);
    samples.push({ x, y });
    return { x, y, tx: dx / n, ty: dy / n, length };
  });
  if (length < 1e-6) throw Error('Zero length path');
  function at(r: number) {
    const s = length * r,
      i = Math.max(
        1,
        nodes.findIndex((p) => p.length >= s),
      ),
      a = nodes[i - 1],
      b = nodes[i];
    const t = (s - a.length) / (b.length - a.length || 1),
      mix = (x: number, y: number) => x + (y - x) * t;
    const dx = mix(a.tx, b.tx),
      dy = mix(a.ty, b.ty),
      n = Math.hypot(dx, dy);
    if (n < 1e-9) throw Error('Degenerate path tangent');
    return { x: mix(a.x, b.x), y: mix(a.y, b.y), tx: dx / n, ty: dy / n };
  }
  function nearest(v: Point) {
    let distance = Infinity,
      ratio = 0;
    for (let i = 1; i < nodes.length; i++) {
      const a = nodes[i - 1],
        b = nodes[i],
        x = b.x - a.x,
        y = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((v.x - a.x) * x + (v.y - a.y) * y) / (x * x + y * y || 1)));
      const h = Math.hypot(v.x - a.x - t * x, v.y - a.y - t * y);
      if (h < distance) {
        distance = h;
        ratio = (a.length + (b.length - a.length) * t) / length;
      }
    }
    const p = at(ratio),
      dx = v.x - p.x,
      dy = v.y - p.y;
    return { distance, ratio, along: dx * p.tx + dy * p.ty, normal: dy * p.tx - dx * p.ty };
  }
  return { at, nearest };
}
function chain(first: Bezier, rest: Bezier[] = []) {
  if (rest.length > 31) throw Error('BUDGET_EXCEEDED path segments');
  const segments = [first, ...rest];
  return segments.map((s, i) => {
    if (s.length !== 4 || s.some((v) => !Number.isFinite(v.x) || !Number.isFinite(v.y)))
      throw Error('Invalid control point');
    if (i && Math.hypot(s[0].x - segments[i - 1][3].x, s[0].y - segments[i - 1][3].y) > 1e-7)
      throw Error('Disconnected path segment ' + i);
    return table(s);
  });
}
export function checkPaths(doc: RigDocument) {
  const seen = new Set<string>();
  for (const path of doc.metadata?.deformationPaths ?? []) {
    const m = formOwner(doc, path.partId).artMesh;
    if (!path.id || seen.has(path.id) || (path.hash && path.hash !== topologyHash(m)))
      throw Error('UNMAPPED_REFERENCE path ' + path.id);
    seen.add(path.id);
    const segments = chain(path.rest, path.segments);
    const poseIds = new Set<string>();
    for (const p of path.poses) {
      if (poseIds.has(p.id) || chain(p.curve, p.segments).length !== segments.length)
        throw Error('Invalid path pose or segment count');
      poseIds.add(p.id);
      if (
        !Object.keys(p.inputs).length ||
        Object.keys(p.inputs).length > 3 ||
        Object.keys(p.inputs).some(
          (k) => !doc.parameters.some((d) => d.id === k && p.inputs[k] >= d.min && p.inputs[k] <= d.max),
        )
      )
        throw Error('Invalid path inputs');
      if (
        p.layerId &&
        (p.layerId !== pathLayer(path.id, p.id) ||
          !(Object.keys(p.inputs).length === 1
            ? m.blendShapes?.some((b) => b.id === p.layerId && p.inputs[b.parameter] === b.targetInput)
            : m.multiBindings?.some(
                (b) =>
                  b.layerId === p.layerId &&
                  b.keyforms.some((k) => b.parameters.every((axis) => k.inputs[axis] === p.inputs[axis])),
              )))
      )
        throw Error('Missing baked layer');
    }
    const order = new Map(m.vertices.map((v, i) => [v.id, i]));
    const seenIds = new Set((path.anchors ?? []).map((x) => x.id));
    for (const d of path.derived ?? []) {
      if (
        seenIds.has(d.id) ||
        !order.has(d.id) ||
        ![2, 3].includes(d.parents.length) ||
        d.parents.some(
          (q) =>
            !order.has(q.id) || order.get(q.id)! >= order.get(d.id)! || !Number.isFinite(q.weight) || q.weight < 0,
        ) ||
        Math.abs(d.parents.reduce((n, q) => n + q.weight, 0) - 1) > 1e-6
      )
        throw Error('UNMAPPED_REFERENCE derived path vertex');
      seenIds.add(d.id);
    }
    for (const a of path.anchors ?? [])
      if (
        !segments[a.segment ?? 0] ||
        !m.vertices.some((v) => v.id === a.id) ||
        ![a.ratio, a.weight, a.normal, a.along].every(Number.isFinite) ||
        a.weight < 0 ||
        a.weight > 1 ||
        a.ratio < 0 ||
        a.ratio > 1
      )
        throw Error('Invalid path anchor');
  }
}
export function deformPath(doc: RigDocument, id: string, a: Extract<ModelingOperationAction, { pathId: string }>) {
  const p = formOwner(doc, id),
    m = p.artMesh,
    paths = ((doc.metadata ??= {}).deformationPaths ??= []);
  const path = paths.find((x) => x.id === a.pathId);
  if (a.type === 'deform-path-create') {
    if (path || !a.pathId.trim()) throw Error('Duplicate or empty path');
    chain(a.rest, a.segments);
    paths.push({
      id: a.pathId,
      partId: id,
      rest: structuredClone(a.rest),
      segments: structuredClone(a.segments),
      order: a.order ?? 0,
      poses: [],
    });
    return { created: a.pathId };
  }
  if (!path || path.partId !== id) throw Error('Unknown path');
  checkPaths(doc);
  if (a.type === 'deform-path-unbind') {
    const layers = path.poses.flatMap((k) => (k.layerId ? [k.layerId] : []));
    if (!a.keepGenerated && m.constraints?.some((r) => r.shapeIds.some((s) => layers.includes(s))))
      throw Error('UNMAPPED_REFERENCE constrained path');
    if (!a.keepGenerated && m.multiBindings)
      m.multiBindings = m.multiBindings.filter((b) => !b.layerId || !layers.includes(b.layerId));
    if (!a.keepGenerated && m.blendShapes) m.blendShapes = m.blendShapes.filter((s) => !layers.includes(s.id));
    paths.splice(paths.indexOf(path), 1);
    return { removed: path.id };
  }
  if (a.type === 'deform-path-bind') {
    const ref = chain(path.rest, path.segments),
      fixed = fixedIds(doc, p);
    if (
      a.radius <= 0 ||
      (a.falloff ?? 1) <= 0 ||
      !a.vertexIds.length ||
      new Set(a.vertexIds).size !== a.vertexIds.length
    )
      throw Error('Invalid path binding');
    if (ref.length * a.vertexIds.length > 100000) throw Error('BUDGET_EXCEEDED path anchors');
    if (a.mask && Object.keys(a.mask).some((k) => !a.vertexIds.includes(k)))
      throw Error('UNMAPPED_REFERENCE mask');
    delete path.derived;
    path.hash = topologyHash(m);
    path.anchors = a.vertexIds.flatMap((id) => {
      const v = m.vertices.find((x) => x.id === id);
      if (!v) throw Error('Unknown vertex ' + id);
      const { distance, ...q } = ref
          .map((s, segment) => ({ ...s.nearest(v), segment }))
          .reduce((a, b) => (a.distance <= b.distance ? a : b)),
        mask = a.mask?.[id] ?? 1;
      if (mask < 0 || mask > 1) throw Error('Invalid mask');
      if (
        fixed.has(id) ||
        distance >= a.radius ||
        (a.fixEnds && ((q.segment === 0 && q.ratio === 0) || (q.segment === ref.length - 1 && q.ratio === 1)))
      )
        return [];
      return [{ id, ...q, weight: mask * (1 - distance / a.radius) ** (a.falloff ?? 1) }];
    });
    return { bound: path.anchors.length };
  }
  const pose = path.poses.find((k) => k.id === a.poseId);
  if (a.type === 'deform-path-update') {
    if (chain(a.curve, a.segments).length !== (path.segments?.length ?? 0) + 1)
      throw Error('Path segment count changed');
    if (!a.poseId.trim() || !Object.keys(a.inputs).length || Object.keys(a.inputs).length > 3)
      throw Error('One to three path axes required');
    if (pose && JSON.stringify(a.inputs) !== JSON.stringify(pose.inputs))
      throw Error('Unbind before changing inputs');
    if (pose) {
      pose.curve = structuredClone(a.curve);
      pose.segments = structuredClone(a.segments);
    } else
      path.poses.push({
        id: a.poseId,
        inputs: { ...a.inputs },
        curve: structuredClone(a.curve),
        segments: structuredClone(a.segments),
      });
    checkPaths(doc);
    return { pose: a.poseId };
  }
  if (!pose || !path.anchors?.length || path.hash !== topologyHash(m))
    throw Error('STALE_TOPOLOGY or unbound path');
  const curve = chain(pose.curve, pose.segments),
    layerId = pose.layerId ?? pathLayer(path.id, pose.id);
  const offsets = path.anchors.map((k) => {
    const q = curve[k.segment ?? 0].at(k.ratio),
      v = m.vertices.find((x) => x.id === k.id)!;
    return {
      vertexId: v.id,
      x: (q.x + q.tx * k.along - q.ty * k.normal - v.x) * k.weight,
      y: (q.y + q.ty * k.along + q.tx * k.normal - v.y) * k.weight,
    };
  });
  const byId = new Map(offsets.map((o) => [o.vertexId, o]));
  for (const d of path.derived ?? []) {
    const mix = (axis: 'x' | 'y') =>
      d.parents.reduce((sum, q) => sum + q.weight * (byId.get(q.id)?.[axis] ?? 0), 0);
    const o = { vertexId: d.id, x: mix('x'), y: mix('y') };
    offsets.push(o);
    byId.set(o.vertexId, o);
  }
  writeForm(doc, { partId: id, channel: 'offsets', inputs: pose.inputs, layerId }, offsets, !!pose.layerId);
  pose.layerId = layerId;
  const order = new Map<string, number>();
  for (const owner of paths)
    if (owner.partId === id) for (const k of owner.poses) if (k.layerId) order.set(k.layerId, owner.order);
  function reorder<T>(items: T[], identify: (v: T) => string) {
    const generated = items
      .filter((k) => order.has(identify(k)))
      .sort((x, y) => order.get(identify(x))! - order.get(identify(y))! || (identify(x) < identify(y) ? -1 : 1));
    let i = 0;
    return items.map((k) => (order.has(identify(k)) ? generated[i++] : k));
  }
  if (m.blendShapes) m.blendShapes = reorder(m.blendShapes, (s) => s.id);
  if (m.multiBindings) m.multiBindings = reorder(m.multiBindings, (b) => b.layerId ?? '');
  checkPaths(doc);
  return { layerId, vertices: offsets.length };
}
