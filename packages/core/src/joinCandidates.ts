// SPDX-License-Identifier: Apache-2.0
import type { TriangleKernel } from "./artMeshDistortion.js";
import { frameAt, inverseDelta, projector } from "./depthProjection.js";
import { geometryPart, previewGeometry, rankGeometry } from "./geometryCandidates.js";
import type { ModelingOperation } from "./modelingOps.js";
import { defaultParameterValues, parameterDefinitionsForRig } from "./parameters.js";
import { loadRenderAssets, renderRigPixels } from "./serverRenderer.js";
import type { RigDocument } from "./types.js";

export interface JoinRequest {
  mode: "join";
  region: "jaw-neck" | "neck-collar" | "hair-root" | "back-hair" | "shoulder" | "arm" | "sleeve" | "wrist" | "garment" | "waist" | "thigh" | "knee";
  partId: string;
  referencePartId: string;
  parameter: string;
  additionalParameters?: string[];
  edge?: "top" | "bottom" | "left" | "right";
  center?: number;
  span?: number;
  minOverlap?: number;
  maxCorrection?: number;
}

const resolution=256;

export interface JoinExposure {
  points:{x:number;y:number}[];
  edge:NonNullable<JoinRequest["edge"]>;
  gaps:{x:number;y:number;dx:number;dy:number;pixel:number}[];
}
export interface JoinInspection {
  onPose?:(pose:JoinExposure)=>void;
  /** Reuse the exact measurement band and crop after padding has changed the mesh. */
  measurementRig?:RigDocument;
  assets?:Awaited<ReturnType<typeof loadRenderAssets>>;
}

// Ignore disconnected specks and transparent padding. A silhouette's bounding box
// alone cannot distinguish a real join from a gap between two alpha islands.
function longestRun(opaque:(n:number)=>boolean) {
  let best=0, start=0, end=0, first=0;
  for(let i=0;i<resolution;i++){
    if (!opaque(i)) { first=i+1; continue; }
    if (i+1-first>best) { start=first; end=i+1; best=end-start; }
  }
  return best>=2 ? {start,end} : undefined;
}

/** Measure the rendered alpha at the joint in a fixed stage-space crop at each
 * pose. Corrections are additive, leave rest unchanged and never invent artwork. */
export async function joinCandidates(rig:RigDocument, publicDir:string, request:JoinRequest, kernel?:TriangleKernel, inspect?:JoinInspection) {
  const {partId,referencePartId,parameter,region,center=0.5}=request;
  const span=request.span ?? (region==="jaw-neck" || region==="neck-collar" ? 0.6 : 0.32);
  const edge=request.edge ?? (region==="neck-collar"?"bottom":"top");
  const horizontal=edge==="left" || edge==="right";
  const sign=edge==="top" || edge==="left"?-1:1;
  const normal=(p:{x:number;y:number})=>horizontal?p.x:p.y;
  const tangent=(p:{x:number;y:number})=>horizontal?p.y:p.x;
  const {part,mesh,fixed}=geometryPart(rig,partId);
  const reference=rig.parts.find(p=>p.id===referencePartId);
  if (!reference?.assetId || reference===part || !part.assetId) throw Error("Choose two distinct textured parts");
  if (!(span>0 && center-span/2>=0 && center+span/2<=1)) throw Error("Join band must fit on the moving part");
  if (mesh.blendShapes?.some(b=>b.additive===false)) throw Error("Review non-additive shapes before joining");
  const defaults=defaultParameterValues(rig), neutral=defaults[parameter];
  const axes=[parameter,...request.additionalParameters??[]];
  if(axes.length>3 || new Set(axes).size!==axes.length)throw Error("Choose up to three distinct join parameters");
  const definitions=parameterDefinitionsForRig(rig);
  const dimensions=axes.map(id=>{
    const def=definitions.find(p=>p.id===id), rest=defaults[id];
    if (!def || !Number.isFinite(rest) || def.min>=def.max || rest<def.min || rest>def.max)
      throw Error("Unknown or static join parameter: "+id);
    return [rest,...[def.min,def.max].filter(v=>v!==rest).flatMap(v=>[(rest+v)/2,v])];
  });
  const rows=dimensions.reduce<number[][]>((rows,axis)=>rows.flatMap(row=>axis.map(v=>[...row,v])),[[]]);
  const samples=rows.map(row=>Object.fromEntries(axes.map((id,i)=>[id,row[i]])));
  const poses=samples.map(values=>({...defaults,...values}));
  const anchors=rows.flatMap((row,i)=>row.every((v,j)=>dimensions[j].indexOf(v)%2===0)?[i]:[]);
  const layerId=JSON.stringify(["join",partId,referencePartId,edge,...[...axes].sort()]);
  if(!inspect && axes.length>1 && mesh.multiBindings?.some(b=>b.layerId===layerId)) throw Error("Existing join grid is protected");
  if(poses.length*mesh.vertices.length>1200000)throw Error("Split this join into smaller axis selections");
  const assets=inspect?.assets??await loadRenderAssets(rig,publicDir);
  const basis=inspect?.measurementRig??rig;
  const measured=basis===rig?part:geometryPart(basis,partId).part;
  const frames=poses.map(values=>{
    const posed=projector(basis,measured,frameAt(basis,values));
    const points=posed.vertices.map(posed.project);
    const xs=points.map(p=>p.x), ys=points.map(p=>p.y);
    const x=Math.min(...xs), y=Math.min(...ys), width=Math.max(...xs)-x, height=Math.max(...ys)-y;
    if (!(Math.min(width,height)>0 && Number.isFinite(width+height))) throw Error("Collapsed connection mesh");
    const size=1.8*Math.max(width,height);
    const stageRect={x:x+(width-size)/2,y:y+(height-size)/2,width:size,height:size};
    return {values,posed,points,stageRect,origin:normal({x,y}),length:horizontal?width:height,
      across:tangent({x,y}),breadth:horizontal?height:width,pixel:size/resolution};
  });
  const minOverlap=request.minOverlap ?? Math.max(frames[0].pixel,frames[0].length*0.025);
  const limit=Math.min(request.maxCorrection ?? frames[0].length*0.18,frames[0].length*0.35);
  if (!(minOverlap>0 && limit>0 && Number.isFinite(minOverlap+limit))) throw Error("Invalid overlap limits");
  async function measure(model:RigDocument,frame:typeof frames[number]){
    const {values,stageRect,across,breadth,pixel}=frame;
    const draw=async(id:string)=>(await renderRigPixels(model,publicDir,{
      width:resolution,height:resolution,fitPadding:0,transparent:true,set:"single",stageRect,
      detail:"full",focusParts:false,partIds:[id],forceParts:false,values,physics:false,physicsTime:0,physicsSteps:0
    },assets)).image.data;
    const moving=await draw(partId), other=await draw(referencePartId);
    // A tilted chin can still meet the neck while the outer edge of the
    // requested band falls short. Report both facts without weakening QA.
    let contactPixels=0;
    for(let i=3;i<moving.length;i+=4) if(moving[i]>=128 && other[i]>=128) contactPixels++;
    const samples=Math.floor(breadth*span/pixel);
    if(samples<3) throw Error("Join band too narrow to sample reliably");
    const gaps:JoinExposure["gaps"]=[];
    let overlap=Infinity, missing=0;
    for(let i=0;i<samples;i++){
      const column=Math.floor((across+breadth*(center-span/2+span*(i+0.5)/samples)-tangent(stageRect))/pixel);
      const run=(data:typeof moving)=>longestRun(j=>{
        const row=sign>0?j:resolution-1-j;
        const index=horizontal ? column*resolution+row : row*resolution+column;
        return data[index*4+3]>=128;
      });
      const a=run(moving), b=run(other);
      if (!a || !b || a.start>=b.end) { missing++; continue; }
      const width=(Math.min(a.end,b.end)-Math.max(a.start,b.start))*pixel;
      overlap=Math.min(overlap,width);
      if(inspect?.onPose && width<minOverlap){
        const edgeAt=sign>0?a.end-.5:resolution-a.end+.5;
        const amount=sign*(minOverlap-width+pixel);
        gaps.push({x:stageRect.x+pixel*(horizontal?edgeAt:column+.5),y:stageRect.y+pixel*(horizontal?column+.5:edgeAt),
          dx:horizontal?amount:0,dy:horizontal?0:amount,pixel});
      }
    }
    inspect?.onPose?.({points:frame.points,edge,gaps});
    return {input:values[parameter],...(axes.length>1?{inputs:Object.fromEntries(axes.map(id=>[id,values[id]]))}:{}),overlap:missing?null:overlap,missing,samples,contactPixels};
  }
  const scan=async(model:RigDocument)=>{
    const out=[];
    for(const frame of frames)out.push(await measure(model,frame));
    return out;
  };
  const before=await scan(rig);
  const corrections=before.map(({overlap},i)=>overlap===null ? Infinity :
    overlap>=minOverlap ? 0 : minOverlap-overlap+frames[i].pixel);
  const base={region,axes,partId,referencePartId,edge,minOverlap,maxCorrection:limit,protectedCount:fixed.size,before};
  if(inspect)return {...base,status:"measured",needsArtworkReview:corrections.some(v=>v>0),candidates:[]};
  if (corrections[0]>0 || corrections.some(n=>n>limit))
    return {...base,status:"review-coverage",needsArtworkReview:true,candidates:[]};
  if (corrections.every(n=>n===0)) return {...base,status:"covered",needsArtworkReview:false,candidates:[]};
  // Allocate missing coverage to the corresponding outer key. Sampled
  // midpoints contribute half the endpoint weight on each active dimension.
  // Check the resulting interpolated geometry on the complete grid below.
  const distances=new Map<number,number>();
  for(const [i,row] of rows.entries()){
    if(!corrections[i])continue;
    let weight=1;
    const corner=row.map((v,j)=>{
      const index=dimensions[j].indexOf(v);
      if(index%2===0)return v;
      weight*=0.5;
      return dimensions[j][index+1];
    });
    const key=anchors.find(a=>corner.every((v,j)=>v===rows[a][j]))!;
    distances.set(key,Math.max(distances.get(key)??0,Math.min(limit,corrections[i]/weight)));
  }
  const zero=mesh.vertices.find(v=>!fixed.has(v.id));
  if(!zero)return {...base,status:"review-constraints",needsArtworkReview:false,candidates:[]};
  const sets=[0.4,0.65,1].map(falloff=>{
    const operations:ModelingOperation[]=[];
    for (const i of anchors) {
      const {posed,points,origin,length,across,breadth}=frames[i];
      const distance=distances.get(i)??0, input=samples[i][parameter];
      if (!distance && axes.length===1) continue;
      const id=["join",partId,referencePartId,axes.join("-"),edge,...rows[i]].join("-");
      if(mesh.blendShapes?.some(b=>b.id===id)) throw Error("Existing join shape is protected: "+id);
      const offsets=!distance ? [] : posed.vertices.flatMap((v,j)=>{
        if(fixed.has(v.id))return [];
        const p=points[j], along=(normal(p)-origin)/length;
        const t=Math.max(0,1-(sign<0?along:1-along)/falloff);
        // Feather laterally outside the contact band. Leave distant shoulder,
        // wrist or garment vertices unchanged even on a single wide mesh.
        const outside=Math.abs((tangent(p)-across)/breadth-center)-span/2;
        const w=Math.min(1,Math.max(0,1-(outside-0.1)/0.2));
        if(!t || !w)return [];
        const delta=sign*distance*t*t*(3-2*t)*w*w*(3-2*w);
        const target=horizontal ? {x:p.x+delta,y:p.y} : {x:p.x,y:p.y+delta};
        return [inverseDelta(v,posed.project,target)];
      });
      if(axes.length>1){
        // Explicit zero corners prevent off-axis corrections bleeding onto
        // authored single axes or the neutral pose through sparse interpolation.
        if(!offsets.length)offsets.push({vertexId:zero.id,x:0,y:0});
        operations.push({id,name:"Maintain "+region+" contact",target:{partIds:[partId]},
          action:{type:"artmesh-multi-key",parameters:axes as [string,string]|[string,string,string],
            layerId,inputs:samples[i],offsets,additive:true,interpolation:"linear"}});
      }else if(offsets.length)operations.push({id,name:"Maintain "+region+" contact",target:{partIds:[partId]},
        action:{type:"artmesh-blend-shape",id,parameter,neutralInput:neutral,targetInput:input,offsets,additive:true,interpolation:"linear"}});
    }
    return {id:"join-"+falloff,operations,targetError:0};
  });
  const candidates=[];
  for(const result of rankGeometry(rig,sets,poses,kernel)){
    const after=await scan(previewGeometry(rig,result.operations));
    const coveragePass=after.every(sample=>sample.overlap!==null && sample.overlap>=minOverlap);
    candidates.push({...result,pass:result.pass && coveragePass,coveragePass,after});
  }
  candidates.sort((a,b)=>Number(b.pass)-Number(a.pass)||a.score-b.score);
  const ok=candidates.some(c=>c.pass);
  return {...base,status:ok?"correctable":"review-constraints",needsArtworkReview:!candidates.some(c=>c.coveragePass),candidates};
}
