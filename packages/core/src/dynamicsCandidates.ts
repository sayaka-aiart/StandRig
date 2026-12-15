// SPDX-License-Identifier: Apache-2.0
import type { TriangleKernel } from "./artMeshDistortion.js";
import { resolvePhysicsFrame, type PhysicsValue } from "./evaluator.js";
import { geometryPart, meshKey, previewGeometry, rankGeometry } from "./geometryCandidates.js";
import type { ModelingOperation } from "./modelingOps.js";
import { defaultParameterValues, parameterDefinitionsForRig } from "./parameters.js";
import { auditPhysicsSafety } from "./physicsSafety.js";
import {partUsesPhysicsParameter} from "./physicsTargets.js";
import { strandLimits, strandProfile, validStrandChain } from "./strandPhysics.js";
import type { RigDocument, StrandConstraints } from "./types.js";

export interface DynamicsRequest {
  mode:"dynamics";
  strands:{
    partId:string;
    chainId:string;
    rootEdge?:"top"|"bottom"|"left"|"right";
    anchorFraction?:number;
    constraints?:Partial<StrandConstraints>;
  }[];
}

function spatialInputs(config?:StrandConstraints){
  const spatial=config?.spatial;
  const ids=new Set<string>();
  if(spatial?.depthInput)ids.add(spatial.depthInput.parameter);
  for(const capsule of spatial?.colliders??[])if(capsule.attachment)ids.add(capsule.attachment.parameter);
  return [...ids];
}

// Drive the group together in both directions, then release without external
// forces. Per-chain response tests alone cannot detect an unstable coupling.
export function checkStrands(rig:RigDocument,ids:string[],fps=60){
  const chains=rig.physics!.chains.filter(c=>ids.includes(c.id));
  const defaults=defaultParameterValues(rig),defs=parameterDefinitionsForRig(rig);
  const rest={...rig,physics:{enabled:true,chains:chains.map(c=>({...c,wind:0,gravity:0}))}};
  const driven={...rig,physics:{enabled:true,chains}};
  const trials=[];
  const sources=new Set(chains.flatMap(c=>c.sourceParameters.map(s=>s.parameter)));
  const extra=new Set(chains.flatMap(c=>spatialInputs(c.xpbd)).filter(id=>!sources.has(id)));
  for(const depthDirection of extra.size?[0,-1,1]:[0])for(const direction of [-1,1]){
    const values={...defaults};
    for(const c of chains)for(const source of c.sourceParameters){
      const p=defs.find(p=>p.id===source.parameter);
      if(!p)throw Error("Missing physics input");
      values[p.id]=direction*source.scale<0?p.min:p.max;
    }
    if(depthDirection)for(const id of extra){
      const p=defs.find(p=>p.id===id);
      if(!p)throw Error("Missing spatial input "+id);
      values[id]=depthDirection<0?p.min:p.max;
    }
    const state=new Map<string,PhysicsValue>();
    const reports=chains.map(c=>({chainId:c.id,peak:0,tail:0,samplePeak:0,sampleTail:0,maxDepth:0,contactFrames:0,maxStretch:0,penetration:0}));
    for(let i=0;i<fps*5;i++){
      const active=i<fps;
      const out=resolvePhysicsFrame(active?driven:rest,active?values:defaults,state,1/fps,i/fps);
      for(const [j,c] of chains.entries()){
        const r=reports[j],value=Math.abs(out.parameterOffsets[c.parameterOutput!.parameter]);
        const strand=state.get(JSON.stringify(["xpbd",c.id]))!.strand!;
        r.peak=Math.max(r.peak,value);
        for(const o of c.xpbd?.spatial?.outputs??[]){
          const x=Math.abs(out.parameterOffsets[o.parameter]);
          r.samplePeak=Math.max(r.samplePeak,x);
          if(i>=fps*4.75)r.sampleTail=Math.max(r.sampleTail,x);
        }
        for(const particle of strand.particles)r.maxDepth=Math.max(r.maxDepth,Math.abs(particle.z));
        if(i>=fps*4.75)r.tail=Math.max(r.tail,value);
        if(strand.contacts)r.contactFrames++;
        r.maxStretch=Math.max(r.maxStretch,strand.maxStretch);
        r.penetration=Math.max(r.penetration,strand.penetration);
      }
    }
    trials.push({direction,depthDirection,reports});
  }
  const pass=trials.every(t=>t.reports.every(r=>(t.depthDirection!==0 || r.peak>.0001) && r.tail<=Math.max(.0005,r.peak*.03)
    && r.sampleTail<=Math.max(.0005,r.samplePeak*.03) && r.maxStretch<=.1 && r.penetration<=.003 && Number.isFinite(r.peak+r.maxDepth)));
  return {fps,pass,trials};
}

export function dynamicsCandidates(rig:RigDocument,request:DynamicsRequest,kernel?:TriangleKernel){
  const {strands}=request;
  if(!rig.physics?.enabled || !strands.length || strands.length>8 ||
    new Set(strands.map(s=>s.chainId)).size!==strands.length || new Set(strands.map(s=>s.partId)).size!==strands.length)
    throw Error("Select distinct enabled physics chains and meshes");
  const operations:ModelingOperation[]=[],defaults=defaultParameterValues(rig),defs=parameterDefinitionsForRig(rig);
  const poses=[defaults],reports=[];
  const used=new Set<string>();
  const ids=strands.map(s=>s.chainId);
  if(rig.physics.chains.some(c=>ids.includes(c.id) && c.xpbd))throw Error("Protect existing constraints");
  const existing=auditPhysicsSafety(rig,{chainIds:ids,frames:1}).chains;
  if(existing.some(c=>ids.includes(c.chainId) && c.targets.length))
    throw Error("Choose an unused output with a single driver. Existing physics targets are protected.");
  for(const s of strands){
    const {part,mesh,fixed}=geometryPart(rig,s.partId);
    const role=part.role??"";
    if(part.roleStatus!=="confirmed" || !["hair-tail-left","hair-tail-right","hair-back","hair-front","hair-side","clothing","accessory"].includes(role))
      throw Error("Select confirmed secondary-motion parts");
    const chain=rig.physics.chains.find(c=>c.id===s.chainId);
    if(!chain?.enabled || chain.xpbd || !chain.parameterOutput || chain.segments?.length)
      throw Error("Choose a single-stage parameter chain without existing constraints");
    const o=chain.parameterOutput,id=o.parameter,p=defs.find(d=>d.id===id);
    if(!p || defaults[id]!==0 || !(p.min<0 && p.max>0) ||
        rig.physics.chains.some(c=>c.enabled && c!==chain && c.parameterOutput?.parameter===id) ||
        rig.physics.pendulum?.settings.some(c=>c.enabled!==false && c.outputs.some(v=>v.parameter===id && v.weight>0)) ||
        mesh.bindings?.some(b=>b.parameter===id || b.composition==="surface") ||
        mesh.multiBindings?.some(b=>b.parameters.includes(id) || b.composition==="surface" || b.additive===false) ||
        mesh.blendShapes?.some(b=>b.parameter===id || b.additive===false))
      throw Error("Choose an unused, centred output with a single driver");
    const cloth=role==="clothing",weight=role==="accessory";
    const config:StrandConstraints={segments:6,travel:cloth?.17:.28,compliance:.000001,
      shapeCompliance:cloth?.026:.018,tipMass:weight?1.65:cloth?1.25:1,radius:.03,...s.constraints};
    if(!validStrandChain({...chain,xpbd:config},new Set(defs.map(d=>d.id))))throw Error("Invalid strand parameters");
    if(config.coupling && rig.physics.chains.some(c=>c.enabled && c.xpbd?.coupling?.group===config.coupling!.group))
      throw Error("Existing coupling group is protected");
    const {rootEdge="top",anchorFraction=.2}=s;
    const horizontal=rootEdge==="left" || rootEdge==="right",sign=rootEdge==="top"||rootEdge==="left"?1:-1;
    const coordinates=mesh.vertices.map(v=>sign*(horizontal?v.x:v.y));
    const start=Math.min(...coordinates),end=Math.max(...coordinates),length=(end-start)*(1-anchorFraction);
    if(!(length>0 && anchorFraction>=0 && anchorFraction<1))throw Error("Invalid root-to-tip span");
    const t=coordinates.map((v,i)=>fixed.has(mesh.vertices[i].id)?0:Math.max(0,1-(end-v)/length));
    if(!t.some(v=>v>0))throw Error("All vertices are fixed");
    operations.push({id:"strand-"+s.chainId,name:"Constrain secondary motion",target:{},
      action:{type:"strand-constraints",chainId:s.chainId,constraints:config}});
    const travel=Math.abs(o.scale);
    const limits=strandLimits(config);
    const min=Math.max(limits.min*travel,p.min,o.min??p.min),max=Math.min(limits.max*travel,p.max,o.max??p.max);
    if(!(min<0 && max>0))throw Error("Strand output needs two usable directions");
    const inputs=[...new Set([p.min,min,min/2,0,max/2,max,p.max])].sort((a,b)=>a-b);
    for(const input of inputs){
      const curve=strandProfile(config.segments,config.travel*Math.max(min,Math.min(max,input))/travel);
      const offsets=mesh.vertices.flatMap((v,i)=>{
        if(t[i]===0)return [];
        const u=t[i]*config.segments,j=Math.min(config.segments-1,Math.floor(u)),f=u-j;
        const cross=length*(curve[j].x*(1-f)+curve[j+1].x*f);
        const along=sign*length*(curve[j].y*(1-f)+curve[j+1].y*f-t[i]);
        return [{vertexId:v.id,x:horizontal?along:cross,y:horizontal?cross:along}];
      });
      operations.push(meshKey(part,id,input,offsets));
      poses.push({...defaults,[id]:input});
    }
    const secondary=config.spatial?.outputs??[];
    const across=mesh.vertices.map(v=>horizontal?v.y:v.x);
    const center=(Math.min(...across)+Math.max(...across))/2;
    for(const sample of secondary){
      if(used.has(sample.parameter)||rig.parts.some(p=>partUsesPhysicsParameter(p,sample.parameter)))
        throw Error("Use a distinct unused strand parameter "+sample.parameter);
      used.add(sample.parameter);
      for(const x of [-1,0,1]){
        const offsets=mesh.vertices.flatMap((v,i)=>{
          if(!t[i])return [];
          const a=sample.at,q=t[i],f=q<a?q/a:(1-q)/(1-a);
          const lateral=across[i]-center;
          const cross=sample.component==="bend"?f*length*.08*x:
            sample.component==="depth"?q*x*lateral*.1:-q*lateral*(1-Math.cos(.68*x));
          const along=sample.component==="twist"?q*lateral*.18*x:0;
          return [{vertexId:v.id,x:horizontal?along:cross,y:horizontal?cross:along}];
        });
        operations.push(meshKey(part,sample.parameter,x,offsets));
      }
    }
    for(let mask=0;mask<(1<<secondary.length);mask++)for(const tip of [min,max]){
      if(secondary.length)poses.push({...defaults,[id]:tip,...Object.fromEntries(secondary.map((s,j)=>[s.parameter,mask&(1<<j)?1:-1]))});
    }
    if(operations.length>100)throw Error("Split strand selections to stay within 100 operations");
    const drivers=new Set([...chain.sourceParameters.map(s=>s.parameter),...spatialInputs(config)]);
    for(const parameter of drivers){
      const source=defs.find(d=>d.id===parameter);
      if(!source)throw Error("Unknown source "+parameter);
      for(const x of [source.min,source.max])for(const y of [p.min,p.max])poses.push({...defaults,[parameter]:x,[id]:y});
    }
    reports.push({partId:s.partId,chainId:s.chainId,parameter:id,min,max,anchored:t.filter(v=>v===0).length,config});
  }
  const model=previewGeometry(rig,operations);
  const safety=auditPhysicsSafety(model,{chainIds:ids});
  const motion=checkStrands(model,ids);
  const [candidate]=rankGeometry(rig,[{id:"xpbd",operations,targetError:0}],poses,kernel);
  return {strands:reports,motion,safety:{pass:safety.pass,issues:safety.issues},
    candidates:[{...candidate,pass:candidate.pass && motion.pass && safety.pass}]};
}
