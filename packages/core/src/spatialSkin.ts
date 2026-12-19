// SPDX-License-Identifier: Apache-2.0
import {add3,cross3,dot3,length3,mul3,rotate3,sub3,vec,
  type Bone3,type Pose3,type Quaternion,type Vec3} from "./spatialRig.js";

export interface Influence3 {bone:string;weight:number}
export interface Skin3 {
  partId:string;
  bones:string[];
  /** Per-vertex weights override proximity weighting. */
  weights?:Record<string,Influence3[]>;
  radius?:number;
}
export interface Camera3 {x:number;y:number;distance:number}
export interface SkinPoint {p:Vec3;weights:Influence3[]}
export function normalizeWeights(weights:Influence3[],allowed:Set<string>){
  const total=weights.reduce((n,w)=>n+w.weight,0);
  if(weights.length>4 || !Number.isFinite(total) || total<=0 || new Set(weights.map(w=>w.bone)).size!==weights.length ||
     weights.some(w=>!allowed.has(w.bone) || w.weight<0))throw Error("Invalid spatial weights");
  return weights.filter(w=>w.weight>0).map(w=>({bone:w.bone,weight:w.weight/total})).sort((a,b)=>b.weight-a.weight);
}
export function nearestBones(point:Vec3,bones:Bone3[],radius:number){
  if(!(radius>0))throw Error("Invalid skin radius");
  const scores=bones.map(b=>{
    const axis=sub3(b.to,b.from),p=sub3(point,b.from);
    const t=Math.max(0,Math.min(1,dot3(p,axis)/dot3(axis,axis)));
    const d=length3(sub3(p,mul3(axis,t)));
    return {bone:b.id,weight:1/(1+(d/radius)**2)**2};
  });
  return normalizeWeights(scores.sort((a,b)=>b.weight-a.weight).slice(0,4),new Set(bones.map(b=>b.id)));
}

export interface Dual {real:Quaternion;dual:Quaternion}
/** Rigid transform relative to the original bind frame, encoded as a dual quaternion. */
export function palette3(bones:Bone3[],posed:Map<string,Pose3>){
  return new Map(bones.map(b=>{
    const {from,q}=posed.get(b.id)!;
    const t=mul3(sub3(from,rotate3(q,b.from)),.5);
    return [b.id,{real:q,dual:{...add3(mul3(t,q.w),cross3(t,q)),w:-dot3(t,q)}}];
  }));
}
export function skin3({p,weights}:SkinPoint,palette:Map<string,Dual>){
  if(!weights.length)return p; // pinned
  const anchor=palette.get(weights[0].bone)!.real;
  let real=vec(),dual=vec(),rw=0,dw=0;
  for(const {bone,weight} of weights){
    const {real:r,dual:d}=palette.get(bone)!;
    const k=(dot3(r,anchor)+r.w*anchor.w<0?-1:1)*weight;
    real=add3(real,mul3(r,k));dual=add3(dual,mul3(d,k));rw+=r.w*k;dw+=d.w*k;
  }
  const n=Math.hypot(real.x,real.y,real.z,rw);
  if(!(n>1e-9))throw Error("Collapsed spatial weights");
  const q={...mul3(real,1/n),w:rw/n};
  const delta=mul3(add3(sub3(mul3(dual,rw),mul3(real,dw)),cross3(real,dual)),2/(n*n));
  return add3(rotate3(q,p),delta);
}
/** Use the rest depth at each vertex to preserve the exact neutral silhouette. */
export function project3(p:Vec3,rest:Vec3,c:Camera3){
  const k=c.distance/(c.distance+rest.z-p.z);
  if(!(k>0 && k<10))throw Error("Spatial surface crossed the camera plane");
  return vec(c.x+(p.x-c.x)*k,c.y+(p.y-c.y)*k,p.z);
}
export function poseSkin3(points:SkinPoint[],palette:Map<string,Dual>,camera:Camera3,rest=points){
  const world=points.map(vertex=>skin3(vertex,palette));
  return {world,screen:world.map((p,i)=>project3(p,rest[i].p,camera))};
}
