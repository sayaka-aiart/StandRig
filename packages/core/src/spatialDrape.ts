// SPDX-License-Identifier: Apache-2.0
import {settleSheet,type ClothSheet} from "./clothSheet.js";
import {stepStrands,type StrandState} from "./strandPhysics.js";
import {add3,vec} from "./spatialRig.js";
import type {SkinPoint} from "./spatialSkin.js";
import type {ParameterValues,PhysicsChain,SpatialStrand} from "./types.js";

/** Rest-relative pose drape. For time-dependent motion use the dynamics proposal instead. */
export interface Drape {
  partId:string;
  cloth?:ClothSheet;
  travel:number;
  depthTravel:number;
  anchorFraction?:number;
  colliders?:SpatialStrand["colliders"];
}
export function poseDrape(points:SkinPoint[],d:Drape,u:number,v:number,values:ParameterValues){
  if(d.cloth)return settleSheet(points,d,u,v,values);
  const ys=points.map(p=>p.p.y),top=Math.min(...ys),end=Math.max(...ys);
  const length=(end-top)*(1-(d.anchorFraction??.2));
  if(!(length>0))throw Error("Degenerate drape span");
  const n=6;
  const chain:PhysicsChain={id:"drape",name:"Pose drape",enabled:true,targetPartIds:[],sourceParameters:[],
    stiffness:40,damping:14,mass:1,wind:0,gravity:0,output:{property:"rotation",scale:1},
    parameterOutput:{parameter:"@tip",scale:1},xpbd:{segments:n,travel:d.travel,radius:.025,
      tipMass:1,compliance:.000001,shapeCompliance:.012,spatial:{depthTravel:d.depthTravel,
        depthInput:{parameter:"@pitch",scale:1},colliders:d.colliders}}};
  const inputs={...values,"@pitch":v};
  let state:StrandState|undefined;
  for(let frame=0;frame<120;frame++){
    state=stepStrands([{chain,target:u,state}],inputs,1/60)[0].state;
  }
  const particles=state!.particles;
  if(state!.penetration>.003 || state!.maxStretch>.1 || particles.some(p=>Math.hypot(p.vx,p.vy,p.vz)>.01))
    throw Error("Review drape contacts or convergence on "+d.partId);
  if(!u && !v){
    if(particles.some(p=>Math.hypot(p.x,p.z)>.0001))throw Error("Drape collider intersects the rest pose");
    return points;
  }
  return points.map(point=>{
    const t=1-(end-point.p.y)/length;
    if(t<=0 || !point.weights.length)return point;
    const j=Math.min(n-1,Math.floor(n*t)),f=t*n-j,a=particles[j],b=particles[j+1];
    const delta=vec(length*(a.x*(1-f)+b.x*f),length*(a.y*(1-f)+b.y*f-t),length*(a.z*(1-f)+b.z*f));
    return {p:add3(point.p,delta),weights:point.weights};
  });
}
