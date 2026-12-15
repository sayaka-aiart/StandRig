// SPDX-License-Identifier: Apache-2.0
import {vec,sub3,dot3,add3,mul3,length3,type Vec3} from "./spatialRig.js";
import type {DistanceBox,SpatialStrand,StrandConstraints} from "./types.js";
import type {StrandState} from "./strandPhysics.js";

const clamp=(x:number,lo=-1,hi=1)=>Math.min(hi,Math.max(lo,x));
export const validBox=(b:DistanceBox)=>!!b && !!b.center && !!b.half &&
  [b.center.x,b.center.y,b.center.z].every(x=>Math.abs(x)<=4) &&
  [b.half.x,b.half.y,b.half.z].every(x=>x>.001&&x<=4) && b.round>=0 && b.round<=2;
type Node=Vec3 & {inverseMass:number};
const move=(a:Node,n:Vec3,t:number)=>{
  a.x+=n.x*t;a.y+=n.y*t;a.z+=n.z*t;
};

// Signed distance and outward gradient of a rounded solid. At internal
// corners choose one of the nearest faces deterministically.
export function boxField(p:Vec3,b:DistanceBox){
  const dx=p.x-b.center.x,dy=p.y-b.center.y,dz=p.z-b.center.z;
  const x=Math.abs(dx)-b.half.x,y=Math.abs(dy)-b.half.y,z=Math.abs(dz)-b.half.z;
  const max=Math.max(x,y,z),u=Math.max(0,x),v=Math.max(0,y),w=Math.max(0,z),l=Math.hypot(u,v,w);
  const normal=l>1e-10?vec(Math.sign(dx)*u/l,Math.sign(dy)*v/l,Math.sign(dz)*w/l):
    max===x?vec(dx<0?-1:1):max===y?vec(0,dy<0?-1:1):vec(0,0,dz<0?-1:1);
  return {distance:l+Math.min(0,max)-b.round,normal};
}

export function boxContact(a:Node,b:Node,box:DistanceBox,radius:number,solve:boolean){
  const d=sub3(b,a),sample=(t:number)=>boxField(add3(a,mul3(d,t)),box);
  const first=sample(0),last=sample(1);
  if(Math.min(first.distance,last.distance)>length3(d)*.5+radius)return 0;
  let lo=0,hi=1;
  for(let i=0;i<9;i++){
    const t=(lo+hi)/2;
    if(dot3(sample(t).normal,d)<0)lo=t;else hi=t;
  }
  let t=(lo+hi)/2,h=sample(t);
  if(first.distance<h.distance){t=0;h=first;}
  if(last.distance<h.distance){t=1;h=last;}
  const gap=Math.max(0,radius-h.distance),w=a.inverseMass*(1-t)**2+b.inverseMass*t*t;
  if(solve && gap>0 && w>1e-8){
    move(a,h.normal,a.inverseMass*(1-t)*gap/w);
    move(b,h.normal,b.inverseMass*t*gap/w);
  }
  return gap;
}

export function separate(a:Node,b:Node,delta:Vec3,radius:number,solve=true){
  const x=a.x-b.x+delta.x,y=a.y-b.y+delta.y,z=a.z-b.z+delta.z;
  const distance=Math.hypot(x,y,z),gap=radius-distance,w=a.inverseMass+b.inverseMass;
  if(gap<=0)return 0;
  if(solve && w>0){
    const n=distance>1e-9?vec(x/distance,y/distance,z/distance):vec(1);
    move(a,n,gap*a.inverseMass/w);move(b,n,-gap*b.inverseMass/w);
  }
  return gap;
}

export function bendStep(nodes:Node[],strength:number){
  // Oppose second differences, with an immobile root and mass-weighted tips.
  for(let j=1;j<nodes.length-1;j++){
    const a=nodes[j-1],b=nodes[j],c=nodes[j+1];
    const delta=sub3(add3(a,c),mul3(b,2));
    const scale=.34*strength/(a.inverseMass+4*b.inverseMass+c.inverseMass);
    move(a,delta,-scale*a.inverseMass);move(b,delta,2*scale*b.inverseMass);move(c,delta,-scale*c.inverseMass);
  }
}

export function advanceSpin(state:StrandState,s:SpatialStrand,drive:number,step:number){
  // Estimate acceleration after filtering the source at a fixed cutoff.
  const prev=state.drive??0,rate=state.rate??0;
  state.drive=prev+(drive-prev)*(1-Math.exp(-22*step));
  state.rate=(state.drive-prev)/step;
  const accel=clamp((state.rate-rate)/(200*step));
  const n=state.particles.length-1;
  if(s.twist){
    const angles=state.spin??=new Array<number>(n+1).fill(0);
    const velocities=state.spinRate??=new Array<number>(n+1).fill(0);
    for(let j=1;j<=n;j++){
      const curvature=angles[j-1]-2*angles[j]+(angles[j+1]??angles[j]);
      const goal=s.twist*(drive-.55*accel)*(j/n)**1.5;
      velocities[j]=(velocities[j]+step*(240*(goal-angles[j])+420*curvature))*Math.exp(-13*step);
    }
    for(let j=1;j<=n;j++)angles[j]=clamp(angles[j]+step*velocities[j]);
  }
  return -(s.inertia??0)*accel*.35;
}

export function projectDrive(config:StrandConstraints,x:number,z:number){
  const s=config.spatial!,d=s.cameraDistance??5,yaw=(s.viewYaw??0)*Math.PI/180;
  const c=Math.cos(yaw),v=Math.sin(yaw);
  return clamp((c*x+v*z)*d/(Math.max(.1,d+v*x-c*z)*config.travel));
}

// Intermediate outputs encode the residual from the key driven by the tip.
// The same rest profile is used in dynamicsCandidates.
export function sampleStrand(config:StrandConstraints,state:StrandState,tip:number){
  const values:Record<string,number>=Object.create(null);
  for(const {at,component,parameter} of config.spatial?.outputs??[]){
    const t=at*config.segments,j=Math.floor(t),f=t-j;
    const a=state.particles[j],b=state.particles[j+1];
    const x=a.x+(b.x-a.x)*f,z=a.z+(b.z-a.z)*f;
    if(component==="twist")values[parameter]=(state.spin![j]*(1-f)+state.spin![j+1]*f);
    else if(component==="depth")values[parameter]=clamp(z/config.spatial!.depthTravel);
    else values[parameter]=clamp((projectDrive(config,x,z)-tip*at*(.5+.5*at))*config.travel/.08);
  }
  return values;
}
