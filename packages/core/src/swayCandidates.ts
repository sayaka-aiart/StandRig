// SPDX-License-Identifier: Apache-2.0
import type { TriangleKernel } from "./artMeshDistortion.js";
import { geometryPart, meshKey, rankGeometry } from "./geometryCandidates.js";
import { defaultParameterValues, parameterDefinitionsForRig } from "./parameters.js";
import { runPhysicsSettlingQa } from "./physicsSettlingQa.js";
import type { RigDocument } from "./types.js";

export interface SwayRequest {
  partId: string;
  chainId: string;
  tipOffset: { x:number; y:number };
  rootEdge?: "top" | "bottom" | "left" | "right";
  anchorFraction?: number;
}

/** Author secondary deformation on a measured parameter output, preserving the chain and static shape. */
export function swayCandidates(rig:RigDocument, request:SwayRequest, kernel?:TriangleKernel) {
  const {part,mesh,fixed}=geometryPart(rig,request.partId);
  if (part.roleStatus!=="confirmed" || !["hair-tail-left","hair-tail-right","hair-back","hair-front","hair-side","clothing","accessory"].includes(part.role??""))
    throw Error("Select a confirmed hair, cloth or accessory mesh");
  const chain=rig.physics?.chains.find(c=>c.id===request.chainId);
  const id=chain?.parameterOutput?.parameter;
  if (!rig.physics?.enabled || !chain?.enabled || !id || chain.targetPartIds.length || chain.targetDeformerIds?.length)
    throw Error("An enabled parameter-only physics chain is required");
  if (chain.sourceParameters.some(s=>s.parameter===id) || rig.physics.chains.some(c=>c!==chain && c.enabled && c.parameterOutput?.parameter===id))
    throw Error("The output must have one independent driver");
  const p=parameterDefinitionsForRig(rig).find(d=>d.id===id);
  const neutral=defaultParameterValues(rig);
  if (!p || !(p.min<neutral[id] && neutral[id]<p.max)) throw Error("Output needs two sides around neutral");
  if (mesh.bindings?.some(b=>b.parameter===id) || mesh.multiBindings?.some(b=>b.parameters.includes(id)))
    throw Error("Existing secondary motion is protected");
  const {rootEdge="top",anchorFraction=0.2,tipOffset}=request;
  const length=Math.hypot(tipOffset.x,tipOffset.y);
  if (!(length>0 && length<=4096) || !(anchorFraction>=0 && anchorFraction<1)) throw Error("Invalid sway range");
  const response=runPhysicsSettlingQa(rig,{chainIds:[chain.id]}).chains[0];
  const axis=mesh.vertices.map(v=>rootEdge==="top"?v.v:rootEdge==="bottom"?-v.v:rootEdge==="left"?v.u:-v.u);
  const min=Math.min(...axis), max=Math.max(...axis);
  if (!(max>min)) throw Error("Missing root-to-tip span");
  const span=axis.map((a,i)=>fixed.has(mesh.vertices[i].id)?0:Math.max(0,((a-min)/(max-min)-anchorFraction)/(1-anchorFraction)));
  if (!span.some(t=>t>0)) throw Error("The entire mesh is anchored");
  const variants=[1,1.5,2].map(power=>{
    const operations=[p.min,neutral[id],p.max].map((input,k)=>meshKey(part,id,input,
      mesh.vertices.flatMap((v,i)=>{
        if (span[i]===0) return [];
        const weight=(k-1)*Math.pow(span[i],power);
        return [{vertexId:v.id,x:tipOffset.x*weight,y:tipOffset.y*weight}];
      })));
    return {id:"sway-"+power,operations,targetError:0};
  });
  const samples=[p.min,(p.min+neutral[id])/2,neutral[id],(p.max+neutral[id])/2,p.max];
  const poses=samples.map(value=>({...neutral,[id]:value}));
  for (const input of chain.sourceParameters) {
    const source=rig.parameters.find(s=>s.id===input.parameter);
    if (source) for (const edge of [source.min,source.max]) for (const value of [p.min,p.max])
      poses.push({...neutral,[source.id]:edge,[id]:value});
  }
  const candidates=rankGeometry(rig,variants,poses,kernel).map(c=>({...c,pass:c.pass && response.pass}));
  return {parameter:id,anchoredVertices:span.filter(t=>!t).length,response,candidates};
}
