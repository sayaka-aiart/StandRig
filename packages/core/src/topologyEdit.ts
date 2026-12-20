import { isValidArtMesh } from './artMesh.js';
import { projectHeadXYMeshes } from './headXYQa.js';
import { dependencies, fixedIds, meshEdges, topologyHash } from './meshObservation.js';
import { defaultParameterValues } from './parameters.js';
import type { ModelingOperationAction } from './operationRegistry.js';
import type { RigArtMesh, RigDocument, RigPart, ParameterValues } from './types.js';

type Action = Extract<ModelingOperationAction, { expectedTopologyHash: string }>;
export function isTopology(a: ModelingOperationAction): a is Action {
  return 'expectedTopologyHash' in a;
}
export function meshKeys(m: RigArtMesh) {
  return [
    ...(m.bindings ?? []).flatMap((b) => b.keys),
    ...(m.multiBindings ?? []).flatMap((b) => b.keyforms),
    ...(m.blendShapes ?? []),
  ];
}
function check(ok: unknown, msg: string): asserts ok {
  if (!ok) throw Error('INVALID_TOPOLOGY ' + msg);
}
const edgeId = (a: number, b: number) => [Math.min(a, b), Math.max(a, b)].join(',');
function faces(m: RigArtMesh) {
  return Array.from({ length: m.triangles.length / 3 }, (_, i) => m.triangles.slice(i * 3, i * 3 + 3));
}
function preservationSamples(old: RigArtMesh, poses: ParameterValues[]) {
  const samples = [
    {},
    ...poses,
    ...(old.bindings ?? []).flatMap((b) => b.keys.map((k) => ({ [b.parameter]: k.input }))),
    ...(old.multiBindings ?? []).flatMap((b) => b.keyforms.map((k) => k.inputs)),
    ...(old.blendShapes ?? []).map((b) => ({ [b.parameter]: b.targetInput })),
  ];
  if (samples.length > 2048) throw Error('BUDGET_EXCEEDED poses ' + samples.length);

  return samples;
}

// In a consistently wound planar mesh, a boundary vertex has exactly one
// outgoing boundary edge. Multiple fans touching at a point are non-manifold.
function validatePlanar(m: RigArtMesh, seen: Set<string>) {
  const starts = new Set<string>();
  for (const edge of seen) {
    const [u, v] = edge.split(',');
    if (seen.has(v + ',' + u)) continue;
    check(!starts.has(u), 'non-manifold boundary vertex ' + u);
    starts.add(u);
  }
  const ts = faces(m);
  for (const [x, y] of [
    ['x', 'y'],
    ['u', 'v'],
  ] as const) {
    const v = m.vertices;
    const boxes = ts
      .map((ids, i) => {
        const xs = ids.map((j) => v[j][x]),
          ys = ids.map((j) => v[j][y]);
        return { ids, i, l: Math.min(...xs), r: Math.max(...xs), t: Math.min(...ys), b: Math.max(...ys) };
      })
      .sort((a, b) => a.l - b.l);
    const outside = (a: number[], b: number[]) =>
      a.some((id, k) => {
        const p = v[id],
          q = v[a[(k + 1) % 3]];
        return b.every((j) => (q[x] - p[x]) * (v[j][y] - p[y]) - (q[y] - p[y]) * (v[j][x] - p[x]) <= 0);
      });
    let budget = 12000000;
    for (let i = 0; i < boxes.length; i++) {
      const a = boxes[i];
      for (let j = i + 1; j < boxes.length && boxes[j].l < a.r; j++) {
        if (--budget < 0) throw Error('BUDGET_EXCEEDED face overlap checks');
        const b = boxes[j];
        if (b.t >= a.b || a.t >= b.b) continue;
        if (a.ids.filter((id) => b.ids.includes(id)).length === 2) continue;
        check(
          outside(a.ids, b.ids) || outside(b.ids, a.ids),
          'intersecting ' + x + ' faces ' + a.i + ' and ' + b.i,
        );
      }
    }
  }
}
export function validateTopology(m: RigArtMesh) {
  if (m.vertices.length > 20000 || m.triangles.length > 120000) throw Error('BUDGET_EXCEEDED mesh');
  check(isValidArtMesh(m), 'invalid mesh');
  const seen = new Set<string>();
  for (const [i, t] of faces(m).entries()) {
    const [a, b, c] = t.map((j) => m.vertices[j]);
    check((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0, 'winding ' + i);
    check((b.u - a.u) * (c.v - a.v) - (b.v - a.v) * (c.u - a.u) > 0, 'UV winding ' + i);
    t.forEach((v, j) => {
      const k = v + ',' + t[(j + 1) % 3];
      check(!seen.has(k), 'duplicate directed edge ' + k);
      seen.add(k);
    });
  }
  validatePlanar(m, seen);
}
function boundary(ts: number[][]) {
  const edges = new Set<string>();
  for (const t of ts)
    t.forEach((a, i) => {
      const b = t[(i + 1) % 3];
      if (!edges.delete(b + ',' + a)) edges.add(a + ',' + b);
    });
  return [...edges].sort().join('|');
}
export function topologyEdit(rig: RigDocument, p: RigPart, a: Action, poses: ParameterValues[] = []) {
  const old = p.artMesh;
  check(old?.enabled, 'missing mesh');
  if (topologyHash(old) !== a.expectedTopologyHash) throw Error('STALE_TOPOLOGY ' + p.id);
  validateTopology(old);
  const paths = (rig.metadata?.deformationPaths ?? []).filter((x) => x.partId === p.id && x.hash);
  for (const path of paths)
    if (path.hash !== a.expectedTopologyHash) throw Error('STALE_TOPOLOGY path ' + path.id);
  if (old.vertices.length > 20000 || old.triangles.length > 120000) throw Error('BUDGET_EXCEEDED mesh');
  const m = structuredClone(old),
    fixed = fixedIds(rig, p),
    keys = meshKeys(m);
  const originalIds = new Set(old.vertices.map((v) => v.id));
  if (
    Object.keys(m).some(
      (k) =>
        ![
          'version',
          'enabled',
          'generator',
          'vertices',
          'triangles',
          'bindings',
          'multiBindings',
          'blendShapes',
          'skinning',
          'constraints',
          'linkedBlend',
          'refinements',
        ].includes(k),
    )
  )
    throw Error('UNMAPPED_REFERENCE ' + Object.keys(m).join(','));
  for (const k of keys)
    if (new Set(k.offsets.map((o) => o.vertexId)).size !== k.offsets.length)
      throw Error('AMBIGUOUS_MAPPING duplicate offsets');
  const stitches = new Set<string>();
  for (const g of rig.glue ?? [])
    for (const side of ['a', 'b'] as const)
      if ((side === 'a' ? g.partAId : g.partBId) === p.id)
        for (const pair of g.vertexPairs ?? []) {
          if (!originalIds.has(pair[side])) throw Error('UNMAPPED_REFERENCE ' + g.id);
          stitches.add(pair[side]);
        }
  const skin = m.skinning;
  if (skin) {
    const ids = new Set(skin.joints.map((j) => j.deformerId));
    for (const v of old.vertices)
      if (!Object.hasOwn(skin.vertexWeights, v.id)) throw Error('UNMAPPED_REFERENCE skinning ' + v.id);
    if (
      [...ids].some((id) => !rig.deformers?.some((d) => d.id === id)) ||
      Object.entries(skin.vertexWeights).some(
        ([id, w]) =>
          !originalIds.has(id) ||
          w.some((x) => !ids.has(x.deformerId)) ||
          Math.abs(w.reduce((s, x) => s + x.weight, 0) - 1) > 1e-6,
      )
    )
      throw Error('UNMAPPED_REFERENCE skinning');
  }
  let triangles = faces(m),
    referencesUpdated = 0;
  const sources: {
    index: number;
    face: number;
    indices: number[];
    weights: number[];
    fixed: boolean;
    fixedParents: number;
  }[] = [];
  function add(indices: number[], weights: number[], face: number, onBoundary = false) {
    const index = m.vertices.length;
    if (index >= 20000 || keys.length * (sources.length + 1) > 1000000)
      throw Error('BUDGET_EXCEEDED vertices or keys');
    const vs = indices.map((i) => m.vertices[i]);
    const mix = (f: (i: number) => number) => weights.reduce((v, w, i) => v + w * f(i), 0);
    let id = 'edit-' + index;
    while (originalIds.has(id)) id += 'x';
    const x = mix((i) => vs[i].x),
      y = mix((i) => vs[i].y);
    check(!m.vertices.some((v) => Math.hypot(x - v.x, y - v.y) < 1e-7), 'duplicate vertex');
    m.vertices.push({ id, x, y, u: mix((i) => vs[i].u), v: mix((i) => vs[i].v) });
    for (const k of keys) {
      const ds = vs.map((v) => k.offsets.find((o) => o.vertexId === v.id));
      if (!ds.some(Boolean)) continue;
      k.offsets.push({ vertexId: id, x: mix((i) => ds[i]?.x ?? 0), y: mix((i) => ds[i]?.y ?? 0) });
      referencesUpdated++;
    }
    if (skin) {
      const w = new Map<string, number>();
      vs.forEach((v, i) =>
        skin.vertexWeights[v.id].forEach((j) =>
          w.set(j.deformerId, (w.get(j.deformerId) ?? 0) + weights[i] * j.weight),
        ),
      );
      const sum = [...w.values()].reduce((s, x) => s + x, 0);
      skin.vertexWeights[id] = [...w]
        .filter(([, x]) => x > 0)
        .map(([deformerId, x]) => ({ deformerId, weight: x / sum }));
      referencesUpdated++;
    }
    const fixedParents = vs.filter((v) => fixed.has(v.id)).length;
    if (fixedParents === vs.length) {
      const q = (m.generator.quality ??= {});
      (q.lockedVertexIds ??= []).push(id);
      if (vs.every((v) => q.pinnedVertexIds?.includes(v.id))) q.pinnedVertexIds!.push(id);
    }
    if (onBoundary) m.generator.quality?.boundaryVertexIds?.push(id);
    sources.push({ index, face, indices, weights, fixed: fixedParents === vs.length, fixedParents });
    return index;
  }
  function split(u: number, v: number, t: number) {
    check(Number.isInteger(u) && Number.isInteger(v) && u !== v && t > 0 && t < 1, 'edge or t');
    const fs = triangles.flatMap((f, i) => (f.includes(u) && f.includes(v) ? [i] : []));
    check(fs.length === 1 || fs.length === 2, 'missing or non-manifold edge');
    const n = add([u, v], [1 - t, t], fs[0], fs.length === 1);
    (m.refinements ??= []).push({
      index: n,
      edge: [u, v],
      t,
      parents: fs.map((face) => ({ face, original: triangles[face] as [number, number, number] })),
    });
    for (const i of fs) {
      const f = triangles[i],
        j = f.findIndex((x, k) => [u, v].includes(x) && [u, v].includes(f[(k + 1) % 3]));
      const [a, b, c] = [f[j], f[(j + 1) % 3], f[(j + 2) % 3]];
      triangles[i] = [a, n, c];
      triangles.push([n, b, c]);
    }
  }
  function insert(face: number, w: number[]) {
    const f = triangles[face];
    check(
      f &&
        Number.isInteger(face) &&
        w.length === 3 &&
        w.every((x) => x >= 0 && x < 1) &&
        Math.abs(w.reduce((s, x) => s + x, 0) - 1) <= 1e-9,
      'face or barycentric',
    );
    const j = w.indexOf(0);
    if (j >= 0) return split(f[(j + 1) % 3], f[(j + 2) % 3], w[(j + 2) % 3]);
    const n = add(f, w, face);
    triangles[face] = [f[0], f[1], n];
    triangles.push([f[1], f[2], n], [f[2], f[0], n]);
  }

  const edges = meshEdges(old);
  const protectedVertex = (i: number) => fixed.has(m.vertices[i].id) || stitches.has(m.vertices[i].id);
  let removed = -1;
  if (a.type === 'artmesh-split-edge') split(...a.edge, a.t);
  else if (a.type === 'artmesh-insert-vertex') insert(a.face, a.barycentric);
  else if (a.type === 'artmesh-subdivide') {
    check(
      a.faces.length && new Set(a.faces).size === a.faces.length && a.faces.every((i) => triangles[i]),
      'faces',
    );
    for (const face of a.faces) insert(face, [1 / 3, 1 / 3, 1 / 3]);
  } else if (a.type === 'artmesh-retriangulate') {
    check(
      a.faces.length &&
        new Set(a.faces).size === a.faces.length &&
        a.faces.every((i) => triangles[i]) &&
        a.triangles.length === a.faces.length,
      'region',
    );
    const before = a.faces.map((i) => triangles[i]);
    const ids = (ts: number[][]) => [...new Set(ts.flat())].sort().join(',');
    check(ids(before) === ids(a.triangles) && boundary(before) === boundary(a.triangles), 'region boundary');
    a.faces.forEach((i, j) => (triangles[i] = a.triangles[j]));
    const next = meshEdges({ ...m, triangles: triangles.flat() });
    for (const [k, { edge }] of edges) if (edge.every(protectedVertex)) check(next.has(k), 'protected edge');
    for (const e of a.requiredEdges) check(next.has(edgeId(...e)), 'missing required edge');
  } else if ('vertex' in a) {
    const { vertex: v, keep } = a,
      around = triangles.flatMap((t, i) => (t.includes(v) ? [i] : []));
    check(
      edges.has(edgeId(v, keep)) && around.length === a.faces.length && around.every((i) => a.faces.includes(i)),
      'collapse region',
    );
    check(
      !protectedVertex(v) &&
        !m.generator.quality?.boundaryVertexIds?.includes(m.vertices[v].id) &&
        ![...edges.values()].some((e) => e.edge.includes(v) && e.faces.length === 1),
      'protected boundary or vertex',
    );
    const id = m.vertices[v].id;
    if (
      paths.some(
        (path) =>
          path.anchors?.some((k) => k.id === id) ||
          path.derived?.some((k) => k.id === id || k.parents.some((t) => t.id === id)),
      )
    )
      throw Error('UNMAPPED_REFERENCE path anchor ' + id);
    removed = v;
    triangles = triangles
      .filter((t) => !(t.includes(v) && t.includes(keep)))
      .map((t) => t.map((x) => (x === v ? keep : x)).map((x) => (x > v ? x - 1 : x)));
    m.vertices.splice(v, 1);
    if (m.skinning) delete m.skinning.vertexWeights[id];
    for (const key of keys) {
      const j = key.offsets.findIndex((o) => o.vertexId === id);
      if (j >= 0) {
        key.offsets.splice(j, 1);
        referencesUpdated++;
      }
    }
  } else {
    let [u, v] = a.edge;
    if (a.type === 'artmesh-connect') {
      const [x, y] = a.faces.map((i) => triangles[i]);
      check(
        x && y && u !== v && x.includes(u) !== y.includes(u) && x.includes(v) !== y.includes(v),
        'connect faces',
      );
      const common = x.filter((i) => y.includes(i));
      check(common.length === 2, 'not adjacent');
      [u, v] = common;
    }
    const fs = edges.get(edgeId(u, v))?.faces;
    check(fs?.length === 2 && !(protectedVertex(u) && protectedVertex(v)), 'protected or non-interior edge');
    const [f, g] = fs.map((i) => triangles[i]);
    if (f[(f.indexOf(u) + 1) % 3] !== v) [u, v] = [v, u];
    const x = f.find((i) => i !== u && i !== v)!,
      y = g.find((i) => i !== u && i !== v)!;
    check(!edges.has(edgeId(x, y)), 'diagonal exists');
    triangles[fs[0]] = [x, u, y];
    triangles[fs[1]] = [y, v, x];
  }
  if (sources.length !== 1 || sources[0].indices.length !== 2) delete m.refinements;
  m.triangles = triangles.flat();
  validateTopology(m);
  if (m.triangles.length > 120000) throw Error('BUDGET_EXCEEDED triangles');
  const after = { ...p, artMesh: m },
    next = { ...rig, parts: rig.parts.map((x) => (x === p ? after : x)) };
  const samples = preservationSamples(old, poses);
  const mapping = old.vertices.map((_, i) => (i === removed ? [] : [removed >= 0 && i > removed ? i - 1 : i]));
  let maxError = 0,
    worstPose: ParameterValues = {};
  const defaults = defaultParameterValues(rig);
  const probes = sources.map((s) => ({ from: s.indices, to: [s.index], weights: s.weights }));
  if (removed >= 0) {
    const v = old.vertices[removed];
    for (const t of triangles) {
      const [a, b, c] = t.map((i) => m.vertices[i]);
      const area = (p: typeof v, q: typeof v, r: typeof v) =>
        (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
      const w = [area(v, b, c), area(a, v, c), area(a, b, v)].map((x) => x / area(a, b, c));
      if (w.some((x) => x < -1e-8)) continue;
      for (const k of ['u', 'v'] as const)
        check(Math.abs(v[k] - w.reduce((s, x, j) => s + x * m.vertices[t[j]][k], 0)) <= 1e-6, 'UV seam');
      probes.push({ from: [removed], to: t, weights: w });
      break;
    }
    check(probes.length, 'hole');
  }
  const originalFaces = faces(old);
  // Compare new faces with their original orientation at each pose. A split may
  // inherit an existing inverted key, but must never introduce a new inversion.
  const oldByIds = new Map(
    originalFaces.map((f, i) => [
      f
        .map((j) => old.vertices[j].id)
        .sort()
        .join('\0'),
      i,
    ]),
  );
  const parents = triangles.map((t) => {
    const unchanged = oldByIds.get(
      t
        .map((j) => m.vertices[j].id)
        .sort()
        .join('\0'),
    );
    if (unchanged !== undefined) return unchanged;
    const newPoint = t.find((i) => i >= old.vertices.length);
    if (newPoint === undefined) return -1;
    const src = sources[newPoint - old.vertices.length];
    if (src.indices.length === 3) return src.face;
    return (
      edges
        .get(edgeId(src.indices[0], src.indices[1]))
        ?.faces.find((i) => t.every((j) => j === newPoint || originalFaces[i].includes(j))) ?? -1
    );
  });
  const area = (xy: Float64Array, [a, b, c]: number[]) =>
    (xy[2 * b] - xy[2 * a]) * (xy[2 * c + 1] - xy[2 * a + 1]) -
    (xy[2 * b + 1] - xy[2 * a + 1]) * (xy[2 * c] - xy[2 * a]);
  for (const sample of samples) {
    const values = { ...defaults, ...sample };
    const x = projectHeadXYMeshes(rig, [p], values).mesh.get(p.id),
      y = projectHeadXYMeshes(next, [after], values).mesh.get(p.id);
    if (!x || !y) throw Error('UNSUPPORTED_FEATURE undrawn ' + p.id);
    for (const [i, t] of triangles.entries()) {
      const signed = area(y, t);
      if (signed <= 1e-8 && (parents[i] < 0 || area(x, originalFaces[parents[i]]) > 1e-8))
        throw Error('QA_REGRESSION ' + JSON.stringify({ partId: p.id, triangle: i, sample, signed }));
    }
    function compare(from: number[], to: number[], weights: number[]) {
      const value = (xy: Float64Array, indices: number[], axis: number) =>
        indices.reduce((sum, i, j) => sum + xy[2 * i + axis] * (indices.length === 1 ? 1 : weights[j]), 0);
      const err = Math.hypot(...[0, 1].map((k) => value(x!, from, k) - value(y!, to, k)));
      if (err > maxError) {
        maxError = err;
        worstPose = sample;
      }
    }
    mapping.forEach((to, i) => {
      if (to.length) compare([i], to, [1]);
    });
    for (const probe of probes) compare(probe.from, probe.to, probe.weights);
    if (maxError > 0.001) throw Error('QA_REGRESSION ' + JSON.stringify({ partId: p.id, maxError, worstPose }));
  }
  const hash = topologyHash(m);
  for (const path of paths) {
    const bound = new Set([...(path.anchors ?? []), ...(path.derived ?? [])].map((k) => k.id));
    for (const source of sources) {
      const parents = source.indices.map((i, j) => ({ id: old.vertices[i].id, weight: source.weights[j] }));
      if (!parents.some((k) => bound.has(k.id))) continue;
      (path.derived ??= []).push({ id: m.vertices[source.index].id, parents });
      referencesUpdated++;
    }
    path.hash = hash;
  }
  p.artMesh = m;
  const provenance = sources.map((s) => ({
    ...s,
    barycentric: originalFaces[s.face].map((i) => s.weights[s.indices.indexOf(i)] ?? 0),
  }));
  return {
    oldToNew: mapping,
    sources: provenance,
    referencesUpdated,
    topologyHash: topologyHash(m),
    poses: samples.length,
    maxError,
    worstPose,
    preservedDependencies: dependencies(rig, p),
  };
}

// Coalesce coincident vertices only when all deformation channels agree.
// Vertex IDs are local to each owner. Independent layouts can reuse the same names.
function joinLayouts(m: RigArtMesh, n: RigArtMesh) {
  const signature = (mesh: RigArtMesh) =>
    JSON.stringify(
      {
        constraints: mesh.constraints ?? [],
        joints: mesh.skinning?.joints,
        bindings: mesh.bindings ?? [],
        multiBindings: mesh.multiBindings ?? [],
        blendShapes: mesh.blendShapes ?? [],
      },
      (k, v) => (k === 'offsets' ? undefined : v),
    );
  if (signature(m) !== signature(n)) throw Error('UNSUPPORTED_FEATURE incompatible deformation channels');
  const xyz = (v: RigArtMesh['vertices'][number]) => JSON.stringify([v.x, v.y, v.u, v.v]);
  const existing = new Map(m.vertices.map((v, i) => [xyz(v), i]));
  if (existing.size !== m.vertices.length || new Set(n.vertices.map(xyz)).size !== n.vertices.length)
    throw Error('AMBIGUOUS_MAPPING duplicate rest vertices');
  const ids = new Set(m.vertices.map((v) => v.id)),
    original = m.vertices.length;
  const map = new Map<string, string>();
  const indices = n.vertices.map((v, index) => {
    let dest = existing.get(xyz(v));
    if (dest === undefined) {
      let id = v.id;
      if (ids.has(id)) {
        id = 'merge-' + index;
        while (ids.has(id)) id += 'x';
      }
      ids.add(id);
      dest = m.vertices.length;
      m.vertices.push({ ...v, id });
    }
    const id = m.vertices[dest].id;
    if (m.skinning && n.skinning) {
      const w = n.skinning.vertexWeights[v.id];
      if (!w || (dest < original && JSON.stringify(m.skinning.vertexWeights[id]) !== JSON.stringify(w)))
        throw Error('UNMAPPED_REFERENCE skinning ' + v.id);
      if (dest >= original) m.skinning.vertexWeights[id] = structuredClone(w);
    }
    map.set(v.id, id);
    return dest;
  });
  const left = meshKeys(m);
  const shared = n.vertices.filter((_, i) => indices[i] < original);
  if (shared.length * left.length > 5000000) throw Error('BUDGET_EXCEEDED shared key checks');
  for (const [i, key] of meshKeys(n).entries()) {
    const incoming = new Map(key.offsets.map((o) => [o.vertexId, o])),
      prior = new Map(left[i].offsets.map((o) => [o.vertexId, o]));
    for (const v of shared) {
      const a = prior.get(map.get(v.id)!),
        b = incoming.get(v.id);
      if ((a?.x ?? 0) !== (b?.x ?? 0) || (a?.y ?? 0) !== (b?.y ?? 0))
        throw Error('UNMAPPED_REFERENCE weld key ' + v.id);
    }
    for (const o of key.offsets) {
      const vertexId = map.get(o.vertexId);
      if (!vertexId) throw Error('UNMAPPED_REFERENCE ' + o.vertexId);
      if (!prior.has(vertexId)) left[i].offsets.push({ ...o, vertexId });
    }
  }
  const source = n.generator.quality;
  if (source) {
    const target = (m.generator.quality ??= {});
    for (const field of ['boundaryVertexIds', 'lockedVertexIds', 'pinnedVertexIds'] as const) {
      if (!source[field]) continue;
      const ids = new Set(target[field]);
      for (const v of source[field]) {
        const id = map.get(v);
        if (!id) throw Error('UNMAPPED_REFERENCE ' + v);
        ids.add(id);
      }
      target[field] = [...ids];
    }
    if (source.minTriangleArea !== undefined)
      target.minTriangleArea = Math.max(target.minTriangleArea ?? 0, source.minTriangleArea);
    if (source.maxTriangleAspectRatio !== undefined)
      target.maxTriangleAspectRatio = Math.min(
        target.maxTriangleAspectRatio ?? Infinity,
        source.maxTriangleAspectRatio,
      );
  }
  m.generator.topology = 'alpha-contour';
  const a = m.generator.alphaBounds,
    b = n.generator.alphaBounds;
  const x = Math.min(a.left, b.left),
    y = Math.min(a.top, b.top);
  m.generator.alphaBounds = {
    left: x,
    top: y,
    width: Math.max(a.left + a.width, b.left + b.width) - x,
    height: Math.max(a.top + a.height, b.top + b.height) - y,
  };
  for (const i of n.triangles) m.triangles.push(indices[i]);
  if (n.refinements?.length || m.refinements?.length) throw Error('UNMAPPED_REFERENCE refinement coverage');
  return { indices, map };
}
// Share the vertex layout (including unused IDs) so all authored layers round-trip.
export function partition(
  rig: RigDocument,
  p: RigPart,
  a: Extract<ModelingOperationAction, { sourceHash: string }>,
  other?: RigPart,
  poses: ParameterValues[] = [],
) {
  function isolated(part: RigPart, hash: string) {
    const m = part.artMesh;
    if (!m?.enabled || topologyHash(m) !== hash) throw Error('STALE_TOPOLOGY ' + part.id);
    validateTopology(m);
    const d = dependencies(rig, part);
    if (
      d.phonemeReference ||
      m.linkedBlend ||
      d.glue.some((g) => a.type !== 'artmesh-merge' || !a.allowGlueIds?.includes(g.id)) ||
      d.deformationPaths.some((id) => a.type !== 'artmesh-merge' || !a.allowPathIds?.includes(id)) ||
      d.paths.length ||
      d.physics.length ||
      d.maskedByThis.length ||
      rig.parts.some((x) => x.parentId === part.id) ||
      rig.deformers?.some((x) => x.targetPartIds?.includes(part.id)) ||
      rig.symmetry?.links.some((x) => [x.sourceId, x.targetId].includes(part.id)) ||
      rig.symmetry?.protectedVertexIds?.[part.id]?.length ||
      rig.glueCandidates?.some((x) => [x.partAId, x.partBId].includes(part.id)) ||
      [...(m.bindings ?? []), ...(m.multiBindings ?? [])].some((b) => b.composition === 'surface')
    )
      throw Error('UNMAPPED_REFERENCE ' + JSON.stringify({ partId: part.id, dependencies: d }));
    return m;
  }
  const m = isolated(p, a.sourceHash);
  const original = structuredClone(rig);
  const samples = preservationSamples(m, poses);
  const defaults = defaultParameterValues(rig);
  const mapping = new Map<string, number[]>();
  const verify = (pairs: [string, string][]) => {
    let maxError = 0,
      worstPose: ParameterValues = {};
    for (const sample of samples) {
      const values = { ...defaults, ...sample };
      const from = projectHeadXYMeshes(
        original,
        original.parts.filter((x) => pairs.some(([id]) => id === x.id)),
        values,
      ).mesh;
      const to = projectHeadXYMeshes(
        rig,
        rig.parts.filter((x) => pairs.some(([, id]) => id === x.id)),
        values,
      ).mesh;
      for (const [src, dst] of pairs) {
        const x = from.get(src),
          y = to.get(dst);
        if (!x || !y || x.length !== (mapping.get(src)?.length ?? x.length / 2) * 2)
          throw Error('UNSUPPORTED_FEATURE undrawn partition ' + src);
        for (let i = 0; i < x.length; i += 2) {
          const j = 2 * (mapping.get(src)?.[i / 2] ?? i / 2);
          const err = Math.hypot(x[i] - y[j], x[i + 1] - y[j + 1]);
          if (!Number.isFinite(err) || err > 0.001)
            throw Error('QA_REGRESSION ' + JSON.stringify({ src, dst, sample, err }));
          if (err > maxError) {
            maxError = err;
            worstPose = sample;
          }
        }
      }
    }
    return { maxError, worstPose, poses: samples.length };
  };
  if (a.type === 'artmesh-split') {
    check(a.newPartId.trim() && !rig.parts.some((x) => x.id === a.newPartId), 'duplicate id');
    const ts = faces(m),
      selected = new Set(a.faces);
    check(
      selected.size &&
        selected.size === a.faces.length &&
        selected.size < ts.length &&
        a.faces.every((i) => ts[i]),
      'selection',
    );
    delete m.refinements;
    m.generator.topology = 'alpha-contour';
    const child = structuredClone(p);
    child.id = a.newPartId;
    child.artMesh!.triangles = ts.filter((_, i) => selected.has(i)).flat();
    m.triangles = ts.filter((_, i) => !selected.has(i)).flat();
    validateTopology(m);
    validateTopology(child.artMesh!);
    rig.parts.splice(rig.parts.indexOf(p) + 1, 0, child);
    return {
      ...verify([
        [p.id, p.id],
        [p.id, child.id],
      ]),
      partIds: [p.id, child.id],
      topologyHash: topologyHash(m),
      otherHash: topologyHash(child.artMesh!),
    };
  }
  check(other && other !== p, 'second part');
  const n = isolated(other, a.otherHash);
  const data = (x: RigPart) => JSON.stringify({ ...x, id: null, name: null, artMesh: null });
  if (data(p) !== data(other))
    throw Error('UNSUPPORTED_FEATURE incompatible texture, draw order, mask, parent or mesh data');
  const { indices, map } = joinLayouts(m, n);
  mapping.set(other.id, indices);
  const updates: string[] = [];
  const remapVertex = (id: string) => {
    const next = map.get(id);
    if (!next) throw Error('UNMAPPED_REFERENCE ' + id);
    return next;
  };
  for (const glue of rig.glue ?? []) {
    if (glue.partAId !== other.id && glue.partBId !== other.id) continue;
    const left = glue.partAId === other.id;
    if ((left ? glue.partBId : glue.partAId) === p.id) throw Error('UNMAPPED_REFERENCE self glue ' + glue.id);
    if (left) glue.partAId = p.id;
    else glue.partBId = p.id;
    const side = left ? 'a' : 'b';
    for (const pair of glue.vertexPairs ?? []) pair[side] = remapVertex(pair[side]);
    updates.push(glue.id);
  }
  for (const path of rig.metadata?.deformationPaths ?? []) {
    if (path.partId !== other.id && path.partId !== p.id) continue;
    if (path.poses.some((k) => k.layerId)) throw Error('UNMAPPED_REFERENCE independent generated path ' + path.id);
    if (path.partId === other.id) {
      path.partId = p.id;
      for (const k of path.anchors ?? []) k.id = remapVertex(k.id);
      for (const d of path.derived ?? []) {
        d.id = remapVertex(d.id);
        for (const q of d.parents) q.id = remapVertex(q.id);
      }
    }
    if (path.hash) path.hash = topologyHash(m);
    updates.push(path.id);
  }
  validateTopology(m);
  rig.parts.splice(rig.parts.indexOf(other), 1);
  return {
    ...verify([
      [p.id, p.id],
      [other.id, p.id],
    ]),
    partIds: [p.id],
    oldToNew: indices.map((i) => [i]),
    vertexIds: Object.fromEntries(map),
    updatedIds: updates,
    referencesUpdated: updates.length,
    topologyHash: topologyHash(m),
  };
}
