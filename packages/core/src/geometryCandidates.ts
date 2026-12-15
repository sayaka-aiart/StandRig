// SPDX-License-Identifier: Apache-2.0
import { isValidArtMesh } from "./artMesh.js";
import { auditRigArtMeshDistortion, type TriangleKernel } from "./artMeshDistortion.js";
import { executeModelingOperation, type ModelingOperation } from "./modelingOps.js";
import { defaultParameterValues, parameterDefinitionsForRig } from "./parameters.js";
import { EvaluationCache, withEvaluationCache } from "./evaluationCache.js";
import type { ParameterValues, RigArtMeshVertexOffset, RigDocument, RigPart } from "./types.js";

export interface CandidateSet {
  id: string;
  operations: ModelingOperation[];
  targetError: number;
}

export function geometryPart(rig: RigDocument, id: string) {
  const part = rig.parts.find(p => p.id === id);
  if (!part?.artMesh?.enabled || !isValidArtMesh(part.artMesh)) throw Error("Valid ArtMesh required for " + id);
  const mesh = part.artMesh;
  if (mesh.vertices.length > 20000 || mesh.triangles.length > 120000) throw Error("Candidate mesh too large");
  const fixed = new Set([...(mesh.generator.quality?.lockedVertexIds ?? []), ...(mesh.generator.quality?.pinnedVertexIds ?? [])]);
  for (const glue of rig.glue ?? []) {
    if (!glue.enabled || glue.status !== "active") continue;
    for (const pair of glue.vertexPairs ?? []) {
      if (glue.partAId === id) fixed.add(pair.a);
      if (glue.partBId === id) fixed.add(pair.b);
    }
  }
  return { part, mesh, fixed };
}

export function meshKey(part: RigPart, parameter: string, input: number, offsets: RigArtMeshVertexOffset[]): ModelingOperation {
  return { id: "mesh-" + part.id + "-" + parameter + "-" + input, name: "Mesh deformation",
    target: { partIds: [part.id] }, action: { type: "artmesh-binding-key", parameter, input, offsets, additive: true, interpolation: "linear" } };
}

/** Isolate selected parts and any physics settings modified by a proposal. */
export function previewGeometry(rig: RigDocument, operations: ModelingOperation[]) {
  const ids = new Set(operations.flatMap(op => op.target.partIds ?? []));
  const copy = { ...rig,
    ...(operations.some(o=>o.action.type==="strand-constraints") ? {physics:structuredClone(rig.physics)} : {}),
    parts: rig.parts.map(p => ids.has(p.id) ? structuredClone(p) : p) };
  for (const op of operations) {
    const result = executeModelingOperation(copy, op, { dryRun: false });
    if (result.skipped.length || result.matchedPartIds.length !== 1) throw Error("Candidate skipped: " + (result.skipped[0]?.reason ?? op.id));
  }
  return copy;
}

/** A local score ranks alternatives. Full-rig render QA remains part of the transaction. */
export function rankGeometry(rig: RigDocument, sets: CandidateSet[], poses: ParameterValues[], kernel?: TriangleKernel) {
  const ranked = sets.map(set => {
    const candidate = previewGeometry(rig, set.operations);
    const selected = new Set(set.operations.flatMap(op => op.target.partIds ?? []));
    const subset = { ...candidate, parts: candidate.parts.filter(p => selected.has(p.id)) };
    const cache = new EvaluationCache();
    let inverted = 0, degenerate = 0, worst = 1, failedPoses = 0;
    for (const pose of poses) {
      const result = withEvaluationCache(cache, () => auditRigArtMeshDistortion(subset, pose, {}, kernel));
      if (!result.pass || !result.triangleCount) failedPoses++;
      inverted += result.invertedTriangleCount;
      degenerate += result.degenerateTriangleCount;
      worst = Math.max(worst, result.maxStretchRatio, result.maxCompressionRatio, result.maxAnisotropy);
    }
    const score = Number.isFinite(worst) ? worst + set.targetError : Number.MAX_VALUE;
    return { ...set, pass: failedPoses === 0 && Number.isFinite(worst) && Number.isFinite(score) && set.operations.length > 0,
      poseCount: poses.length, failedPoses, inverted, degenerate, worst, score };
  });
  ranked.sort((a,b) => Number(b.pass)-Number(a.pass) || a.failedPoses-b.failedPoses || a.score-b.score);
  return ranked;
}

export interface HandleRequest {
  partId: string;
  parameter: string;
  input: number;
  handles: RigArtMeshVertexOffset[];
  maxOffset?: number;
}

/** Smooth sparse local displacements over mesh adjacency. The handles and protected vertices
 * are Dirichlet boundaries, so a disconnected component without a handle cannot drift. */
export function handleCandidates(rig: RigDocument, request: HandleRequest, kernel?: TriangleKernel) {
  const {part,mesh,fixed} = geometryPart(rig, request.partId);
  const { parameter, input, handles, maxOffset = 4096 } = request;
  const def = parameterDefinitionsForRig(rig).find(p => p.id === parameter);
  const defaults = defaultParameterValues(rig);
  if (!def || !Number.isFinite(input) || input < def.min || input > def.max || Math.abs(input-defaults[parameter]) < 1e-4) throw Error("Invalid handle parameter or key");
  if (mesh.bindings?.some(b => b.parameter === parameter)) throw Error("Existing mesh axis is protected");
  if (!Array.isArray(handles) || !handles.length || handles.length > mesh.vertices.length || !Number.isFinite(maxOffset) || maxOffset <= 0) throw Error("Invalid handle list or range");
  const index = new Map(mesh.vertices.map((v,i) => [v.id, i]));
  const targets = new Map<number,RigArtMeshVertexOffset>();
  for (const h of handles) {
    const i = index.get(h.vertexId);
    if (i === undefined || fixed.has(h.vertexId) || targets.has(i)) throw Error("Unknown, protected or repeated handle: " + h.vertexId);
    if (!Number.isFinite(h.x) || !Number.isFinite(h.y) || Math.hypot(h.x,h.y)>maxOffset) throw Error("Handle exceeds displacement range");
    targets.set(i,h);
  }
  const adjacent = mesh.vertices.map(()=>new Set<number>());
  for (let t=0;t<mesh.triangles.length;t+=3) for (let j=0;j<3;j++) {
    const i=mesh.triangles[t+j], k=mesh.triangles[t+(j+1)%3];
    adjacent[i].add(k); adjacent[k].add(i);
  }
  const sets = [0.15,0.55,0.95].map(spread => {
    let current = new Float64Array(2*mesh.vertices.length), next = current.slice();
    for (const [i,h] of targets) current.set([h.x,h.y],i*2);
    for (let step=0;step<24;step++) {
      for (let i=0;i<mesh.vertices.length;i++) {
        if (fixed.has(mesh.vertices[i].id)) continue;
        const h=targets.get(i);
        if (h) { next[2*i]=h.x; next[2*i+1]=h.y; continue; }
        let x=0,y=0;
        for (const k of adjacent[i]) { x+=current[2*k]; y+=current[2*k+1]; }
        const weight=spread/Math.max(1,adjacent[i].size);
        next[2*i]=x*weight; next[2*i+1]=y*weight;
      }
      [current,next]=[next,current];
    }
    const offsets=mesh.vertices.flatMap((v,i) => fixed.has(v.id) ? [] : [{vertexId:v.id,x:current[2*i],y:current[2*i+1]}]);
    const zeros=offsets.map(o=>({...o,x:0,y:0}));
    const keys=[...new Set([def.min,defaults[parameter],input,def.max])].sort((a,b)=>a-b);
    const operations=keys.map(key => meshKey(part,parameter,key,
      key===input || (key-defaults[parameter])/(input-defaults[parameter])>1 ? offsets : zeros));
    return { id:"spread-"+spread, operations, targetError:0 };
  });
  const samples = [...new Set([def.min,defaults[parameter],input,def.max,(input+defaults[parameter])/2])];
  return rankGeometry(rig, sets, samples.map(v => ({...defaults,[parameter]:v})), kernel);
}
