// SPDX-License-Identifier: Apache-2.0
import {rasterDepth,type ProjectedMesh} from "./spatialDepth.js";
import {add3,cross3,dot3,length3,mul3,sub3,unit3,vec,type Vec3} from "./spatialRig.js";
import {SIDE} from "./toneMap.js";

export interface LocalLight {
  casters?:string[];
  shadow?:number;
  rim?:number;
  anisotropy?:number;
  bands?:number;
}
const normal=(p:Vec3)=>length3(p)<1e-10?vec(0,0,1):unit3(p);
const mix=(a:Vec3,b:Vec3,c:Vec3,u:number,v:number)=>add3(mul3(a,1-u-v),add3(mul3(b,u),mul3(c,v)));
const offsets=[[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];

// Bake directional shading into the original UV chart. Derive smooth normals
// and the texture's longitudinal tangent from the deformed 3D triangles.
export function localLight(mesh:ProjectedMesh,index:number,atlas:ReturnType<typeof rasterDepth>,
  dir:Vec3,ao:number,config:LocalLight,ids:string[]){
  const {shadow=.42,rim=0,anisotropy=0,bands=0}=config;
  if(dir.z<=.02 || ![shadow,rim,anisotropy].every(v=>v>=0&&v<=1) ||
    bands!==0 && !(Number.isInteger(bands)&&bands>=2&&bands<=12))throw Error("Check local lighting settings");
  const {world,screen,uv,triangles}=mesh;
  const normals=world.map(()=>vec()),tangents=world.map(()=>vec());
  for(let t=0;t<triangles.length;t+=3){
    const a=triangles[t],b=triangles[t+1],c=triangles[t+2];
    const a1=sub3(world[b],world[a]),a2=sub3(world[c],world[a]),n=cross3(a1,a2);
    const tangent=sub3(mul3(a2,uv[b].u-uv[a].u),mul3(a1,uv[c].u-uv[a].u));
    for(const k of [a,b,c]){
      normals[k]=add3(normals[k],n.z<0?mul3(n,-1):n);
      tangents[k]=add3(tangents[k],tangent.y<0?mul3(tangent,-1):tangent);
    }
  }
  const flat=uv.map(p=>vec(p.u,p.v));
  const chart=rasterDepth([{...mesh,screen:flat,opacity:1}],{x:0,y:0,size:1},SIDE);
  const light=new Float32Array(SIDE*SIDE);
  const casters=config.casters?new Set(config.casters):undefined;
  const {width,rect}=atlas;
  const depth=casters?new Float64Array(atlas.depth.length).fill(-Infinity):atlas.depth;
  const owner=casters?new Int32Array(depth.length).fill(-1):atlas.owner;
  if(casters)for(const [layer,z] of atlas.layers.entries()){
    if(layer!==index && !casters.has(ids[layer]))continue;
    for(let i=0;i<z.length;i++)if(z[i]>depth[i]){depth[i]=z[i];owner[i]=layer;}
  }
  const scale=width/rect.size,half=normal(add3(dir,vec(0,0,1)));
  let covered=0,maxShadow=0,peakRim=0,peakSheen=0;
  for(let k=0;k<light.length;k++){
    const t=chart.faces[0][k];
    if(t<0)continue;
    const a=triangles[t],b=triangles[t+1],c=triangles[t+2];
    const p=vec((k%SIDE+.5)/SIDE,(Math.floor(k/SIDE)+.5)/SIDE);
    const e=sub3(flat[b],flat[a]),f=sub3(flat[c],flat[a]),g=sub3(p,flat[a]),det=cross3(e,f).z;
    const u=cross3(g,f).z/det,v=cross3(e,g).z/det;
    const at=(arr:Vec3[])=>mix(arr[a],arr[b],arr[c],u,v);
    const pos=at(screen),n=normal(at(normals)),axis=normal(at(tangents));
    const x=(pos.x-rect.x)*scale,y=(pos.y-rect.y)*scale;
    const lookup=(x:number,y:number)=>x<0||y<0||x>=width||y>=width?-1:Math.floor(y)*width+Math.floor(x);
    let ambient=0,cast=0;
    for(const [dx,dy] of offsets){
      let occ=0;
      for(const d of [2,4,8]){
        const i=lookup(x+dx*d,y+dy*d);
        if(i<0)continue;
        const gap=(depth[i]-pos.z)*scale;
        if(gap>.6 && gap<32)occ=Math.max(occ,(gap-.6)/Math.hypot(gap,dx*d,dy*d)*(1-gap/32));
      }
      ambient+=occ/offsets.length;
    }
    // March towards the light. A layer casts a shadow only near the actual
    // ray crossing, so an overhanging fringe can cast an offset silhouette.
    for(let d=1;d<=64;d++){
      const i=lookup(x+d*dir.x,y+d*dir.y);
      if(i<0)break;
      if(owner[i]<0||owner[i]===index)continue;
      const gap=(depth[i]-pos.z)*scale;
      if(gap>.75)cast=Math.max(cast,Math.max(0,1-Math.abs(gap-d*dir.z)*.65));
    }
    let diffuse=Math.max(0,dot3(n,dir));
    if(bands)diffuse=Math.round(diffuse*(bands-1))/(bands-1);
    const edge=rim*(1-Math.abs(n.z))**2;
    const sheen=anisotropy*Math.max(0,1-dot3(axis,half)**2)**18*Math.max(0,dot3(n,half))**4;
    light[k]=(diffuse+sheen)*(1-shadow*cast)-ao*ambient+edge;
    maxShadow=Math.max(maxShadow,cast);peakRim=Math.max(peakRim,edge);peakSheen=Math.max(peakSheen,sheen);
    covered++;
  }
  if(covered<4)throw Error("Insufficient UV coverage for local lighting on "+mesh.id);
  // Filter in texture space so the penumbra follows the drawing. Do not
  // bleed transparent padding into the lit surface.
  const filtered=light.map((value,k)=>{
    if(chart.owner[k]<0)return 0;
    let sum=value*4,weight=4;
    const x=k%SIDE,y=Math.floor(k/SIDE);
    for(const [dx,dy] of offsets){
      if(x+dx<0||x+dx>=SIDE||y+dy<0||y+dy>=SIDE)continue;
      const j=k+dy*SIDE+dx;
      if(chart.owner[j]<0)continue;
      const f=dx&&dy?1:2;
      weight+=f;sum+=light[j]*f;
    }
    return sum/weight;
  });
  return {light:filtered,covered,maxShadow,peakRim,peakSheen};
}
