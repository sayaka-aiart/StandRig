// SPDX-License-Identifier: Apache-2.0
import type {SpatialRequest,SpatialScene} from "./spatialCandidates.js";
import type {ModelingOperation} from "./modelingOps.js";
import type {RigDocument} from "./types.js";
import type {RgbaImage} from "./png.js";
import {comparisonSheet,readTarget,type ReferenceImage} from "./referenceCandidates.js";
import {renderRigPixels} from "./serverRenderer.js";
import {surfaceDepth} from "./surfaceFit.js";
import {vec,forward3,sub3} from "./spatialRig.js";
import {palette3,skin3,project3,type SkinPoint} from "./spatialSkin.js";
import {adjusted,regularizer,resolution,softMask,type FitBatch} from "./softSilhouette.js";

export interface Calibration {
  stageRect:FitBatch["rect"];
  views:{inputs:[number,number];image:ReferenceImage}[];
  volume?:number;
  temporal?:number;
  previewSearch?:boolean;
  searchOnly?:boolean;
  preview?:boolean;
  seed?:[number,number,number,number];
}

function silhouettePoints(image:RgbaImage,rect:FitBatch["rect"]){
  const n=resolution,{width,height,data}=image;
  const mass=new Float64Array(n*n);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const a=data[4*(y*width+x)+3];
    if(a<16)continue;
    if(!x||!y||x===width-1||y===height-1)throw Error("Leave a transparent margin around the silhouette");
    mass[Math.floor(y*n/height)*n+Math.floor(x*n/width)]+=a/255;
  }
  const points=[];
  for(let i=0;i<mass.length;i++)if(mass[i]>=.5*width*height/(n*n)){
    points.push({x:rect.x+(i%n+.5)*rect.width/n,y:rect.y+(Math.floor(i/n)+.5)*rect.height/n});
  }
  if(points.length<28)throw Error("Use a larger silhouette within the reference crop");
  return points;
}

const bounded=(x:number,i:number)=>Math.max(i?-.11:-.45,Math.min(i?.11:.85,x));
export function fitObjective(batch:FitBatch,coeff:number[]){
  const {camera,points,basis,bones,rect}=batch;
  const reg=regularizer(batch,coeff),grad=reg.gradient;
  let loss=reg.penalty;
  for(const {view,target} of batch.views){
    const palette=palette3(bones,forward3(bones,...view));
    const projected=points.map((source,i)=>{
      const point=adjusted(source,basis[i],coeff),p=point.p;
      const world=skin3(point,palette),screen=project3(world,p,camera);
      // The skin transform is affine for fixed weights. Differentiate the
      // rest-relative perspective division as well as the transformed Z.
      const axis=sub3(skin3({...point,p:{...p,z:p.z+1}},palette),world);
      const d=camera.distance+p.z-world.z,scale=camera.distance/d;
      const dx=scale*axis.x-(screen.x-camera.x)*(1-axis.z)/d;
      const dy=scale*axis.y-(screen.y-camera.y)*(1-axis.z)/d;
      return {...screen,dx,dy};
    });
    loss+=softMask(projected,rect).loss(target,(i,gx,gy)=>{
      const f=(gx*projected[i].dx+gy*projected[i].dy)*points[i].p.z;
      for(let j=0;j<grad.length;j++)grad[j]+=f*basis[i][j];
    });
  }
  return {loss,grad,volumeRatio:reg.ratio};
}

export async function prepareCalibration(scene:SpatialScene,request:SpatialRequest,dir:string){
  const cfg=request.calibrate!,rect=cfg.stageRect,{axes,grid,defaults,bones,camera,rig,bounds}=scene;
  const root=scene.entries.find(e=>e.part.id===scene.referenceId);
  if(!root || root.authored.some(Boolean)||root.drape||request.bones||request.skins||request.goals ||
    request.previewBatch || request.samples===3 || !(rect.width>0 && rect.height>0))
    throw Error("Use an unposed reference with the standard skeleton and five samples");
  if(cfg.views.length<2 || cfg.views.length>8 || new Set(cfg.views.map(s=>s.inputs.join(","))).size!==cfg.views.length)
    throw Error("Choose 2–8 different reference poses");
  const observations:{view:[number,number];inputs:[number,number];target:RgbaImage;mask:{x:number;y:number}[]}[]=[];
  for(const {inputs,image} of cfg.views){
    const view=inputs.map((x,i)=>(grid[i].indexOf(x)-2)/2) as [number,number];
    if(view.some(x=>Math.abs(x)>1) || !view.some(Boolean))throw Error("Select non-neutral grid views");
    const target=await readTarget(image,dir);
    if(Math.abs(target.width*rect.height/rect.width-target.height)>1e-4 ||
      target.width<resolution || target.height<resolution)throw Error("Use the same stage rectangle for all views");
    const mask=silhouettePoints(target,rect);
    observations.push({view,inputs,target,mask});
  }
  const render=async(model:RigDocument,inputs:number[],image:RgbaImage)=>(await renderRigPixels(model,dir,{
    values:{...defaults,[axes[0]]:inputs[0],[axes[1]]:inputs[1]},width:image.width,height:image.height,
    stageRect:rect,transparent:true,partIds:[root.part.id],fitPadding:0,set:"single",detail:"full",
    forceParts:false,focusParts:false,physics:false,physicsSteps:0,physicsTime:0},scene.assets)).image;
  const neutral=await render(rig,axes.map(id=>defaults[id]),observations[0].target);
  const samples=silhouettePoints(neutral,rect);
  if(observations.some(o=>o.mask.length<samples.length*.48||o.mask.length>samples.length*1.75))
    throw Error("Check reference identity, coverage and scale");
  const head=request.region==="head",depth=request.depth??(head?.34:.22);
  const points:SkinPoint[]=samples.map(xy=>{
    const z=surfaceDepth(root.surface,root.surface,xy,head,depth)+(request.depthOffsets?.[root.part.id]??0)*bounds.width;
    const f=head?1:Math.min(1,Math.max(0,2*(bounds.top+bounds.height-xy.y)/bounds.height));
    return {p:vec(xy.x,xy.y,z),weights:[{bone:"turn",weight:f},{bone:"base",weight:1-f}].filter(w=>w.weight>0)};
  });
  const terms=(p:{x:number;y:number})=>{
    const x=Math.max(-1,Math.min(1,2*(p.x-camera.x)/bounds.width));
    const y=Math.max(-1,Math.min(1,2*(p.y-camera.y)/bounds.height));
    return [1,x,y,x*x-y*y];
  };
  const batch:FitBatch={bones,camera,points,basis:points.map(p=>terms(p.p)),rect,volume:cfg.volume??.18,
    views:observations.map(o=>({view:o.view,target:Array.from(softMask(o.mask,rect).image)})),
    choices:[-.4,-.3,-.2,-.1,0,.1,.2,.3,.4,.55,.7].map(a=>[a,0,0,0])};
  const rows=observations.map(o=>[o.target]);
  const preview=()=>cfg.preview?comparisonSheet(rows):undefined;
  const compare=async(model:RigDocument)=>{
    const errors=[];
    for(const {inputs,target} of observations){
      const actual=await render(model,inputs,target);
      if(cfg.preview)rows[errors.length].push(actual);
      let area=0,diff=0;
      for(let k=3;k<target.data.length;k+=4){
        area+=Math.max(target.data[k],actual.data[k]);diff+=Math.abs(target.data[k]-actual.data[k]);
      }
      errors.push(diff/Math.max(1,area));
    }
    return {errors,mean:errors.reduce((s,x)=>s+x,0)/errors.length};
  };
  return {batch,compare,preview,terms};
}

export async function calibrate(scene:SpatialScene,request:SpatialRequest,dir:string){
  const cfg=request.calibrate!;
  const {batch,compare,preview,terms}=await prepareCalibration(scene,request,dir);
  const initial=fitObjective(batch,[0,0,0,0]);
  let coeff=[0,0,0,0],current=initial;
  const choices=cfg.seed?[cfg.seed]:batch.choices;
  for(const p of choices){
    if(p.length!==4||p.some((x,j)=>bounded(x,j)!==x))throw Error("Invalid calibration seed");
    const trial=fitObjective(batch,p);
    if(trial.loss<current.loss){coeff=p;current=trial;}
  }
  let iterations=0;
  for(;iterations<18;iterations++){
    const norm=Math.hypot(...current.grad);
    if(norm<1e-5)break;
    let accepted=false;
    for(let step=.12;step>1e-5;step*=.5){
      const next=coeff.map((x,j)=>bounded(x-step*current.grad[j]/norm,j));
      const trial=fitObjective(batch,next);
      if(trial.loss<current.loss-1e-8){current=trial;coeff=next;accepted=true;break;}
    }
    if(!accepted)break;
  }
  for(const entry of scene.entries)for(const point of entry.points)if(point.weights.length){
    point.p=adjusted(point,terms(point.p),coeff).p;
  }
  return {compare,preview,report:{before:initial.loss,after:current.loss,coeff,volumeRatio:current.volumeRatio,iterations,
    ...(cfg.previewSearch?{search:batch}:{})}};
}

/** Minimize squared second differences along each axis. Endpoints, the centre
 * and all 3x3 authored anchors are hard constraints. */
export function smoothTrajectories(ops:ModelingOperation[],amount:number){
  if(!(amount>=0&&amount<=1))throw Error("Invalid trajectory strength");
  const keys=ops.map(o=>o.action).filter(a=>a.type==="artmesh-multi-key");
  const parts=keys.length/25;
  if(!Number.isInteger(parts))throw Error("Temporal smoothing requires a 5 by 5 grid");
  let before=0,after=0;
  // Update odd/odd nodes after the cardinal midpoints, then remeasure
  // against the final neighbours instead of a traversal-dependent mixture.
  for(const pass of [0,1,2,3])for(let i=0;i<5;i++)for(let j=0;j<5;j++){
    const category=i%2+j%2;
    if(!category || (pass===1 && category!==1) || (pass===2 && category!==2))continue;
    for(let m=0;m<parts;m++){
      const at=(x:number,y:number)=>keys[(5*x+y)*parts+m].offsets;
      const center=at(i,j);
      for(const [k,p] of center.entries())for(const axis of ["x","y"] as const){
        const anchors=[];
        if(i%2)anchors.push((at(i-1,j)[k][axis]+at(i+1,j)[k][axis])*.5);
        if(j%2)anchors.push((at(i,j-1)[k][axis]+at(i,j+1)[k][axis])*.5);
        const average=anchors.reduce((s,x)=>s+x,0)/anchors.length;
        if(pass===0)before+=(average-p[axis])**2;
        else if(pass===3)after+=(average-p[axis])**2;
        else p[axis]+=amount*(average-p[axis]);
      }
    }
  }
  return {before:Math.sqrt(before),after:Math.sqrt(after)};
}
