// SPDX-License-Identifier: Apache-2.0
import type { TriangleKernel } from "./artMeshDistortion.js";
import { appearanceKeys, frameAt, inverseDelta, projectDepth, projector, type ProjectionRequest } from "./depthProjection.js";
import { sortPartsForPaint } from "./drawOrder.js";
import { transformMatrixPoint } from "./evaluator.js";
import { geometryPart, previewGeometry, rankGeometry } from "./geometryCandidates.js";
import type { ModelingOperation } from "./modelingOps.js";
import { resolvePartClip } from "./mask.js";
import { occlusionCandidate } from "./occlusionCandidates.js";
import { defaultParameterValues, facePitchUpSign, parameterDefinitionsForRig } from "./parameters.js";
import { loadRenderAssets, renderRigPixels } from "./serverRenderer.js";
import { fitSurface, projectSurface, shapeFor, type Surface } from "./surfaceFit.js";
import type { RigArtMeshVertex, RigArtMeshVertexOffset, RigDocument, RigPart } from "./types.js";

type Axes=[string,string];
const radians=Math.PI/180;
const middle=(a:number[])=>[a[0],(a[0]+a[1])/2,a[1],(a[1]+a[2])/2,a[2]];
const overlap=(a:Surface,b:Surface)=>{
  const u=a.bounds,v=b.bounds;
  return u.top<v.top+v.height && v.top<u.top+u.height && u.left<v.left+v.width && v.left<u.left+u.width;
};

/** A mask only ever hides an area that already paints behind its source.
 * Authored opacity, order groups and clips retain priority over inferred ones. */
function visibility(rig:RigDocument,request:ProjectionRequest,surfaces:Surface[],ref:Surface,
    axes:Axes,xs:number[],ys:number[],yaw:number,depth:number,eyeLoss:Map<string,number[]>) {
  const operations:ModelingOperation[]=[],notes:string[]=[];
  const images=rig.parts.filter(p=>p.kind==="image");
  const sorted=sortPartsForPaint(rig.parts,images,defaultParameterValues(rig)).map(p=>p.id);
  const cx=ref.bounds.left+ref.bounds.width/2;
  const byId=new Map(images.map(p=>[p.id,p]));
  const at=(id:string)=>sorted.indexOf(id);
  const head=request.mode==="head";
  for (const s of surfaces) {
    const id=s.id, part=byId.get(id)!;
    const target={partIds:[id]},side=Math.sign(s.center.x-cx);
    const eye=s.shape==="eye" || s.shape==="lid",ear=s.shape==="ear";
    if (eye || ear) {
      const inherited=(p:RigPart)=>!!resolvePartClip(rig,p) || !!p.rasterMaskPartId || !!p.clippingBaseId;
      const masks=(ear?[ref]:surfaces.filter(o=>o.shape==="fringe" || o.shape==="nose"))
        .filter(o=>o.id!==id && at(o.id)>at(id) && !byId.get(o.id)?.drawOrderBinding &&
          !inherited(byId.get(o.id)!))
        .map(o=>o.id);
      if(masks.length && !inherited(part) && !part.drawOrderBinding) {
        operations.push({id:"surface-clip-"+id,name:"Projected partial occlusion",target,
          action:{type:"part-clip",clip:{mode:"alpha",invert:true,maskOpacity:"ignore",maskPartIds:masks}}});
      } else if(inherited(part)) notes.push("Retained mask on "+id);
      const covered=(part.bindings??[]).some(b=>b.property==="opacity" && b.parameter===axes[0]) ||
        part.multiBindings?.some(b=>b.property==="opacity" && b.parameters.includes(axes[0]));
      if (side && yaw && !covered) {
        const factor=ear?1:.44;
        const loss=eyeLoss.get(id);
        const fade=middle(xs).map((input,i)=>{
          const far=Math.max(0,side*Math.sin((i-2)*yaw*radians/2));
          const narrowed=loss?(i<2?loss[1]:loss[7])*Math.abs(i-2)/2:0;
          return {input,amount:Math.max(0,Math.min(1,far*far*factor*2.2)-narrowed)};
        });
        if(fade.some(key=>key.amount>0))for(const [i,{input,amount}] of fade.entries()){
          operations.push({id:"surface-fade-"+id+"-"+i,name:"Far-side coverage",target,
            action:{type:"binding-key",parameter:axes[0],property:"opacity",input,
              value:-part.transform.opacity*amount,additive:true,interpolation:"linear"}});
        }
      } else if(covered) notes.push("Retained opacity on "+id);
    }
    if(s.shape==="neck" && !part.contourShade && !request.appearance?.shadePartIds?.includes(id)
        && xs[1]===0 && ys[1]===0 && (!part.blendMode || part.blendMode==="normal")){
      operations.push({id:"surface-neck-"+id,name:"Chin shadow",target,action:{type:"part-contour-shade",
        shade:{profile:"neck",yawParameter:axes[0],pitchParameter:axes[1],maxYaw:Math.max(-xs[0],xs[2]),
          maxPitch:Math.max(-ys[0],ys[2]),color:"#985b72",strength:.38,axisStrength:.9,width:.14}}});
    }
    if (head || !yaw || !side || id===ref.id || !["limb","garment"].includes(s.shape) || !overlap(s,ref))continue;
    // Depth difference after yaw is dz*cos(yaw)-dx*sin(yaw). Calibrate
    // the sign at rest to the PSD stack, then solve its zero crossing.
    const z=(p:Surface)=>projectSurface(p,ref,p.center,false,0,0,depth,request.depthOffsets?.[p.id]??0,ref.bounds.width*5).z;
    const dx=s.center.x-ref.center.x;
    if(Math.abs(dx)<.01) continue;
    const dz=(at(id)>at(ref.id)?1:-1)*Math.max(.025*ref.bounds.width,Math.abs(z(s)-z(ref)));
    const fraction=Math.atan(dz/dx)/(yaw*radians);
    if (Math.abs(fraction)>=1) continue;
    const switchAt=xs[1]+fraction*(fraction<0?xs[1]-xs[0]:xs[2]-xs[1]);
    try {
      const order=occlusionCandidate(rig,{partId:id,referencePartId:ref.id,parameter:axes[0],
        frontAt:dx*yaw>0?"min":"max",switchAt});
      if (order.pass) operations.push(...order.operations);
      else notes.push("Check crossing for "+id);
    }catch(error){notes.push(id+": "+String(error));}
  }
  return {operations,notes};
}

// A compressed keyform may have very little room for another deformation.
// Bound the local gradient of the additional displacement in the *posed*
// triangle. Preserve its mean motion when free and zero at fixed vertices.
// Shared vertices couple triangles, so verify the resulting grid separately.
function relaxCorrection(vertices:RigArtMeshVertex[],triangles:number[],offsets:RigArtMeshVertexOffset[]) {
  const limit=.05;
  const movable=new Map(offsets.map(o=>[o.vertexId,o]));
  const zero={x:0,y:0};
  const deltas=vertices.map(v=>movable.get(v.id)??zero);
  for(let sweep=0;sweep<48;sweep++){
    let changed=false;
    for(let i=0;i<triangles.length;i+=3){
      const a=triangles[i],b=triangles[i+1],c=triangles[i+2];
      const u=vertices[b].x-vertices[a].x,v=vertices[b].y-vertices[a].y;
      const w=vertices[c].x-vertices[a].x,h=vertices[c].y-vertices[a].y;
      const det=Math.abs(u*h-v*w);
      if(det<1e-9)continue;
      const p=deltas[a],q=deltas[b],r=deltas[c];
      const dx=q.x-p.x,dy=q.y-p.y,ex=r.x-p.x,ey=r.y-p.y;
      const norm=Math.hypot(dx*h-ex*v,ex*u-dx*w,dy*h-ey*v,ey*u-dy*w)/det;
      if(norm<=limit)continue;
      const fixed=p===zero || q===zero || r===zero;
      const x=fixed?0:(p.x+q.x+r.x)/3,y=fixed?0:(p.y+q.y+r.y)/3;
      for(const d of [p,q,r])if(d!==zero){
        d.x=x+(d.x-x)*limit/norm; d.y=y+(d.y-y)*limit/norm;
      }
      changed=true;
    }
    if(!changed)break;
  }
}

export async function surfaceProjectionCandidates(rig:RigDocument,publicDir:string,request:ProjectionRequest,kernel?:TriangleKernel) {
  const head=request.mode==="head",options=request.surface??{},ids=request.partIds;
  if(!ids.length || ids.length>16 || new Set(ids).size!==ids.length)throw Error("Select distinct surface parts");
  const source=rig;
  const setup:ModelingOperation[]=[];
  for(const id of ids){
    const part=rig.parts.find(p=>p.id===id);
    if(!part?.assetId || part.kind!=="image")throw Error("Select an image part "+id);
    if(part.artMesh)continue; // disabled meshes may still carry authored keys
    const shape=options.shapes?.[id]??shapeFor(part);
    const preset=shape==="eye"?"eye":shape==="mouth"?"mouth":shape==="lid"?"eyelid":"face-feature";
    const count=["face","torso","skirt"].includes(shape)?10:6;
    setup.push({id:"surface-mesh-"+id,name:"Create projection mesh",target:{partIds:[id]},
      action:{type:"artmesh-generate",topology:"rect-grid",preset,columns:count,rows:count}});
  }
  if(setup.length)rig=previewGeometry(source,setup);
  const all=ids.map(id=>geometryPart(rig,id));
  if(all.reduce((n,p)=>n+p.mesh.vertices.length,0)>12000)throw Error("Split large surface selections");
  const defaults=defaultParameterValues(rig),neutral=frameAt(rig,defaults);
  const axes:Axes=request.axes??(head?["ParamAngleX","ParamAngleY"]:["ParamBodyAngleX","ParamBodyAngleY"]);
  if(axes[0]===axes[1])throw Error("Choose two distinct surface axes");
  const definitions=parameterDefinitionsForRig(rig);
  const [xs,ys]=axes.map(id=>{
    const def=definitions.find(d=>d.id===id);
    if(!def || !(def.min<defaults[id] && defaults[id]<def.max))throw Error("Missing centred axis "+id);
    return [def.min,defaults[id],def.max];
  });
  const yaw=request.yawDegrees??(head?24:16),pitch=request.pitchDegrees??(head?18:10);
  const reference=rig.parts.find(p=>p.assetId && (request.referencePartId?p.id===request.referencePartId:
    p.role===(head?"face":"torso") && neutral.parts.get(p.id)?.visible));
  if(!reference)throw Error("Select a visible reference face or torso");
  for(const id of [...Object.keys(options.shapes??{}),...Object.keys(request.depthOffsets??{})])
    if(!ids.includes(id) && id!==reference.id)throw Error("Unknown surface override "+id);
  const assets=await loadRenderAssets(rig,publicDir);
  const fit=async(part:RigPart)=>{
    const state=neutral.parts.get(part.id),image=assets.get(part.assetId!)?.image;
    if(!state?.visible || !image)throw Error("Missing visible source "+part.id);
    const mesh=part.artMesh?.enabled?projector(rig,part,neutral):undefined;
    const points=mesh?mesh.vertices.map(mesh.project):[0,1].flatMap(u=>[0,1].map(v=>
      transformMatrixPoint(state.matrix,(u-state.pose.pivotX)*image.width,(v-state.pose.pivotY)*image.height)));
    const x=points.map(p=>p.x),y=points.map(p=>p.y);
    const w=Math.max(...x)-Math.min(...x),h=Math.max(...y)-Math.min(...y),size=Math.max(w,h)*1.04;
    if (!(size>0 && Number.isFinite(size)))throw Error("Collapsed silhouette "+part.id);
    const rect={left:Math.min(...x)+(w-size)/2,top:Math.min(...y)+(h-size)/2,width:size,height:size};
    const result=await renderRigPixels(rig,publicDir,{values:defaults,width:256,height:256,fitPadding:0,
      set:"single",detail:"full",partIds:[part.id],transparent:true,forceParts:false,focusParts:false,
      stageRect:{x:rect.left,y:rect.top,width:size,height:size},physics:false,physicsSteps:0,physicsTime:0},assets);
    return fitSurface(part.id,options.shapes?.[part.id]??shapeFor(part),result.image,rect);
  };
  const measured=await fit(reference);
  const ref=request.bounds?{...measured,bounds:request.bounds}:measured;
  const bounds=ref.bounds;
  const distance=request.cameraDistance??bounds.width*(head?4.5:6);
  const depth=request.depth??(head?.34:.22);
  if(![yaw,pitch,depth,distance,bounds.width,bounds.height].every(Number.isFinite) ||
    !(distance>0 && bounds.width>0 && bounds.height>0) || Math.abs(yaw)>75 || Math.abs(pitch)>75 || depth<0 || depth>2)
    throw Error("Invalid inferred projection");
  const keys=xs.flatMap((x,i)=>ys.map((y,j)=>{
    const inputs={[axes[0]]:x,[axes[1]]:y};
    return {inputs,i,j,frame:frameAt(rig,{...defaults,...inputs}),ax:(i-1)*yaw*radians,ay:(j-1)*pitch*facePitchUpSign(rig)*radians};
  }));
  const entries:Array<{surface:Surface;part:RigPart;points:{i:number;p:{x:number;y:number};weight:number}[];
    layerId:string;authored:boolean[];protectedCount:number}>=[];
  const eyeLoss=new Map<string,number[]>();
  for(const {part,mesh,fixed} of all){
    const surface=part===reference?ref:await fit(part);
    const layerId=JSON.stringify(["relief",part.id,...[...axes].sort()]);
    if(mesh.multiBindings?.some(b=>b.layerId===layerId || b.composition==="surface" || b.additive===false)
       || mesh.bindings?.some(b=>b.composition==="surface") || mesh.blendShapes?.some(b=>b.additive===false))
      throw Error("Existing surface or replacement mesh keys are protected: "+part.id);
    const rest=projector(rig,part,neutral);
    // A parent deformer can carry the turn even when this mesh has no keys.
    // Evaluate each axis separately to avoid doubling a turn or losing the other axis.
    const authored=axes.map((id,index)=>mesh.bindings?.some(b=>b.parameter===id) ||
      mesh.multiBindings?.some(b=>b.parameters.includes(id)) || mesh.blendShapes?.some(b=>b.parameter===id)
      || keys.some(({i,j,frame})=>{
        if(index===0?j!==1||i===1:i!==1||j===1)return false;
        const posed=projector(rig,part,frame);
        return rest.vertices.some((v,k)=>{
          const a=rest.project(v),b=posed.project(posed.vertices[k]);
          return Math.hypot(a.x-b.x,a.y-b.y)>1e-5;
        });
      }));
    if(authored.some(Boolean) && !options.compose)throw Error("Review existing axes before enabling surface.compose: "+part.id);
    // Credit any existing far-eye contraction, including a parent transform.
    // Otherwise a hand-narrowed eye can be narrowed and faded a second time.
    if(authored[0] && (surface.shape==="eye" || surface.shape==="lid")){
      const span=(view:typeof rest)=>{
        const xs=view.vertices.map(v=>view.project(v).x);
        return Math.max(...xs)-Math.min(...xs);
      };
      const width=span(rest);
      if(width>1e-6)eyeLoss.set(part.id,keys.map(({frame})=>Math.max(0,1-span(projector(rig,part,frame))/width)));
    }
    // A full displacement next to a protected vertex can invert the adjacent
    // triangle. Feather the influence in stage space and keep hard anchors exact.
    const anchors=rest.vertices.filter(v=>fixed.has(v.id)).map(rest.project);
    const radius=.52*Math.max(surface.bounds.width,surface.bounds.height);
    const points=rest.vertices.flatMap((v,i)=>{
      if(fixed.has(v.id))return [];
      const p=rest.project(v);
      const t=anchors.reduce((u,a)=>Math.min(u,Math.hypot(p.x-a.x,p.y-a.y)/radius),1);
      return [{i,p,weight:t*t*(3-2*t)}];
    });
    if(!points.length)throw Error("No movable vertices on "+part.id);
    entries.push({surface,part,points,layerId,authored,protectedCount:fixed.size});
  }
  const surfaces=entries.map(e=>e.surface);
  const poses=middle(xs).flatMap(x=>middle(ys).map(y=>({...defaults,[axes[0]]:x,[axes[1]]:y})));
  const notes=new Set<string>();
  const build=(factor:number,relax=false)=>{
    const operations:ModelingOperation[]=[...setup];
    let error=0,count=0;
    for(const {part,surface,layerId,points,authored} of entries){
      for(const {inputs,i,j,frame,ax,ay} of keys){
        const posed=projector(rig,part,frame);
        const goals:{x:number;y:number}[]=[];
        const offsets=points.map(({p,i:index,weight})=>{
          const v=posed.vertices[index],current=posed.project(v);
          const at=(scale:number)=>projectSurface(surface,ref,p,head,ax,ay,depth*scale,request.depthOffsets?.[part.id]??0,distance,eyeLoss.get(part.id)?.[3*i+j]);
          const ideal=at(1),q=at(factor);
          const base=authored.some(Boolean)?projectDepth(p,part,bounds,request,authored[0]?ax:0,authored[1]?ay:0,1):current;
          if(authored.some(Boolean) && head && surface.shape==="neck"){
            const t=Math.max(0,Math.min(1,1-(p.y-surface.bounds.top)/surface.bounds.height))**2;
            base.x=p.x+(base.x-p.x)*t;base.y=p.y+(base.y-p.y)*t;
          }
          const target={x:current.x+weight*(q.x-base.x),y:current.y+weight*(q.y-base.y)};
          const offset=inverseDelta(v,posed.project,target);
          goals.push({x:current.x+ideal.x-base.x,y:current.y+ideal.y-base.y});
          return offset;
        });
        if(relax && authored.some(Boolean))relaxCorrection(posed.vertices,part.artMesh!.triangles,offsets);
        for(const [k,{i:index}] of points.entries()){
          const v=posed.vertices[index],d=offsets[k];
          const after=posed.project({...v,x:v.x+d.x,y:v.y+d.y});
          error+=Math.hypot(after.x-goals[k].x,after.y-goals[k].y);
          count++;
        }
        operations.push({id:"relief-"+part.id+"-"+i+"-"+j,name:"Silhouette depth",target:{partIds:[part.id]},
          action:{type:"artmesh-multi-key",parameters:axes,inputs,layerId,offsets,interpolation:"linear",additive:true}});
      }
    }
    if(options.occlusion){
      const visible=visibility(rig,request,surfaces,ref,axes,xs,ys,yaw,depth*factor,eyeLoss);
      visible.notes.forEach(note=>notes.add(note));
      operations.push(...visible.operations);
    }
    if(request.appearance)operations.push(...appearanceKeys(rig,request,axes,xs,ys,factor,yaw,pitch));
    if(operations.length>100)throw Error("Split the selection using the same reference and axes (100 operations per transaction)");
    return {id:relax?"surface-relaxed":"surface-"+factor,operations,targetError:error/Math.max(count,1)};
  };
  const ranked=rankGeometry(source,[1,.85,1.15].map(f=>build(f)),poses,kernel);
  if(!ranked.some(c=>c.pass) && entries.some(e=>e.authored.some(Boolean))){
    const [soft]=rankGeometry(source,[build(1,true)],poses,kernel);
    if(soft.pass)ranked.unshift(soft);
    else ranked.push(soft);
  }
  return {bounds,axes,referenceId:reference.id,cameraDistance:distance,notes:[...notes],
    newMeshes:setup.map(o=>o.target.partIds![0]),
    surfaces:entries.map(({surface,protectedCount,authored})=>({...surface,protectedCount,authoredAxes:axes.filter((_,i)=>authored[i])})),
    candidates:ranked};
}
