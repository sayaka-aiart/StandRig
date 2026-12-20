export type UV = [number, number];
function det([x, y]: UV, [u, v]: UV, [a, b]: UV) {
  return (u - x) * (b - y) - (v - y) * (a - x);
}
function weights(a: UV, b: UV, c: UV, q: UV): [number, number, number] | undefined {
  const area = det(a, b, c);
  if (Math.abs(area) < 1e-12) return;
  const w = [det(q, b, c) / area, det(a, q, c) / area, det(a, b, q) / area];
  if (w.some((x) => x < -1e-9 || !Number.isFinite(x))) return;
  const sum = w.reduce((s, x) => s + Math.max(0, x), 0);
  return w.map((x) => Math.max(0, x) / sum) as [number, number, number];
}
export function locateUV(points: UV[], triangles: number[], q: UV) {
  let hit: { face: number; weights: [number, number, number] } | undefined;
  for (let i = 0; i < triangles.length; i += 3) {
    const w = weights(points[triangles[i]], points[triangles[i + 1]], points[triangles[i + 2]], q);
    if (!w) continue;
    if (hit) {
      // A point on a shared edge must reconstruct from exactly the same source vertices.
      for (let k = 0; k < 3; k++) {
        const j = triangles.slice(i, i + 3).indexOf(triangles[3 * hit.face + k]);
        if (Math.abs(hit.weights[k] - (w[j] ?? 0)) > 1e-7) throw Error('AMBIGUOUS_MAPPING overlapping UV charts');
      }
    } else hit = { face: i / 3, weights: w };
  }
  return hit;
}
