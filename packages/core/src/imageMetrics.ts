// SPDX-License-Identifier: Apache-2.0
import type { RgbaImage } from "./png.js";

export type CompareRgba=(a:Uint8Array,b:Uint8Array)=>Float64Array;
export type PatchCosts=(a:Uint8Array,b:Uint8Array,width:number,pixels:Uint32Array,shifts:Int32Array)=>Float64Array;
export function rgbaBytes(image:RgbaImage){
  return new Uint8Array(image.data.buffer,image.data.byteOffset,image.data.byteLength);
}
export function compatibleImages(a:RgbaImage,b:RgbaImage) {
  if(a.width!==b.width || a.height!==b.height || a.width<1 || a.height<1 ||
      a.data.length!==a.width*a.height*4 || b.data.length!==a.data.length)throw Error("Mismatched image buffers");
}
// RGB in fully transparent pixels carries no appearance information. Keep
// integer rounding identical across TypeScript, native code and WebGL.
function pixelError(a:Uint8Array,i:number,b:Uint8Array,j:number){
  const x=a[i+3],y=b[j+3];
  const max=Math.max(Math.abs(x-y)*255,Math.abs(x*a[i]-y*b[j]),
    Math.abs(x*a[i+1]-y*b[j+1]),Math.abs(x*a[i+2]-y*b[j+2]));
  return Math.floor((max+127)/255);
}
export function imageMetrics(sums:Float64Array,pixels:number) {
  return {meanError:sums[0]/pixels,silhouetteIoU:sums[2]?sums[1]/sums[2]:1,
    unionPixels:sums[2],alphaError:sums[3]/pixels};
}
export function compareImages(a:RgbaImage,b:RgbaImage,kernel?:CompareRgba) {
  compatibleImages(a,b);
  const x=rgbaBytes(a),y=rgbaBytes(b);
  if(kernel)return imageMetrics(kernel(x,y),x.length/4);
  const sums=new Float64Array(4);
  for(let i=0;i<x.length;i+=4){
    sums[0]+=pixelError(x,i,y,i);
    sums[1]+=Number(x[i+3]>=128 && y[i+3]>=128);
    sums[2]+=Number(x[i+3]>=128 || y[i+3]>=128);
    sums[3]+=Math.abs(x[i+3]-y[i+3]);
  }
  return imageMetrics(sums,x.length/4);
}

export const patchCosts:PatchCosts=(a,b,w,pixels,shifts)=>{
  const costs=new Float64Array(shifts.length/2),h=a.length/(4*w);
  for(let k=0;k<costs.length;k++){
    let sum=0;
    const dx=shifts[k*2],dy=shifts[k*2+1],stride=(dy*w+dx)*4;
    for(let j=0;j<pixels.length;j++){
      const i=pixels[j],u=i%w+dx,v=Math.floor(i/w)+dy;
      sum+=u<0 || u>=w || v<0 || v>=h ? 255 : pixelError(a,i*4,b,i*4+stride);
    }
    costs[k]=sum/pixels.length;
  }
  return costs;
};
