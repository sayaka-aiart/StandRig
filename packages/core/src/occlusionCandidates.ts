// SPDX-License-Identifier: Apache-2.0
import { previewGeometry } from "./geometryCandidates.js";
import { resolvePartDrawOrder, sortPartsForPaint } from "./drawOrder.js";
import type { ModelingOperation } from "./modelingOps.js";
import { defaultParameterValues, parameterDefinitionsForRig } from "./parameters.js";
import type { RigDocument, RigPart } from "./types.js";

export interface OcclusionRequest {
  partId: string;
  referencePartId: string;
  parameter: string;
  frontAt: "min" | "max";
  switchAt?: number;
  maskPartId?: string;
}

/** Switch a complete image in the same group as its reference. Never silently flatten a group. */
export function occlusionCandidate(rig:RigDocument, request:OcclusionRequest) {
  const {partId,referencePartId,parameter,frontAt,maskPartId}=request;
  const byId=new Map(rig.parts.map(p=>[p.id,p]));
  const part=byId.get(partId), reference=byId.get(referencePartId);
  const scope=(p:RigPart)=>{
    const seen=new Set([p.id]);
    while(p.parentId) {
      const parent=byId.get(p.parentId);
      if(!parent || seen.has(parent.id)) throw Error("Invalid order hierarchy");
      if(parent.kind==="group" && parent.drawOrderGroup) return parent.id;
      seen.add(parent.id);
      p=parent;
    }
    return null;
  };
  if (!part || !reference || part===reference || part.kind!=="image" || reference.kind!=="image" || scope(part)!==scope(reference)) throw Error("Select two images in the same draw-order group");
  if (part.drawOrderBinding || reference.drawOrderBinding) throw Error("Existing order tracks require manual review");
  if (frontAt!=="min" && frontAt!=="max") throw Error("Specify which extreme is in front");
  const def=parameterDefinitionsForRig(rig).find(p=>p.id===parameter);
  if (!def) throw Error("Unknown order parameter");
  const defaults=defaultParameterValues(rig), neutral=defaults[parameter], at=request.switchAt??neutral;
  if (!Number.isFinite(at) || !(def.min<at && at<def.max)) throw Error("The switch must lie inside the parameter range");
  const images=rig.parts.filter(p=>p.kind==="image");
  const sorted=sortPartsForPaint(rig.parts,images,defaults);
  const inFront=sorted.indexOf(part)>sorted.indexOf(reference);
  const positive=frontAt==="max";
  if (at!==neutral && ((neutral>at)===positive)!==inFront) throw Error("The requested switch would change the neutral pose");
  if (![part.drawOrder,reference.drawOrder].every(Number.isSafeInteger)) throw Error("Draw-order switching requires integer layer values");
  const width=Math.min((def.max-def.min)/1000,(at-def.min)/2,(def.max-at)/2,at===neutral?Infinity:Math.abs(at-neutral)/2);
  if (width<0.0002) throw Error("Switch interval too narrow");
  const order=(front:boolean)=>front===inFront?part.drawOrder:reference.drawOrder+(front?1:-1);
  const keys=[...new Set([def.min,at-width,at,at+width,def.max])].sort((a,b)=>a-b);
  const ops:ModelingOperation[]=[{id:"depth-order-"+partId,name:"Depth crossing",target:{partIds:[partId]},
    action:{type:"part-draw-order",drawOrder:part.drawOrder,binding:{parameters:[parameter],rounding:"truncate",
      keyforms:keys.map(input=>({inputs:{[parameter]:input},value:input===at?order(at===neutral?inFront:positive):order((input>at)===positive)}))}}}];
  if (maskPartId!==undefined) {
    if (part.clip || maskPartId===partId || byId.get(maskPartId)?.kind!=="image") throw Error("Choose an existing, independent mask for an unmasked part");
    const pending=[maskPartId], seen=new Set<string>();
    while (pending.length) {
      const id=pending.pop()!;
      if (id===partId) throw Error("Circular mask dependency");
      if (seen.has(id)) continue;
      seen.add(id);
      const clip=byId.get(id)?.clip;
      if (clip?.maskPartId) pending.push(clip.maskPartId);
      pending.push(...(clip?.maskPartIds??[]));
    }
    ops.push({id:"depth-mask-"+partId,name:"Partial overlap mask",target:{partIds:[partId]},action:{type:"part-clip",clip:{mode:"alpha",maskPartId}}});
  }
  const preview=previewGeometry(rig,ops);
  const tests=[...new Set([...keys,neutral,at-width/2,at+width/2])].sort((a,b)=>a-b);
  const check=(input:number)=>{
    const values={...defaults,[parameter]:input};
    const leaves=preview.parts.filter(p=>p.kind==="image");
    const ordered=sortPartsForPaint(preview.parts,leaves,values).map(p=>p.id);
    return {input,order:resolvePartDrawOrder(preview.parts.find(p=>p.id===partId)!,values),
      front:ordered.indexOf(partId)>ordered.indexOf(referencePartId)};
  };
  const samples=tests.map(check);
  const pass=check(neutral).front===inFront && check(at-width).front!==positive && check(at+width).front===positive
    && samples.filter((s,i)=>i>0 && samples[i-1].front!==s.front).length===1;
  return {id:"occlusion",operations:ops,pass,samples,requiresVisualCheck:true};
}
