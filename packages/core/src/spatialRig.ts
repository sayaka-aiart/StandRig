// SPDX-License-Identifier: Apache-2.0
/** Stage units, +x right, +y down, +z towards the camera. Rest joints are absolute. */
export interface Vec3 {x:number;y:number;z:number}
export interface Quaternion extends Vec3 {w:number}
export interface Bone3 {
  id:string;
  parent?:string;
  from:Vec3;
  to:Vec3;
  /** Local rotation in degrees at each positive parameter extreme. */
  horizontal?:Vec3;
  vertical?:Vec3;
}
export interface Pose3 {from:Vec3;to:Vec3;q:Quaternion}
export const vec=(x=0,y=0,z=0):Vec3=>({x,y,z});
export const add3=(a:Vec3,b:Vec3)=>vec(a.x+b.x,a.y+b.y,a.z+b.z);
export const sub3=(a:Vec3,b:Vec3)=>vec(a.x-b.x,a.y-b.y,a.z-b.z);
export const mul3=(a:Vec3,k:number)=>vec(a.x*k,a.y*k,a.z*k);
export const dot3=(a:Vec3,b:Vec3)=>a.x*b.x+a.y*b.y+a.z*b.z;
export const length3=(a:Vec3)=>Math.hypot(a.x,a.y,a.z);
export const cross3=(a:Vec3,b:Vec3)=>vec(a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x);
export const unit3=(a:Vec3)=> {
  const n=length3(a);
  if(!(n>1e-10 && Number.isFinite(n)))throw Error("Invalid 3D direction");
  return mul3(a,1/n);
};
export const identity:Quaternion={...vec(),w:1};
const unitQ=(a:Vec3,w:number):Quaternion=>{
  const n=Math.hypot(a.x,a.y,a.z,w);
  if(!(n>1e-12 && Number.isFinite(n)))throw Error("Invalid quaternion");
  return {...mul3(a,1/n),w:w/n};
};
export const product=(a:Quaternion,b:Quaternion)=>unitQ(
  add3(cross3(a,b),add3(mul3(a,b.w),mul3(b,a.w))),a.w*b.w-dot3(a,b));
export function rotate3(q:Quaternion,v:Vec3){
  const t=mul3(cross3(q,v),2);
  return add3(v,add3(mul3(t,q.w),cross3(q,t)));
}
export function slerp(a:Quaternion,b:Quaternion,t:number):Quaternion{
  const cos=dot3(a,b)+a.w*b.w,sign=cos<0?-1:1;
  const theta=Math.acos(Math.min(1,Math.abs(cos)));
  const weight=(u:number)=>theta<1e-5?u:Math.sin(theta*u)/Math.sin(theta);
  const u=weight(1-t),v=sign*weight(t);
  return unitQ(add3(mul3(a,u),mul3(b,v)),a.w*u+b.w*v);
}
export function angles(d:Vec3){
  const [x,y,z]=[d.x,d.y,d.z].map(v=>v*Math.PI/360);
  const qx={...vec(Math.sin(x)),w:Math.cos(x)};
  const qy={...vec(0,Math.sin(y)),w:Math.cos(y)};
  const qz={...vec(0,0,Math.sin(z)),w:Math.cos(z)};
  return product(qz,product(qy,qx));
}

/** Topological order is independent of request order. Reject ambiguous skeletons. */
export function skeleton(input:Bone3[]){
  const byId=new Map(input.map(b=>[b.id,b]));
  if(input.length<1 || input.length>64 || byId.size!==input.length)throw Error("Select 1–64 unique bones");
  const visited=new Set<string>(),active=new Set<string>(),bones:Bone3[]=[];
  const visit=(id:string)=>{
    if(visited.has(id))return;
    const bone=byId.get(id);
    if(!id || !bone || active.has(id))throw Error("Unknown or cyclic bone "+id);
    active.add(id);
    if(bone.parent!==undefined)visit(bone.parent);
    const rest=length3(sub3(bone.to,bone.from));
    if(!(rest>1e-6 && rest<=1e7))throw Error("Invalid rest bone "+id);
    for(const d of [bone.horizontal,bone.vertical])if(d && ![d.x,d.y,d.z].every(n=>Number.isFinite(n)&&Math.abs(n)<=180))
      throw Error("Invalid bone rotation");
    active.delete(id);visited.add(id);bones.push(bone);
  };
  for(const b of input)visit(b.id);
  return bones;
}
export const transform3=(p:Vec3,b:Bone3,t:Pose3)=>add3(t.from,rotate3(t.q,sub3(p,b.from)));
/** Forward kinematics. A child's pivot follows the parent, including any bind offset. */
export function forward3(bones:Bone3[],u:number,v:number){
  if(![u,v].every(n=>Math.abs(n)<=1))throw Error("Pose outside normalized range");
  const posed=new Map<string,Pose3>();
  const drive=(r:Vec3|undefined,t:number)=>r?slerp(identity,angles(r),t):identity;
  for(const b of bones){
    const parent=b.parent ? posed.get(b.parent) : undefined;
    const local=product(drive(b.vertical,v),drive(b.horizontal,u));
    const q=parent?product(parent.q,local):local;
    const from=parent?add3(parent.to,rotate3(parent.q,sub3(b.from,bones.find(p=>p.id===b.parent)!.to))):b.from;
    posed.set(b.id,{from,to:add3(from,rotate3(q,sub3(b.to,b.from))),q});
  }
  return posed;
}

export interface Goal3 {
  upper:string; lower:string;
  /** Preferred elbow/knee direction, in stage coordinates. */
  pole:Vec3;
  horizontal?:Vec3;
  vertical?:Vec3;
}
const turnBetween=(from:Vec3,to:Vec3)=>{
  const a=unit3(from),b=unit3(to),dot=dot3(a,b);
  if(dot< -1+1e-10)return unitQ(cross3(a,Math.abs(a.x)<.8?vec(1):vec(0,1)),0);
  return unitQ(cross3(a,b),1+dot);
};
function bendNormal(axis:Vec3,pole:Vec3,fallback:Vec3){
  for(const v of [pole,fallback,vec(0,0,1),vec(1)]){
    const n=sub3(v,mul3(axis,dot3(axis,v)));
    if(length3(n)>1e-8)return unit3(n);
  }
  throw Error("Missing bend direction");
}

/** Analytic two-link IK following FK. Preserve rest length, endpoint orientation
 * relative to the lower limb, and all child offsets. Targets are deltas from FK. */
export function solveGoals3(bones:Bone3[],pose:Map<string,Pose3>,goals:Goal3[],u:number,v:number){
  const reports=[];
  const solved=new Set<string>();
  for(const g of goals){
    const upper=bones.find(b=>b.id===g.upper),lower=bones.find(b=>b.id===g.lower);
    if(!upper || !lower || lower.parent!==g.upper || length3(sub3(lower.from,upper.to))>1e-5 ||
      length3(g.pole)<1e-9)throw Error("IK requires connected bones and a bend direction");
    const branch=new Set([g.upper]);
    for(const b of bones)if(b.parent && branch.has(b.parent))branch.add(b.id);
    for(const id of branch){
      if(solved.has(id))throw Error("Overlapping IK chains");
      solved.add(id);
    }
    const a=pose.get(g.upper)!,b=pose.get(g.lower)!;
    const delta=add3(mul3(g.horizontal??vec(),u),mul3(g.vertical??vec(),v));
    if(length3(delta)<1e-9)continue;
    const desired=add3(b.to,delta);
    const d=sub3(desired,a.from),raw=length3(d),arm=sub3(a.to,a.from),fore=sub3(b.to,b.from);
    const dir=raw>1e-8?unit3(d):unit3(arm),l1=length3(arm),l2=length3(fore);
    const reach=Math.min(l1+l2,Math.max(Math.abs(l1-l2),raw,1e-8));
    const along=(l1*l1-l2*l2+reach*reach)/(2*reach);
    const bend=Math.sqrt(Math.max(0,l1*l1-along*along));
    const elbow=add3(a.from,add3(mul3(dir,along),mul3(bendNormal(dir,g.pole,arm),bend)));
    const tip=add3(a.from,mul3(dir,reach));
    const qa=turnBetween(arm,sub3(elbow,a.from)),qb=turnBetween(fore,sub3(tip,elbow));
    const lowerBranch=new Set([g.lower]);
    for(const bone of bones)if(branch.has(bone.id)){
      if(bone.parent && lowerBranch.has(bone.parent))lowerBranch.add(bone.id);
      const low=lowerBranch.has(bone.id),q=low?qb:qa,old=pose.get(bone.id)!;
      const rotate=(p:Vec3)=>add3(low?elbow:a.from,rotate3(q,sub3(p,low?b.from:a.from)));
      pose.set(bone.id,{q:product(q,old.q),from:rotate(old.from),to:rotate(old.to)});
    }
    reports.push({upper:g.upper,lower:g.lower,miss:length3(sub3(tip,desired)),tip,elbow});
  }
  return reports;
}
