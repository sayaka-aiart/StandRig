import { locateUV, type UV } from './landmarkMap.js';
import { meshKeys, validateTopology } from './topologyEdit.js';
import { fixedIds } from './meshObservation.js';
import { dependencies } from './meshObservation.js';
import { DEFAULT_TRANSFORM, type RigDocument, type RigPart, type AssetDefinition } from './types.js';
import type { ModelingOperationAction } from './operationRegistry.js';
export type ArtworkInput =
  | { format: 'psd'; base64: string; fitStage?: boolean }
  | { format: 'png'; base64: string; partId: string; left?: number; top?: number };
export type ArtworkAction = Extract<ModelingOperationAction, { type: 'artwork-diff' | 'artwork-remap' }>;
export interface Layer {
  psdLayerId?: number;
  visible?: boolean;
  opacity?: number;
  silhouette?: number[];
  stageScale?: number;
  stageBox?: { left: number; top: number; width: number; height: number };
  id: string;
  name: string;
  parent: string;
  role?: string;
  left: number;
  top: number;
  width: number;
  height: number;
  pixels: string;
  alpha: string;
  bounds: { left: number; top: number; width: number; height: number };
  asset: AssetDefinition;
}
function relation(a: Layer, b: Layer) {
  if (a.alpha === b.alpha && (a.bounds.left !== b.bounds.left || a.bounds.top !== b.bounds.top))
    return 'padding-or-move';
  if (a.width !== b.width || a.height !== b.height || a.left !== b.left || a.top !== b.top)
    return a.alpha === b.alpha ? 'padding-or-move' : 'contour-and-crop';
  return a.pixels === b.pixels ? 'unchanged' : a.alpha === b.alpha ? 'pixels' : 'contour';
}
// A redraw may change every alpha byte. Compare a normalized coverage grid
// only when the visible rectangle still agrees in stage coordinates.
function registration(a: Layer, b: Layer) {
  if (!a.silhouette?.length || a.silhouette.length !== b.silhouette?.length) return;
  const box = (l: Layer) =>
    l.stageBox ?? { ...l.bounds, left: l.left + l.bounds.left, top: l.top + l.bounds.top };
  const x = box(a),
    y = box(b),
    w = Math.max(x.width, y.width),
    h = Math.max(x.height, y.height);
  if (
    Math.min(w, h) < 4 ||
    Math.abs(x.width - y.width) > Math.max(2, 0.12 * w) ||
    Math.abs(x.height - y.height) > Math.max(2, 0.12 * h)
  )
    return;
  const dx = x.left + x.width / 2 - y.left - y.width / 2,
    dy = x.top + x.height / 2 - y.top - y.height / 2;
  if (Math.abs(dx) > Math.max(2, w * 0.08) || Math.abs(dy) > Math.max(2, h * 0.08)) return;
  const diff =
    a.silhouette.reduce((s, v, i) => s + Math.abs(b.silhouette![i] - v), 0) / (255 * a.silhouette.length);
  if (diff > 0.12) return;
  return { difference: diff, dx, dy };
}
export function artworkPlan(r: RigDocument, old: Layer[], incoming: Layer[]) {
  const rows = incoming.map((x) => {
    const candidates = old
      .map((y) => {
        const registered = registration(x, y);
        const sameLayerId = x.psdLayerId !== undefined && x.psdLayerId === y.psdLayerId;
        const reasons = [
          sameLayerId ? 'psdLayerId' : '',
          registered ? 'registeredContour' : '',
          x.name === y.name ? 'name' : '',
          x.id === y.id ? 'id' : '',
          x.parent && x.parent === y.parent ? 'hierarchy' : '',
          x.role && x.role === y.role ? 'role' : '',
          x.pixels === y.pixels ? 'pixels' : '',
          x.alpha === y.alpha ? 'alpha' : '',
          x.left === y.left && x.top === y.top ? 'position' : '',
        ].filter(Boolean);
        return {
          partId: y.id,
          reasons,
          registration: registered,
          renamed: x.name !== y.name,
          reparented: x.parent !== y.parent,
          layerIdConflict: x.psdLayerId !== undefined && y.psdLayerId !== undefined && !sameLayerId,
          score: reasons.reduce(
            (s, k) =>
              s +
              ({
                registeredContour: 7,
                psdLayerId: 5,
                pixels: 12,
                name: 6,
                role: 4,
                alpha: 3,
                hierarchy: 2,
                position: 2,
                id: 1,
              }[k] ?? 0),
            0,
          ),
          kind: relation(y, x),
        };
      })
      .filter((c) => c.score >= 6 && c.reasons.some((k) => k !== 'id' && k !== 'psdLayerId'))
      .sort((a, b) => b.score - a.score);
    const ambiguous =
      !!candidates[0]?.layerIdConflict ||
      (candidates.length > 1 && candidates[0].score === candidates[1].score) ||
      old.filter((y) => y.name === x.name).length > 1 ||
      incoming.filter((y) => y.name === x.name).length > 1;
    return {
      incomingId: x.id,
      stageScale: x.stageScale,
      psdLayerId: x.psdLayerId,
      name: x.name,
      pixels: x.pixels,
      candidates,
      ambiguous,
      kind: candidates[0]?.kind ?? 'new',
    };
  });
  for (const row of rows)
    if (
      row.candidates.length &&
      rows.some((y) => y !== row && y.candidates[0]?.partId === row.candidates[0].partId)
    )
      row.ambiguous = true;
  const missing = old
    .filter((x) => !rows.some((y) => y.candidates[0]?.partId === x.id))
    .map((x) => ({
      partId: x.id,
      kind: 'retained-deletion-candidate',
      references: dependencies(
        r,
        r.parts.find((p) => p.id === x.id)!,
      ),
    }));
  const conflicts = rows.flatMap((x) => {
    const target = x.candidates[0]?.partId;
    const incomingIds = rows.filter((y) => y.candidates[0]?.partId === target).map((y) => y.incomingId);
    if (target && incomingIds.length > 1 && incomingIds[0] === x.incomingId)
      return [{ kind: 'possible-split', incomingIds, partIds: [target] }];
    const tied = x.candidates.filter((c) => c.score === x.candidates[0].score);
    return tied.length > 1
      ? [{ kind: 'possible-merge', partIds: tied.map((c) => c.partId), incomingIds: [x.incomingId] }]
      : [];
  });
  return { rows, missing, conflicts };
}
// A triangulated registration in normalized texture coordinates. Use each face's
// local derivative for additive vectors, never translate an offset as a point.
function remapSurface(
  p: RigPart,
  y: Layer,
  x: Layer,
  surface: { from: UV[]; to: UV[]; triangles: number[] },
) {
  const m = p.artMesh;
  const { from, to, triangles } = surface;
  if (
    !m ||
    from.length !== to.length ||
    from.length > 20000 ||
    !triangles.length ||
    triangles.length % 3 ||
    triangles.length > 120000 ||
    triangles.some((i) => !Number.isInteger(i) || !from[i]) ||
    [...from, ...to].some((q) => q.some((v) => !Number.isFinite(v) || v < 0 || v > 1))
  )
    throw Error('INVALID_TOPOLOGY registration');
  if (m.vertices.length * triangles.length > 36000000) throw Error('BUDGET_EXCEEDED registration');
  for (const points of [from, to]) {
    validateTopology({
      enabled: true,
      version: 1,
      generator: { ...m.generator, topology: 'alpha-contour', quality: undefined },
      vertices: points.map(([u, v], i) => ({ id: 'pt' + i, x: u * x.width, y: v * x.height, u, v })),
      triangles,
    });
  }
  const local = (q: UV) => {
    const hit = locateUV(from, triangles, q);
    if (!hit) throw Error('UNMAPPED_REFERENCE outside registration ' + q.join(','));
    const ids = triangles.slice(3 * hit.face, 3 * hit.face + 3);
    const [a, b, c] = ids.map((i) => from[i]);
    const det = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    function vector(dx: number, dy: number): UV {
      const t = ((dx / y.width) * (c[1] - a[1]) - (dy / y.height) * (c[0] - a[0])) / det;
      const s = ((dy / y.height) * (b[0] - a[0]) - (dx / y.width) * (b[1] - a[1])) / det;
      return [x.width, x.height].map(
        (size, k) => size * (t * (to[ids[1]][k] - to[ids[0]][k]) + s * (to[ids[2]][k] - to[ids[0]][k])),
      ) as UV;
    }
    const [u, v] = [0, 1].map((axis) => hit.weights.reduce((sum, w, i) => sum + w * to[ids[i]][axis], 0));
    return { u, v, vector };
  };
  const maps = new Map<string, ReturnType<typeof local>>();
  for (const v of m.vertices) {
    const q = local([v.u, v.v]);
    maps.set(v.id, q);
    const [dx, dy] = q.vector(v.x - v.u * y.width, v.y - v.v * y.height);
    v.x = q.u * x.width + dx;
    v.y = q.v * x.height + dy;
    v.u = q.u;
    v.v = q.v;
  }
  for (const k of meshKeys(m)) for (const o of k.offsets) [o.x, o.y] = maps.get(o.vertexId)!.vector(o.x, o.y);
  const t = p.transform,
    pivot = local([t.pivotX, t.pivotY]);
  t.pivotX = pivot.u;
  t.pivotY = pivot.v;
  t.x = x.left + pivot.u * x.width;
  t.y = x.top + pivot.v * x.height;
  m.generator.alphaBounds = { ...x.bounds };
  m.generator.topology = 'alpha-contour';
  delete m.refinements;
  validateTopology(m);
}
export function remapArtwork(
  r: RigDocument,
  old: Layer[],
  incoming: Layer[],
  a: Extract<ArtworkAction, { type: 'artwork-remap' }>,
  allowed: string[],
) {
  if (
    a.assignments.length !== incoming.length ||
    new Set(a.assignments.map((x) => x.incomingId)).size !== incoming.length
  )
    throw Error('AMBIGUOUS_MAPPING incomplete assignments');
  const used = new Set<string>(),
    changed: string[] = [];
  for (const row of a.assignments) {
    const x = incoming.find((x) => x.id === row.incomingId);
    if (!x || [row.skip, row.partId, row.newPartId].filter(Boolean).length !== 1)
      throw Error('AMBIGUOUS_MAPPING ' + row.incomingId);
    if (row.preservePlacement && (!row.partId || !row.fitAlpha))
      throw Error('UNMAPPED_REFERENCE preservePlacement requires an existing alpha fit');
    if (row.skip) continue;
    const id = row.partId ?? row.newPartId!;
    if (used.has(id) || !allowed.includes(id)) throw Error('AMBIGUOUS_MAPPING ' + id);
    used.add(id);
    let p: RigPart | undefined = r.parts.find((p) => p.id === id);
    if (row.newPartId) {
      if (p || !id.trim()) throw Error('Duplicate part');
      p = {
        id,
        name: x.name,
        kind: 'image',
        visible: x.visible ?? true,
        drawOrder: r.parts.reduce((n, p) => Math.max(n, p.drawOrder + 1), 0),
        parentId: null,
        transform: {
          ...DEFAULT_TRANSFORM,
          opacity: x.opacity ?? 1,
          pivotX: 0,
          pivotY: 0,
          x: x.left,
          y: x.top,
        },
      };
      r.parts.push(p);
    } else {
      const y = old.find((y) => y.id === id);
      if (!p || !y || p.locked || r.symmetry?.protectedPartIds.includes(id))
        throw Error('LOCKED_TARGET ' + id);
      const kind = relation(y, x);
      if ([row.acceptContour, row.fitAlpha, row.surface].filter(Boolean).length > 1)
        throw Error('AMBIGUOUS_MAPPING multiple contour policies');
      if (kind === 'unchanged' && !row.surface) continue;
      if (x.alpha !== y.alpha && !row.acceptContour && !row.fitAlpha && !row.surface)
        throw Error('UNMAPPED_REFERENCE contour requires explicit remapping or acceptance ' + id);
      if (row.surface) {
        const d = dependencies(r, p);
        if (
          fixedIds(r, p).size ||
          p.artMesh?.skinning ||
          d.glue.length ||
          d.paths.length ||
          d.deformationPaths.length
        )
          throw Error('UNMAPPED_REFERENCE protected registration ' + id);
        remapSurface(p, y, x, row.surface);
      } else if (
        row.fitAlpha ||
        x.bounds.left !== y.bounds.left ||
        x.bounds.top !== y.bounds.top ||
        x.width !== y.width ||
        x.height !== y.height ||
        x.left !== y.left ||
        x.top !== y.top
      ) {
        const sx = row.fitAlpha ? x.bounds.width / y.bounds.width : 1,
          sy = row.fitAlpha ? x.bounds.height / y.bounds.height : 1;
        if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 0 || sy <= 0)
          throw Error('Invalid alpha bounds');
        const dx = x.bounds.left - y.bounds.left * sx,
          dy = x.bounds.top - y.bounds.top * sy;
        if (r.metadata?.deformationPaths?.some((o) => o.partId === id))
          throw Error('UNMAPPED_REFERENCE generated geometry');
        if (
          row.fitAlpha &&
          (fixedIds(r, p).size ||
            p.artMesh?.skinning ||
            r.glue?.some((g) => [g.partAId, g.partBId].includes(id)))
        )
          throw Error('UNMAPPED_REFERENCE protected geometry');
        if (p.artMesh && row.fitAlpha)
          for (const key of meshKeys(p.artMesh))
            for (const o of key.offsets) {
              o.x *= sx;
              o.y *= sy;
            }
        if (
          p.artPaths?.length ||
          r.glue?.some((g) => [g.partAId, g.partBId].includes(id) && g.seamPoints?.length)
        )
          throw Error('UNMAPPED_REFERENCE UV paths or seams');
        for (const v of p.artMesh?.vertices ?? []) {
          v.x = v.x * sx + dx;
          v.y = v.y * sy + dy;
          v.u = (v.u * y.width * sx + dx) / x.width;
          v.v = (v.v * y.height * sy + dy) / x.height;
          if (Math.min(v.u, v.v) < 0 || Math.max(v.u, v.v) > 1)
            throw Error('UNMAPPED_REFERENCE crop loses vertices');
        }
        const t = p.transform;
        t.pivotX = (t.pivotX * y.width * sx + dx) / x.width;
        t.pivotY = (t.pivotY * y.height * sy + dy) / x.height;
        if (row.preservePlacement) {
          // Preserve the existing parent-space pivot and compensate only the
          // texture-scale change. Multiplicative scale is unitless. Other
          // scale channels and dependent children need their own registration.
          if (
            [...(p.bindings ?? []), ...(p.multiBindings ?? [])].some(
              (b) => (b.property === 'scaleX' || b.property === 'scaleY')&&b.composition!=='multiply',
            ) || r.parts.some(child=>child.parentId===id) || r.physics.chains.some(c=>c.targetPartIds.includes(id)) ||
            p.affineBindings?.length ||
            p.warp?.enabled ||
            p.artMesh?.multiBindings?.some((b) => b.composition === 'surface') ||
            p.artMesh?.bindings?.some((b) => b.composition === 'surface')
          )
            throw Error('UNMAPPED_REFERENCE animated registration ' + id);
          t.scaleX /= sx;
          t.scaleY /= sy;
        } else {
          t.x = x.left + t.pivotX * x.width;
          t.y = x.top + t.pivotY * x.height;
        }
        if (p.artMesh) {
          const b = p.artMesh.generator.alphaBounds;
          b.left = b.left * sx + dx;
          b.top = b.top * sy + dy;
          b.width *= sx;
          b.height *= sy;
          p.artMesh.generator.topology = 'alpha-contour';
          validateTopology(p.artMesh);
        }
      }
    }
    const existing = r.assets.find((asset) => asset.id === x.asset.id);
    if (existing && existing.sha256 !== x.asset.sha256) throw Error('Asset ID collision');
    if (!existing) r.assets.push({ ...x.asset });
    p.assetId = x.asset.id;
    if (x.psdLayerId !== undefined) p.psdLayerId = x.psdLayerId;
    changed.push(id);
  }
  return changed;
}
