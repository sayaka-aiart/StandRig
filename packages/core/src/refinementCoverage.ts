/**
 * The software rasterizers grow each triangle around its own centroid. Drawing
 * four new triangles instead of two can therefore change even a straight outer
 * contour. Reuse the parent primitives only when the material maps coincide.
 * The editable mesh, hit testing, wireframe and numeric QA always use every face.
 */
export interface EdgeRefinement {
  index: number;
  edge: [number, number];
  t: number;
  parents: { face: number; original: [number, number, number] }[];
}
type Mesh = { triangles: number[]; vertices: { u: number; v: number }[]; refinements?: EdgeRefinement[] };
type Point = { x: number; y: number };
export function coverageIndices(mesh: Mesh, project: (index: number) => Point) {
  if (!Array.isArray(mesh.refinements) || !mesh.refinements.length) return mesh.triangles;
  const out = mesh.triangles.slice();
  for (let i = mesh.refinements.length - 1; i >= 0; i--) {
    const record = mesh.refinements[i];
    if (!Array.isArray(record?.edge) || !Array.isArray(record.parents) || ![1, 2].includes(record.parents.length))
      break;
    const {
      edge: [u, v],
      index: n,
      t,
      parents,
    } = record;
    if (
      !(t > 0 && t < 1) ||
      ![u, v, n].every((j) => Number.isInteger(j) && mesh.vertices[j]) ||
      new Set([u, v, n]).size !== 3
    )
      break;
    const equal = (a: number, b: number, c: number) => Math.abs(a * (1 - t) + b * t - c) < 1e-9;
    const a = mesh.vertices[u],
      b = mesh.vertices[v],
      c = mesh.vertices[n];
    if (!equal(a.u, b.u, c.u) || !equal(a.v, b.v, c.v)) break;
    const x = project(u),
      y = project(v),
      z = project(n);
    if (!equal(x.x, y.x, z.x) || !equal(x.y, y.y, z.y)) break;
    const base = out.length - 3 * parents.length;
    if (
      !parents.every((parent, k) => {
        if (
          !parent ||
          !Number.isInteger(parent.face) ||
          parent.face < 0 ||
          parent.face * 3 >= base ||
          !Array.isArray(parent.original) ||
          parent.original.length !== 3
        )
          return false;
        const { face, original: f } = parent;
        const j = f.findIndex((h, l) => [u, v].includes(h) && [u, v].includes(f[(l + 1) % 3]));
        if (j < 0 || new Set(f).size !== 3) return false;
        const third = f[(j + 2) % 3];
        return (
          !f.includes(n) &&
          [f[j], n, third].every((id, l) => out[3 * face + l] === id) &&
          [n, f[(j + 1) % 3], third].every((id, l) => out[base + 3 * k + l] === id)
        );
      })
    )
      break;
    out.length = base;
    for (const { face, original } of parents) out.splice(face * 3, 3, ...original);
  }
  return out;
}
