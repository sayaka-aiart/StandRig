// SPDX-License-Identifier: Apache-2.0
import type { Drawing } from "./capture";

// A fixed stage-space reference, shared by both previews. It is drawn
// behind the jaw but in front of the nape and never enters the rig.
export function drawNeck(ctx:CanvasRenderingContext2D,d:Drawing){
  const {width,height}=ctx.canvas,scale=Math.min(width,height)/d.stage.width;
  const b=d.fit.box,x=width/2+(b.x+b.width/2-d.stage.x-d.stage.width/2)*scale;
  const y=height/2+(b.y-d.stage.y-d.stage.height/2)*scale;
  const tone=(r:number,g:number,b:number)=>
    "rgb("+d.color.map((v,i)=>Math.round(v*[r,g,b][i])).join(",")+")";
  ctx.save();
  ctx.setTransform(scale*b.width,0,0,scale*b.height,x,y);
  ctx.globalCompositeOperation="destination-over";
  ctx.beginPath();
  ctx.moveTo(-.16,.84);
  ctx.bezierCurveTo(-.16,.72,.16,.72,.16,.84);
  ctx.bezierCurveTo(.16,1.18,.115,1.19,.30,1.28);
  ctx.bezierCurveTo(.23,1.355,-.23,1.355,-.30,1.28);
  ctx.bezierCurveTo(-.115,1.19,-.16,1.18,-.16,.84);
  ctx.closePath();
  const shade=ctx.createLinearGradient(0,.84,0,1.31);
  shade.addColorStop(0,"rgba(91,38,52,.48)");
  shade.addColorStop(.7,"rgba(117,53,52,.08)");
  shade.addColorStop(1,"rgba(117,53,52,0)");
  ctx.fillStyle=shade;ctx.fill();
  const skin=ctx.createLinearGradient(-.17,0,.17,0);
  skin.addColorStop(0,tone(.83,.72,.75));
  skin.addColorStop(.35,tone(1,.98,.98));
  skin.addColorStop(.72,tone(.98,.93,.92));
  skin.addColorStop(1,tone(.79,.66,.68));
  ctx.fillStyle=skin;ctx.fill();
  ctx.lineWidth=.008;ctx.strokeStyle=tone(.58,.41,.46);ctx.stroke();
  ctx.restore();
}

// Rasterize the fixed guide once per drawing and preview resolution.
const guides=new WeakMap<Drawing,ImageData>();
export function neckPixels(d:Drawing,size:number){
  const cached=guides.get(d);
  if(cached?.width===size)return cached.data;
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=size;
  const ctx=canvas.getContext("2d")!;
  drawNeck(ctx,d);
  const image=ctx.getImageData(0,0,size,size);
  guides.set(d,image);
  return image.data;
}
