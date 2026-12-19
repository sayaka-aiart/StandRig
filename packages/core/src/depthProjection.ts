// SPDX-License-Identifier: Apache-2.0
import { validateAlphaReveal } from "./alphaReveal.js";
import { resolveArtMesh } from "./artMesh.js";
import type { TriangleKernel } from "./artMeshDistortion.js";
import { identityMatrix, resolveRigFrame, transformMatrixPoint, type Matrix2D } from "./evaluator.js";
import { geometryPart, meshKey, previewGeometry, rankGeometry } from "./geometryCandidates.js";
import { projectArtMeshVertex } from "./glueVertex.js";
import { resolveGlueWarpForPart } from "./glueWarp.js";
import { fitHeadProxy, type HeadProxyBounds } from "./headProxy.js";
import type { ModelingOperation } from "./modelingOps.js";
import { defaultParameterValues, facePitchUpSign, parameterDefinitionsForRig } from "./parameters.js";
import { createSharedWarpProjector } from "./sharedWarpProjection.js";
import { applySkinningToVertex } from "./skinning.js";
import { hasWarpEffect } from "./warp.js";
import type { ParameterValues, RigAlphaReveal, RigArtMeshVertex, RigDocument, RigPart } from "./types.js";

type Point = {x:number; y:number};
export interface ProjectionRequest {
  mode: "head" | "body";
  partIds: string[];
  surface?: import("./surfaceFit.js").SurfaceOptions;
  bounds?: HeadProxyBounds;
  referencePartId?: string;
  axes?: [string, string];
  yawDegrees?: number;
  pitchDegrees?: number;
  depth?: number;
  cameraDistance?: number;
  combinedPartIds?: string[];
  depthOffsets?: Record<string, number>;
  appearance?: {
    shadePartIds?: string[];
    reveals?: (RigAlphaReveal & {partId:string})[];
  };
}

export function frameAt(rig: RigDocument, values: ParameterValues) {
  return resolveRigFrame(rig, values, identityMatrix(), {physics:false});
}
function sizeOf(rig: RigDocument, part: RigPart) {
  const asset = rig.assets.find(a=>a.id === part.assetId);
  if (!asset?.width || !asset.height) return undefined;
  return {width:asset.width, height:asset.height};
}

function referenceBounds(rig: RigDocument, request: ProjectionRequest, neutral: ReturnType<typeof frameAt>) {
  if (request.bounds) return request.bounds;
  const head = request.mode === "head";
  const part = rig.parts.find(p=>request.referencePartId ? p.id===request.referencePartId : p.role===(head?"face":"torso") && p.assetId);
  const state = part && neutral.parts.get(part.id);
  const size = part && sizeOf(rig, part);
  if (!state || !size) {
    const fallback = head && !request.referencePartId && fitHeadProxy(rig);
    if (fallback) return fallback.bounds;
    throw Error("Specify a reference part or calibrated stage bounds");
  }
  const points = [0,1].flatMap(u=>[0,1].map(v=>transformMatrixPoint(state.matrix,
    (u-state.pose.pivotX)*size.width, (v-state.pose.pivotY)*size.height)));
  const left=Math.min(...points.map(p=>p.x)), top=Math.min(...points.map(p=>p.y));
  return {left,top,width:Math.max(...points.map(p=>p.x))-left,height:Math.max(...points.map(p=>p.y))-top};
}

/** The same sequence as the renderer before stitch corrections. Stitched vertices are fixed. */
export function projector(rig: RigDocument, part: RigPart, frame: ReturnType<typeof frameAt>) {
  const size = sizeOf(rig,part), state=frame.parts.get(part.id);
  if (!size || !state) throw Error("Missing geometry for " + part.id);
  const mesh = resolveArtMesh(part,size.width,size.height,frame.values);
  if (!mesh) throw Error("Invalid mesh for " + part.id);
  const warp = resolveGlueWarpForPart(rig,part,state,size,frame.parts,p=>sizeOf(rig,p));
  const baseMatrix = identityMatrix();
  const context = { pose:state.pose, matrix:state.matrix, baseMatrix, sharedWarps:state.sharedWarps,
    projectShared:state.sharedWarps?.length ? createSharedWarpProjector(state.matrix,baseMatrix,state.sharedWarps) : undefined,
    warp, sourceWidth:size.width, sourceHeight:size.height };
  const skin = part.artMesh?.skinning;
  const sharedWarpMatrix = context.projectShared && !skin && !hasWarpEffect(warp) ? state.matrix : undefined;
  return { vertices:mesh.vertices, sharedWarpMatrix, project:(v:RigArtMeshVertex) =>
    projectArtMeshVertex(skin ? applySkinningToVertex(v,skin,frame.skinningTransforms):v,context) };
}

// Newton iteration from a local seed. On a retry, reject roots in folded cells.
function solveDelta(vertex: RigArtMeshVertex, project: (v:RigArtMeshVertex)=>Point, target:Point,
    seed:RigArtMeshVertex, orientation?:number) {
  const v={...seed}, h=0.01;
  for(let step=0;step<8;step++) {
    const p=project(v), dx=target.x-p.x, dy=target.y-p.y;
    const converged=Math.hypot(dx,dy)<1e-5;
    if (converged && orientation===undefined) return {vertexId:v.id,x:v.x-vertex.x,y:v.y-vertex.y};
    const x=project({...v,x:v.x+h}), y=project({...v,y:v.y+h});
    const a=(x.x-p.x)/h, b=(x.y-p.y)/h, c=(y.x-p.x)/h, d=(y.y-p.y)/h;
    const det=a*d-b*c;
    if (!Number.isFinite(det) || Math.abs(det)<1e-9) break;
    if (converged) {
      if (Math.sign(det)!==orientation) break;
      return {vertexId:v.id,x:v.x-vertex.x,y:v.y-vertex.y};
    }
    v.x+=(d*dx-c*dy)/det;
    v.y+=(a*dy-b*dx)/det;
  }
}

export function inverseDelta(vertex: RigArtMeshVertex, project: (v:RigArtMeshVertex)=>Point, target:Point,
    sharedWarpMatrix?: Matrix2D) {
  const first=solveDelta(vertex,project,target,vertex);
  if (first) return first;
  // A full Newton step can bounce between two grid cells with different slopes.
  // Walk the residual through the unwarped part matrix, then refine against
  // the actual projection. Keep the same stage-space tolerance for every root.
  if (sharedWarpMatrix) {
    const {a,b,c,d}=sharedWarpMatrix, det=a*d-b*c;
    const seed={...vertex};
    if (Number.isFinite(det) && Math.abs(det)>=1e-9) {
      for(let step=1;step<=128;step++) {
        const p=project(seed), dx=target.x-p.x, dy=target.y-p.y;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) break;
        seed.x+=(d*dx-c*dy)/det;
        seed.y+=(a*dy-b*dx)/det;
        if (step%16===0) {
          const retry=solveDelta(vertex,project,target,seed,Math.sign(det));
          if (retry) return retry;
        }
      }
    }
  }
  throw Error("Projection could not be inverted at " + vertex.id);
}

function layerOffset(part: RigPart, ny:number, request: ProjectionRequest) {
  if (Object.hasOwn(request.depthOffsets ?? {},part.id)) return request.depthOffsets![part.id];
  // Front and back hair share the crown. Separate only as they approach the forehead.
  const ramp=Math.max(0, Math.min(1, (ny+1)*1.6));
  if (part.role==="hair-front") return ramp*0.075;
  if (part.role==="hair-back") return -ramp*0.15;
  if (part.role==="hair-side") return ramp*0.035;
  if (part.role==="clothing") return 0.025;
  return 0;
}

/** Orthographic by default. Perspective scales relative to the same vertex at rest. */
export function projectDepth(p:Point, part:RigPart, bounds:HeadProxyBounds, request:ProjectionRequest,
    yaw:number,pitch:number,depthScale:number):Point {
  const {width:w,height:h}=bounds;
  const cx=bounds.left+w/2,cy=bounds.top+h/2;
  const x=p.x-cx, y=p.y-cy;
  const nx=2*x/w, ny=2*y/h;
  const head=request.mode==="head";
  const profile= head ? 1/(1+1.4*nx*nx+0.75*ny*ny) : 1/(1+nx*nx+0.18*ny*ny);
  const z=w*((request.depth ?? (head?0.34:0.22))*depthScale*profile+layerOffset(part,ny,request));
  const rx=x*Math.cos(yaw)+z*Math.sin(yaw), rz=z*Math.cos(yaw)-x*Math.sin(yaw);
  const ry=y*Math.cos(pitch)-rz*Math.sin(pitch), z2=rz*Math.cos(pitch)+y*Math.sin(pitch);
  const distance=request.cameraDistance;
  const scale=distance ? distance/(distance-(z2-z)) : 1;
  if (!(scale>0 && scale<10)) throw Error("Projection crossed the camera plane");
  return {x:cx+rx*scale,y:cy+ry*scale};
}

/** Appearance is opt-in. Compute shading for each depth alternative and keep
 * aperture parameters explicit: an eyelid, iris or mask can have different axes. */
export function appearanceKeys(rig: RigDocument, request: ProjectionRequest, axes:[string,string],
    xs:number[], ys:number[], depthScale:number, yaw:number, pitch:number) {
  const {shadePartIds=[],reveals=[]}=request.appearance ?? {};
  const operations:ModelingOperation[]=[];
  const used=new Set<string>();
  const target=(id:string,channel:"contourShade"|"alphaReveal")=>{
    const part=rig.parts.find(p=>p.id===id);
    if (!part?.assetId || !request.partIds.includes(id)) throw Error("Appearance needs a projected image: "+id);
    if (part[channel] || used.has(channel+":"+id)) throw Error("Existing or duplicate "+channel+" is protected: "+id);
    used.add(channel+":"+id);
    return {partIds:[id]};
  };
  for (const id of shadePartIds) {
    if (xs[1]!==0 || ys[1]!==0 || yaw<=0 || pitch<0) throw Error("Contour shading requires zero-centered axes and positive yaw");
    const head=request.mode==="head", depth=depthScale*(request.depth??(head?0.34:0.22));
    const strength=Math.min(0.85,depth*Math.sin(yaw*Math.PI/180)*2.8);
    operations.push({id:"shade-"+id,name:"Projected contour",target:target(id,"contourShade"),
      action:{type:"part-contour-shade",shade:{
        color:"#af8191",width:Math.min(0.24,0.05+0.16*depth),strength,axisStrength:pitch?0.85:1,
        yawParameter:axes[0],pitchParameter:axes[1],maxYaw:Math.max(-xs[0],xs[2]),maxPitch:Math.max(-ys[0],ys[2]),
        ...(head && pitch>0 ? {profile:"cheek",upShadowStrength:Math.min(0.45,depth*Math.sin(pitch*Math.PI/180))} : {})
      }}});
  }
  for(const {partId,...reveal} of reveals) {
    const def=parameterDefinitionsForRig(rig).find(p=>p.id===reveal.parameter);
    if (!def || !validateAlphaReveal(reveal) || reveal.closed<def.min || reveal.open>def.max)
      throw Error("Invalid aperture range or parameter: "+partId);
    operations.push({id:"reveal-"+partId,name:"Projected aperture",target:target(partId,"alphaReveal"),
      action:{type:"part-alpha-reveal",reveal}});
  }
  return operations;
}

export function projectionCandidates(rig: RigDocument, request: ProjectionRequest, kernel?: TriangleKernel) {
  if (request.surface) throw Error("Inferred surfaces require surfaceProjectionCandidates and source artwork");
  const head=request.mode==="head";
  if (!head && request.mode!=="body") throw Error("Expected head or body mode");
  const ids=request.partIds;
  if (!Array.isArray(ids) || !ids.length || ids.length>16 || new Set(ids).size!==ids.length) throw Error("Choose 1 to 16 distinct parts");
  const selected=ids.map(id=>geometryPart(rig,id));
  const combined=new Set(request.combinedPartIds ?? []);
  if ([...combined].some(id=>!ids.includes(id))) throw Error("Unknown combined part");
  if (selected.reduce((n,p)=>n+p.mesh.vertices.length,0)>12000) throw Error("Split the projection into smaller selections");
  const axes: [string,string]=request.axes ?? (head?["ParamAngleX","ParamAngleY"]:["ParamBodyAngleX","ParamBodyAngleY"]);
  if (!Array.isArray(axes) || axes.length!==2 || axes[0]===axes[1]) throw Error("Two distinct projection axes required");
  const operationCount=(request.appearance?.shadePartIds?.length??0)+(request.appearance?.reveals?.length??0)+selected.reduce((sum,{part,mesh})=>sum+(combined.has(part.id)?9:0)+
    3*axes.filter(id=>!mesh.bindings?.some(b=>b.parameter===id)).length,0);
  if (operationCount>100) throw Error("More than 100 operations. Split this part selection using the same reference bounds");
  const definitions=parameterDefinitionsForRig(rig), defaults=defaultParameterValues(rig);
  const [xs,ys]=axes.map(id=>{
    const d=definitions.find(p=>p.id===id);
    if (!d || !(d.min<defaults[id] && defaults[id]<d.max)) throw Error("Projection needs a neutral point between both extremes: "+id);
    return [d.min,defaults[id],d.max];
  });
  const neutral=frameAt(rig,defaults), bounds=referenceBounds(rig,request,neutral);
  const yaw=request.yawDegrees ?? (head ? 24 : 16), pitch=request.pitchDegrees ?? (head ? 18 : 10);
  if (![bounds.left,bounds.top,bounds.width,bounds.height,yaw,pitch,request.depth??0,request.cameraDistance??0].every(Number.isFinite)
    || bounds.width<=0 || bounds.height<=0 || Math.abs(yaw)>75 || Math.abs(pitch)>75
    || (request.depth??0)<0 || (request.depth??0)>2 || (request.cameraDistance!==undefined && request.cameraDistance<=0)
    || Object.entries(request.depthOffsets??{}).some(([id,v])=>!ids.includes(id)||!Number.isFinite(v)||Math.abs(v)>2)) throw Error("Invalid projection profile");
  const values=(x:number,y:number)=>({...defaults,[axes[0]]:x,[axes[1]]:y});
  const middle=(a:number[])=>[a[0],(a[0]+a[1])/2,a[1],(a[1]+a[2])/2,a[2]];
  const checks=middle(xs).flatMap(x=>middle(ys).map(y=>values(x,y)));
  const parts=selected.map(({part,mesh,fixed})=>{
    if (mesh.bindings?.some(b=>b.composition==="surface") || mesh.multiBindings?.some(b=>b.composition==="surface" || b.additive===false)
      || mesh.blendShapes?.some(b=>b.additive===false)) throw Error("Review non-additive or surface channels separately: "+part.id);
    if (combined.has(part.id) && mesh.multiBindings?.some(b=>!b.layerId && axes.every(id=>b.parameters.includes(id)))) throw Error("Existing XY correction is protected: "+part.id);
    const rest=projector(rig,part,neutral);
    const indices=mesh.vertices.flatMap((v,i)=>fixed.has(v.id)?[]:[i]);
    if (!indices.length) throw Error("No movable vertices: "+part.id);
    const points=indices.map(i=>rest.project(rest.vertices[i]));
    return {part,indices,points,protectedCount:fixed.size};
  });
  const alternatives=[1,0.85,1.15].map(depthScale=>{
    const operations:ModelingOperation[]=[];
    let errorSum=0, samples=0;
    const offsetsAt=(entry:typeof parts[number], model:RigDocument, xi:number, yi:number)=>{
      const {part,indices,points}=entry;
      const current=model.parts.find(p=>p.id===part.id)!;
      const posed=projector(model,current,frameAt(model,values(xs[xi],ys[yi])));
      return indices.map((index,j)=>{
        const target=projectDepth(points[j],part,bounds,request,(xi-1)*yaw*Math.PI/180,
          (yi-1)*pitch*facePitchUpSign(rig)*Math.PI/180,depthScale);
        const v=posed.vertices[index];
        return inverseDelta(v,posed.project,target);
      });
    };
    for(const entry of parts) for (const axis of [0,1]) {
      const part=entry.part, id=axes[axis];
      // Keep authored keys exactly as they are. Combined keys add only missing corner motion.
      if (part.artMesh!.bindings?.some(b=>b.parameter===id)) continue;
      for(const k of [0,1,2]) {
        const deltas=offsetsAt(entry,rig,axis===0?k:1,axis===1?k:1);
        operations.push(meshKey(part,id,axis===0?xs[k]:ys[k],deltas));
      }
    }
    const singles=previewGeometry(rig,operations);
    for (const entry of parts) if (combined.has(entry.part.id)) {
      const {part,indices}=entry;
      for(const xi of [0,1,2]) for(const yi of [0,1,2]) {
        const offsets=xi===1||yi===1 ? indices.map(i=>({vertexId:part.artMesh!.vertices[i].id,x:0,y:0})) : offsetsAt(entry,singles,xi,yi);
        operations.push({id:"depth-xy-"+part.id+"-"+xi+"-"+yi, name:"Projection correction",target:{partIds:[part.id]},
          action:{type:"artmesh-multi-key",parameters:axes,inputs:{[axes[0]]:xs[xi],[axes[1]]:ys[yi]},offsets,additive:true,interpolation:"linear"}});
      }
    }
    if (!operations.length) throw Error("Both axes are authored. Select a part for diagonal correction");
    if(request.appearance)operations.push(...appearanceKeys(rig,request,axes,xs,ys,depthScale,yaw,pitch));
    const candidate=previewGeometry(rig,operations);
    for (const xi of [0,1,2]) for (const yi of [0,1,2]) {
      const frame=frameAt(candidate,values(xs[xi],ys[yi]));
      for (const {part,indices,points} of parts) {
        const posed=projector(candidate,candidate.parts.find(p=>p.id===part.id)!,frame);
        indices.forEach((index,j)=>{
          const target=projectDepth(points[j],part,bounds,request,(xi-1)*yaw*Math.PI/180,
            (yi-1)*pitch*facePitchUpSign(rig)*Math.PI/180,1);
          const actual=posed.project(posed.vertices[index]);
          errorSum+=Math.hypot(actual.x-target.x,actual.y-target.y);
          samples++;
        });
      }
    }
    return {id:"depth-"+depthScale,operations,targetError:errorSum/Math.max(samples,1)};
  });
  return {bounds,axes,parts:parts.map(({part,protectedCount})=>({id:part.id,protectedCount})),
    candidates:rankGeometry(rig,alternatives,checks,kernel)};
}
