// SPDX-License-Identifier: Apache-2.0
import {occlusionCandidate} from "./occlusionCandidates.js";
import {resolvePartClip} from "./mask.js";
import type {Vec3} from "./spatialRig.js";
import type {RgbaImage} from "./png.js";
import type {RigDocument} from "./types.js";
import type {ModelingOperation} from "./modelingOps.js";

export interface ProjectedMesh {
  id:string;
  screen:Vec3[];
  world:Vec3[];
  uv:{u:number;v:number}[];
  triangles:number[];
  image:RgbaImage;
  opacity?:number;
}
export interface SpatialFrame {
  i:number;j:number;inputs:Record<string,number>;meshes:ProjectedMesh[];
}
export interface OrderPair {partId:string;referencePartId:string;axis?:"horizontal"|"vertical"}
export interface DepthRect {x:number;y:number;size:number}
export function depthRect(meshes:ProjectedMesh[]){
  const points=meshes.flatMap(m=>m.screen);
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
  const x=Math.min(...xs),y=Math.min(...ys),size=Math.max(Math.max(...xs)-x,Math.max(...ys)-y);
  if(!(size>1e-6 && Number.isFinite(size)))throw Error("Degenerate depth viewport");
  return {x,y,size};
}
/** Screen-space triangles use affine UV interpolation like the native 2D player.
 * Only alpha-covered samples participate. Larger Z is closer to the viewer. */
export function rasterDepth(meshes:ProjectedMesh[],rect=depthRect(meshes),width=96){
  if(!Number.isInteger(width)||width<2||width>512)throw Error("Invalid depth resolution");
  const depth=new Float64Array(width*width).fill(-Infinity);
  const owner=new Int32Array(width*width).fill(-1);
  const scale=width/rect.size;
  let budget=8e6;
  const faces:Int32Array[]=[];
  const layers=meshes.map(({screen,triangles,uv,image},index)=>{
    const z=new Float64Array(depth.length).fill(-Infinity);
    const face=new Int32Array(depth.length).fill(-1);
    faces.push(face);
    const points=screen.map(v=>({x:(v.x-rect.x)*scale,y:(v.y-rect.y)*scale,z:v.z}));
    for(let t=0;t<triangles.length;t+=3){
      const ia=triangles[t],ib=triangles[t+1],ic=triangles[t+2];
      const a=points[ia],b=points[ib],c=points[ic],A=uv[ia],B=uv[ib],C=uv[ic];
      const bx=b.x-a.x,by=b.y-a.y,cx=c.x-a.x,cy=c.y-a.y,det=bx*cy-by*cx;
      if(Math.abs(det)<1e-10)continue;
      const x0=Math.max(0,Math.ceil(Math.min(a.x,b.x,c.x)-.5)),x1=Math.min(width-1,Math.floor(Math.max(a.x,b.x,c.x)-.5));
      const y0=Math.max(0,Math.ceil(Math.min(a.y,b.y,c.y)-.5)),y1=Math.min(width-1,Math.floor(Math.max(a.y,b.y,c.y)-.5));
      if((budget-=Math.max(0,x1-x0+1)*Math.max(0,y1-y0+1))<0)throw Error("Split complex depth views");
      for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
        const dx=x+.5-a.x,dy=y+.5-a.y;
        const v=(dx*cy-dy*cx)/det,w=(bx*dy-by*dx)/det,u=1-v-w;
        if(Math.min(u,v,w)<-1e-7)continue;
        const tx=Math.max(0,Math.min(image.width-1,Math.floor((A.u*u+B.u*v+C.u*w)*image.width)));
        const ty=Math.max(0,Math.min(image.height-1,Math.floor((A.v*u+B.v*v+C.v*w)*image.height)));
        if(image.data[4*(ty*image.width+tx)+3]*(meshes[index].opacity??1)<128)continue;
        const k=y*width+x,d=a.z*u+b.z*v+c.z*w;
        if(d>z[k]){z[k]=d;face[k]=t;}
        if(d>depth[k]){depth[k]=d;owner[k]=index;}
      }
    }
    return z;
  });
  return {depth,owner,layers,faces,width,rect};
}

export function depthOrders(rig:RigDocument,pairs:OrderPair[],frames:SpatialFrame[],axes:[string,string],grid:number[][]){
  if(pairs.length>4 || new Set(pairs.flatMap(p=>[p.partId,p.referencePartId])).size!==pairs.length*2)
    throw Error("Use independent occlusion pairs");
  const operations:ModelingOperation[]=[];
  const reports=pairs.map(({partId,referencePartId,axis})=>{
    const along=axis==="vertical"?1:0;
    const selected=[partId,referencePartId];
    const protectedParts=selected.map(id=>{
      const p=rig.parts.find(p=>p.id===id);
      if(!p || !frames[0].meshes.some(m=>m.id===id))throw Error("Include both images in the depth pass");
      return frames.some(f=>(f.meshes.find(m=>m.id===id)?.opacity??1)<1) || !!(resolvePartClip(rig,p)||p.rasterMaskPartId||p.clippingBaseId||p.alphaReveal||p.drawOrderBinding);
    });
    const samples=frames.map(({i,j,meshes})=>{
      const [a,b]=rasterDepth(selected.map(id=>meshes.find(m=>m.id===id)!)).layers;
      let pixels=0,front=0,back=0,sum=0;
      for(let k=0;k<a.length;k++)if(Number.isFinite(a[k]) && Number.isFinite(b[k])){
        const dz=a[k]-b[k];pixels++;sum+=dz;
        if(dz>1e-5)front++;
        if(dz< -1e-5)back++;
      }
      const side=pixels<8?0:front>=pixels*.95?1:back>=pixels*.95?-1:0;
      return {i,j,pixels,front,back,side,meanGap:pixels?sum/pixels:0};
    });
    const base={partId,referencePartId,samples};
    if(protectedParts.some(Boolean))return {...base,status:"retained"};
    // A 2D layer can encode only a globally consistent front/back relationship.
    // Require the entire cross-axis sweep to agree before writing a track.
    const line=samples.filter(s=>(along?s.i:s.j)===2);
    if(samples.some(s=>!s.side || s.side!==line[along?s.j:s.i].side))return {...base,status:"review-overlap"};
    const changes=line.flatMap((s,i)=>i && s.side!==line[i-1].side?[i]:[]);
    if(!changes.length)return {...base,status:"stable"};
    if(changes.length>1)return {...base,status:"review-crossing"};
    const k=changes[0],a=line[k-1].meanGap,b=line[k].meanGap;
    // A small, very distant patch may reverse the mean without changing the
    // majority. It cannot be used to interpolate a reliable crossing.
    if(Math.sign(a)!==line[k-1].side || Math.sign(b)!==line[k].side)
      return {...base,status:"review-crossing"};
    const t=a/(a-b),switchAt=grid[along][k-1]*(1-t)+grid[along][k]*t;
    try{
      const order=occlusionCandidate(rig,{partId,referencePartId,parameter:axes[along],frontAt:b>0?"max":"min",switchAt});
      if(order.pass){
        operations.push(...order.operations);
        return {...base,status:"switch",switchAt};
      }
    }catch(error){return {...base,status:"review-order",reason:String(error)};}
    return {...base,status:"review-order"};
  });
  return {reports,operations};
}
