import { resolveArtMesh, resolveArtMeshDeformationStages } from "./artMesh.js";
import { evaluationCache } from "./evaluationCache.js";
import type { ParameterValues, RigArtMeshVertex, RigDocument } from "./types.js";

export interface ArtMeshDistortionThresholds {
  maxStretchRatio?: number;
  maxCompressionRatio?: number;
  maxAnisotropy?: number;
}

export interface ArtMeshTriangleDistortion {
  stage?: string;
  partId: string;
  triangleIndex: number;
  stretchRatio: number;
  compressionRatio: number;
  anisotropy: number;
  areaRatio: number;
  inverted: boolean;
  degenerate: boolean;
}

export interface ArtMeshDistortionAudit {
  /** Present for explicit surface composition. Thresholds apply to each
   * authored stage; raw final/rest measurements remain visible here. */
  composed?: { maxStretchRatio: number; maxCompressionRatio: number; maxAnisotropy: number; invertedTriangleCount: number; degenerateTriangleCount: number };
  triangleStageTests?: number;
  partCount: number;
  triangleCount: number;
  maxStretchRatio: number;
  maxCompressionRatio: number;
  maxAnisotropy: number;
  invertedTriangleCount: number;
  degenerateTriangleCount: number;
  thresholds: Required<ArtMeshDistortionThresholds>;
  violations: ArtMeshTriangleDistortion[];
  worstTriangles: ArtMeshTriangleDistortion[];
  pass: boolean;
}

const EPSILON = 1e-8;
export type TriangleKernel = (rest: Float64Array, posed: Float64Array, indices: Uint32Array) => Float64Array;

function xy(vertices: readonly {x: number; y: number}[], pairs = new Float64Array(2 * vertices.length)) {
  if (pairs.length !== 2 * vertices.length) throw Error("Triangle vertex count changed");
  for (let i = 0; i < vertices.length; i++) {
    pairs[2*i] = vertices[i].x;
    pairs[2*i+1] = vertices[i].y;
  }
  return pairs;
}

export function auditRigArtMeshDistortion(
  rig: RigDocument,
  values: ParameterValues,
  options: ArtMeshDistortionThresholds = {},
  kernel?: TriangleKernel
): ArtMeshDistortionAudit {
  const thresholds = {
    maxStretchRatio: positive(options.maxStretchRatio, 4),
    maxCompressionRatio: positive(options.maxCompressionRatio, 4),
    maxAnisotropy: positive(options.maxAnisotropy, 6)
  };
  const summary = newSummary();
  const composed = newSummary();
  const violations: ArtMeshTriangleDistortion[] = [];
  const worstTriangles: ArtMeshTriangleDistortion[] = [];
  let stageCount = 0, hasComposition = false;
  const compare = (left: ArtMeshTriangleDistortion, right: ArtMeshTriangleDistortion) =>
    distortionScore(right, thresholds) - distortionScore(left, thresholds) || left.partId.localeCompare(right.partId) || left.triangleIndex - right.triangleIndex;
  // Keep exactly the same stable ranking, without retaining the entire per-pose triangle list.
  const record = (entry: ArtMeshTriangleDistortion) => {
    stageCount++;
    accumulate(summary, entry);
    const failed = entry.degenerate || entry.inverted || entry.stretchRatio > thresholds.maxStretchRatio ||
      entry.compressionRatio > thresholds.maxCompressionRatio || entry.anisotropy > thresholds.maxAnisotropy;
    if (failed) {
      if (!violations.length) worstTriangles.length = 0;
      if (violations.length < 32) violations.push(entry);
    } else if (violations.length) return;
    const limit = failed ? 8 : 3;
    if (worstTriangles.length === limit && compare(entry, worstTriangles[limit - 1]) >= 0) return;
    let pos = worstTriangles.length;
    while (pos > 0 && compare(entry, worstTriangles[pos - 1]) < 0) pos--;
    worstTriangles.splice(pos, 0, entry);
    if (worstTriangles.length > limit) worstTriangles.pop();
  };
  let triangleCount = 0;
  let partCount = 0;
  for (const part of rig.parts) {
    const mesh = part.artMesh;
    if (!mesh?.enabled) continue;
    const asset = part.assetId ? rig.assets.find((entry) => entry.id === part.assetId) : undefined;
    const width = positive(asset?.width, Math.max(1, mesh.generator.alphaBounds.width));
    const height = positive(asset?.height, Math.max(1, mesh.generator.alphaBounds.height));
    const hasSurfaces = mesh.multiBindings?.some(binding => binding.composition === "surface") || mesh.bindings?.some(binding => binding.composition === "surface");
    const staged = hasSurfaces ? resolveArtMeshDeformationStages(part, width, height, values) : undefined;
    const resolved = staged?.mesh ?? resolveArtMesh(part, width, height, values);
    if (!resolved) continue;
    partCount += 1;
    // Multi-stage surface composition retains the reference path for each authored stage.
    if (kernel && !staged && mesh.triangles.length >= 96) {
      // Every buffer has distinct storage. Calls are synchronous and scoped to one snapshot.
      const prepare = () => ({ rest: xy(mesh.vertices), indices: Uint32Array.from(mesh.triangles),
        posed: new Float64Array(2 * mesh.vertices.length) });
      const { rest, indices, posed } = evaluationCache()?.get("triangle-input", mesh, prepare) ?? prepare();
      const metrics = kernel(rest, xy(resolved.vertices, posed), indices);
      if (metrics.length !== 2 * indices.length) throw Error("Invalid triangle kernel result");
      triangleCount += indices.length / 3;
      for (let i = 0; i < metrics.length; i += 6) {
        record({ partId: part.id, triangleIndex: i / 6,
          stretchRatio: metrics[i], compressionRatio: metrics[i+1], anisotropy: metrics[i+2],
          areaRatio: metrics[i+3], inverted: metrics[i+4] === 1, degenerate: metrics[i+5] === 1 });
      }
      continue;
    }
    for (let offset = 0; offset < mesh.triangles.length; offset += 3) {
      const indices = mesh.triangles.slice(offset, offset + 3);
      const rest = indices.map((index) => mesh.vertices[index]);
      const posed = indices.map((index) => resolved.vertices[index]);
      if (rest.some((vertex) => !vertex) || posed.some((vertex) => !vertex)) continue;
      triangleCount++;
      const combined = measureTriangle(part.id, offset / 3, rest as [RigArtMeshVertex, RigArtMeshVertex, RigArtMeshVertex], posed as [RigArtMeshVertex, RigArtMeshVertex, RigArtMeshVertex]);
      if (staged) {
        hasComposition = true;
        accumulate(composed, combined);
        let before = rest;
        for (const stage of staged.stages) {
          const after = indices.map(index => stage.vertices[index]);
          record({ ...measureTriangle(part.id, offset / 3, before as [RigArtMeshVertex, RigArtMeshVertex, RigArtMeshVertex], after as [RigArtMeshVertex, RigArtMeshVertex, RigArtMeshVertex]), stage: stage.stage });
          before = after;
        }
      } else record(combined);
    }
  }
  return {
    partCount, triangleCount,
    ...(hasComposition ? { triangleStageTests: stageCount, composed } : {}),
    ...summary, thresholds, violations, worstTriangles, pass: violations.length === 0
  };
}

function newSummary() {
  return {maxStretchRatio: 1, maxCompressionRatio: 1, maxAnisotropy: 1, invertedTriangleCount: 0, degenerateTriangleCount: 0};
}

function accumulate(target: ReturnType<typeof newSummary>, entry: ArtMeshTriangleDistortion) {
  target.maxStretchRatio = Math.max(target.maxStretchRatio, Number.isFinite(entry.stretchRatio) ? entry.stretchRatio : Infinity);
  target.maxCompressionRatio = Math.max(target.maxCompressionRatio, Number.isFinite(entry.compressionRatio) ? entry.compressionRatio : Infinity);
  target.maxAnisotropy = Math.max(target.maxAnisotropy, Number.isFinite(entry.anisotropy) ? entry.anisotropy : Infinity);
  if (entry.inverted) target.invertedTriangleCount++;
  if (entry.degenerate) target.degenerateTriangleCount++;
}

function measureTriangle(
  partId: string,
  triangleIndex: number,
  rest: [RigArtMeshVertex, RigArtMeshVertex, RigArtMeshVertex],
  posed: [RigArtMeshVertex, RigArtMeshVertex, RigArtMeshVertex]
): ArtMeshTriangleDistortion {
  const restMatrix = edgeMatrix(rest);
  const posedMatrix = edgeMatrix(posed);
  const restDeterminant = determinant(restMatrix);
  if (Math.abs(restDeterminant) <= EPSILON) return { partId, triangleIndex, stretchRatio: Number.POSITIVE_INFINITY, compressionRatio: Number.POSITIVE_INFINITY, anisotropy: Number.POSITIVE_INFINITY, areaRatio: 0, inverted: false, degenerate: true };
  const inverseRest = { a: restMatrix.d / restDeterminant, b: -restMatrix.b / restDeterminant, c: -restMatrix.c / restDeterminant, d: restMatrix.a / restDeterminant };
  const affine = multiply(posedMatrix, inverseRest);
  const affineDeterminant = determinant(affine);
  const singular = singularValues(affine);
  const degenerate = singular.min <= EPSILON || !Number.isFinite(singular.max) || !Number.isFinite(singular.min);
  return {
    partId,
    triangleIndex,
    stretchRatio: degenerate ? Number.POSITIVE_INFINITY : Math.max(1, singular.max),
    compressionRatio: degenerate ? Number.POSITIVE_INFINITY : Math.max(1, 1 / singular.min),
    anisotropy: degenerate ? Number.POSITIVE_INFINITY : Math.max(1, singular.max / singular.min),
    areaRatio: Math.abs(affineDeterminant),
    inverted: affineDeterminant < 0,
    degenerate
  };
}

function edgeMatrix(vertices: [RigArtMeshVertex, RigArtMeshVertex, RigArtMeshVertex]) {
  const [a, b, c] = vertices;
  return { a: b.x - a.x, b: c.x - a.x, c: b.y - a.y, d: c.y - a.y };
}
function multiply(left: { a: number; b: number; c: number; d: number }, right: { a: number; b: number; c: number; d: number }) {
  return { a: left.a * right.a + left.b * right.c, b: left.a * right.b + left.b * right.d, c: left.c * right.a + left.d * right.c, d: left.c * right.b + left.d * right.d };
}
function determinant(matrix: { a: number; b: number; c: number; d: number }) { return matrix.a * matrix.d - matrix.b * matrix.c; }
function singularValues(matrix: { a: number; b: number; c: number; d: number }) {
  const m00 = matrix.a * matrix.a + matrix.c * matrix.c;
  const m01 = matrix.a * matrix.b + matrix.c * matrix.d;
  const m11 = matrix.b * matrix.b + matrix.d * matrix.d;
  const trace = m00 + m11;
  const discriminant = Math.sqrt(Math.max(0, (m00 - m11) * (m00 - m11) + 4 * m01 * m01));
  return { max: Math.sqrt(Math.max(0, (trace + discriminant) / 2)), min: Math.sqrt(Math.max(0, (trace - discriminant) / 2)) };
}
function distortionScore(entry: ArtMeshTriangleDistortion, thresholds: Required<ArtMeshDistortionThresholds>) {
  if (entry.degenerate || entry.inverted) return Number.POSITIVE_INFINITY;
  return Math.max(entry.stretchRatio / thresholds.maxStretchRatio, entry.compressionRatio / thresholds.maxCompressionRatio, entry.anisotropy / thresholds.maxAnisotropy);
}
function positive(value: unknown, fallback: number) { const numeric = Number(value); return Number.isFinite(numeric) && numeric > 0 ? numeric : fallback; }
