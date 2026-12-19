// SPDX-License-Identifier: Apache-2.0
import {vec,sub3,add3,mul3,length3} from "./spatialRig.js";
import type {SkinPoint} from "./spatialSkin.js";
import type {Drape} from "./spatialDrape.js";
import {boxContact,separate,validBox} from "./strandMotion.js";
import type {DistanceBox,ParameterValues} from "./types.js";
import {attachedCapsules,contact} from "./strandPhysics.js";

export interface ClothSheet {
  columns?:number;
  rows?:number;
  shear?:number;
  bend?:number;
  boxes?:DistanceBox[];
  selfCollision?:boolean;
}

// Damped cloth solve in local strand units. The proxy is independent of the
// texture topology. The fixed row is interpolated back to the actual mesh.
export function settleSheet(points:SkinPoint[],d:Drape,u:number,v:number,values:ParameterValues){
  const cfg=d.cloth!,cols=cfg.columns??4,rows=cfg.rows??6,boxes=cfg.boxes??[];
  const shear=cfg.shear??.76,bend=cfg.bend??.28;
  if(![cols,rows].every(n=>Number.isInteger(n)&&n>=2&&n<=9)||!boxes.every(validBox)||boxes.length>6 ||
    ![bend,shear].every(x=>x>=0&&x<=1) || !(Math.hypot(d.travel,d.depthTravel)<=.6))throw Error("Invalid cloth constraints");
  const caps=attachedCapsules({depthTravel:d.depthTravel,colliders:d.colliders},values);
  const xs=points.map(p=>p.p.x),ys=points.map(p=>p.p.y);
  const left=Math.min(...xs),width=Math.max(...xs)-left,bottom=Math.max(...ys);
  const span=(bottom-Math.min(...ys))*(1-(d.anchorFraction??.2)),aspect=width/span;
  if(!(span>0 && aspect>.001 && aspect<30))throw Error("Check cloth dimensions");
  const stride=cols+1,n=stride*(rows+1);
  const grid=Array.from({length:n},(_,i)=>{
    const x=i%stride/cols,y=Math.floor(i/stride)/rows,rest=vec((x-.5)*aspect,y,0);
    return {...rest,rest,old:{...rest},inverseMass:y?1:0};
  });
  const links:{i:number;j:number;len:number;gain:number;edge:boolean}[]=[];
  const connect=(i:number,j:number,gain:number,edge=false)=>{
    if(gain>0)links.push({i,j,gain,edge,len:length3(sub3(grid[i],grid[j]))});
  };
  for(let i=0;i<n;i++){
    const x=i%stride,y=Math.floor(i/stride);
    if(x)connect(i,i-1,1,true);
    if(y)connect(i,i-stride,1,true);
    if(x&&y){connect(i,i-1-stride,shear);connect(i-1,i-stride,shear);}
    if(x>1)connect(i,i-2,bend);
    if(y>1)connect(i,i-2*stride,bend);
  }
  const radius=Math.min(.016,.3*aspect/cols,.3/rows);
  const contacts=(solve:boolean)=>{
    let penetration=0;
    if(cfg.selfCollision)for(let i=0;i<n;i++)for(let j=i+1;j<n;j++)
      penetration=Math.max(penetration,separate(grid[i],grid[j],zero,2*radius,solve));
    if(boxes.length || caps.length)for(const {i,j,edge} of links)if(edge){
      for(const box of boxes)penetration=Math.max(penetration,boxContact(grid[i],grid[j],box,radius,solve));
      for(const c of caps)penetration=Math.max(penetration,contact(grid[i],grid[j],c,radius,solve));
    }
    return penetration;
  };
  const zero=vec();
  if(!u && !v){
    if(contacts(false)>1e-6)throw Error("Cloth collides in the rest pose");
    return points;
  }
  const coords=["x","y","z"] as const;
  let speed=0;
  for(let step=0;step<120;step++){
    speed=0;
    for(const p of grid)if(p.inverseMass){
      for(const key of coords){
        const velocity=.78*(p[key]-p.old[key]);
        p.old[key]=p[key];p[key]+=velocity;
      }
      const across=p.rest.x/aspect;
      p.x+=.006*d.travel*u*(1+across*.32);
      p.y+=.004;
      p.z+=.006*d.depthTravel*(v+p.rest.x*u);
    }
    for(let sweep=0;sweep<5;sweep++){
      for(let k=0;k<links.length;k++){
        const {i,j,len,gain}=links[sweep%2?k:links.length-1-k];
        const a=grid[i],b=grid[j],w=a.inverseMass+b.inverseMass;
        if(!w)continue;
        const dist=Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
        if(dist<1e-8)throw Error("Collapsed cloth edge");
        const f=gain*(dist-len)/(dist*w);
        for(const key of coords){
          const delta=f*(a[key]-b[key]);
          a[key]-=delta*a.inverseMass;b[key]+=delta*b.inverseMass;
        }
      }
      // Penalize changes in the crosswise tangent between adjacent rows.
      // A distance-only bend link offers little resistance to twisting a narrow strip.
      if(bend)for(let row=1;row<=rows;row++)for(let col=1;col<=cols;col++){
        const i=row*stride+col,a=grid[i],b=grid[i-1],c=grid[i-stride],d=grid[i-stride-1];
        for(const key of coords){
          const diff=(a[key]-b[key]-c[key]+d[key])*bend*.38;
          a[key]-=diff;b[key]+=diff;
          if(row>1){c[key]+=diff;d[key]-=diff;}
        }
      }
      if(sweep===4 || boxes.length || caps.length)contacts(true);
    }
    for(const p of grid)speed=Math.max(speed,length3(sub3(p,p.old)));
  }
  const stretch=Math.max(...links.filter(l=>l.edge).map(l=>Math.abs(length3(sub3(grid[l.i],grid[l.j]))/l.len-1)));
  if(!(speed<.003 && stretch<.1 && contacts(false)<.003))throw Error("Cloth did not settle cleanly on "+d.partId);
  const deltas=grid.map(p=>sub3(p,p.rest));
  const mix=(i:number,t:number)=>add3(mul3(deltas[i],1-t),mul3(deltas[i+1],t));
  return points.map(point=>{
    const y=(1-(bottom-point.p.y)/span)*rows;
    if(y<=0 || !point.weights.length)return point;
    const x=(point.p.x-left)*cols/width,a=Math.min(cols-1,Math.floor(x)),b=Math.min(rows-1,Math.floor(y)),i=b*stride+a;
    const delta=add3(mul3(mix(i,x-a),1-y+b),mul3(mix(i+stride,x-a),y-b));
    return {...point,p:add3(point.p,mul3(delta,span))};
  });
}
