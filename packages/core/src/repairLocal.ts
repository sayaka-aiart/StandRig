import { relieveCompression, addMotionLayer, planConnection, planJump } from './motionRepair.js';
import { EvaluationCache, withEvaluationCache } from './evaluationCache.js';
import { auditRigArtMeshDistortion } from './artMeshDistortion.js';
import { deformPath, type Bezier } from './deformPath.js';
import { constrainedWeights } from './blendRules.js';
import { maskConsumers, compareMaskConsumers } from './repairMask.js';
import { dependencies, projectedTriangle } from './meshObservation.js';
import { auditHeadXY, headXYExpressions, projectionScope, projectHeadXYMeshes } from './headXYQa.js';
import { defaultParameterValues } from './parameters.js';
import { fixedIds } from './meshObservation.js';
import { forms, writeForm } from './formEdit.js';
import { checkRules } from './blendRules.js';
import type { ModelingOperationAction } from './operationRegistry.js';
import type { RigDocument, RigPart, ParameterValues } from './types.js';
type Request = Extract<ModelingOperationAction, { type: 'repair-local' }>;

function metrics(doc: RigDocument, p: RigPart, values: ParameterValues) {
  const xy = projectHeadXYMeshes(projectionScope(doc, [p]), [p], values).mesh.get(p.id);
  if (!xy) throw Error('QA_REGRESSION undrawn ' + p.id);
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (let i = 0; i < xy.length; i += 2) {
    left = Math.min(left, xy[i]);
    right = Math.max(right, xy[i]);
    top = Math.min(top, xy[i + 1]);
    bottom = Math.max(bottom, xy[i + 1]);
  }
  if (right <= 0 || left >= doc.stage.width || bottom <= 0 || top >= doc.stage.height)
    throw Error('QA_REGRESSION off stage ' + p.id);
  const audit = auditRigArtMeshDistortion({ ...doc, parts: [p] }, values);
  const invalid = new Set(audit.violations.map((x) => x.triangleIndex));
  // Local distortion alone cannot see a fold introduced by a parent or a seam.
  const mesh = p.artMesh!;
  for (let i = 0; i < mesh.triangles.length / 3; i++) {
    const { issue, current } = projectedTriangle(mesh, xy, i);
    if (!Number.isFinite(current)) throw Error('QA_REGRESSION nonfinite projection ' + p.id);
    if (issue) invalid.add(i);
  }
  const issues = [...invalid];
  return {
    violations: issues.length,
    issues,
    worst: Math.max(audit.maxCompressionRatio, audit.maxStretchRatio, audit.maxAnisotropy),
    xy,
  };
}

export type RepairScorer = (
  doc: RigDocument,
  id: string,
  pose: ParameterValues,
  verifyMask?: string[],
) => { visiblePixels: number; rgbaHash?: string; referenceError?: number; missing?: Request['region'] };

function diagnose(
  doc: RigDocument,
  scope: RigPart[],
  request: Request,
  defaults: ParameterValues,
  check: () => void,
) {
  const auto = request.issueType === 'auto' && !request.connection,
    provided = Object.keys(request.pose).length > 0;
  const choices =
    auto && !provided
      ? headXYExpressions(doc)
          .slice(0, 16)
          .map((e) => e.values)
      : [request.pose];
  if (auto && !provided)
    for (const p of scope) {
      for (const b of p.artMesh?.multiBindings ?? [])
        for (const k of b.keyforms)
          if (
            choices.length < 64 &&
            k.offsets.length &&
            b.parameters.some((id) => k.inputs[id] !== defaults[id])
          )
            choices.push({ ...k.inputs });
      for (const s of p.artMesh?.blendShapes ?? [])
        if (choices.length < 64) choices.push({ [s.parameter]: s.targetInput });
      for (const b of p.artMesh?.bindings ?? [])
        for (const k of b.keys)
          if (k.input !== defaults[b.parameter] && choices.length < 64)
            choices.push({ [b.parameter]: k.input });
    }
  if (!choices.length) choices.push({});
  const candidates: { part: RigPart; pose: ParameterValues; count: number }[] = [];
  const add = (part: RigPart, pose: ParameterValues) => {
    check();
    const count = metrics(doc, part, { ...defaults, ...pose }).violations;
    candidates.push({ part, pose, count });
  };
  for (const pose of choices) for (const p of scope) add(p, pose);
  let discoveryPoses = 0;
  let jump = false;
  if (
    (request.issueType === 'jump' || (auto && (!provided || !candidates.some((x) => x.count)))) &&
    ['ParamAngleX', 'ParamAngleY'].every((k) => Object.hasOwn(defaults, k))
  ) {
    const extra = Object.fromEntries(
      Object.entries(request.pose).filter(([id]) => !['ParamAngleX', 'ParamAngleY'].includes(id)),
    );
    const expressions =
      auto && !provided ? undefined : Object.keys(extra).length ? [{ id: 'issue', values: extra }] : [];
    const scan = (samples: 9 | 17) =>
      auditHeadXY(
        doc,
        { samples, includeHalf: true, partIds: scope.map((p) => p.id), expressions },
        {},
        check,
      );
    let result = scan(9);
    discoveryPoses = result.poseCount;
    if (result.pass && !candidates.some((x) => x.count) && !request.region && !request.referencePng) {
      result = scan(17);
      discoveryPoses += result.poseCount;
    }
    if (result.checkedParts < scope.length) throw Error('QA_REGRESSION undrawn discovery target');
    for (const q of result.findings.slice(0, 32)) {
      if (q.kind === 'jump' && !jump && !request.region && (!request.referencePng || !auto)) {
        const mid = q.points[1];
        candidates.unshift({
          part: scope.find((p) => p.id === q.partId)!,
          pose: {
            ...result.expressions.find((e) => e.id === q.expressionId)?.values,
            ParamAngleX: mid.x,
            ParamAngleY: mid.y,
          },
          count: 0,
        });
        jump = true;
      }
      if (q.kind === 'jump') continue;
      const point = q.points[Math.floor(q.points.length / 2)];
      add(
        scope.find((p) => p.id === q.partId)!,
        {
          ...result.expressions.find((e) => e.id === q.expressionId)?.values,
          ParamAngleX: point.x,
          ParamAngleY: point.y,
        },
      );
    }
  }
  const { part, pose, count } = candidates.sort((a, b) => b.count - a.count)[0];
  const active = Object.keys(pose).filter((k) => pose[k] !== defaults[k]);
  const values = { ...defaults, ...pose };
  const causes = active
    .map((parameter) => {
      check();
      const reset = metrics(doc, part, { ...values, [parameter]: defaults[parameter] });
      return { parameter, removed: count - reset.violations, worst: reset.worst };
    })
    .sort((a, b) => b.removed - a.removed || a.worst - b.worst || a.parameter.localeCompare(b.parameter));
  const driver = request.parameter ?? causes[0]?.parameter ?? '';
  const m = part.artMesh!;
  const weights = constrainedWeights(m, values);
  const shapes = (m.blendShapes ?? []).filter((s, i) =>
    request.shapeId ? s.id === request.shapeId : weights[i].channels.x || weights[i].channels.y,
  );
  const interference = shapes.find((s) => {
    const test = {
      ...part,
      artMesh: { ...m, blendShapes: m.blendShapes!.map((b) => (b === s ? { ...b, offsets: [] } : b)) },
    };
    return (
      metrics({ ...doc, parts: doc.parts.map((p) => (p === part ? test : p)) }, test, values).violations <
      count
    );
  });
  const paths = doc.metadata?.deformationPaths?.filter((p) => p.partId === part.id) ?? [];
  const path = paths.find((p) =>
    request.pathId
      ? p.id === request.pathId
      : p.poses.some((k) => {
          if (!k.layerId || !Object.entries(k.inputs).every(([key, v]) => values[key] === v)) return false;
          if (interference) return k.layerId === interference.id;
          if (!count || !m.multiBindings?.some((b) => b.layerId === k.layerId)) return false;
          const test = {
            ...part,
            artMesh: { ...m, multiBindings: m.multiBindings.filter((b) => b.layerId !== k.layerId) },
          };
          return (
            metrics({ ...doc, parts: doc.parts.map((q) => (q === part ? test : q)) }, test, values)
              .violations < count
          );
        }),
  );
  const pathPose = path?.poses.find((k) =>
    request.poseId
      ? k.id === request.poseId
      : k.layerId && Object.entries(k.inputs).every(([key, v]) => values[key] === v),
  );
  const issueType =
    request.issueType === 'auto' && request.connection
      ? 'connection'
      : auto && jump && !count
        ? 'jump'
        : auto
          ? pathPose
            ? 'curve'
            : interference
              ? 'interference'
              : count
                ? 'inversion'
                : request.region || request.referencePng
                  ? 'coverage'
                  : 'inversion'
          : request.issueType;
  const parameter =
    request.parameter ??
    (issueType === 'interference'
      ? causes.find((c) => c.parameter !== interference?.parameter && c.removed > 0)?.parameter
      : undefined) ??
    driver;
  return {
    part,
    causes,
    discoveryPoses,
    action: { ...request, pose, issueType, parameter, shapeId: request.shapeId ?? interference?.id },
    path,
    pathPose,
  };
}

export function repairLocal(
  doc: RigDocument,
  scope: RigPart[],
  request: Request,
  poses: ParameterValues[] = [],
  scoreImage?: RepairScorer,
) {
  const defaults = defaultParameterValues(doc);
  if (request.referencePng !== undefined && !scoreImage)
    throw Error('UNSUPPORTED_FEATURE reference requires the service renderer');
  const check = () => {
    if (Date.now() - start >= time) throw Error('BUDGET_EXCEEDED repair time');
  };
  for (const [id, v] of Object.entries(request.pose))
    if (!doc.parameters.some((d) => d.id === id && v >= d.min && v <= d.max))
      throw Error('Unknown or out of range pose ' + id);
  const start = Date.now(),
    max = request.candidates ?? 8,
    rounds = request.rounds ?? 3;
  const time = Math.min(request.timeMs ?? 15000, 60000),
    memory = Math.min(request.memoryMiB ?? 256, 512);
  if (!scope.length || scope.some((p) => !p.artMesh?.enabled)) throw Error('UNMAPPED_REFERENCE repair mesh');
  if (
    !Number.isInteger(max) ||
    max < 1 ||
    max > 8 ||
    !Number.isInteger(rounds) ||
    rounds < 1 ||
    rounds > 3 ||
    time <= 0 ||
    memory <= 0
  )
    throw Error('BUDGET_EXCEEDED invalid budget');
  const working = scope.reduce(
    (sum, p) =>
      sum + JSON.stringify(p.artMesh).length * 12 + 16 * p.artMesh!.vertices.length * (poses.length + 36),
    0,
  );
  if (working > memory * 1048576) throw Error('BUDGET_EXCEEDED bytes ' + working);
  const {
    part: p,
    causes,
    discoveryPoses,
    action: a,
    path,
    pathPose,
  } = withEvaluationCache(new EvaluationCache(), () => diagnose(doc, scope, request, defaults, check));
  const values = { ...defaults, ...a.pose };
  const m = p.artMesh;
  if (!m) throw Error('Missing mesh');
  const budget = check;
  const initial = scoreImage?.(doc, p.id, a.pose);
  const coverage = initial
    ? { partId: p.id, pose: a.pose, before: initial.visiblePixels, after: initial.visiblePixels }
    : undefined;
  const before = withEvaluationCache(new EvaluationCache(), () => metrics(doc, p, values));
  const log = {
    issueType: a.issueType,
    pose: a.pose,
    partId: p.id,
    parameter: a.parameter,
    discoveryPoses,
    coverage,
    likelyCauses: causes.map((x) => x.parameter),
    driverChecks: causes,
    before: {
      violations: before.violations,
      worst: before.worst,
      triangles: before.issues,
      referenceError: initial?.referenceError,
    },
    attempts: [] as Record<string, unknown>[],
  };
  if (a.issueType === 'coverage') {
    const region = a.region ?? initial?.missing;
    if (!region || region.width <= 0 || region.height <= 0)
      return { ...log, accepted: false, reason: 'No missing reference coverage identified' };
    return {
      ...log,
      accepted: false,
      reason: 'artwork-remap or artwork-extend required',
      requiredArtwork: region,
      request: {
        type: 'artwork-remap',
        partId: p.id,
        region,
        reason: 'Extend the source behind the exposed region before deforming',
      },
    };
  }
  if (initial && !initial.visiblePixels)
    return { ...log, accepted: false, reason: 'QA_REGRESSION undrawn repair target' };
  if (m.linkedBlend) return { ...log, accepted: false, reason: 'Shared blend owners require joint review' };
  const protectsMask = dependencies(doc, p).maskedByThis.length > 0;
  if (protectsMask && (request.maskPolicy !== 'verify-dependents' || !scoreImage))
    return { ...log, accepted: false, reason: 'Protected mask dependents' };
  // Reserve full-size RGBA output, mask, content and scratch buffers.
  if (protectsMask && working + 4 * 4 * 1024 * 1024 > memory * 1048576)
    throw Error('BUDGET_EXCEEDED repair mask buffers');
  const graph = protectsMask ? maskConsumers(doc, p) : undefined;
  if (graph?.reason) return { ...log, accepted: false, reason: graph.reason };
  const verifyMask = (r: RigDocument, samples: ParameterValues[]) =>
    graph ? compareMaskConsumers(doc, r, graph.consumers, samples, scoreImage!, check) : undefined;
  if (a.issueType === 'jump' || a.issueType === 'connection') {
    const blocked = protectedVertices(doc, p);
    const fail = (reason: string) => ({ ...log, accepted: false, reason });
    if (before.violations) return fail('Repair distortion before motion');
    if (request.connection && scope.length !== 1) throw Error('Choose one connection owner');
    const expr = Object.fromEntries(
      Object.entries(a.pose).filter(([k]) => !['ParamAngleX', 'ParamAngleY'].includes(k)),
    );
    const plan =
      a.issueType === 'jump'
        ? planJump(doc, p, values, blocked, check, memory * 1048576 - working)
        : planConnection(doc, p, a, defaults, blocked, check, poses);
    const drift = 'maxDriftPx' in plan ? plan.peak(doc, p) : undefined;
    const source = { ...log.before, driftPx: drift, jumps: 'initial' in plan ? plan.initial : undefined };
    if ('initial' in plan ? !plan.initial || !plan.peak : drift! <= plan.maxDriftPx)
      return { ...fail('No repairable motion found'), before: source };
    if (
      (m.bindings ?? []).some((b) => b.layerId === plan.layer.layerId) ||
      (m.multiBindings ?? []).some((b) => b.layerId === plan.layer.layerId)
    )
      return fail('Protected existing repair layer');
    const anchors = 'anchors' in plan ? plan.anchors : [{}];
    const tests = [
      ...anchors,
      ...('values' in plan ? plan.values : []),
      a.pose,
      ...(Object.keys(request.pose).length ? [request.pose] : []),
      ...poses,
    ].map((v) => ({
      ...defaults,
      ...v,
    }));
    const original = withEvaluationCache(new EvaluationCache(), () =>
      tests.map((v) => {
        check();
        return metrics(doc, p, v);
      }),
    );
    if (original.some((q) => q.violations)) return fail('Existing QA pose distortion requires review');
    if (scoreImage)
      for (const pose of tests) {
        check();
        if (!scoreImage(doc, p.id, pose).visiblePixels) return fail('QA_REGRESSION undrawn source pose');
      }
    const amounts =
      'initial' in plan
        ? [1, 1.025, 1.05].slice(0, Math.min(max, rounds))
        : [Math.max(0, 1 - (plan.maxDriftPx * 0.98) / drift!), 1].slice(0, max);
    for (const [index, amount] of amounts.entries()) {
      check();
      const part = { ...p, artMesh: addMotionLayer(m, plan, amount) };
      const r = { ...doc, parts: doc.parts.map((x) => (x === p ? part : x)) };
      const attempt = {
        projectedViolations: 0,
        compressionSteps: 'initial' in plan ? relieveCompression(r, part, tests, blocked, check) : 0,
        amount,
        driftPx: 'values' in plan ? plan.peak(r, part) : undefined,
        maxMovePx: 'initial' in plan ? amount * plan.peak : undefined,
        steps: 'initial' in plan ? plan.steps : undefined,
        headPoses: 0,
        jumps: 0,
        violations: 0,
        worst: 0,
        visiblePixels: undefined as number | undefined,
        referenceError: undefined as number | undefined,
        rejected: undefined as string | undefined,
      };
      log.attempts.push(attempt);
      if ('values' in plan && attempt.driftPx! > plan.maxDriftPx)
        attempt.rejected = 'remaining connection drift';
      withEvaluationCache(new EvaluationCache(), () =>
        tests.forEach((pose, i) => {
          check();
          const q = metrics(r, part, pose);
          attempt.worst = Math.max(q.worst, attempt.worst);
          attempt.violations += q.violations;
          if (
            q.violations ||
            q.xy.some(
              (v, k) =>
                (i < anchors.length || blocked.has(m.vertices[k >> 1].id)) &&
                Math.abs(v - original[i].xy[k]) > 0.001,
            )
          )
            attempt.rejected = 'pose regression';
        }),
      );
      if (!attempt.rejected && ['ParamAngleX', 'ParamAngleY'].every((id) => Object.hasOwn(defaults, id))) {
        for (const samples of [9, 17] as const) {
          const audit = auditHeadXY(
            r,
            {
              partIds: [p.id],
              samples,
              includeHalf: true,
              expressions:
                request.issueType === 'auto' && !Object.keys(request.pose).length
                  ? undefined
                  : Object.keys(expr).length
                    ? [{ id: 'issue', values: expr }]
                    : [],
            },
            {},
            check,
            (owner, xy) => {
              const mesh = owner.artMesh!;
              for (let i = 0; i < mesh.triangles.length / 3; i++) {
                if (projectedTriangle(mesh, xy, i).issue) {
                  attempt.projectedViolations++;
                  attempt.rejected = 'projected triangle regression';
                  break;
                }
              }
            },
          );
          attempt.headPoses += audit.poseCount;
          attempt.jumps += audit.jumpCount;
          attempt.violations += audit.distortionCount;
          if (!audit.pass || !audit.checkedParts) {
            attempt.rejected = 'motion regression';
            break;
          }
        }
      }
      if (!attempt.rejected && scoreImage)
        for (const v of tests) {
          check();
          const pixels = scoreImage(r, p.id, v);
          if (!pixels.visiblePixels) {
            attempt.rejected = 'undrawn';
            break;
          }
        }
      if (attempt.rejected) continue;
      const pixels = scoreImage?.(r, p.id, a.pose);
      attempt.visiblePixels = pixels?.visiblePixels;
      attempt.referenceError = pixels?.referenceError;
      if (
        pixels &&
        (!pixels.visiblePixels || (pixels.referenceError ?? 0) > (initial?.referenceError ?? 0))
      ) {
        attempt.rejected = 'reference regression';
        continue;
      }
      // Include the peak of the proposed field even if QA specified only rest.
      const samples = [...tests];
      if (graph && 'initial' in plan) {
        const peaks = new Map<string, { mag: number; pose: ParameterValues }>();
        for (const k of part.artMesh.multiBindings!.at(-1)!.keyforms) {
          const mag = k.offsets.reduce((s, o) => Math.max(s, Math.hypot(o.x, o.y)), 0);
          const key = ['ParamAngleX', 'ParamAngleY']
            .map((id) => Math.sign(k.inputs[id] - defaults[id]))
            .join(',');
          if (mag > (peaks.get(key)?.mag ?? 0)) peaks.set(key, { mag, pose: { ...values, ...k.inputs } });
        }
        for (const { pose } of peaks.values()) samples.push(pose);
      }
      const maskEvidence = verifyMask(r, samples);
      if (maskEvidence) {
        Object.assign(attempt, { maskEvidence });
        if (maskEvidence.reason) {
          attempt.rejected = maskEvidence.reason;
          continue;
        }
      }
      check();
      if (coverage && pixels) coverage.after = pixels.visiblePixels;
      p.artMesh = part.artMesh;
      return {
        ...log,
        before: source,
        accepted: true,
        selected: index,
        headPoses: attempt.headPoses,
        after: {
          ...attempt,
          layerId: plan.layer.layerId,
          checkedSoloPoses: scoreImage ? tests.length : 0,
          replay: {
            id: 'repair-motion',
            name: 'Repair motion',
            target: { partIds: scope.map((x) => x.id) },
            action: { ...request, autoCommit: undefined },
          },
        },
      };
    }
    return { ...fail('No passing motion candidate'), before: source, bestUnresolved: log.attempts.at(-1) };
  }
  if (!before.violations) return { ...log, accepted: false, reason: 'No local distortion found' };
  if (a.issueType === 'curve' && (!path || !pathPose?.layerId))
    return {
      ...log,
      accepted: false,
      reason: 'deform-path-bind required',
      pathIds: doc.metadata?.deformationPaths?.filter((x) => x.partId === p.id).map((x) => x.id) ?? [],
    };
  const param = doc.parameters.find((d) => d.id === a.parameter);
  if (
    !param ||
    !Object.hasOwn(a.pose, param.id) ||
    values[param.id] === param.default ||
    values[param.id] < param.min ||
    values[param.id] > param.max
  )
    throw Error('Choose non-neutral driver');
  const blocked = protectedVertices(doc, p);
  if (
    a.issueType === 'curve' &&
    (path?.anchors?.some((k) => blocked.has(k.id)) || path?.derived?.some((k) => blocked.has(k.id)))
  )
    return { ...log, accepted: false, reason: 'Protected path anchor' };
  const ids = new Set(
    before.issues.flatMap((i) => m.triangles.slice(i * 3, i * 3 + 3)).map((i) => m.vertices[i].id),
  );
  const keys =
    m.bindings
      ?.filter((b) => b.parameter === a.parameter)
      .flatMap((b) => b.keys.filter((k) => k.input === values[param.id])) ?? [];
  const grids = (m.multiBindings ?? []).flatMap((b) =>
    b.parameters.includes(param.id) && b.parameters.every((id) => values[id] !== defaults[id])
      ? b.keyforms
          .filter(
            (k) =>
              b.parameters.every((id) => values[id] === k.inputs[id]) &&
              k.offsets.some((o) => ids.has(o.vertexId) && (o.x || o.y)),
          )
          .map((key) => ({ binding: b, key }))
      : [],
  );
  const grid = grids.length === 1 && !keys.length ? grids[0] : undefined;
  const shape = m.blendShapes?.find((s) => s.id === a.shapeId);
  const layer = 'repair.' + a.parameter + '.' + values[a.parameter];
  if (layer.length > 80 || !/^[a-zA-Z0-9._-]+$/.test(layer))
    throw Error('UNSUPPORTED_FEATURE repair layer id');
  if (
    !before.violations ||
    (a.issueType === 'interference' && (!shape || shape.offsets.some((o) => blocked.has(o.vertexId)))) ||
    (a.issueType === 'inversion' &&
      (keys.length + grids.length !== 1 ||
        grid?.key.offsets.some((o) => (o.x || o.y) && (!ids.has(o.vertexId) || blocked.has(o.vertexId)))))
  )
    return { ...log, accepted: false, reason: 'No unique local correction' };
  const offsets = keys[0]?.offsets.filter((o) => ids.has(o.vertexId) && !blocked.has(o.vertexId)) ?? [];
  const tests = [
    defaults,
    ...poses.map((v) => ({ ...defaults, ...v })),
    { ...values, [a.parameter]: (values[a.parameter] + param.default) / 2 },
  ];
  const original = tests.map((v) => metrics(doc, p, v));
  const verifyPoses = [...new Map(tests.map((v) => [JSON.stringify(v), v])).values()];
  if (scoreImage)
    for (const [i, v] of verifyPoses.entries()) {
      budget();
      if (!scoreImage(doc, p.id, v).visiblePixels)
        return { ...log, accepted: false, reason: 'QA_REGRESSION undrawn QA pose ' + i, failedPose: v };
    }
  const canScan = ['ParamAngleX', 'ParamAngleY'].every((k) => doc.parameters.some((d) => d.id === k));
  const expression = Object.fromEntries(
    Object.entries(a.pose).filter(([k]) => !['ParamAngleX', 'ParamAngleY'].includes(k)),
  );
  const scan = (r: RigDocument) =>
    canScan
      ? auditHeadXY(r, {
          samples: 9,
          partIds: [p.id],
          expressions: Object.keys(expression).length ? [{ id: 'issue', values: expression }] : [],
          includeHalf: true,
        })
      : undefined;
  const base = scan(doc);
  budget();
  let best:
    | {
        paths?: typeof doc.metadata;
        mesh: typeof m;
        score: number[];
        index: number;
        after: Record<string, unknown>;
      }
    | undefined;
  let stale = 0,
    prior = [before.violations, before.worst, initial?.referenceError ?? 0, 0],
    bestUnresolved: Record<string, unknown> | undefined,
    unresolvedScore: number[] | undefined;
  const batches = Math.min(max, rounds);
  const better = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
    return false;
  };
  for (let round = 0; round < batches && stale < 2; round++) {
    let progress = false;
    for (let i = Math.floor((round * max) / batches); i < Math.floor(((round + 1) * max) / batches); i++) {
      budget();
      const amount = ((i + 1) / max) * 0.9;
      const part = { ...p, artMesh: structuredClone(m) },
        r = { ...doc, parts: doc.parts.map((x) => (x === p ? part : x)) };
      let replay: ModelingOperationAction;
      let size = 0;
      let update: ModelingOperationAction | undefined;
      if (a.issueType === 'curve' && path && pathPose) {
        r.metadata = { ...doc.metadata, deformationPaths: structuredClone(doc.metadata!.deformationPaths) };
        const mix = (u: Bezier, v: Bezier) =>
          u.map((q, j) => ({ x: q.x + (v[j].x - q.x) * amount, y: q.y + (v[j].y - q.y) * amount })) as Bezier;
        update = {
          type: 'deform-path-update',
          pathId: path.id,
          poseId: pathPose.id,
          inputs: pathPose.inputs,
          curve: mix(pathPose.curve, path.rest),
          segments: pathPose.segments?.map((s, j) => mix(s, path.segments![j])),
        };
        replay = { type: 'deform-path-bake', pathId: path.id, poseId: pathPose.id };
        deformPath(r, p.id, update);
        deformPath(r, p.id, replay);
        size = amount;
      } else if (a.issueType === 'interference') {
        const rule = {
          id: layer,
          enabled: true,
          shapeIds: [shape!.id],
          parameter: a.parameter,
          curve: [
            { input: param.default, limit: 1 },
            { input: values[a.parameter], limit: 1 - amount },
          ].sort((l, h) => l.input - h.input),
        };
        if (m.constraints?.some((c) => c.id === layer)) throw Error('LOCKED_TARGET existing rule');
        replay = { type: 'blend-constraint-set', rule };
        (part.artMesh.constraints ??= []).push(rule);
        checkRules(part.artMesh, new Set(doc.parameters.map((d) => d.id)));
        size = amount;
      } else if (grid) {
        const source = {
          partId: p.id,
          channel: 'offsets' as const,
          inputs: grid.key.inputs,
          layerId: grid.binding.layerId,
        };
        replay = {
          type: 'form-scale',
          source,
          destination: { ...source, layerId: layer },
          space: 'local',
          amount: -amount,
        };
        forms(r, replay);
        size = grid.key.offsets.reduce((s, o) => s + amount * Math.hypot(o.x, o.y), 0);
      } else {
        const delta = offsets.map((o) => ({ vertexId: o.vertexId, x: -amount * o.x, y: -amount * o.y }));
        replay = {
          type: 'artmesh-blend-shape',
          id: layer,
          parameter: a.parameter,
          neutralInput: param.default,
          targetInput: values[a.parameter],
          offsets: delta,
          additive: true,
        };
        size = delta.reduce((s, o) => s + Math.hypot(o.x, o.y), 0);
        writeForm(
          r,
          {
            partId: p.id,
            inputs: { [a.parameter]: values[a.parameter] },
            channel: 'offsets',
            layerId: layer,
          },
          delta,
        );
      }
      const result = metrics(r, part, values);
      const pixels = scoreImage?.(r, p.id, a.pose);
      budget();
      const attempt = {
        referenceError: pixels?.referenceError,
        visiblePixels: pixels?.visiblePixels,
        prepare: update
          ? {
              id: 'path-update-' + i,
              name: 'Update corrective path',
              target: { partIds: [p.id] },
              action: update,
            }
          : undefined,
        round,
        amount,
        violations: result.violations,
        worst: result.worst,
        size,
        replay: {
          id: 'repair-' + round + '-' + i,
          name: 'Local correction',
          target: { partIds: [p.id] },
          action: replay,
        },
      };
      if (pixels && !pixels.visiblePixels) {
        log.attempts.push({ ...attempt, rejected: 'undrawn' });
        continue;
      }
      const score = [result.violations, result.worst, pixels?.referenceError ?? 0, size];
      if (better(score, prior)) {
        progress = true;
        prior = score;
      }
      if (result.violations || result.violations >= before.violations) {
        if (!unresolvedScore || better(score, unresolvedScore)) {
          bestUnresolved = attempt;
          unresolvedScore = score;
        }
        log.attempts.push({ ...attempt, rejected: 'remaining violations' });
        continue;
      }
      let rejected = false;
      for (const [j, v] of tests.entries()) {
        const q = metrics(r, part, v);
        if (
          q.issues.some((k) => !original[j].issues.includes(k)) ||
          (v[a.parameter] === param.default && q.xy.some((x, k) => Math.abs(x - original[j].xy[k]) > 0.001))
        )
          rejected = true;
      }
      if (scoreImage && !rejected)
        for (const v of verifyPoses) {
          budget();
          if (!scoreImage(r, p.id, v).visiblePixels) {
            rejected = true;
            break;
          }
        }
      const head = scan(r);
      budget();
      if (head && (!head.checkedParts || head.jumpCount || head.distortionCount)) rejected = true;
      const maskEvidence = !rejected ? verifyMask(r, [values, ...verifyPoses]) : undefined;
      if (maskEvidence) Object.assign(attempt, { maskEvidence });
      if (maskEvidence?.reason) rejected = true;
      log.attempts.push({
        ...attempt,
        rejected: maskEvidence?.reason ?? (rejected ? 'pose regression' : undefined),
      });
      if (rejected) continue;
      if (!best || better(score, best.score))
        best = {
          paths: update ? r.metadata : undefined,
          mesh: part.artMesh,
          score,
          index: log.attempts.length - 1,
          after: {
            ...attempt,
            checkedSoloPoses: scoreImage ? verifyPoses.length : 0,
            headPoses: head?.poseCount,
            skipped: head ? [] : ['missing head axes'],
          },
        };
    }
    stale = progress ? 0 : stale + 1;
  }
  budget();
  if (!best)
    return {
      ...log,
      accepted: false,
      bestUnresolved,
      reason: 'No passing candidate',
      headPoses: base?.poseCount,
    };
  if (coverage) coverage.after = Number(best.after.visiblePixels);
  if (best.paths) doc.metadata = best.paths;
  p.artMesh = best.mesh;
  return { ...log, accepted: true, selected: best.index, after: best.after, headPoses: base?.poseCount };
}

function protectedVertices(doc: RigDocument, p: RigPart) {
  const blocked = fixedIds(doc, p);
  for (const g of doc.glue ?? [])
    for (const pair of g.vertexPairs ?? []) {
      if (g.partAId === p.id) blocked.add(pair.a);
      if (g.partBId === p.id) blocked.add(pair.b);
    }
  return blocked;
}
