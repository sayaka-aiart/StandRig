// SPDX-License-Identifier: Apache-2.0
import { compatibleImages, patchCosts, rgbaBytes, type PatchCosts } from "./imageMetrics.js";
import type { RgbaImage } from "./png.js";

export interface Track { x:number; y:number; dx:number; dy:number; error:number; count:number }
export function silhouette(image:RgbaImage){
  const {width:w,height:h,data}=image;
  let x=0,y=0,pixels=0,l=w,r=0,t=h,b=0;
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    if(data[4*(j*w+i)+3]<128)continue;
    x+=i+.5;y+=j+.5;pixels++;
    l=Math.min(l,i);r=Math.max(r,i);t=Math.min(t,j);b=Math.max(b,j);
  }
  if(pixels<8)throw Error("Reference feature is hidden or too small to measure");
  return {x:x/pixels,y:y/pixels,pixels,left:l,top:t,width:r-l+1,height:b-t+1};
}
function thin(list:number[],limit:number){
  const count=Math.min(list.length,limit);
  return Uint32Array.from({length:count},(_,i)=>list[Math.floor(i*list.length/count)]);
}

// Search only pixels visible in the composed frame. The outer two-pixel
// ring keeps a uniform eye or mouth identifiable against skin of another colour.
export function trackFeature(solo:RgbaImage,frame:RgbaImage,target:RgbaImage,radius:number,cost:PatchCosts=patchCosts){
  compatibleImages(frame,target);compatibleImages(solo,frame);
  const a=rgbaBytes(frame),b=rgbaBytes(target),s=solo.data,w=solo.width,h=solo.height;
  const bounds=silhouette(solo);
  const cells=Array.from({length:9},()=>[] as number[]);
  const visible:number[]=[],interior:number[]=[];
  const x0=Math.max(0,bounds.left-2),x1=Math.min(w,bounds.left+bounds.width+2);
  const y0=Math.max(0,bounds.top-2),y1=Math.min(h,bounds.top+bounds.height+2);
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
    const i=y*w+x,k=4*i;
    const inside=s[k+3]>=128;
    if(inside && (a[k+3]<100 || Math.max(...[0,1,2].map(j=>Math.abs(a[k+j]-s[k+j])))>48))continue;
    if(!inside && !(x>=2 && s[k-8]>=128 || x+2<w && s[k+8]>=128 ||
                    y>=2 && s[k-8*w]>=128 || y+2<h && s[k+8*w]>=128))continue;
    if(inside)interior.push(i);
    const index=Math.floor(3*(x-x0)/(x1-x0))+3*Math.floor(3*(y-y0)/(y1-y0));
    cells[index].push(i);visible.push(i);
  }
  if(interior.length<Math.max(8,.15*bounds.pixels))throw Error("Insufficient visible feature coverage");
  function match(points:number[],startX:number,startY:number,range:number,step:number,limit:number):Track{
    const sample=thin(points,limit),shifts=[startX,startY];
    for(let y=-range;y<=range;y+=step)for(let x=-range;x<=range;x+=step){
      const dx=startX+x,dy=startY+y;
      if(dx*dx+dy*dy<=radius*radius)shifts.push(dx,dy);
    }
    const costs=cost(a,b,w,sample,Int32Array.from(shifts));
    let best=0,score=Infinity;
    for(let i=0;i<costs.length;i++){
      const penalty=Math.hypot(shifts[2*i]-startX,shifts[2*i+1]-startY)*.13;
      if(costs[i]+penalty<score){score=costs[i]+penalty;best=i;}
    }
    let x=0,y=0;
    for(const i of sample){x+=i%w+.5;y+=Math.floor(i/w)+.5;}
    return {x:x/sample.length,y:y/sample.length,dx:shifts[best*2],dy:shifts[best*2+1],count:points.length,error:costs[best]};
  }
  const step=Math.max(1,Math.floor(radius/6));
  const coarse=match(visible,0,0,radius,step,800);
  const center=match(visible,coarse.dx,coarse.dy,step,1,1600);
  const tracks=cells.filter(cell=>cell.length>=8).map(cell=>match(cell,center.dx,center.dy,
    Math.min(6,Math.ceil(radius/2)),1,256));
  const supported=tracks.filter(t=>t.error<52);
  // Measure identity on corresponding opaque material. The silhouette term
  // separately accounts for the pixels lost when the far eye gets narrower.
  const comparable=interior.filter(i=>{
    const x=i%w+center.dx,y=Math.floor(i/w)+center.dy;
    return x>=0 && y>=0 && x<w && y<h && b[4*(y*w+x)+3]>=128;
  });
  const identity=comparable.length>=.5*interior.length
    ?cost(a,b,w,thin(comparable,1024),Int32Array.of(center.dx,center.dy))[0]:255;
  const trusted=identity<=42 && center.error<=48 && supported.length>=Math.ceil(tracks.length*.6);
  const field=supported.length?supported:[center];
  function offset(x:number,y:number){
    let dx=center.dx*.42,dy=center.dy*.42,weight=.42;
    for(const t of field){
      const d=((t.x-x)/bounds.width)**2+((t.y-y)/bounds.height)**2;
      const influence=Math.exp(-d*9)/(1+t.error/20);
      dx+=t.dx*influence;dy+=t.dy*influence;weight+=influence;
    }
    return {x:dx/weight,y:dy/weight};
  }
  // Areas and perspective are estimates from the matched silhouette, unless
  // a registered target layer supplies an exact measurement.
  const l=offset(bounds.left,bounds.y),r=offset(bounds.left+bounds.width,bounds.y);
  const top=offset(bounds.x,bounds.top),bottom=offset(bounds.x,bounds.top+bounds.height);
  const widthRatio=1+(r.x-l.x)/bounds.width;
  const areaRatio=widthRatio*(1+(bottom.y-top.y)/bounds.height);
  return {bounds,offset,metrics:{trusted,identity,visiblePixels:interior.length,tracks:supported.length,
    dx:center.dx,dy:center.dy,positionError:Math.hypot(center.dx,center.dy),matchError:center.error,widthRatio,areaRatio}};
}
