// SPDX-License-Identifier: Apache-2.0
import {createIllustrationHead, HEAD_GRID, type HeadFit, type Point3} from "./illustrationHead.js";
import {chinDepth} from "./headPlacement.js";
import {frameAt, inverseDelta, projector} from "./depthProjection.js";
import {fitProjectedMesh} from "./headMeshFit.js";
import {geometryPart} from "./geometryCandidates.js";
import {defaultParameterValues,facePitchUpSign} from "./parameters.js";
import {auditRigArtMeshDistortion} from "./artMeshDistortion.js";
import type {RigDocument, RigArtMeshMultiBinding} from "./types.js";

const clamp=(x:number)=>Math.max(0,Math.min(1,x));
const mix=(a:number,b:number,t:number)=>a+t*(b-a);
export const JAW_DETAIL_LAYER="standrig.head.jaw-detail.v1";
export const NECK_LAYER="standrig.head.jaw-neck.v1";

// Cross sections run from the mandible through the hyoid to the collar.
// The anterior edge follows the actual chin depth. Posterior vertices
// approach the nape higher up, while the base stays in torso space.
export function jawNeckSurface(fit:HeadFit,yaw:number,pitch:number){
  const {x,y,width:w,height:h}=fit.box;
  const camera=createIllustrationHead(fit).camera(yaw,pitch);
  const chin=chinDepth(fit)*(fit.faceDepth??1)/w;
  // radius, anterior height and depth, posterior height and depth, head weight
  const profile=fit.neck;
  const ear=profile?clamp((profile.earY-y)/h):.74;
  const jaw=[
    [.31,.93,chin*.92,ear,-.24,1],
    [.29,.99,chin,mix(ear,.99,.32),-.22,1],
    [.225,1.006,mix(chin,.17,.53),mix(ear,.99,.48),-.19,1],
    [.17,1.008,.17,.91,-.17,1],
    [.035,.99,.045,.96,-.045,1]
  ];
  // The upper neck penetrates the jaw. No triangle joins the two surfaces.
  const neck=[
    [.136,.79,.10,.77,-.14,.6],
    [.145,.89,.132,.87,-.15,.38],
    [.151,.99,.144,.98,-.154,.14],
    [.155,1.06,.16,1.01,-.154,.06],
    [.155,1.17,.15,1.17,-.155,0],
    [.18,1.245,.16,1.245,-.17,0],
    [.30,1.31,.18,1.31,-.21,0]
  ];
  const points:Point3[]=[],indices:number[]=[],sides=48;
  for(const [radius,fy,fz,by,bz,weight] of [...jaw,...neck]){
    const i=points.length;
    for(let j=0;j<sides;j++){
      const angle=2*Math.PI*j/sides,t=(1+Math.cos(angle))*.5;
      const onNeck=profile&&i>=jaw.length*sides;
      const scale=onNeck?profile.width/(.31*w):1;
      const cx=onNeck?profile.center:x+w*.5;
      const level=mix(by,fy,t);
      const height=onNeck&&level>1?y+h+(level-1)/.17*(profile.collarY-y-h):y+h*level;
      const p={x:cx+w*radius*scale*Math.sin(angle),y:height,z:w*mix(bz,fz,t)*scale};
      const q=camera(p);
      points.push({x:mix(p.x,q.x,weight),y:mix(p.y,q.y,weight),z:mix(p.z,q.z,weight)});
      if(i && i!==jaw.length*sides){
        const a=i+j,b=i+(j+1)%sides;
        indices.push(a-sides,b-sides,a,b-sides,b,a);
      }
    }
  }
  return {points,indices,sides,neckStart:jaw.length*sides,neckIndex:(jaw.length-1)*sides*6};
}

// Intersect both sides of the projected surface, including sloping rings.
function spanAt(mesh:ReturnType<typeof jawNeckSurface>,y:number){
  let left=Infinity,right=-Infinity;
  for(let i=mesh.neckIndex;i<mesh.indices.length;i+=3)for(let j=0;j<3;j++){
    const a=mesh.points[mesh.indices[i+j]],b=mesh.points[mesh.indices[i+(j+1)%3]];
    if((a.y>y)===(b.y>y))continue;
    const x=mix(a.x,b.x,(y-a.y)/(b.y-a.y));
    left=Math.min(left,x);right=Math.max(right,x);
  }
  return left<right?{left,right}:undefined;
}

export function bakeJawNeck(source:RigDocument,fit:HeadFit,id:string){
  const rig=structuredClone(source);
  const {part,mesh,fixed}=geometryPart(rig,id);
  if(part.locked||part.kind!=="image"||fixed.size===mesh.vertices.length)throw Error("編集できる首のメッシュを選んでください。");
  if(mesh.multiBindings?.some(b=>b.composition==="surface"))throw Error("合成済みのメッシュには首の補正を追加できません。");
  mesh.multiBindings=(mesh.multiBindings??[]).filter(b=>b.layerId!==NECK_LAYER);
  const grid:RigArtMeshMultiBinding={layerId:NECK_LAYER,parameters:["ParamAngleX","ParamAngleY"],interpolation:"linear",additive:true,keyforms:[]};
  const df=defaultParameterValues(rig),sign=facePitchUpSign(rig);
  const {x,y,width:w,height:h}=fit.box,cx=fit.neck?.center??x+w*.5;
  const rest=projector(rig,part,frameAt(rig,df));
  const base=rest.vertices.map(v=>rest.project(v));
  // Smooth the added displacement only. Existing XY keys and body motion
  // remain the reference, including authored shear near the collar.
  const edges=mesh.vertices.map(()=>new Set<number>());
  mesh.triangles.forEach((a,i)=>{
    const b=mesh.triangles[i-i%3+(i+1)%3];
    edges[a].add(b);edges[b].add(a);
  });
  const top=Math.min(...base.map(p=>p.y));
  const params=(a:number,b:number)=>({ParamAngleX:a,ParamAngleY:b*sign});
  for(const {yaw,pitch} of HEAD_GRID){
    const inputs=params(yaw,pitch),offsets=[];
    if(pitch>0||(fit.neck&&pitch>-30&&yaw!==0)){
      const surface=jawNeckSurface(fit,yaw,pitch);
      const view=projector(rig,part,frameAt(rig,{...df,...inputs}));
      const goals=view.vertices.map(v=>({x:v.x,y:v.y})),pins=new Set(fixed);
      for(const [i,v] of view.vertices.entries()){
        if(fixed.has(v.id))continue;
        const q=view.project(v);
        // Pull only uncovered roots into the jaw. If the model already
        // lifts the neck, the projected surface must not lift it twice.
        const root=clamp(1-(base[i].y-top)/(fit.neck?Math.max(.08*h,fit.neck.collarY-top+.045*h):.26*h));
        // Horizontal yaw also exposes the far jaw. Keep material under it
        // at the zero-pitch keys so interpolation cannot open a slit.
        const underJaw=surface.points[surface.sides].y-(fit.neck ? .15 : .055)*h;
        const contact=fit.neck?Math.min(top-.145*h*(yaw/40)**2*clamp(1+pitch/30),pitch>0?underJaw:top):underJaw;
        const dy=Math.min(0,contact-(q.y-(base[i].y-top)))*root*(fit.neck?1:pitch/30);
        const level=(q.y+dy-y)/h;
        const gain=clamp((.97-level)/.073)*clamp((level-.69)/.15)*clamp(pitch/30);
        if(!gain&&!dy){pins.add(v.id);continue;}
        const span=spanAt(surface,q.y+dy);
        if(!span&&!dy){pins.add(v.id);continue;}
        const side=(base[i].x-cx)/w;
        const center=span?(span.left+span.right)/2:cx;
        const width=span?span.right-span.left:fit.neck?.width??.31*w;
        const target=mix(cx,center,.45)+side*width/(fit.neck?fit.neck.width/w:.35);
        const dx=(fit.neck?gain*root:gain)*w*.105*Math.tanh((target-q.x)/(w*.105));
        const delta=inverseDelta(v,view.project,{x:q.x+dx,y:q.y+dy});
        goals[i].x+=delta.x;goals[i].y+=delta.y;
      }
      const fitted=fitProjectedMesh(mesh,goals,view.vertices,pins);
      let smooth=fitted.map((p,i)=>p.x-view.vertices[i].x);
      for(let pass=0;pass<3;pass++)smooth=smooth.map((dx,i)=>{
        if(pins.has(view.vertices[i].id))return 0;
        let total=0,sum=0;
        for(const j of edges[i]){
          const a=mesh.vertices[i],b=mesh.vertices[j],w=1/Math.max(.001,Math.hypot(a.x-b.x,a.y-b.y));
          total+=w;sum+=w*smooth[j];
        }
        return total ? .45*dx+.55*sum/total : dx;
      });
      // Thin vertical strips need nearly equal lateral displacement to avoid shear.
      for(const [i,neighbors] of edges.entries())for(const j of neighbors){
        const a=mesh.vertices[i],b=mesh.vertices[j];
        if(j<=i||Math.abs(a.x-b.x)>.001||Math.abs(a.y-b.y)>.035*h)continue;
        const mean=(smooth[i]+smooth[j])/2;
        if(!pins.has(a.id))smooth[i]=mean;
        if(!pins.has(b.id))smooth[j]=mean;
      }
      for(const [i,v] of view.vertices.entries()){
        if(!pins.has(v.id))offsets.push({vertexId:v.id,x:smooth[i],y:fitted[i].y-v.y});
      }
    }
    grid.keyforms.push({inputs,offsets});
  }
  mesh.multiBindings.push(grid);
  const failed=[];
  for(let a=-40;a<=40;a+=10)for(let b=-30;b<=30;b+=7.5){
    const qa=auditRigArtMeshDistortion({...rig,parts:[part]},{...df,...params(a,b)});
    if(!qa.pass)failed.push({yaw:a,pitch:b,worst:qa.violations[0]});
  }
  return {rig,failed};
}

// Keep the ink and its underlying skin in register. The cast shadow lives
// in neck space, so project it separately through its own parent transform.
export function bakeJawDetail(source:RigDocument,fit:HeadFit,ids:{skin:string;line?:string;shadow?:string}){
  const rig=structuredClone(source),sign=facePitchUpSign(rig),df=defaultParameterValues(rig);
  const targets=[ids.skin,ids.line,ids.shadow].filter((id):id is string=>!!id);
  if(!ids.skin||new Set(targets).size!==targets.length)throw Error("顔の肌・輪郭線・影には別々のパーツを指定してください。");
  const layerId=JAW_DETAIL_LAYER;
  const parts=targets.map(id=>{
    const entry=geometryPart(rig,id),{part,mesh,fixed}=entry;
    if(part.locked||part.kind!=="image"||fixed.size===mesh.vertices.length||mesh.multiBindings?.some(b=>b.composition==="surface"))
      throw Error(part.name+" のメッシュを編集できません。");
    mesh.multiBindings=(mesh.multiBindings??[]).filter(b=>b.layerId!==layerId);
    const grid:RigArtMeshMultiBinding={layerId,parameters:["ParamAngleX","ParamAngleY"],interpolation:"linear",additive:true,keyforms:[]};
    return {...entry,grid};
  });
  const {width:w,height:h}=fit.box;
  for(const {yaw,pitch} of HEAD_GRID){
    const inputs={ParamAngleX:yaw,ParamAngleY:pitch*sign};
    const frame=frameAt(rig,{...df,...inputs});
    const {points,sides,neckStart}=jawNeckSurface(fit,yaw,pitch);
    const chin=points[sides],throat=points[3*sides],root=points[neckStart+2*sides];
    const reach=Math.hypot(chin.x-throat.x,chin.y-throat.y);
    const turn=Math.min(1,Math.abs(chin.x-root.x)/(.18*w));
    const lift=Math.min(.055*h,reach*.38)*Math.max(0,pitch/30);
    for(const {part,mesh,fixed,grid} of parts){
      const offsets=[];
      if(pitch>0){
        const view=projector(rig,part,frame),pins=new Set(fixed);
        const goals=view.vertices.map(v=>{
          const q=view.project(v),dx=(q.x-chin.x)/w;
          const side=clamp(-Math.sign(yaw)*dx/.39);
          const falloff=clamp(1-Math.abs(dx)/.62);
          const weight=clamp((q.y-chin.y+.15*h)/(.14*h));
          const arc=side*turn*(.6+.4*falloff);
          const shadow=part.id===ids.shadow;
          const ink=part.id===ids.line ? .0028*h*pitch/30 : 0;
          const dy=shadow?-lift*(.68+arc*.65):weight*(lift*(.055*falloff-arc)+ink);
          if(fixed.has(v.id)||!dy){pins.add(v.id);return {x:v.x,y:v.y};}
          const delta=inverseDelta(v,view.project,{x:q.x+(shadow?(root.x-chin.x)*.23*pitch/30:0),y:q.y+dy});
          return {x:v.x+delta.x,y:v.y+delta.y};
        });
        const fitted=fitProjectedMesh(mesh,goals,view.vertices,pins);
        for(const [i,v] of view.vertices.entries())if(!pins.has(v.id))
          offsets.push({vertexId:v.id,x:fitted[i].x-v.x,y:fitted[i].y-v.y});
      }
      grid.keyforms.push({inputs,offsets});
    }
  }
  for(const {mesh,grid} of parts)mesh.multiBindings!.push(grid);
  const failed=[];
  for(let yaw=-40;yaw<=40;yaw+=10)for(let pitch=-30;pitch<=30;pitch+=7.5){
    const qa=auditRigArtMeshDistortion({...rig,parts:parts.map(p=>p.part)},{...df,ParamAngleX:yaw,ParamAngleY:pitch*sign});
    if(!qa.pass)failed.push({yaw,pitch,worst:qa.violations[0]});
  }
  return {rig,failed};
}
