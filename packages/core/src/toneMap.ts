// SPDX-License-Identifier: Apache-2.0
import type {ParameterValues,RigPartBlendColors} from "./types.js";
import type {RgbaImage} from "./png.js";

export const SIDE=32;
export const validTone=(map:string)=>typeof map==="string" && map.length===2*SIDE*SIDE && /^[a-f0-9]+$/.test(map);
export const encodeTone=(delta:Float32Array)=>Array.from(delta,v=>
  (128+Math.round(Math.max(-.45,Math.min(.22,v))*255)).toString(16).padStart(2,"0")).join("");

// Samples are in UV space. Resolve the four neighboring poses once per draw.
export function sampleTone(colors:RigPartBlendColors|undefined,values:ParameterValues){
  const keys=colors?.keyforms,ids=colors?.parameters;
  if(!keys?.[0]?.toneMap || ids?.length!==2 || keys.length>25)return;
  const spans=ids.map(id=>{
    const v=values[id]??0,xs=[...new Set(keys.map(k=>k.inputs[id]))].sort((a,b)=>a-b);
    const lo=xs.slice().reverse().find(x=>x<=v)??xs[0],hi=xs.find(x=>x>=v)??xs.at(-1)!;
    return {id,lo,hi,t:lo===hi?0:(v-lo)/(hi-lo)};
  });
  const out=new Float32Array(SIDE*SIDE);
  for(const key of keys){
    let w=1;
    for(const s of spans){
      const v=key.inputs[s.id];
      w*=v===s.lo?1-s.t:v===s.hi?s.t:0;
    }
    if(!w)continue;
    const data=key.toneMap;
    if(!data || !validTone(data))return;
    for(let i=0;i<out.length;i++)out[i]+=w*(parseInt(data.slice(2*i,2*i+2),16)-128);
  }
  if(out.some(x=>Math.abs(x)>.001))return out;
}

// Premultiplied interpolation of black and white source-atop samples.
// This matches bilinear Canvas compositing, without changing the alpha mask.
export function applyTone(image:RgbaImage,field?:Float32Array):RgbaImage{
  if(!field)return image;
  const {width,height}=image,data=Uint8ClampedArray.from(image.data);
  const ramp=(n:number)=>Array.from({length:n},(_,j)=>{
    const x=Math.max(0,Math.min(SIDE-1,(j+.5)*SIDE/n-.5)),a=Math.floor(x);
    return [a,Math.min(SIDE-1,a+1),x-a];
  });
  const xs=ramp(width),ys=ramp(height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=4*(y*width+x);
    if(!data[i+3])continue;
    const [l,r,u]=xs[x],[t,b,v]=ys[y];
    const a=field[t*SIDE+l],c=field[t*SIDE+r],d=field[b*SIDE+l],e=field[b*SIDE+r];
    const w=(1-u)*(1-v),s=u*(1-v),q=(1-u)*v,k=u*v;
    const alpha=(w*Math.abs(a)+s*Math.abs(c)+q*Math.abs(d)+k*Math.abs(e))/255;
    const light=w*Math.max(0,a)+s*Math.max(0,c)+q*Math.max(0,d)+k*Math.max(0,e);
    for(let j=i;j<i+3;j++)data[j]=Math.min(255,Math.round(data[j]*(1-alpha)+light));
  }
  return {width,height,data};
}
