import { projectHeadXYMeshes } from './headXYQa.js';
import { defaultParameterValues } from './parameters.js';
import type { RigArtMesh, RigDocument, RigPart, ParameterValues } from './types.js';

export function topologyHash(mesh: RigArtMesh) {
  // Browser-safe change token, including vertex order, rest coordinates and UV.
  const s = JSON.stringify([mesh.vertices.map((v) => [v.id, v.x, v.y, v.u, v.v]), mesh.triangles]);
  let a = 2166136261,
    b = 0;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 16777619);
    b = Math.imul(b ^ s.charCodeAt(i), 0x5bd1e995) ^ (b >>> 13);
  }
  return 'mesh-v1-' + (a >>> 0).toString(16) + '-' + (b >>> 0).toString(16);
}
export function meshEdges(mesh: RigArtMesh) {
  const edges = new Map<string, { edge: number[]; faces: number[] }>();
  for (let i = 0; i < mesh.triangles.length; i += 3) {
    const t = mesh.triangles.slice(i, i + 3);
    for (let j = 0; j < 3; j++) {
      const a = t[j],
        b = t[(j + 1) % 3],
        edge = [Math.min(a, b), Math.max(a, b)],
        key = edge.join(',');
      if (!edges.has(key)) edges.set(key, { edge, faces: [] });
      edges.get(key)!.faces.push(i / 3);
    }
  }
  return edges;
}
export function fixedIds(rig: RigDocument, p: RigPart) {
  const q = p.artMesh?.generator.quality;
  return new Set([
    ...(q?.lockedVertexIds ?? []),
    ...(q?.pinnedVertexIds ?? []),
    ...(rig.symmetry?.protectedVertexIds?.[p.id] ?? []),
  ]);
}
export function masks(p: RigPart) {
  return [p.clippingBaseId, p.rasterMaskPartId, p.clip?.maskPartId, ...(p.clip?.maskPartIds ?? [])].filter(
    (id): id is string => !!id,
  );
}
export function dependencies(rig: RigDocument, p: RigPart) {
  function ancestors<T extends { id: string; parentId?: string | null }>(items: T[], id?: string | null) {
    const ids = new Set<string>();
    while (id) {
      if (ids.has(id)) throw Error('DEPENDENCY_CYCLE ' + [...ids, id].join(' -> '));
      ids.add(id);
      id = items.find((x) => x.id === id)?.parentId;
    }
    return [...ids];
  }
  const parents = ancestors(rig.parts, p.parentId);
  const owners = rig.parts.filter((x) => x === p || parents.includes(x.id));
  const defs = rig.deformers ?? [];
  const roots = [
    ...owners.map((x) => x.deformerId),
    ...defs.filter((d) => owners.some((x) => d.targetPartIds?.includes(x.id))).map((d) => d.id),
    ...(p.artMesh?.skinning?.joints.map((j) => j.deformerId) ?? []),
  ];
  const deformers = [...new Set(roots.flatMap((id) => ancestors(defs, id)))];
  const params = new Set([
    ...owners.flatMap((o) => [...(o.bindings ?? []), ...(o.blendShapes ?? [])].map((b) => b.parameter)),
    ...owners.flatMap((o) => o.multiBindings?.flatMap((b) => b.parameters) ?? []),
    ...defs
      .filter((d) => deformers.includes(d.id))
      .flatMap((d) => [...(d.bindings ?? []), ...(d.blendShapes ?? [])].map((b) => b.parameter)),
    ...(p.artMesh?.bindings ?? []).map((b) => b.parameter),
    ...(p.artMesh?.multiBindings ?? []).flatMap((b) => b.parameters),
    ...(p.artMesh?.blendShapes ?? []).map((b) => b.parameter),
  ]);
  return {
    parents,
    deformers,
    blendPeers: p.artMesh?.linkedBlend?.owners.filter((id) => id !== p.id) ?? [],
    phonemeReference: !!(
      rig.metadata?.phonemeReferences?.sourceGroupPartId === p.id ||
      rig.metadata?.phonemeReferences?.targets?.some((t) => t.partId === p.id)
    ),
    masks: masks(p),
    maskedByThis: rig.parts.filter((x) => masks(x).includes(p.id)).map((x) => x.id),
    paths: p.artPaths?.map((x) => x.id) ?? [],
    deformationPaths: rig.metadata?.deformationPaths?.filter((x) => x.partId === p.id).map((x) => x.id) ?? [],
    pendulum:
      rig.physics.pendulum?.settings
        .filter((s) => s.outputs.some((o) => params.has(o.parameter)))
        .map((s) => s.id) ?? [],
    glue: (rig.glue ?? [])
      .filter((g) => [g.partAId, g.partBId].includes(p.id))
      .map((g) => ({
        id: g.id,
        partAId: g.partAId,
        partBId: g.partBId,
        pairs: g.vertexPairs?.length ?? 0,
        seams: g.seamPoints?.length ?? 0,
      })),
    physics: rig.physics.chains
      .filter(
        (c) =>
          c.targetPartIds.some((id) => owners.some((x) => x.id === id)) ||
          c.targetDeformerIds?.some((id) => deformers.includes(id)) ||
          (c.parameterOutput && params.has(c.parameterOutput.parameter)),
      )
      .map((c) => c.id),
  };
}
export function projectedTriangle(m: RigArtMesh, xy: ArrayLike<number> | undefined | null, i: number) {
  const face = m.triangles.slice(i * 3, i * 3 + 3),
    [a, b, c] = face;
  const area = (x: (i: number) => number, y: (i: number) => number) =>
    (x(b) - x(a)) * (y(c) - y(a)) - (x(c) - x(a)) * (y(b) - y(a));
  const rest = area(
    (i) => m.vertices[i].x,
    (i) => m.vertices[i].y,
  );
  const current = xy
    ? area(
        (i) => xy[2 * i],
        (i) => xy[2 * i + 1],
      )
    : null;
  return {
    face,
    rest,
    current,
    issue:
      current === null
        ? 'undrawn'
        : Math.abs(current) < 1e-8
          ? 'degenerate'
          : current * rest < 0
            ? 'inverted'
            : null,
  };
}
export function observeMesh(
  rig: RigDocument,
  partId: string,
  values: ParameterValues = {},
  start = 0,
  limit = 64,
) {
  const p = rig.parts.find((x) => x.id === partId),
    m = p?.artMesh;
  if (!p || !m?.enabled) throw Error('Active ArtMesh required: ' + partId);
  const pose = { ...defaultParameterValues(rig), ...values };
  const xy = projectHeadXYMeshes(rig, [p], pose).mesh.get(partId);
  const fixed = fixedIds(rig, p);
  const vertices = m.vertices.slice(start, start + limit).map((v, i) => ({
    ...v,
    index: start + i,
    fixed: fixed.has(v.id),
    weights: m.skinning?.vertexWeights[v.id],
    stage: xy ? { x: xy[2 * (start + i)], y: xy[2 * (start + i) + 1] } : null,
  }));
  const keys = [
    ...(m.bindings ?? []).flatMap((b) =>
      b.keys.map((k) => ({ inputs: { [b.parameter]: k.input }, layerId: b.layerId, offsets: k.offsets })),
    ),
    ...(m.multiBindings ?? []).flatMap((b) =>
      b.keyforms.map((k) => ({ inputs: k.inputs, layerId: b.layerId, offsets: k.offsets })),
    ),
    ...(m.blendShapes ?? []).map((b) => ({
      inputs: { [b.parameter]: b.targetInput },
      shapeId: b.id,
      offsets: b.offsets,
    })),
  ];
  const byVertex = new Map<string, number[]>();
  keys.forEach((k, i) =>
    k.offsets.forEach((o) => {
      if (!byVertex.has(o.vertexId)) byVertex.set(o.vertexId, []);
      byVertex.get(o.vertexId)!.push(i);
    }),
  );
  const triangles = [];
  for (let i = start; i < Math.min(m.triangles.length / 3, start + limit); i++) {
    const { face, rest, current, issue } = projectedTriangle(m, xy, i);
    const ids = face.map((j) => m.vertices[j].id);
    triangles.push({
      index: i,
      face,
      rest,
      current,
      issue,
      keyIndices: [...new Set(ids.flatMap((id) => byVertex.get(id) ?? []))].sort((a, b) => a - b).slice(0, limit),
    });
  }
  const edges = [...meshEdges(m).values()];
  return {
    partId,
    locked: !!p.locked,
    topologyHash: topologyHash(m),
    units: { xy: 'local px', uv: 'normalized', stage: 'canvas px' },
    pose,
    visible: !!xy,
    dependencies: dependencies(rig, p),
    counts: {
      vertices: m.vertices.length,
      triangles: m.triangles.length / 3,
      edges: edges.length,
      keys: keys.length,
    },
    vertices,
    triangles,
    gluePairs: (rig.glue ?? [])
      .filter((g) => [g.partAId, g.partBId].includes(p.id))
      .flatMap((g) => (g.vertexPairs ?? []).map((pair) => ({ glueId: g.id, ...pair })))
      .slice(start, start + limit),
    edges: edges.slice(start, start + limit),
    keys: keys
      .slice(start, start + limit)
      .map(({ offsets, ...key }, i) => ({ ...key, index: start + i, count: offsets.length })),
  };
}
