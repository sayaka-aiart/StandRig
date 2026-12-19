// SPDX-License-Identifier: Apache-2.0
import {add3,cross3,dot3,length3,mul3,sub3,vec,type Vec3} from "./spatialRig.js";
import {project3,type SkinPoint,type Camera3} from "./spatialSkin.js";
import type {ProjectedMesh} from "./spatialDepth.js";
import type {SpatialScene} from "./spatialCandidates.js";
import {sectionAt} from "./surfaceFit.js";

type Entry=SpatialScene["entries"][number];
type Point={x:number;y:number};
export interface FaceBinding {
  bind?:string[];
  follow?:number;
  contour?:number;
  depthFit?:number;
}

// Recover the component of the relief supported by opposing views. Remove
// camera pans by centring each view. A flat translation contains no depth cue.
export function recoverRelief(points:SkinPoint[],views:Point[][],amount:number,width:number,sign:number){
  const sensors=[2*Math.sin(24*Math.PI/180),-2*sign*Math.sin(18*Math.PI/180)];
  const mean=(a:number[])=>a.reduce((x,y)=>x+y,0)/a.length;
  const centre=(a:number[])=>{const mid=mean(a);return a.map(x=>x-mid);};
  const prior=points.map(p=>p.p.z),shape=centre(prior);
  const fits=sensors.map((sensor,i)=>{
    const axis=i?"y":"x";
    const inferred=centre(views[i*2].map((a,k)=>(views[i*2+1][k][axis]-a[axis])/sensor));
    const power=mean(inferred.map(x=>x*x));
    const cov=mean(inferred.map((x,k)=>x*shape[k]));
    const correlation=cov/Math.sqrt(Math.max(1e-12,power*mean(shape.map(x=>x*x))));
    return {inferred,weight:power>width*width*1e-6?Math.max(0,(correlation-.25)/.75):0};
  });
  const sum=fits.reduce((s,f)=>s+f.weight,0);
  const bound=.06*width;
  const delta=shape.map((x,k)=>sum>0?
    Math.max(-bound,Math.min(bound,fits.reduce((s,f)=>s+f.weight*f.inferred[k],0)/sum-x))*Math.min(1,sum)*amount:0);
  for(const [k,p] of points.entries())if(p.weights.length)p.p.z+=delta[k];
  return {confidence:fits.map(f=>f.weight),maxAdjustment:Math.max(...delta.map(Math.abs))};
}

function anchors(parent:Entry){
  const rest=parent.points.map(p=>p.p),tri=parent.mesh.triangles;
  const xs=rest.map(p=>p.x),ys=rest.map(p=>p.y);
  const range=(values:number[])=>{
    const lo=Math.min(...values),scale=32/Math.max(1e-5,Math.max(...values)-lo);
    return (v:number)=>Math.max(0,Math.min(31,Math.floor((v-lo)*scale)));
  };
  const x=range(xs),y=range(ys),bins=Array.from({length:1024},()=>[] as number[]);
  let work=0;
  for(let t=0;t<tri.length;t+=3){
    const [a,b,c]=tri.slice(t,t+3).map(i=>rest[i]);
    for(let i=x(Math.min(a.x,b.x,c.x));i<=x(Math.max(a.x,b.x,c.x));i++)
      for(let j=y(Math.min(a.y,b.y,c.y));j<=y(Math.max(a.y,b.y,c.y));j++){
        if(++work>2e6)throw Error("Split complex face surface");
        bins[i+32*j].push(t);
      }
  }
  return (p:Vec3)=>{
    for(const t of bins[x(p.x)+32*y(p.y)]){
      if(++work>5e6)throw Error("Split dense face attachments");
      const [i,j,k]=tri.slice(t,t+3),a=rest[i],b=sub3(rest[j],a),c=sub3(rest[k],a),d=sub3(p,a);
      const n=cross3(b,c),det=n.z;
      if(Math.abs(det)<1e-8)continue;
      const u=(d.x*c.y-d.y*c.x)/det,v=(b.x*d.y-b.y*d.x)/det;
      if(Math.min(u,v,1-u-v)<-1e-6)continue;
      // Store the point in the local 3D basis of this triangle. A raised nose
      // retains its offset along the rotating normal, including at rest.
      const len=length3(n),e=mul3(n,1/len);
      return {i,j,k,u,v,s:dot3(d,cross3(c,e))/len,t:dot3(d,cross3(e,b))/len,h:dot3(d,e)};
    }
  };
}

export function bindFace(scene:SpatialScene,config:FaceBinding){
  const ids=config.bind??[],amount=config.follow??1;
  const root=scene.entries.find(e=>e.part.id===scene.referenceId);
  if(!root || new Set(ids).size!==ids.length || ids.includes(root.part.id))throw Error("Include the face mesh and select distinct attachments");
  const locate=anchors(root);
  const links=new Map(ids.map(id=>{
    const entry=scene.entries.find(e=>e.part.id===id);
    if(!entry || entry.drape)throw Error("Missing or dynamic face attachment "+id);
    const map=entry.points.map(p=>p.weights.length?locate(p.p):undefined);
    if(!map.some(Boolean))throw Error("No attachment lies on the face: "+id);
    return [id,map];
  }));
  return {
    report:ids.map(id=>({partId:id,bound:links.get(id)!.filter(Boolean).length,total:links.get(id)!.length})),
    transfer(id:string,index:number,point:Vec3,world:Vec3,screen:Vec3,meshes:ProjectedMesh[],camera:Camera3){
      const link=links.get(id)?.[index];
      if(!link)return;
      const face=meshes.find(m=>m.id===root.part.id)!;
      const {i,j,k,u,v,s,t,h}=link;
      const a=face.world[i],b=sub3(face.world[j],a),c=sub3(face.world[k],a),n=cross3(b,c);
      const len=length3(n);
      if(len<1e-8)throw Error("Collapsed attachment triangle");
      const pos=add3(add3(a,mul3(b,s)),add3(mul3(c,t),mul3(n,h/len)));
      const target=project3(pos,point,camera);
      for(const [q,w] of [[i,1-u-v],[j,u],[k,v]]){
        const placed=project3(face.world[q],root.points[q].p,camera);
        target.x+=w*(face.screen[q].x-placed.x);
        target.y+=w*(face.screen[q].y-placed.y);
      }
      for(const axis of ["x","y","z"] as const){
        screen[axis]+=amount*(target[axis]-screen[axis]);
        world[axis]+=amount*(pos[axis]-world[axis]);
      }
    }
  };
}

// Project the support radius of each horizontal ellipsoid section. Blend
// only towards the silhouette, with a separate falloff at the chin.
export function preserveContour(root:Entry,p:Vec3,u:number,v:number,amount:number,depth:number){
  const {surface:s}=root;
  const cut=sectionAt(s,p.y-s.center.y),r=Math.max(cut.radius,s.bounds.width*.18);
  const x=p.x-s.center.x-cut.x,y=p.y-s.center.y;
  const gain=(angle:number,ratio:number)=>{
    const cos=Math.cos(angle);
    return Math.hypot(cos,Math.min(1.1,ratio)*Math.sin(angle))-cos;
  };
  const w=depth*s.bounds.width;
  const side=Math.min(1,Math.abs(x)/r),chin=Math.max(0,Math.min(1,2*y/s.bounds.height));
  return vec(x*side*side*gain(u*24*Math.PI/180,w/r)*amount,
    y*chin*chin*gain(v*18*Math.PI/180,2*w/s.bounds.height)*amount);
}
