// SPDX-License-Identifier: Apache-2.0
import type {SkinPoint,Camera3} from "./spatialSkin.js";
import type {Bone3} from "./spatialRig.js";

export const resolution=32;
export interface FitBatch {
  bones:Bone3[];
  camera:Camera3;
  points:SkinPoint[];
  basis:number[][];
  views:{view:[number,number];target:number[]}[];
  rect:{x:number;y:number;width:number;height:number};
  choices:number[][];
  volume:number;
}

export function adjusted(point:SkinPoint,terms:number[],params:number[]){
  const factor=1+terms.reduce((s,v,j)=>s+v*params[j],0);
  return {p:{...point.p,z:point.p.z*factor},weights:point.weights};
}

// Accumulate Gaussian coverage, then turn density into a soft alpha image.
// The adjoint passed to backward is the derivative w.r.t. stage X and Y.
export function softMask(points:{x:number;y:number;weight?:number}[],rect:FitBatch["rect"]){
  const n=resolution,sx=n/rect.width,sy=n/rect.height;
  const plane=new Float64Array(n*n),variance=.62;
  const visit=(backward?:(i:number,x:number,y:number)=>void,gradient?:Float64Array)=>{
    for(const [i,p] of points.entries()){
      const x=(p.x-rect.x)*sx-.5,y=(p.y-rect.y)*sy-.5;
      let gx=0,gy=0;
      for(let row=Math.max(0,Math.floor(y)-3);row<=Math.min(n-1,Math.ceil(y)+3);row++)
        for(let col=Math.max(0,Math.floor(x)-3);col<=Math.min(n-1,Math.ceil(x)+3);col++){
          const a=col-x,b=row-y,k=row*n+col;
          const w=(p.weight??1)*Math.exp(-.5*(a*a+b*b)/variance);
          if(!gradient)plane[k]+=w;
          else {const f=w*gradient[k]/variance;gx+=a*f;gy+=b*f;}
        }
      backward?.(i,gx*sx,gy*sy);
    }
  };
  visit();
  const image=plane.map(s=>1-Math.exp(-s));
  return {image,loss(target:number[],backward?:(i:number,x:number,y:number)=>void){
    if(target.length!==image.length)throw Error("Mismatched silhouette grid");
    let total=0;
    const gradient=new Float64Array(image.length);
    for(let i=0;i<image.length;i++){
      const err=image[i]-target[i];total+=err*err;
      gradient[i]=2*err*(1-image[i]);
    }
    if(backward)visit(backward,gradient);
    return total;
  }};
}

export function regularizer(batch:FitBatch,params:number[]){
  // The sum of depths over the uniformly sampled neutral mask approximates
  // relief volume. Penalize its change without offsetting the camera.
  const moments=params.map(()=>0);
  let base=0;
  for(const [i,pt] of batch.points.entries()){
    base+=pt.p.z;
    for(let j=0;j<params.length;j++)moments[j]+=pt.p.z*batch.basis[i][j];
  }
  if(!(base>1e-6))throw Error("Calibration needs positive relief");
  const mean=moments.map(x=>x/base);
  const change=mean.reduce((s,x,j)=>s+x*params[j],0);
  const weight=batch.volume*batch.views.length*8;
  const penalty=weight*change**2+params.reduce((s,x,j)=>s+(j?.6:.04)*x*x,0);
  const gradient=params.map((x,j)=>2*weight*change*mean[j]+2*(j?.6:.04)*x);
  return {penalty,gradient,ratio:1+change};
}

export function rankProjections(batch:FitBatch,xyz:Float32Array){
  const count=batch.points.length,n=batch.choices.length;
  if(!n || !count || xyz.length!==count*3*batch.views.length*n || !xyz.every(Number.isFinite))
    throw Error("Invalid projection search results");
  return batch.choices.map((params,index)=>{
    let loss=regularizer(batch,params).penalty;
    for(const [i,v] of batch.views.entries()){
      const start=3*(i*n+index)*count;
      const coords=batch.points.map((_,k)=>({x:xyz[start+3*k],y:xyz[start+3*k+1]}));
      loss+=softMask(coords,batch.rect).loss(v.target);
    }
    return {index,params,loss};
  }).sort((a,b)=>a.loss-b.loss||a.index-b.index);
}
