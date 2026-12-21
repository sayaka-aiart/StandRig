// SPDX-License-Identifier: Apache-2.0
import {jawNeckSurface} from "@standrig/core/headNeck";
import type {Drawing} from "./capture";

// Composite the same projected sections as the 3D view behind the 2D art.
// Paint near facets first because the destination already contains the face.
export function drawNeck(ctx:CanvasRenderingContext2D,d:Drawing,yaw:number,pitch:number){
  const {width,height}=ctx.canvas,scale=Math.min(width,height)/d.stage.width;
  const {points,indices,sides}=jawNeckSurface(d.fit,yaw,pitch);
  const faces=[];
  for(let i=0;i<indices.length;i+=3){
    const [a,b,c]=indices.slice(i,i+3);
    faces.push({a,b,c,z:points[a].z+points[b].z+points[c].z});
  }
  ctx.save();
  ctx.setTransform(scale,0,0,scale,width/2-(d.stage.x+d.stage.width/2)*scale,height/2-(d.stage.y+d.stage.height/2)*scale);
  ctx.globalCompositeOperation="destination-over";
  ctx.lineWidth=.8/scale;
  for(const {a,b,c} of faces.sort((u,v)=>v.z-u.z)){
    const weight=neckLight(a,sides);
    ctx.fillStyle=ctx.strokeStyle="rgb("+d.color.map(v=>Math.round(v*weight)).join(",")+")";
    ctx.beginPath();
    ctx.moveTo(points[a].x,points[a].y);
    ctx.lineTo(points[b].x,points[b].y);
    ctx.lineTo(points[c].x,points[c].y);
    ctx.closePath();ctx.fill();ctx.stroke();
  }
  ctx.restore();
}
export function neckLight(i:number,sides:number){
  const t=Math.min(1,Math.floor(i/sides)/5);
  return .71+.20*t+.07*Math.cos(2*Math.PI*(i%sides)/sides);
}
