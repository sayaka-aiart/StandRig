// SPDX-License-Identifier: Apache-2.0
import { auditRigArtMeshDistortion } from './artMeshDistortion.js';
import { frameAt, inverseDelta, projector } from './depthProjection.js';
import { defaultHeadXYJumpPx, motionPeak, projectionScope, projectHeadXYMeshes } from './headXYQa.js';
import { EvaluationCache, withEvaluationCache } from './evaluationCache.js';
import { parameterDefinitionsForRig } from './parameters.js';
import type { RigDocument, RigPart, ParameterValues, RigArtMesh, RigArtMeshMultiBinding } from './types.js';
import type { ModelingOperationAction } from './operationRegistry.js';

type Request = Extract<ModelingOperationAction, { type: 'repair-local' }>;
const N = 17,
  count = N * N;
const anchor = (i: number) => (i % N) % 8 === 0 && Math.floor(i / N) % 8 === 0;
const axes = ['ParamAngleX', 'ParamAngleY'] as const;

// Condition the Gaussian on zero displacement at the centre, four poles and four corners.
// Rank-one elimination avoids a matrix dependency and leaves the other samples free.
function kernel() {
  const mat = Array.from({ length: count }, (_, i) =>
    Float64Array.from({ length: count }, (_, j) =>
      Math.exp(-(((i % N) - (j % N)) ** 2 + (Math.floor(i / N) - Math.floor(j / N)) ** 2) / (2 * 1.12 ** 2)),
    ),
  );
  for (let a = 0; a < count; a++)
    if (anchor(a)) {
      for (let i = 0; i < count; i++)
        if (i !== a) {
          const scale = mat[i][a] / mat[a][a];
          for (let j = 0; j < count; j++) mat[i][j] -= scale * mat[a][j];
          mat[i][a] = 0;
        }
      mat[a].fill(0);
    }
  return mat;
}

function neighbourhood(xy: Float64Array, free: boolean[], check: () => void) {
  const n = free.length;
  const distance = (i: number, j: number) =>
    (xy[i * 2] - xy[j * 2]) ** 2 + (xy[i * 2 + 1] - xy[j * 2 + 1]) ** 2;
  const spacing = free
    .map((_, i) => {
      check();
      let min = Infinity;
      for (let j = 0; j < n; j++) if (i !== j) min = Math.min(min, distance(i, j));
      return min;
    })
    .sort((a, b) => a - b);
  const radius2 = Math.max(36, 4 * spacing[Math.floor(n / 2)]);
  const weights = free.map((allowed, i) =>
    Float64Array.from({ length: n }, (_, j) =>
      allowed ? 0.65 * Math.exp((-0.5 * distance(i, j)) / radius2) + 0.34 + Number(i === j) * 0.01 : 0,
    ),
  );
  const means = weights.map((row) => row.reduce((a, b) => a + b, 0) / n);
  return (j: number, relative: boolean) => {
    const w = weights.map((row, i) => row[j] - (relative ? means[i] : 0));
    const scale = w[j] - (relative ? w.reduce((a, b) => a + b, 0) / n : 0);
    return scale > 1e-9 ? w.map((x) => x / scale) : undefined;
  };
}

function paths() {
  const out: number[][] = [];
  for (const step of [2, 1])
    for (let y = 0; y < N; y += step)
      for (let x = 0; x < N; x += step)
        for (const [dx, dy] of [
          [1, 0],
          [0, 1],
          [1, 1],
          [-1, 1],
        ]) {
          const at = (i: number) => {
            const u = x + i * dx * step,
              v = y + i * dy * step;
            return u >= 0 && u < N && v >= 0 && v < N ? v * N + u : -1;
          };
          if (at(-1) >= 0 && at(1) >= 0)
            out.push([at(-1), at(0), at(1), at(-2), dy === 0 || y === step ? at(2) : -1]);
        }
  return out;
}

function solve(samples: Float64Array[], free: boolean[], limit: number, check: () => void) {
  const n = free.length,
    field = samples.map((s) => s.slice()),
    weights = neighbourhood(samples[144], free, check);
  // An isolated faulty vertex must not pull a stationary neighbourhood along with it.
  const moving = free.map((_, i) =>
    samples.some(
      (xy) => Math.hypot(xy[2 * i] - samples[144][2 * i], xy[2 * i + 1] - samples[144][2 * i + 1]) > 1e-6,
    ),
  );
  const K = kernel(),
    walk = paths();
  let steps = 0,
    initial = 0;
  for (; steps < 70; steps++) {
    check();
    const errors = walk
      .flatMap(([a, b, c, d, e]) => {
        const issue = motionPeak(field[a], field[b], field[c], field[d], field[e], limit);
        return issue.index < 0 ? [] : [{ ...issue, a, b, c }];
      })
      .sort((a, b) => b.peak - a.peak);
    if (!steps) initial = errors.length;
    if (!errors.length) break;
    let changed = false;
    for (const { a, b, c, index, relative } of errors) {
      check();
      const acc = (i: number) => field[a][i] + field[c][i] - 2 * field[b][i];
      let x = acc(index),
        y = acc(index + 1);
      if (relative)
        for (let j = 0; j < n; j++) {
          x -= acc(j * 2) / n;
          y -= acc(j * 2 + 1) / n;
        }
      const size = Math.hypot(x, y);
      if (size <= limit * 0.952) continue;
      const v = weights(index / 2, relative);
      if (!v) continue;
      if (!relative) for (let i = 0; i < n; i++) if (!moving[i]) v[i] = 0;
      const u = K.map((row) => row[a] + row[c] - 2 * row[b]);
      const scale = u[a] + u[c] - 2 * u[b];
      if (scale <= 1e-9) continue;
      for (let i = 0; i < count; i++) {
        if (!u[i]) continue;
        const gain = (u[i] / scale) * (1 - (limit * 0.951) / size);
        for (let j = 0; j < n; j++) {
          field[i][2 * j] -= gain * v[j] * x;
          field[i][2 * j + 1] -= gain * v[j] * y;
        }
      }
      changed = true;
    }
    if (!changed) break;
  }
  return { steps, initial, field };
}

function offsets(doc: RigDocument, p: RigPart, pose: ParameterValues, delta: Float64Array) {
  const { vertices, project } = projector(doc, p, frameAt(doc, pose));
  return vertices.flatMap((v, i) => {
    const dx = delta[i * 2],
      dy = delta[i * 2 + 1];
    if (Math.hypot(dx, dy) < 1e-7) return [];
    const q = project(v);
    return [inverseDelta(v, project, { x: q.x + dx, y: q.y + dy })];
  });
}

export function planJump(
  doc: RigDocument,
  p: RigPart,
  pose: ParameterValues,
  blocked: Set<string>,
  check: () => void,
  bytes: number,
) {
  const m = p.artMesh!,
    n = m.vertices.length;
  if (n * n * 8 + n * count * 320 + 1000000 > bytes) throw Error('BUDGET_EXCEEDED jump field');
  const defs = parameterDefinitionsForRig(doc);
  const [xs, ys] = axes.map((id) => {
    const d = defs.find((d) => d.id === id);
    if (!d || d.min >= d.max || Math.abs((d.min + d.max) / 2 - d.default) > 1e-7)
      throw Error('UNSUPPORTED_FEATURE centred head axes required');
    return Array.from({ length: N }, (_, i) => d.min + ((d.max - d.min) * i) / (N - 1));
  });
  const inputs = ys.flatMap((ParamAngleY) => xs.map((ParamAngleX) => ({ ParamAngleX, ParamAngleY })));
  doc = projectionScope(doc, [p]);
  const byId = new Map(doc.parts.map((p) => [p.id, p]));
  return withEvaluationCache(new EvaluationCache(), () => {
    const samples = inputs.map((key) => {
      check();
      const xy = projectHeadXYMeshes(doc, [p], { ...pose, ...key }, byId).mesh.get(p.id);
      if (!xy) throw Error('QA_REGRESSION hidden jump sample');
      return xy;
    });
    const { steps, initial, field } = solve(
      samples,
      m.vertices.map((v) => !blocked.has(v.id)),
      defaultHeadXYJumpPx(doc),
      check,
    );
    let peak = 0;
    const layer: RigArtMeshMultiBinding = {
      parameters: [...axes],
      additive: true,
      interpolation: 'linear',
      layerId: 'repair.head-xy',
      keyforms: inputs.map((key, i) => {
        check();
        const delta = field[i].map((x, j) => x - samples[i][j]);
        for (let j = 0; j < n; j++) peak = Math.max(peak, Math.hypot(delta[j * 2], delta[j * 2 + 1]));
        return { inputs: key, offsets: anchor(i) ? [] : offsets(doc, p, { ...pose, ...key }, delta) };
      }),
    };
    const anchors = inputs.filter((_, i) => anchor(i));
    return { steps, initial, peak, anchors, layer };
  });
}

// A measured seam keeps its authored rest offset. Glued and pinned endpoints are never edited.
// Fit nine knots and reserve eight interleaved samples for verification.
export function planConnection(
  doc: RigDocument,
  p: RigPart,
  req: Request,
  base: ParameterValues,
  blocked: Set<string>,
  check: () => void,
  poses: ParameterValues[],
) {
  const link = req.connection,
    d = doc.parameters.find((x) => x.id === req.parameter);
  const peer = doc.parts.find((x) => x.id === link?.peerPartId);
  if (
    !link ||
    !peer?.artMesh?.enabled ||
    peer === p ||
    !d ||
    !(link.maxDriftPx > 0 && Number.isFinite(link.maxDriftPx))
  )
    throw Error('Invalid connection target or drift');
  const a = p.artMesh!.vertices.findIndex((v) => v.id === link.vertexId),
    b = peer.artMesh.vertices.findIndex((v) => v.id === link.peerVertexId);
  if (a < 0 || b < 0 || blocked.has(link.vertexId))
    throw Error('LOCKED_TARGET or unmapped connection vertex');
  const knots = [
    ...new Set([
      d.min,
      d.default,
      d.max,
      ...Array.from({ length: 9 }, (_, i) => d.min + ((d.max - d.min) * i) / 8),
    ]),
  ].sort((a, b) => a - b);
  const values = knots
    .flatMap((x, i) => (i ? [0.5 * (knots[i - 1] + x), x] : [x]))
    .map((v) => ({ ...base, [d.id]: v }));
  function gap(r: RigDocument, owner: RigPart, v: ParameterValues) {
    check();
    const pair = projectHeadXYMeshes(projectionScope(r, [owner, peer!]), [owner, peer!], v).mesh;
    const x = pair.get(owner.id),
      y = pair.get(peer!.id);
    if (!x || !y) throw Error('QA_REGRESSION hidden connection');
    return [y[b * 2] - x[a * 2], y[b * 2 + 1] - x[a * 2 + 1]];
  }
  const rest = gap(doc, p, base);
  const drift = (r: RigDocument, owner: RigPart, v: ParameterValues) =>
    gap(r, owner, v).map((x, j) => x - rest[j]);
  const verification = [...values, ...[req.pose, ...poses].map((v) => ({ ...base, ...v }))];
  const peak = (r: RigDocument, owner: RigPart) =>
    withEvaluationCache(new EvaluationCache(), () =>
      verification.reduce((high, v) => Math.max(high, Math.hypot(...drift(r, owner, v))), 0),
    );
  const layer = {
    parameter: d.id,
    layerId: 'repair.connection.' + d.id,
    additive: true,
    interpolation: 'linear' as const,
    keys: knots.map((input) => {
      const v = { ...base, [d.id]: input };
      const delta = new Float64Array(2 * p.artMesh!.vertices.length);
      delta.set(drift(doc, p, v), 2 * a);
      return { input, offsets: offsets(projectionScope(doc, [p]), p, v, delta) };
    }),
  };
  return { layer, values, peak, maxDriftPx: link.maxDriftPx };
}

export function addMotionLayer(
  m: RigArtMesh,
  plan: ReturnType<typeof planJump> | ReturnType<typeof planConnection>,
  amount: number,
) {
  const layer = structuredClone(plan.layer);
  for (const k of 'keys' in layer ? layer.keys : layer.keyforms)
    for (const o of k.offsets) {
      o.x *= amount;
      o.y *= amount;
    }
  if ('keys' in layer) return { ...m, bindings: [...(m.bindings ?? []), layer] };
  return { ...m, multiBindings: [...(m.multiBindings ?? []), layer] };
}

// Minimise the squared change to the candidate's bilinear knots when a combined
// body/head pose is just over the compression limit. Differentiate the actual
// sampler, so layered transforms need no model-specific Jacobian or vertex IDs.
export function relieveCompression(
  doc: RigDocument,
  p: RigPart,
  poses: ParameterValues[],
  blocked: Set<string>,
  check: () => void,
) {
  const mesh = p.artMesh!,
    layer = mesh.multiBindings?.at(-1);
  if (layer?.layerId !== 'repair.head-xy' || layer.keyforms.length !== count) return 0;
  const scoped = { ...doc, parts: [p] };
  const audit = (v: ParameterValues) => {
    check();
    return auditRigArtMeshDistortion(scoped, v);
  };
  const keys = layer.keyforms;
  const dx = keys[1].inputs.ParamAngleX - keys[0].inputs.ParamAngleX;
  const dy = keys[N].inputs.ParamAngleY - keys[0].inputs.ParamAngleY;
  let step = 0;
  for (; step < 8; step++) {
    const worst = withEvaluationCache(
      new EvaluationCache(),
      () =>
        poses
          .map((v) => ({ v, q: audit(v) }))
          .sort((a, b) => b.q.maxCompressionRatio - a.q.maxCompressionRatio)[0],
    );
    if (!worst) break;
    const { v, q } = worst,
      limit = q.thresholds.maxCompressionRatio;
    if (
      q.maxCompressionRatio <= limit ||
      q.maxCompressionRatio > 1.05 * limit ||
      q.invertedTriangleCount ||
      q.degenerateTriangleCount
    )
      break;
    const issue = q.worstTriangles.find((t) => t.compressionRatio === q.maxCompressionRatio);
    if (!issue) break;
    const t = issue.triangleIndex * 3;
    const ids = mesh.triangles
      .slice(t, t + 3)
      .map((i) => mesh.vertices[i].id)
      .filter((id) => !blocked.has(id));
    const vars = [];
    for (const [i, key] of keys.entries()) {
      if (
        anchor(i) ||
        Math.abs(key.inputs.ParamAngleX - v.ParamAngleX) >= dx ||
        Math.abs(key.inputs.ParamAngleY - v.ParamAngleY) >= dy
      )
        continue;
      for (const vertexId of ids) {
        let o = key.offsets.find((x) => x.vertexId === vertexId);
        if (!o) {
          o = { vertexId, x: 0, y: 0 };
          key.offsets.push(o);
        }
        for (const k of ['x', 'y'] as const) {
          const x = o[k],
            h = 1e-4;
          o[k] = x + h;
          const plus = audit(v).maxCompressionRatio;
          o[k] = x - h;
          const minus = audit(v).maxCompressionRatio;
          o[k] = x;
          vars.push({ o, k, d: (plus - minus) / (2 * h) });
        }
      }
    }
    const norm = vars.reduce((s, x) => s + x.d * x.d, 0);
    if (!(norm > 1e-10 && Number.isFinite(norm))) break;
    const gain = (q.maxCompressionRatio - limit * 0.9992) / norm;
    if (gain * Math.sqrt(norm) > 0.5) break;
    for (const { o, k, d } of vars) o[k] -= gain * d;
  }
  return step;
}
