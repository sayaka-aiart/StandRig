// SPDX-License-Identifier: Apache-2.0
import {calibrate,smoothTrajectories,type Calibration} from "./fitDepth.js";
import {poseFields,type PoseField,type Orbit} from "./poseFields.js";
import {bindFace,preserveContour,recoverRelief,type FaceBinding} from "./faceBinding.js";
import {lightKeys,type SpatialLight} from "./spatialLight.js";
import {poseDrape,type Drape} from "./spatialDrape.js";
import {depthOrders,type OrderPair,type SpatialFrame} from "./spatialDepth.js";
import {relaxCorrection} from "./meshFit.js";
import { geometryPart,previewGeometry,rankGeometry } from "./geometryCandidates.js";
import { frameAt,projector,inverseDelta,projectDepth } from "./depthProjection.js";
import { defaultParameterValues,facePitchUpSign,parameterDefinitionsForRig } from "./parameters.js";
import { surfaceReader } from "./surfaceProjection.js";
import { loadRenderAssets } from "./serverRenderer.js";
import { surfaceDepth,type SurfaceShape } from "./surfaceFit.js";
import { vec,forward3,skeleton,solveGoals3,type Goal3,type Bone3 } from "./spatialRig.js";
import { poseSkin3,nearestBones,normalizeWeights,palette3,type Skin3,type SkinPoint } from "./spatialSkin.js";
import type { TriangleKernel } from "./artMeshDistortion.js";
import type { ModelingOperation } from "./modelingOps.js";
import type { RigDocument } from "./types.js";

export interface SpatialRequest {
  mode:"spatial";
  region:"head"|"body";
  partIds:string[];
  referencePartId?:string;
  axes?:[string,string];
  bones?:Bone3[];
  goals?:Goal3[];
  skins?:Skin3[];
  depth?:number;
  depthOffsets?:Record<string,number>;
  shapes?:Record<string,SurfaceShape>;
  cameraDistance?:number;
  samples?:3|5;
  previewBatch?:boolean;
  compose?:boolean;
  occlusion?:OrderPair[];
  drapes?:Drape[];
  light?:SpatialLight;
  face?:FaceBinding;
  eyes?:Orbit[];
  correctives?:PoseField[];
  calibrate?:Calibration;
}
export async function spatialScene(source:RigDocument,publicDir:string,request:SpatialRequest){
  const head=request.region==="head",ids=request.partIds;
  const axes:[string,string]=request.axes??(head?["ParamAngleX","ParamAngleY"]:["ParamBodyAngleX","ParamBodyAngleY"]);
  const defaults=defaultParameterValues(source),defs=parameterDefinitionsForRig(source);
  if(!ids.length||ids.length>10||new Set(ids).size!==ids.length||axes[0]===axes[1])throw Error("Select distinct images and axes");
  const grid=axes.map(id=>{
    const d=defs.find(p=>p.id===id),mid=defaults[id];
    if(!d || !(d.min<mid && mid<d.max))throw Error("Missing centred parameter "+id);
    return [d.min,(d.min+mid)/2,mid,(d.max+mid)/2,d.max];
  });
  const setup:ModelingOperation[]=[];
  for(const id of ids){
    const part=source.parts.find(p=>p.id===id);
    if(!part?.assetId || part.kind!=="image" || part.locked)throw Error("Select unlocked images");
    if(!part.artMesh)setup.push({id:"spatial-mesh-"+id,name:"Prepare spatial mesh",target:{partIds:[id]},
      action:{type:"artmesh-generate",topology:"rect-grid",preset:"face-feature",columns:8,rows:8}});
  }
  const keyCount=ids.length*(request.samples===5?25:9);
  if(setup.length+keyCount+(request.light?.partIds.length??0)>100)
    throw Error("Split spatial selections to stay within 100 operations");
  const rig=setup.length?previewGeometry(source,setup):source;
  const neutral=frameAt(rig,defaults);
  const reference=rig.parts.find(p=>p.assetId && (request.referencePartId?p.id===request.referencePartId:
      p.role===(head?"face":"torso") && neutral.parts.get(p.id)?.visible));
  if(!reference || !neutral.parts.get(reference.id)?.visible)throw Error("Choose a visible face or torso as reference");
  for(const id of [...Object.keys(request.depthOffsets??{}),...Object.keys(request.shapes??{})])
    if(id!==reference.id && !ids.includes(id))throw Error("Unknown spatial override "+id);
  const parts=ids.map(id=>geometryPart(rig,id));
  if(parts.reduce((n,p)=>n+p.mesh.vertices.length,0)>12000)throw Error("Split dense meshes");
  const assets=await loadRenderAssets(rig,publicDir);
  const fit=surfaceReader(rig,publicDir,defaults,neutral,assets,request.shapes);
  const ref=await fit(reference),b=ref.bounds,w=b.width,h=b.height;
  const camera={x:b.left+w/2,y:b.top+h/2,distance:request.cameraDistance??w*(head?4.5:6)};
  const depth=request.depth??(head?.34:.22);
  if(!(camera.distance>0 && Number.isFinite(camera.distance) && depth>=0 && depth<=2))throw Error("Invalid depth or camera");
  const center=vec(camera.x,camera.y),base=vec(camera.x,b.top+h);
  const bones=skeleton(request.bones??[
    {id:"base",from:base,to:center},
    {id:"turn",parent:"base",from:center,to:vec(camera.x,b.top),
      horizontal:vec(0,head?24:16),vertical:vec(facePitchUpSign(rig)*(head?18:10))}
  ]);
  const skins=new Map(request.skins?.map(s=>[s.partId,s]));
  if(skins.size!==(request.skins?.length??0) || [...skins.keys()].some(id=>!ids.includes(id)))
    throw Error("Select distinct skin targets");
  const drapes=new Map(request.drapes?.map(d=>[d.partId,d]));
  if(drapes.size!==(request.drapes?.length??0) || drapes.size>4 || [...drapes.values()].some(d=>
    !ids.includes(d.partId) || d.colliders?.some(c=>c.attachment && !Object.hasOwn(defaults,c.attachment.parameter))))
    throw Error("Invalid drape selection or attachment");
  const axisFrames=axes.map((id,i)=>[grid[i][0],grid[i][4]].map(x=>frameAt(rig,{...defaults,[id]:x})));
  const entries=[];
  let relief:ReturnType<typeof recoverRelief>|undefined;
  for(const {part,mesh,fixed} of parts){
    const surface=part.id===reference.id?ref:await fit(part);
    const layerId=JSON.stringify(["spatial",part.id,...[...axes].sort()]);
    if(mesh.multiBindings?.some(k=>k.layerId===layerId || k.composition==="surface" || k.additive===false)
       || mesh.bindings?.some(k=>k.composition==="surface") || mesh.blendShapes?.some(k=>k.additive===false))
      throw Error("Existing spatial or replacement keys are protected on "+part.id);
    const skin=skins.get(part.id),rest=projector(rig,part,neutral);
    const targets=skin?.bones??bones.map(b=>b.id);
    const allowed=new Set(targets),choices=bones.filter(t=>allowed.has(t.id));
    if(!targets.length || choices.length!==targets.length || Object.keys(skin?.weights??{}).some(id=>!rest.vertices.some(v=>v.id===id)))
      throw Error("Unknown skin bone or vertex");
    const points:SkinPoint[]=rest.vertices.map(v=>{
      const xy=rest.project(v);
      const z=surfaceDepth(surface,ref,xy,head,depth)+(request.depthOffsets?.[part.id]??0)*w;
      const p=vec(xy.x,xy.y,z);
      let weights:SkinPoint["weights"];
      if(fixed.has(v.id))weights=[];
      else if(skin?.weights && Object.hasOwn(skin.weights,v.id))weights=normalizeWeights(skin.weights[v.id],allowed);
      else if(skin || request.bones)weights=nearestBones(p,choices,skin?.radius??.15*w);
      else {
        const follow=surface.shape==="neck"?Math.min(1,Math.max(0,1-(p.y-surface.bounds.top)/surface.bounds.height))**2:
          head?1:Math.min(1,Math.max(0,2*(base.y-p.y)/h));
        weights=normalizeWeights([{bone:"turn",weight:follow},{bone:"base",weight:1-follow}],allowed);
      }
      return {p,weights};
    });
    if(!points.some(p=>p.weights.length))throw Error("All vertices are pinned");
    if(request.face?.depthFit && part.id===reference.id){
      const views=axisFrames.flat().map(frame=>{
        const view=projector(rig,part,frame);
        return view.vertices.map(view.project);
      });
      relief=recoverRelief(points,views,request.face.depthFit,w,facePitchUpSign(rig));
    }
    const authored=axisFrames.map(pair=>pair.some(f=>{
      const view=projector(rig,part,f);
      return view.vertices.some((v,k)=>{
        const a=view.project(v),p=points[k].p;
        return Math.hypot(a.x-p.x,a.y-p.y)>1e-4;
      });
    }));
    entries.push({part,mesh,points,layerId,authored,drape:drapes.get(part.id),surface,image:assets.get(part.assetId!)!.image});
  }
  return {rig,assets,relief,bounds:b,referenceId:reference.id,bones,camera,entries,grid,axes,defaults,setup};
}

export type SpatialScene=Awaited<ReturnType<typeof spatialScene>>;
export async function spatialCandidates(source:RigDocument,publicDir:string,request:SpatialRequest,kernel?:TriangleKernel){
  if(!request.calibrate)return generateSpatial(source,publicDir,request,kernel);
  if(request.calibrate.searchOnly)throw Error("Request candidate projections before fitting");
  if(request.samples===3 || request.previewBatch)throw Error("Use five samples for calibration");
  const adjusted={...request,samples:5 as const};
  const initial=await generateSpatial(source,publicDir,{...adjusted,calibrate:undefined},kernel);
  const before=previewGeometry(source,initial.candidates[0].operations);
  return generateSpatial(source,publicDir,adjusted,kernel,before);
}

async function generateSpatial(source:RigDocument,publicDir:string,request:SpatialRequest,kernel?:TriangleKernel,before?:RigDocument){
  if(request.previewBatch && request.drapes?.length)throw Error("Batch preview requires a common rest mesh");
  if((request.eyes && request.region!=="head") || (request.previewBatch && (request.eyes || request.correctives)))throw Error("Use a baked head proposal for eye motion and a baked proposal for corrections");
  if(request.face && (request.region!=="head" || request.bones || request.previewBatch))
    throw Error("Face fitting requires the standard head skeleton and a baked proposal");
  const scene=await spatialScene(source,publicDir,request);
  const {rig,referenceId,bones,camera,entries,grid,axes,defaults,setup}=scene;
  const fit=request.calibrate?await calibrate(scene,request,publicDir):undefined;
  const binding=request.face?bindFace(scene,request.face):undefined;
  if(binding)entries.sort((a,b)=>Number(b.part.id===referenceId)-Number(a.part.id===referenceId));
  const operations=setup.slice(),poses=[];
  const frames:SpatialFrame[]=[];
  let peak=0,errors=0,samples=0;
  const goals:{upper:string;lower:string;miss:number}[]=[];
  for(let i=0;i<5;i++)for(let j=0;j<5;j++){
    const u=(i-2)/2,v=(j-2)/2;
    const inputs={[axes[0]]:grid[0][i],[axes[1]]:grid[1][j]},values={...defaults,...inputs};
    poses.push(values);
    const save=request.samples===5 || (i%2===0 && j%2===0);
    const frame=frameAt(rig,values),pose=forward3(bones,u,v);
    for(const g of solveGoals3(bones,pose,request.goals??[],u,v)){
      const found=goals.find(current=>current.upper===g.upper);
      if(found)found.miss=Math.max(found.miss,g.miss);
      else goals.push({upper:g.upper,lower:g.lower,miss:g.miss});
    }
    const palette=palette3(bones,pose);
    const meshes:SpatialFrame["meshes"]=[];
    for(const entry of entries){
      const {part,points,layerId,image,mesh,drape,authored,surface}=entry;
      const view=projector(rig,part,frame);
      const shaped=drape?poseDrape(points,drape,u,v,values):points;
      const {screen,world}=poseSkin3(shaped,palette,camera,points);
      meshes.push({id:part.id,screen,world,image,uv:view.vertices,triangles:mesh.triangles});
      // Remove the generic turn already carried by either axis. Retain authored
      // expressions, parent motion and the other (unbound) axis in the correction.
      const adapt=request.compose && !request.bones && authored.some(Boolean);
      const head=request.region==="head";
      const baseline=(p:SkinPoint["p"])=>adapt?projectDepth(p,part,scene.bounds,{mode:request.region,partIds:request.partIds,
        depth:request.depth,cameraDistance:camera.distance,depthOffsets:request.depthOffsets},
        authored[0]?u*(head?24:16)*Math.PI/180:0,authored[1]?v*(head?18:10)*facePitchUpSign(rig)*Math.PI/180:0,1):p;
      // A lash or mouth interior often shares its centre with other artwork
      // outside the selection. Refine relief on authored axes around that centre.
      let cx=0,cy=0;
      if(adapt && head && ["eye","lid","mouth","nose"].includes(surface.shape)){
        const prior=forward3(bones,authored[0]?u:0,authored[1]?v:0);
        const placed=poseSkin3(points,palette3(bones,prior),camera).screen;
        let free=0;
        for(const [k,point] of points.entries())if(point.weights.length){
          const base=baseline(point.p);
          cx+=placed[k].x-base.x;cy+=placed[k].y-base.y;free++;
        }
        cx/=free;cy/=free;
      }
      const currentXY=view.vertices.map(view.project);
      const preserve=adapt && request.face?.bind?.includes(part.id) && (authored[0]&&u || authored[1]&&v);
      let shiftX=0,shiftY=0,count=0;
      for(const [k,vertex] of view.vertices.entries()){
        const p=points[k].p,current=currentXY[k];
        if(!request.compose && Math.hypot(current.x-p.x,current.y-p.y)>1e-4)
          throw Error("Existing movement on "+part.id+". Review before enabling compose.");
        const base=baseline(p);
        const follow=head && surface.shape==="neck"?Math.max(0,Math.min(1,1-(p.y-surface.bounds.top)/surface.bounds.height))**2:1;
        const dx=screen[k].x-p.x-follow*(base.x-p.x)-cx,dy=screen[k].y-p.y-follow*(base.y-p.y)-cy;
        screen[k].x=current.x+dx;screen[k].y=current.y+dy;
        if(!points[k].weights.length){screen[k].x=current.x;screen[k].y=current.y;continue;}
        if(request.face && (i!==2 || j!==2)){
          if(part.id===referenceId && request.face.contour){
            const d=preserveContour(entry,p,u,v,request.face.contour,request.depth??.34);
            screen[k].x+=d.x;screen[k].y+=d.y;
          }
          binding!.transfer(part.id,k,p,world[k],screen[k],meshes,camera);
        }
        if(preserve){
          shiftX+=screen[k].x-current.x-dx;shiftY+=screen[k].y-current.y-dy;count++;
        }
      }
      // A partial selection can include the mouth interior but not its outline.
      // Inherit changes of shape without moving an authored feature off its centre.
      const offsets=view.vertices.flatMap((vertex,k)=>{
        if(!points[k].weights.length)return [];
        const current=currentXY[k];
        if(count){screen[k].x-=shiftX/count;screen[k].y-=shiftY/count;}
        peak=Math.max(peak,Math.hypot(screen[k].x-current.x,screen[k].y-current.y));
        if(!save)return [];
        return [inverseDelta(vertex,view.project,screen[k])];
      });
      if(save && adapt)relaxCorrection(view.vertices,mesh.triangles,offsets,.10);
      if(save)operations.push({id:"spatial-"+part.id+"-"+i+"-"+j,name:"3D skin projection",target:{partIds:[part.id]},
        action:{type:"artmesh-multi-key",parameters:axes,inputs,layerId,offsets,interpolation:"linear",additive:true}});
    }
    frames.push({i,j,inputs,meshes});
  }
  // Test interpolation and use the actual baked XY for the depth and lighting
  // passes, including pinned vertices, inverse-projection error and smoothing.
  const smooth=fit?smoothTrajectories(operations,request.calibrate?.temporal??.18):undefined;
  const fields=poseFields(scene,request.correctives??[],request.eyes??[],100-operations.length,request.compose);
  operations.push(...fields.operations);
  poses.push(...fields.poses);
  const baked=previewGeometry(source,operations);
  for(const f of frames){
    const frame=frameAt(baked,{...defaults,...f.inputs});
    for(const item of f.meshes){
      const part=baked.parts.find(p=>p.id===item.id)!;
      const view=projector(baked,part,frame);
      const resolved=frame.parts.get(part.id)!;
      item.opacity=resolved.visible?resolved.opacity:0;
      for(const [k,v] of view.vertices.entries()){
        const after=view.project(v),goal=item.screen[k];
        errors+=Math.hypot(after.x-goal.x,after.y-goal.y);samples++;
        goal.x=after.x;goal.y=after.y;
      }
    }
  }
  const orders=depthOrders(rig,request.occlusion??[],frames,axes,grid);
  const lighting=request.light?lightKeys(rig,frames,axes,request.light):undefined;
  operations.push(...orders.operations,...(lighting?.operations??[]));
  if(operations.length>100)throw Error("Split spatial selections to stay within 100 operations");
  const candidates=rankGeometry(source,[{id:"spatial",operations,targetError:errors/Math.max(1,samples)}],poses,kernel);
  candidates[0].pass&&=peak>1e-5;
  const calibration=fit&&before?{...fit.report,smooth,original:await fit.compare(before),baked:await fit.compare(baked)}:undefined;
  // The soft proxy only guides optimization. Accept only when the actual
  // re-rendered alpha masks improve, with no large regression in any view.
  if(calibration)candidates[0].pass&&=calibration.baked.mean+1e-5<calibration.original.mean &&
    calibration.baked.errors.every((e,i)=>e<=calibration.original.errors[i]+.02);
  const batch=request.previewBatch?{bones,camera,goals:request.goals,points:entries.flatMap(e=>e.points),
    meshes:entries.map(e=>({id:e.part.id,count:e.points.length,triangles:e.mesh.triangles}))}:undefined;
  return {axes,referenceId,bones,camera,goals,batch,calibration,previewDataUrl:fit?.preview(),correctiveLayers:fields.layers,attachments:binding?.report,relief:scene.relief,peakDisplacement:peak,candidates,lighting:lighting?.reports,visibility:orders.reports,
    surfaces:entries.map(({part,points,surface,authored})=>({partId:part.id,authoredAxes:axes.filter((_,i)=>authored[i]),shape:surface.shape,vertices:points.length,
      fixed:points.filter(p=>!p.weights.length).length}))};
}
