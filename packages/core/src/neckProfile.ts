// SPDX-License-Identifier: Apache-2.0
import {createRectArtMesh} from "./artMesh.js";
import type {HeadFit} from "./illustrationHead.js";
import type {RigDocument} from "./types.js";

export type AlphaImage={width:number;height:number;data:Uint8ClampedArray};
export function suggestNeckParts(rig:RigDocument){
  const images=rig.parts.filter(p=>p.kind==="image"&&p.visible&&!p.locked&&p.artMesh?.enabled!==false);
  const label=(s:string)=>s.normalize("NFKC").toLowerCase();
  const shadow=images.find(p=>/顎下.*影|あご下.*影|首.*影|(?:jaw|chin|neck)[ _-]*(?:shade|shadow)/.test(label(p.name)));
  const neck=images.filter(p=>p!==shadow&&!/手首|足首|首飾|首輪|影|線画|lace|shadow|shade/.test(label(p.name)))
    .sort((a,b)=>Number(b.role==="neck")-Number(a.role==="neck"))
    .find(p=>p.role==="neck"||/^(首|くび|neck)(?:$|[ _[(と]|ベース|肌)/.test(label(p.name)));
  const collar=images.find(p=>/^(襟|えり|衿|collar)(?:$|[ _[(]|ベース)/.test(label(p.name)));
  return {neck:neck?.id,shadow:shadow?.id,collar:collar?.id};
}

// Median horizontal span near the jaw excludes the flare of shoulders and
// transparent PSD margins. Coordinates are measured on a neutral stage crop.
export function measureNeck(fit:HeadFit,mask:AlphaImage,rect:HeadFit["box"],ears:number[],collar?:number){
  const {x,y,width:w,height:h}=fit.box,chin=y+h;
  const spans=[];
  for(let j=0;j<mask.height;j++){
    const sy=rect.y+(j+.5)*rect.height/mask.height;
    if(sy<chin-.09*h||sy>chin+.075*h)continue;
    let l=mask.width,r=-1;
    for(let i=0;i<mask.width;i++)if(mask.data[(j*mask.width+i)*4+3]>=96){l=Math.min(l,i);r=i;}
    const width=(r+1-l)*rect.width/mask.width;
    if(width>.09*w&&width<.73*w)spans.push({width,center:rect.x+(l+r+1)*.5*rect.width/mask.width});
  }
  if(!spans.length)throw Error("顎の下で首の幅を測れません。首の肌の割り当てを確認してください。");
  const median=(a:number[])=>a.sort((a,b)=>a-b)[Math.floor(a.length/2)];
  const center=median(spans.map(p=>p.center)),width=median(spans.map(p=>p.width));
  if(Math.abs(center-x-w/2)>.32*w)throw Error("顔の中央と首の位置を確認してください。");
  const clamp=(v:number,a:number,b:number)=>Math.min(b,Math.max(a,v));
  const earY=ears.length?clamp(median(ears),y+.62*h,y+.84*h):y+.74*h;
  const collarY=clamp(collar??chin+width*.57,chin+.045*h,chin+.32*h);
  return {center,width,earY,collarY};
}

// Map the last opaque sample of each column to a smoothed boundary.
// Preserve the UV domain, even when the artwork ends above the canvas edge.
export function curvedShadowMesh(image:AlphaImage,generated=false){
  const {width:w,height:h,data}=image;
  const edge:number[]=[];
  for(let i=0;i<w;i++){
    let j=h-1;
    while(j>=0&&data[(j*w+i)*4+3]<12)j--;
    edge.push(j+1);
  }
  const cols=Math.max(6,Math.min(16,Math.ceil(w/14)));
  const mesh=createRectArtMesh(w,h,{preset:"outline",columns:cols,rows:6});
  for(const v of mesh.vertices){
    const x=Math.round(v.u*(w-1)),radius=Math.max(2,Math.round(w/cols*1.65));
    let sum=0,total=0;
    for(let i=Math.max(0,x-radius);i<=Math.min(w-1,x+radius);i++){
      if(!edge[i])continue;
      const weight=(1-((i-x)/radius)**2)**2;
      total+=weight;sum+=weight*edge[i];
    }
    const delta=generated?-.22*h*(2*v.u-1)**2:total&&edge[x]?sum/total-edge[x]:0;
    v.y+=Math.max(-.25*h,Math.min(.25*h,delta))*Math.min(1,v.y/Math.max(.5*h,edge[x]));
  }
  return mesh;
}
