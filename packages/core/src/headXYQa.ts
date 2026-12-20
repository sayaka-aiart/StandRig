// SPDX-License-Identifier: Apache-2.0
import { auditRigArtMeshDistortion, type ArtMeshDistortionThresholds } from "./artMeshDistortion.js";
import { createDeformerForPartLookup } from "./deformers.js";
import { frameAt, projector } from "./depthProjection.js";
import { EvaluationCache, withEvaluationCache } from "./evaluationCache.js";
import { applyPartGlueStitchOffset, hasGlueStitches, resolveGlueStitchOffsets } from "./glueVertex.js";
import { activeVisemeBank } from "./motionSync.js";
import { authoredParameterIds, defaultParameterValues, parameterDefinitionsForRig, usesCubismParameters } from "./parameters.js";
import type { ParameterValues, RigDocument, RigPart } from "./types.js";

export interface HeadXYExpression { id: string; values: ParameterValues; }
export interface HeadXYRequest {
  samples?: 9 | 17 | 33;
  minJumpPx?: number;
  partIds?: string[];
  /** Also test the midpoint between defaults and each selected expression. */
  includeHalf?: boolean;
  /** Omit for automatic selection. [] tests the base pose alone. */
  expressions?: HeadXYExpression[];
}
export interface HeadXYPoint { x: number; y: number; stageX: number; stageY: number; }
export interface HeadXYIssue {
  kind: "jump" | "distortion";
  partId: string; partName: string; expressionId: string; vertexId: string;
  points: HeadXYPoint[];
  changePx?: number;
  triangleIndex?: number;
  reason?: "inverted" | "degenerate" | "stretch" | "compression" | "anisotropy";
}
export interface HeadXYAudit {
  pass: boolean;
  samples: number; poseCount: number; minJumpPx: number;
  expressions: HeadXYExpression[]; omittedExpressions: number;
  partCount: number; checkedParts: number; jumpPartCount: number; jumpCount: number; distortionCount: number;
  findings: HeadXYIssue[]; omittedFindings: number;
}

const axes = ["ParamAngleX", "ParamAngleY"];
export const MAX_HEAD_EXPRESSIONS = 16;
const BASE = "neutral";

/** Single expressions at full strength, before the two head angles are applied. */
export function headXYExpressions(rig: RigDocument): HeadXYExpression[] {
  const defs = new Map(parameterDefinitionsForRig(rig).map(p => [p.id, p]));
  const bound = authoredParameterIds(rig);
  const poses: HeadXYExpression[] = [];
  function add(id: string, raw: ParameterValues) {
    const values: ParameterValues = {};
    for (const [key, value] of Object.entries(raw)) {
      const p = defs.get(key);
      if (p && bound.has(key) && !axes.includes(key)) {
        const v = Math.max(p.min, Math.min(p.max, value));
        if (v !== p.default) values[key] = v;
      }
    }
    if (Object.keys(values).length) poses.push({ id, values });
  }
  for (const arkit of [false, true]) {
    const prefix = arkit ? "arkit-" : "";
    const left: ParameterValues = arkit ? { ParamARKitEyeBlinkLeft: 1 } : { ParamEyeLOpen: 0 };
    const right: ParameterValues = arkit ? { ParamARKitEyeBlinkRight: 1 } : { ParamEyeROpen: 0 };
    add(prefix + "blink", { ...left, ...right });
    if (bound.has(Object.keys(left)[0]) && bound.has(Object.keys(right)[0])) {
      add(prefix + "wink-left", left);
      add(prefix + "wink-right", right);
    }
    const mouth: ParameterValues = arkit ? { ParamARKitJawOpen: 1 } : { ParamMouthOpen: 1, ParamMouthOpenY: 1 };
    add(prefix + "mouth-open", mouth);
    if (poses.some(p=>p.id===prefix+"blink") && poses.some(p=>p.id===prefix+"mouth-open"))
      add(prefix + "blink-open", {...left,...right,...mouth});
    add(prefix + "smile", arkit ? { ParamARKitMouthSmileLeft: 1, ParamARKitMouthSmileRight: 1 }
      : usesCubismParameters(rig) ? { ParamMouthForm: 1 } : { ParamMouthSmile: 1 });
  }
  for (const preset of activeVisemeBank(rig.facialPresets, rig)?.presets ?? []) add("viseme:" + preset.id, preset.values);
  for (const expr of rig.facialPresets?.expressions ?? []) {
    const values: ParameterValues = {};
    for (const p of expr.document.Parameters) {
      const base = defs.get(p.Id)?.default ?? 0;
      values[p.Id] = p.Blend === "Overwrite" ? p.Value : p.Blend === "Multiply" ? base * p.Value : base + p.Value;
    }
    add("expression:" + expr.id, values);
  }
  return poses;
}

interface Sample { x: number; y: number; mesh: Map<string, Float64Array>; }
type Progress = (done: number, total: number) => void;

// A static frame has no physics feedback. Keep connected Glue endpoints and ancestors,
// including indirect deformers and skin joints. Select expressions from the full rig.
export function projectionScope(rig: RigDocument, targets: RigPart[]): RigDocument {
  if (targets.length === rig.parts.length) return rig;
  const parts = new Set(targets.map(p => p.id));
  // Stitch chains can propagate across more than one pair. A soft seam reads
  // only its immediate neighbour's frame, never that neighbour's projected mesh.
  for (const id of parts) for (const g of rig.glue ?? []) {
    if (!g.enabled || g.status !== 'active' || g.mode !== 'stitch') continue;
    if (g.partAId === id) parts.add(g.partBId);
    if (g.partBId === id) parts.add(g.partAId);
  }
  const stitch = new Set(parts);
  const glue = rig.glue?.filter(g => g.enabled && g.status==='active' && (stitch.has(g.partAId) || stitch.has(g.partBId)));
  for (const g of glue ?? []) { parts.add(g.partAId); parts.add(g.partBId); }
  const owners = new Map(rig.parts.map(p => [p.id, p]));
  const defs = new Map((rig.deformers ?? []).map(d => [d.id,d]));
  const deformerOf = createDeformerForPartLookup(rig.deformers ?? []);
  const deformers = new Set<string>();
  for (const id of parts) {
    const p = owners.get(id);
    if (!p) continue;
    if (p.parentId) parts.add(p.parentId);
    const d = deformerOf(p);
    if (d) deformers.add(d.id);
    for (const j of p.artMesh?.skinning?.joints ?? []) deformers.add(j.deformerId);
  }
  for (const id of deformers) {
    const parent = defs.get(id)?.parentId;
    if (parent) deformers.add(parent);
  }
  return {...rig, glue, parts: rig.parts.filter(p => parts.has(p.id)), deformers: rig.deformers?.filter(d => deformers.has(d.id))};
}

/** Project in stage pixels with the same skin, warp and stitch order as playback. */
export function projectHeadXYMeshes(rig: RigDocument, parts: RigPart[], values: ParameterValues,
  byId = new Map(rig.parts.map(p=>[p.id,p])), stitched = hasGlueStitches(rig)) {
  const frame = frameAt(rig, values);
  const projections = new Map<string, ReturnType<typeof projector>>();
  function projection(p: RigPart) {
    let view = projections.get(p.id);
    if (!view) {
      view = projector(rig, p, frame);
      projections.set(p.id, view);
    }
    return view;
  }
  function visible(id: string) {
    const state = frame.parts.get(id);
    return state?.visible && state.opacity > 0;
  }
  const offsets = stitched ? resolveGlueStitchOffsets(rig, {
    values: frame.values,
    projectVertex(id, vertexId) {
      const p = byId.get(id);
      if (!p?.artMesh?.enabled || !visible(id)) return;
      const view = projection(p), v = view.vertices.find(v => v.id === vertexId);
      return v && view.project(v);
    }
  }).offsets : undefined;
  const mesh = new Map<string, Float64Array>();
  const active = parts.filter(p => visible(p.id));
  for (const p of active) {
    const view = projection(p), shift = offsets?.get(p.id);
    const coords = new Float64Array(view.vertices.length * 2);
    for (let i=0; i<view.vertices.length; i++) {
      const v = view.vertices[i];
      const q = applyPartGlueStitchOffset(shift, v.id, view.project(v));
      if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) throw Error("Non-finite headXY vertex " + p.id + "/" + v.id);
      coords[2*i] = q.x;
      coords[2*i+1] = q.y;
    }
    mesh.set(p.id, coords);
  }
  return {mesh, active, values:frame.values};
}

/** Scale with stage resolution while keeping small features testable on large canvases. */
export function defaultHeadXYJumpPx(rig: RigDocument) {
  return Math.max(2, Math.min(12, Math.round(.01 * Math.min(rig.stage.width, rig.stage.height))));
}

// For steps u and v, d = u + v and a = v - u. Compare the change in
// velocity to the total path length so opposite steps cannot cancel it.
function sharp(dx: number, dy: number, ax: number, ay: number, min: number) {
  const change = ax*ax + ay*ay;
  if (change <= min*min) return false;
  const length = .5 * (Math.sqrt((dx-ax)**2 + (dy-ay)**2) + Math.sqrt((dx+ax)**2 + (dy+ay)**2));
  return change > (.8*length)**2;
}

export function motionPeak(prev: Float64Array, current: Float64Array, next: Float64Array,
    earlier: Float64Array | undefined, later: Float64Array | undefined, minJumpPx: number) {
  // Evaluate both the absolute motion and motion relative to the part.
  // Fast head travel can otherwise mask a local reversal of an eyelid.
  let travelX = 0, travelY = 0, accelX = 0, accelY = 0;
  for (let i=0; i<current.length; i+=2) {
    travelX += next[i] - prev[i];
    travelY += next[i+1] - prev[i+1];
    accelX += next[i] + prev[i] - 2*current[i];
    accelY += next[i+1] + prev[i+1] - 2*current[i+1];
  }
  const count = current.length / 2;
  travelX /= count; travelY /= count; accelX /= count; accelY /= count;
  let peak = minJumpPx*minJumpPx, index = -1, relative = false;
  for (let i=0; i<current.length; i+=2) {
    const dx = next[i] - prev[i], dy = next[i+1] - prev[i+1];
    const ax = next[i] + prev[i] - 2*current[i], ay = next[i+1] + prev[i+1] - 2*current[i+1];
    const change = ax*ax + ay*ay;
    if (change <= peak) continue;
    // Smooth arcs can reverse direction. If acceleration stays close over
    // the neighbouring interval, this is gradual curvature, not a pop.
    if (earlier || later) {
      const bx = earlier ? earlier[i] + current[i] - 2*prev[i] : later![i] + current[i] - 2*next[i];
      const by = earlier ? earlier[i+1] + current[i+1] - 2*prev[i+1] : later![i+1] + current[i+1] - 2*next[i+1];
      if ((ax-bx)**2 + (ay-by)**2 < .25*change) continue;
    }
    const absolute = sharp(dx,dy,ax,ay,minJumpPx);
    if (absolute || sharp(dx-travelX,dy-travelY,ax-accelX,ay-accelY,minJumpPx)) {
      relative = !absolute && (ax-accelX)**2 + (ay-accelY)**2 < change;
      peak = change;
      index = i;
    }
  }
  return {index, peak, relative};
}

export function auditHeadXY(rig: RigDocument, request: HeadXYRequest = {}, thresholds: ArtMeshDistortionThresholds = {}, progress?: Progress,
  inspectProjected?: (part:RigPart, xy:Float64Array)=>void): HeadXYAudit {
  if (!request || typeof request !== "object" || Array.isArray(request) ||
      (request.includeHalf !== undefined && typeof request.includeHalf !== "boolean") ||
      Object.keys(request).some(k => !["samples","minJumpPx","partIds","expressions","includeHalf"].includes(k))) throw Error("Invalid headXY request");
  const n = request.samples ?? 17, minJumpPx = request.minJumpPx ?? defaultHeadXYJumpPx(rig);
  if (![9,17,33].includes(n) || !Number.isFinite(minJumpPx) || minJumpPx <= 0) throw Error("Invalid headXY samples or minJumpPx");
  const ids = request.partIds;
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length)) throw Error("Invalid headXY partIds");
  const parts = rig.parts.filter(p => p.artMesh?.enabled && p.kind === "image" && (!ids || ids.includes(p.id)));
  if (!parts.length || (ids && parts.length !== ids.length)) throw Error("頭部XYの検査には有効なアートメッシュが必要です。");
  // Only four scan lines survive. Bound the working set even for very dense imported models.
  if (parts.reduce((s,p) => s + p.artMesh!.vertices.length, 0) * 16 * n * 4 > 128 * 1024 * 1024)
    throw Error("メッシュが大きいため、分割数を下げるか、検査するパーツを絞ってください。");
  const definitions = new Map(parameterDefinitionsForRig(rig).map(p => [p.id, p]));
  const base = defaultParameterValues(rig);
  const [xs, ys] = axes.map(axis => {
    const p = definitions.get(axis)!;
    if (!Number.isFinite(p.max - p.min) || p.max <= p.min) throw Error("Invalid headXY range " + axis);
    return Array.from({length:n}, (_, i) => p.min + (p.max - p.min) * i / (n - 1));
  });
  const auto = request.expressions === undefined ? headXYExpressions(rig) : [];
  const chosen = request.expressions === undefined ? auto.slice(0, MAX_HEAD_EXPRESSIONS) : request.expressions;
  if (!Array.isArray(chosen) || chosen.length > MAX_HEAD_EXPRESSIONS) throw Error("Invalid headXY expression count");
  const seen = new Set([BASE]);
  const expressions: HeadXYExpression[] = [{ id: BASE, values: {} }];
  for (const pose of chosen) {
    if (!pose || typeof pose.id !== "string" || !pose.id.trim() || seen.has(pose.id) || !pose.values ||
        typeof pose.values !== "object" || Array.isArray(pose.values) || !Object.keys(pose.values).length) throw Error("Invalid headXY expression");
    for (const [key,value] of Object.entries(pose.values)) {
      const p = definitions.get(key);
      if (axes.includes(key) || !p || !Number.isFinite(value) || value < p.min || value > p.max) throw Error("Invalid headXY parameter " + key);
    }
    if (request.includeHalf) {
      if (pose.id.startsWith("half:")) throw Error("Reserved headXY expression prefix: half:");
      const values: ParameterValues = {};
      for (const [key,value] of Object.entries(pose.values)) values[key] = (base[key]+value)/2;
      expressions.push({id:"half:"+pose.id, values});
    }
    expressions.push({ id: pose.id, values: { ...pose.values } });
    seen.add(pose.id);
  }

  const byId = new Map(rig.parts.map(p => [p.id, p]));
  const projectedRig = projectionScope(rig,parts);
  const stitched = hasGlueStitches(projectedRig);
  const tested = new Set<string>(), jumping = new Set<string>();
  const worst = new Map<string, {score: number; issue: HeadXYIssue}>();
  let poseCount = 0, jumpCount = 0, distortionCount = 0;
  function record(part: RigPart, expressionId: string, score: number, issue: Omit<HeadXYIssue,"partId"|"partName"|"expressionId">) {
    // A single-part drill-down keeps independent events at different angles.
    const mid = issue.points[Math.floor(issue.points.length/2)];
    const key = JSON.stringify(ids?.length===1
      ? [part.id,expressionId,issue.kind,mid.x,mid.y] : [part.id,expressionId,issue.kind]);
    if ((worst.get(key)?.score ?? -1) < score) worst.set(key, {score, issue:{...issue, partId:part.id, partName:part.name, expressionId}});
  }
  function point(sample: Sample, part: RigPart, i: number): HeadXYPoint {
    const coords = sample.mesh.get(part.id)!;
    return {x:sample.x, y:sample.y, stageX:coords[i], stageY:coords[i+1]};
  }

  function sample(x: number, y: number, pose: HeadXYExpression): Sample {
    const values = {...base, ...pose.values, ParamAngleX:x, ParamAngleY:y};
    const projected = projectHeadXYMeshes(projectedRig,parts,values,byId,stitched);
    const sample: Sample = {x, y, mesh:projected.mesh};
    // The ordinary audit retains eight triangles. Audit each part independently
    // so a densely tessellated failure cannot hide a second affected part.
    let distorted = false;
    for (const p of projected.active) {
      tested.add(p.id);
      inspectProjected?.(p, projected.mesh.get(p.id)!);
      const audit = auditRigArtMeshDistortion({...rig, parts:[p]}, projected.values, thresholds);
      if (audit.pass) continue;
      distorted = true;
      const mesh = p.artMesh!;
      for (const v of audit.worstTriangles) {
        const index = mesh.triangles[3*v.triangleIndex];
        const ratios = [v.stretchRatio / audit.thresholds.maxStretchRatio, v.compressionRatio / audit.thresholds.maxCompressionRatio,
          v.anisotropy / audit.thresholds.maxAnisotropy];
        const score = Math.max(...ratios);
        const reason = v.inverted ? "inverted" : v.degenerate ? "degenerate" :
          (["stretch", "compression", "anisotropy"] as const)[ratios.indexOf(score)];
        record(p, pose.id, v.inverted || v.degenerate ? Infinity : score, {
          kind:"distortion", reason, triangleIndex:v.triangleIndex, vertexId:mesh.vertices[index].id, points:[point(sample,p,index*2)]
        });
      }
    }
    if (distorted) distortionCount++;
    return sample;
  }

  function compare(a: Sample, b: Sample, c: Sample, expressionId: string, before?: Sample, after?: Sample) {
    for (const [id, current] of b.mesh) {
      const prev = a.mesh.get(id), next = c.mesh.get(id);
      if (!prev || !next) continue; // Never compare across hidden frames.
      const earlier = before?.mesh.get(id), later = after?.mesh.get(id);
      const {index, peak} = motionPeak(prev, current, next, earlier, later, minJumpPx);
      if (index < 0) continue;
      const p = byId.get(id)!;
      jumpCount++;
      jumping.add(id);
      record(p, expressionId, Math.sqrt(peak)/minJumpPx, {
        kind:"jump", vertexId:p.artMesh!.vertices[index/2].id, changePx:Math.sqrt(peak),
        points:[point(a,p,index),point(b,p,index),point(c,p,index)]
      });
    }
  }

  const total = n*n*expressions.length;
  withEvaluationCache(new EvaluationCache(), () => {
    for (const pose of expressions) {
      const rows: Sample[][] = [];
      for (const [rowIndex,y] of ys.entries()) {
        if (rows.length === 4) rows.shift();
        const row = xs.map(x => sample(x,y,pose));
        poseCount += row.length;
        rows.push(row);
        for (let i=1; i<n-1; i++) {
          compare(row[i-1],row[i],row[i+1],pose.id,row[i-2],row[i+2]);
        }
        if (rows.length === 4) {
          // At the first interior row only the following neighbour exists.
          // From the next row onwards use the preceding neighbour.
          for (const j of rowIndex === 3 ? [1,2] : [2]) {
            for (let i=0; i<n; i++) {
              for (const step of [-1,0,1]) {
                if (step && (i===0 || i===n-1)) continue;
                compare(rows[j-1][i-step], rows[j][i], rows[j+1][i+step], pose.id,
                  rows[j-2]?.[i-2*step], rows[j+2]?.[i+2*step]);
              }
            }
          }
        }
        progress?.(poseCount,total);
      }
    }
  });
  if (!tested.size) throw Error("表示中のアートメッシュがありません。");
  // Keep structural failures visible even if many other parts move abruptly.
  const findings = [...worst.values()].sort((a,b) =>
    Number(a.issue.kind==="jump") - Number(b.issue.kind==="jump") || b.score-a.score
  ).slice(0,64).map(v=>v.issue);
  return {pass:jumpCount===0 && distortionCount===0, samples:n, poseCount, minJumpPx, expressions,
    omittedExpressions:Math.max(0,auto.length-chosen.length), partCount:parts.length, checkedParts:tested.size,
    jumpPartCount:jumping.size, jumpCount, distortionCount, findings, omittedFindings:worst.size-findings.length};
}
