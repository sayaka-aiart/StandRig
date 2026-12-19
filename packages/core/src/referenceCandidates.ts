// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { frameAt, inverseDelta, projector } from "./depthProjection.js";
import { geometryPart, previewGeometry, rankGeometry } from "./geometryCandidates.js";
import { compareImages, compatibleImages } from "./imageMetrics.js";
import { relaxCorrection, smoothMesh } from "./meshFit.js";
import type { ModelingOperation } from "./modelingOps.js";
import { geometryBackend, type GeometryKernels } from "./nodeGeometry.js";
import { defaultParameterValues, parameterDefinitionsForRig } from "./parameters.js";
import { createBlankRgba, encodePng, type RgbaImage } from "./png.js";
import { silhouette, trackFeature } from "./referenceTracking.js";
import { decodeTexturePng } from "./serverPng.js";
import { loadRenderAssets, renderRigPixels } from "./serverRenderer.js";
import type { ParameterValues, RigArtMeshVertexOffset, RigDocument } from "./types.js";

export type ReferenceImage={file:string;sha256:string}|{png:string};
export interface ReferenceFitRequest {
  mode:"reference";
  partIds:string[];
  axes:[string,string];
  stageRect:{x:number;y:number;width:number;height:number};
  samples:{inputs:[number,number];image:ReferenceImage;layers?:Record<string,ReferenceImage>}[];
  renderPartIds?:string[];
  contacts?:{a:string;b:string;minPixels:number}[];
  maxShift?:number;
  preview?:boolean;
}

export async function readTarget(src:ReferenceImage,publicDir:string){
  let bytes:Buffer;
  const limit=4*1024*1024;
  if("png" in src){
    if(src.png.length>limit*1.4 || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(src.png))
      throw Error("Expected a small PNG data URL");
    bytes=Buffer.from(src.png.slice(22),"base64");
  }else{
    if(!/^[^/\\:\x00-\x1f]+\.png$/iu.test(src.file))throw Error("Use a PNG basename in the references folder");
    const folder=await realpath(path.resolve(publicDir,"..","references"));
    const file=await realpath(path.join(folder,src.file));
    if(path.dirname(file)!==folder || (await stat(file)).size>limit)throw Error("Invalid reference path or size");
    bytes=await readFile(file);
    if(createHash("sha256").update(bytes).digest("hex")!==src.sha256)throw Error("Reference PNG has changed");
  }
  if(bytes.length<33 || bytes.length>limit || bytes.readUInt32BE(16)>1024 || bytes.readUInt32BE(20)>1024)
    throw Error("Use a registered reference crop up to 1024 px");
  const image=decodeTexturePng(bytes);
  if(Math.min(image.width,image.height)<16)throw Error("Reference crop is too small");
  return image;
}

export function comparisonSheet(rows:RgbaImage[][]){
  const size=192,out=createBlankRgba(size*3,size*rows.length,[230,233,237,255]);
  for(const [j,row] of rows.entries())for(const [i,im] of row.entries()){
    const scale=Math.max(im.width,im.height)/(size-4);
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const u=Math.floor((x-size/2)*scale+im.width/2),v=Math.floor((y-size/2)*scale+im.height/2);
      if(u<0||v<0||u>=im.width||v>=im.height)continue;
      const src=4*(v*im.width+u),dst=4*((j*size+y)*out.width+i*size+x),a=im.data[src+3]/255;
      for(let k=0;k<3;k++)out.data[dst+k]=im.data[src+k]*a+out.data[dst+k]*(1-a);
    }
  }
  return "data:image/png;base64,"+Buffer.from(encodePng(out)).toString("base64");
}

export async function referenceCandidates(rig:RigDocument,publicDir:string,request:ReferenceFitRequest,
    kernels:GeometryKernels=geometryBackend){
  const {axes,partIds,stageRect,contacts=[],renderPartIds=[],maxShift=16}=request;
  const [x,y]=axes,defaults=defaultParameterValues(rig),defs=parameterDefinitionsForRig(rig);
  if(x===y || !partIds.length || new Set(partIds).size!==partIds.length || partIds.length>8 ||
    !request.samples.length || request.samples.length>8 || request.samples.length*partIds.length>24 ||
    maxShift<1 || maxShift>48 || !Number.isInteger(maxShift))throw Error("Invalid reference selection or search radius");
  const grid=axes.map(axis=>{
    const p=defs.find(d=>d.id===axis);
    if(!p || !(p.min<defaults[axis] && defaults[axis]<p.max))throw Error("Reference needs two centred axes");
    return [p.min,defaults[axis],p.max];
  });
  const layer=(id:string)=>JSON.stringify(["reference",id,...[...axes].sort()]);
  const parts=partIds.map(id=>{
    const entry=geometryPart(rig,id),m=entry.mesh;
    if(m.multiBindings?.some(b=>b.layerId===layer(id)||b.composition==="surface"||b.additive===false) ||
      m.bindings?.some(b=>b.composition==="surface") || m.blendShapes?.some(b=>b.additive===false))
      throw Error("Protect existing reference or replacement layer on "+id);
    if(renderPartIds.length && !renderPartIds.includes(id))throw Error("Include every tracked part in the reference render");
    return entry;
  });
  if(parts.reduce((s,p)=>s+p.mesh.vertices.length,0)>12000)throw Error("Split large reference selections");
  for(const {a,b} of contacts)if(a===b || !partIds.includes(a)&&!partIds.includes(b) ||
    ![a,b].every(id=>rig.parts.some(p=>p.id===id&&p.assetId)))throw Error("Invalid reference contact");
  const samples:{id:string;inputs:[number,number];image:RgbaImage;layers:Map<string,RgbaImage>;
    values:ParameterValues;scale:number}[]=[],seen=new Set<string>();
  let budget=0;
  for(const sample of request.samples){
    const [u,v]=sample.inputs,id=u+","+v;
    if(!grid[0].includes(u)||!grid[1].includes(v)||u===defaults[x]&&v===defaults[y]||seen.has(id))
      throw Error("Use distinct non-neutral axis endpoints or corners");
    seen.add(id);
    const image=await readTarget(sample.image,publicDir);
    const scale=image.width/stageRect.width;
    if(!(scale>=.001 && Math.abs(scale*stageRect.height-image.height)<1e-5))throw Error("Reference must match the stage crop aspect ratio");
    const layers=new Map<string,RgbaImage>();
    for(const [part,src] of Object.entries(sample.layers??{})){
      if(!partIds.includes(part))throw Error("Unknown tracked layer");
      const l=await readTarget(src,publicDir);
      compatibleImages(image,l);layers.set(part,l);
    }
    budget+=image.width*image.height*(partIds.length+1);
    if(budget>12_000_000)throw Error("Use smaller reference crops or fewer features");
    if(samples.length)compatibleImages(samples[0].image,image);
    samples.push({id,inputs:sample.inputs,values:{...defaults,[x]:u,[y]:v},image,layers,scale});
  }
  const {width,height}=samples[0].image;
  const assets=await loadRenderAssets(rig,publicDir);
  const render=async(model:RigDocument,values:ParameterValues,ids=renderPartIds)=>
    (await renderRigPixels(model,publicDir,{width,height,values,partIds:ids,stageRect,fitPadding:0,
      set:"single",detail:"full",transparent:true,physics:false,physicsSteps:0,physicsTime:0,forceParts:false,focusParts:false},assets)).image;
  const offsets=new Map<string,Map<string,RigArtMeshVertexOffset[]>>();
  const iterations:number[]=[],issues=new Set<string>();
  async function evaluate(model:RigDocument,fit:boolean){
    const frames=[],reports=[];
    for(const sample of samples){
      const {image,values,scale}=sample,actual=await render(model,values),frame=frameAt(model,values);
      frames.push(actual);
      const metrics=compareImages(actual,image,kernels.compare);
      const features=[];
      let objective=metrics.meanError+30*(1-metrics.silhouetteIoU);
      for(const {part,mesh,fixed} of parts){
        const id=part.id,solo=await render(model,values,[id]);
        const target=sample.layers.get(id);
        const {bounds,metrics:m,offset}=trackFeature(solo,target?solo:actual,target??image,maxShift,kernels.patches);
        const shape=target?silhouette(target):undefined;
        const areaRatio=shape?shape.pixels/bounds.pixels:m.areaRatio;
        const widthRatio=shape?shape.width/bounds.width:m.widthRatio;
        const dx=shape?shape.x-bounds.x:m.dx,dy=shape?shape.y-bounds.y:m.dy;
        const layerIoU=target?compareImages(solo,target,kernels.compare).silhouetteIoU:undefined;
        const positionError=Math.hypot(dx,dy);
        const trusted=m.trusted && areaRatio>=.55 && areaRatio<=1.7 && widthRatio>=.62 && widthRatio<=1.55 &&
          positionError<=maxShift+.01;
        if(fit && !trusted)issues.add("Review identity, registration or visibility: "+id);
        const loss=positionError+8*Math.abs(Math.log(Math.max(.001,areaRatio)))+
          6*Math.abs(Math.log(Math.max(.001,widthRatio)))+m.matchError*.15+15*(1-(layerIoU??1));
        features.push({partId:id,...m,dx,dy,positionError,widthRatio,areaRatio,layerIoU,loss,trusted});
        objective+=loss/parts.length;
        if(!fit || !trusted)continue;
        const view=projector(rig,part,frame);
        const observations=view.vertices.map(v=>{
          if(fixed.has(v.id))return {x:0,y:0,weight:0};
          const p=view.project(v),u=(p.x-stageRect.x)*scale,vv=(p.y-stageRect.y)*scale;
          const d=offset(u,vv);
          if(shape){
            d.x=.7*(dx+(u-bounds.x)*(widthRatio-1))+.3*d.x;
            d.y=.7*(dy+(vv-bounds.y)*(shape.height/bounds.height-1))+.3*d.y;
          }
          const k=Math.min(1,maxShift/Math.max(.0001,Math.hypot(d.x,d.y)))/scale;
          const vec=inverseDelta(v,view.project,{x:p.x+k*d.x,y:p.y+k*d.y});
          const dist=Math.hypot((u-bounds.x)/bounds.width,(vv-bounds.y)/bounds.height);
          return {...vec,weight:Math.max(.02,Math.min(1,2-dist))};
        });
        const solved=smoothMesh(mesh,fixed,observations,Math.max(...observations.map(o=>Math.hypot(o.x,o.y)),.01),kernels.pcg);
        relaxCorrection(view.vertices,mesh.triangles,solved.offsets,.62);
        if(!solved.offsets.length)issues.add("No movable vertices on "+id);
        iterations.push(...solved.iterations);
        if(!offsets.has(id))offsets.set(id,new Map());
        offsets.get(id)!.set(sample.id,solved.offsets);
      }
      reports.push({inputs:sample.inputs,metrics,features,objective});
    }
    return {frames,reports,objective:reports.reduce((a,b)=>a+b.objective,0)/reports.length};
  }
  const before=await evaluate(rig,true);
  const common={axes,before:before.reports,objective:before.objective,iterations,
    backend:{solver:kernels.pcg?"rust":"typescript",matching:kernels.patches?"rust":"typescript",
      images:kernels.compare?"rust":"typescript"}};
  if(issues.size || before.objective<1e-6)
    return {...common,status:issues.size?"review-reference":"matched",issues:[...issues],candidates:[]};
  const alternatives=[1,.75,.5].map(gain=>{
    const operations:ModelingOperation[]=[];
    for(const {part,mesh,fixed} of parts){
      const id=part.id;
      const zero=mesh.vertices.flatMap(v=>fixed.has(v.id)?[]:[{vertexId:v.id,x:0,y:0}]);
      for(const u of grid[0])for(const v of grid[1]){
        const movement=offsets.get(id)!.get(u+","+v);
        operations.push({id:"reference-"+id+"-"+u+"-"+v,name:"Fit reference",target:{partIds:[id]},
          action:{type:"artmesh-multi-key",layerId:layer(id),parameters:axes,inputs:{[x]:u,[y]:v},
            interpolation:"linear",additive:true,offsets:movement?.map(d=>({...d,x:d.x*gain,y:d.y*gain}))??zero}});
      }
    }
    return {id:"fit-"+gain,operations,targetError:0};
  });
  const five=([a,b,c]:number[])=>[a,(a+b)/2,b,(b+c)/2,c];
  const poses=five(grid[0]).flatMap(u=>five(grid[1]).map(v=>({...defaults,[x]:u,[y]:v})));
  const contactCounts=async(model:RigDocument)=>{
    const counts:number[]=[];
    for(const {a,b} of contacts)for(const pose of poses){
      const A=await render(model,pose,[a]),B=await render(model,pose,[b]);
      const overlap=compareImages(A,B,kernels.compare);
      counts.push(Math.round(overlap.silhouetteIoU*overlap.unionPixels));
    }
    return counts;
  };
  const baseline=await contactCounts(rig);
  const candidates=[];
  let best=Infinity,previewDataUrl:string|undefined;
  for(const candidate of rankGeometry(rig,alternatives,poses,kernels.measure)){
    const model=previewGeometry(rig,candidate.operations);
    const after=await evaluate(model,false);
    const failures=after.reports.filter((r,i)=>r.objective>before.reports[i].objective+.01 ||
      r.metrics.silhouetteIoU+.01<before.reports[i].metrics.silhouetteIoU ||
      r.features.some((feature,j)=>!feature.trusted || feature.loss>before.reports[i].features[j].loss+.35)).length;
    const counts=await contactCounts(model);
    const contactFailures=counts.filter((n,i)=>n<contacts[Math.floor(i/poses.length)].minPixels).length;
    const improvement=before.objective-after.objective;
    const pass=candidate.pass && !failures && !contactFailures && improvement>1e-4;
    const score=after.objective+candidate.worst*.02;
    if(pass && request.preview && score<best){
      best=score;
      previewDataUrl=comparisonSheet(samples.map((s,i)=>[s.image,before.frames[i],after.frames[i]]));
    }
    candidates.push({...candidate,targetError:after.objective,pass,score,improvement,failedSamples:failures,contactFailures,
      contacts:contacts.map((pair,j)=>({...pair,before:Math.min(...baseline.slice(j*25,j*25+25)),
        after:Math.min(...counts.slice(j*25,j*25+25))})),after:after.reports});
  }
  candidates.sort((a,b)=>Number(b.pass)-Number(a.pass)||a.score-b.score);
  return {...common,status:candidates[0].pass?"improved":"review-reference",candidates,previewDataUrl};
}
