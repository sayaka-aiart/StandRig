import { independentSamples,validStrandChain } from "./strandPhysics.js";
import { inferPartRole } from "./partRoles.js";
import { downstreamParameters, partUsesMeshParameter, partUsesNonMeshParameter, partUsesPhysicsParameter } from "./physicsTargets.js";
import { pendulumPhysicsIssues } from "./pendulumPhysics.js";
import { runPhysicsTemporalQa, type PhysicsTemporalQaResult } from "./physicsQa.js";
import type { RigDeformer, RigDocument, RigPart, RigPartRole } from "./types.js";

/** Parts that are treated as a fixed skeleton during secondary motion. */
export const PHYSICS_STRUCTURAL_ROLES: ReadonlySet<RigPartRole> = new Set(["face", "neck", "torso"]);

/**
 * Only these confirmed roles may receive direct secondary-motion output.
 * Eyes and brows are included for follow-through (iris squash, lash and brow overshoot after a blink or an expression change).
 * Parameter-driven ArtMesh-only soft cheek/contour follow-through on confirmed `face` parts and synced `face-feature` overlays
 * is also permitted while rigid transforms on `face`, `neck`, and `torso` remain root-locked (`structuralMotion === 0`) and `mouth` stays excluded.
 */
export const PHYSICS_ALLOWED_ROLES: ReadonlySet<RigPartRole> = new Set([
  "eye-left",
  "eye-right",
  "brow-left",
  "brow-right",
  "hair-front",
  "hair-back",
  "hair-side",
  "hair-tail-left",
  "hair-tail-right",
  "soft-tissue",
  "clothing",
  "accessory"
]);

/** Limb follow-through is restricted to ArtMesh parameter bindings. */
export const PHYSICS_ARM_MESH_ROLES: ReadonlySet<RigPartRole> = new Set(["upper-arm", "forearm", "hand"]);

/**
 * Older arm rigs predate limb roles. Accept only a matching side, dedicated
 * arm output, canonical part ID and independent layer name. Never write a
 * role back or override a suggested, rejected or explicitly assigned role.
 */
function legacyArmMeshRole(part: RigPart, parameter: string): RigPartRole | undefined {
  if (part.role !== undefined || part.roleStatus !== undefined) return;
  const output = /^ParamPhys(Arm|Hand)([LR])\d+$/.exec(parameter);
  if (!output) return;
  const side = output[2].toLowerCase();
  const id = /^(upper-arm|forearm|hand|sleeve(?:-body)?)-(?:screen-)?([lr])$/.exec(part.id);
  if (!id || side !== id[2] || (output[1] === "Hand" && id[1] !== "hand")) return;
  if (side === "l" ? /画面右|\bright\b/i.test(part.name) : /画面左|\bleft\b/i.test(part.name)) return;
  const role = inferPartRole({kind:part.kind, name:part.name})?.role;
  if (id[1].startsWith("sleeve")) return role === "clothing" && /袖|\bsleeve\b/i.test(part.name) ? role : undefined;
  return role === id[1] ? role : undefined;
}

export interface PhysicsSafetyOptions {
  frames?: number;
  dt?: number;
  chainIds?: string[];
  driveFrames?: number;
  settleFrames?: number;
  releaseExternalForces?: boolean;
}

export interface PhysicsSafetyTarget {
  partId: string;
  name: string;
  role?: RigPartRole;
  roleStatus?: string;
  /** Read-only compatibility decision for a pre-role arm mesh. */
  legacyMeshRole?: RigPartRole;
  structural: boolean;
  allowed: boolean;
  source: "part" | "deformer" | "parameter";
  deformerId?: string;
  parameter?: string;
}

export interface PhysicsSafetyChain {
  chainId: string;
  enabled: boolean;
  outputMode: "part" | "deformer" | "parameter";
  targetDeformerIds: string[];
  targets: PhysicsSafetyTarget[];
  structuralTargetCount: number;
  disallowedTargetCount: number;
  issues: string[];
}

export interface PhysicsSafetyReport {
  pass: boolean;
  rootLock: {
    pass: boolean;
    structuralPartIds: string[];
    violations: PhysicsSafetyTarget[];
  };
  chains: PhysicsSafetyChain[];
  temporal: PhysicsTemporalQaResult;
  issues: string[];
  policy: {
    structuralRoles: RigPartRole[];
    allowedRoles: RigPartRole[];
    armMeshRoles: RigPartRole[];
    directPartOutput: "forbidden-for-structural";
  };
}

/**
 * Audits the complete physics output path, including parameter output bindings.
 * A chain may be structurally unsafe even when it has no direct targetPartIds:
 * a parameter output bound to face/neck/torso is still a root-lock violation.
 */
export function auditPhysicsSafety(rig: RigDocument, options: PhysicsSafetyOptions = {}): PhysicsSafetyReport {
  const parts = Array.isArray(rig.parts) ? rig.parts : [];
  const deformers = Array.isArray(rig.deformers) ? rig.deformers : [];
  const byPart = new Map(parts.map((part) => [part.id, part]));
  const structuralParts = parts.filter((part) => part.id === "root" || (part.role ? PHYSICS_STRUCTURAL_ROLES.has(part.role) : false));
  const structuralIds = new Set(structuralParts.map((part) => part.id));
  const selected = new Set(options.chainIds?.filter((id): id is string => typeof id === "string") ?? []);
  // Disabled chains are not active output paths. Keep the safety report focused on motion that can currently reach the evaluator; re-enabling a chain will make it subject to the same gate again.
  const settings=rig.physics?.enabled ? rig.physics.pendulum?.settings??[] : [];
  const chains = (rig.physics?.enabled ? rig.physics.chains ?? [] : []).filter((chain) => chain.enabled !== false && (!selected.size || selected.has(chain.id)));
  const reports: PhysicsSafetyChain[] = [];
  const violations: PhysicsSafetyTarget[] = [];
  const issues: string[] = [];

  const invalid = rig.physics?.enabled ? pendulumPhysicsIssues(rig.physics.pendulum,new Set((rig.parameters??[]).map(p=>p.id))) : [];
  const known=new Set((rig.parameters??[]).map(p=>p.id));
  const bad=new Set((rig.physics?.chains??[]).filter(c=>c.enabled && c.xpbd!==undefined && (!validStrandChain(c,known)||!independentSamples(rig,c))));
  for(const c of bad)issues.push("Invalid XPBD constraints on "+c.id);
  issues.push(...invalid);
  function trace(parameter:string,start:number,targets:PhysicsSafetyTarget[],chainIssues:string[]) {
    const reached=downstreamParameters(settings,parameter,start);
    const before=targets.length;
    for (const id of reached) {
      for(const part of parts) {
        const drivesGlue = (rig.glue??[]).some(g=>g.enabled && g.status==="active" &&
          (g.partAId===part.id||g.partBId===part.id) && (g.blendShapes??[]).some(s=>s.parameter===id));
        if(drivesGlue || partUsesPhysicsParameter(part,id)) {
          const meshOnly = !drivesGlue && part.kind === "image" && partUsesMeshParameter(part,id) && !partUsesNonMeshParameter(part,id);
          const meshOnlyFace = meshOnly && part.role === "face" && part.roleStatus === "confirmed";
          const softFaceFeature = part.role === "face-feature" && part.roleStatus === "confirmed";
          const target = makeTarget(part,"parameter",undefined,id,structuralIds,meshOnlyFace || softFaceFeature);
          if (meshOnly && !target.structural && !target.allowed) {
            const legacyRole = legacyArmMeshRole(part,id);
            if (legacyRole) target.legacyMeshRole = legacyRole;
            target.allowed = !!legacyRole || (part.roleStatus === "confirmed" && !!part.role && PHYSICS_ARM_MESH_ROLES.has(part.role));
          }
          targets.push(target);
        }
      }
      for(const deformer of deformers) {
        if ((deformer.blendShapes??[]).some(s=>s.parameter===id) ||
          (deformer.bindings??[]).some(b=>b.parameter===id) ||
          (deformer.multiBindings??[]).some(b=>b.parameters.includes(id)) ||
          [...deformer.warp?.pins??[],...deformer.sharedWarp?.controlPoints??[]].some(pin=>
            (pin.bindings??[]).some(b=>b.parameter===id) ||
            ("multiBindings" in pin && pin.multiBindings?.some(b=>b.parameters.includes(id))))) {
          for (const part of partsForDeformer(deformer,parts,deformers)) {
            const softFaceFeature = part.role === "face-feature" && part.roleStatus === "confirmed";
            targets.push(makeTarget(part,"parameter",deformer.id,id,structuralIds,softFaceFeature));
          }
        }
      }
    }
    if(reached.size && targets.length===before) chainIssues.push("parameter output is unbound: "+parameter);
  }
  function report(chainId:string, enabled:boolean, outputMode:PhysicsSafetyChain["outputMode"],
      targetDeformerIds:string[], targets:PhysicsSafetyTarget[], chainIssues:string[]) {
    // An apparently safe parent can still move a structural descendant.
    const byTarget=new Map(targets.map(t=>[t.partId,t]));
    for(const part of structuralParts){
      const visited=new Set<string>();
      for(let id=part.parentId;id && !visited.has(id);id=byPart.get(id)?.parentId??null){
        visited.add(id);
        const t=byTarget.get(id);
        if(t){targets.push(makeTarget(part,t.source,t.deformerId,t.parameter,structuralIds));break;}
      }
    }
    const uniqueTargets = uniqueTargetList(targets);
    for (const target of uniqueTargets) {
      if (target.structural || !target.allowed) violations.push(target);
    }
    const structuralTargetCount = uniqueTargets.filter((target) => target.structural).length;
    const disallowedTargetCount = uniqueTargets.filter((target) => !target.allowed).length;
    if (structuralTargetCount) chainIssues.push(`${structuralTargetCount} structural target(s) violate root lock`);
    if (disallowedTargetCount) chainIssues.push(`${disallowedTargetCount} target(s) use an unconfirmed or disallowed role`);
    reports.push({ chainId, enabled, outputMode, targetDeformerIds, targets: uniqueTargets, structuralTargetCount, disallowedTargetCount, issues: chainIssues });
  }

  for (const chain of chains) {
    const outputMode: PhysicsSafetyChain["outputMode"] = chain.parameterOutput
      ? "parameter"
      : chain.targetDeformerIds?.length
        ? "deformer"
        : "part";
    const targets: PhysicsSafetyTarget[] = [];
    const chainIssues: string[] = [];
    if (!chain.parameterOutput) {
      if (chain.targetPartIds?.length && chain.targetDeformerIds?.length) {
        chainIssues.push("direct output must choose either targetPartIds or targetDeformerIds, not both");
      }
      for (const partId of chain.targetPartIds ?? []) {
        const part = byPart.get(partId);
        if (part) {
          targets.push(makeTarget(part, "part", undefined, undefined, structuralIds));
          if (chain.output.property === "rotation" && part.kind === "group" && hasUnanchoredOrigin(part)) {
            chainIssues.push(`rotation output targets an unanchored group origin: ${part.id}`);
          }
        }
        else chainIssues.push(`missing target part: ${partId}`);
      }
      for (const deformerId of chain.targetDeformerIds ?? []) {
        const deformer = deformers.find((entry) => entry.id === deformerId);
        if (!deformer) {
          chainIssues.push(`missing target deformer: ${deformerId}`);
          continue;
        }
        for (const part of partsForDeformer(deformer, parts, deformers)) targets.push(makeTarget(part, "deformer", deformer.id, undefined, structuralIds));
      }
      if (!chain.targetPartIds?.length && !chain.targetDeformerIds?.length) chainIssues.push("direct output has no target part or deformer");
    } else {
      trace(chain.parameterOutput.parameter,0,targets,chainIssues);
      if(!bad.has(chain))for(const o of chain.xpbd?.spatial?.outputs??[])trace(o.parameter,0,targets,chainIssues);
    }
    report(chain.id,chain.enabled,outputMode,[...(chain.targetDeformerIds??[])],targets,chainIssues);
  }
  settings.forEach((setting,index)=>{
    if(setting.enabled===false || (selected.size && !selected.has(setting.id)))return;
    const outputs=(setting.outputs??[]).filter(o=>o.weight>0);
    if(!outputs.length)return;
    const targets:PhysicsSafetyTarget[]=[], chainIssues:string[]=[];
    for(const output of outputs)trace(output.parameter,index+1,targets,chainIssues);
    report(setting.id,true,"parameter",[],targets,chainIssues);
  });

  const checked = invalid.length || bad.size ? {...rig,physics:{...rig.physics!,chains:(rig.physics?.chains??[]).filter(c=>!bad.has(c)),
    pendulum:invalid.length?undefined:rig.physics?.pendulum}} : rig;
  const temporal = runPhysicsTemporalQa(checked, options.frames, options.dt);
  if (temporal.structuralMotion > 0) issues.push(`temporal QA observed ${temporal.structuralMotion} structural motion sample(s)`);
  if (!temporal.finite) issues.push("temporal QA produced a non-finite output");
  for (const report of reports) for (const issue of report.issues) issues.push(`${report.chainId}: ${issue}`);
  const uniqueViolations = uniqueTargetList(violations);
  const rootLockPass = uniqueViolations.length === 0 && temporal.structuralMotion === 0;
  if (!rootLockPass && uniqueViolations.length) issues.unshift(`${uniqueViolations.length} root-lock target violation(s)`);
  return {
    pass: rootLockPass && temporal.finite && issues.length === 0,
    rootLock: { pass: rootLockPass, structuralPartIds: structuralParts.map((part) => part.id), violations: uniqueViolations },
    chains: reports,
    temporal,
    issues,
    policy: { structuralRoles: [...PHYSICS_STRUCTURAL_ROLES], allowedRoles: [...PHYSICS_ALLOWED_ROLES], armMeshRoles: [...PHYSICS_ARM_MESH_ROLES], directPartOutput: "forbidden-for-structural" }
  };
}

function makeTarget(part: RigPart, source: PhysicsSafetyTarget["source"], deformerId: string | undefined, parameter: string | undefined, structuralIds: ReadonlySet<string>, contourOptIn = false): PhysicsSafetyTarget {
  const structural = contourOptIn ? false : structuralIds.has(part.id);
  const allowed = contourOptIn || (!structural && part.roleStatus === "confirmed" && Boolean(part.role && PHYSICS_ALLOWED_ROLES.has(part.role)));
  return { partId: part.id, name: part.name, role: part.role, roleStatus: part.roleStatus, structural, allowed, source, deformerId, parameter };
}

function partsForDeformer(deformer: RigDeformer, parts: RigPart[], deformers: RigDeformer[]): RigPart[] {
  const ids=new Set([deformer.id]);
  const direct=new Set<string>();
  for(const id of ids) {
    const node=deformers.find(d=>d.id===id);
    for(const partId of node?.targetPartIds??[]) direct.add(partId);
    for(const child of deformers) if(child.parentId===id) ids.add(child.id);
  }
  return parts.filter(p=>direct.has(p.id) || (p.deformerId && ids.has(p.deformerId)) ||
    (p.artMesh?.enabled && p.artMesh.skinning?.joints.some(j=>ids.has(j.deformerId))));
}

function uniqueTargetList(targets: PhysicsSafetyTarget[]): PhysicsSafetyTarget[] {
  const seen = new Set<string>();
  return targets.filter((target) => {
    const key = `${target.partId}:${target.source}:${target.deformerId ?? ""}:${target.parameter ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function hasUnanchoredOrigin(part: RigPart): boolean {
  const epsilon = 1e-6;
  return [part.transform?.x, part.transform?.y, part.transform?.pivotX, part.transform?.pivotY]
    .every((value) => Math.abs(Number(value ?? 0)) <= epsilon);
}
