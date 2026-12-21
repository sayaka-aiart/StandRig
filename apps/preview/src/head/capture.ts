// SPDX-License-Identifier: Apache-2.0
import { fitHairCap,ornamentMounts,measureSideLocks,isHeadHair,type HairKind } from "@standrig/core/headHair";
import { frameAt,projector } from "@standrig/core/depthProjection";
import { transformMatrixPoint } from "@standrig/core/evaluator";
import { defaultParameterValues } from "@standrig/core/parameters";
import { center,fitIllustrationHead,type Box,type Point,type HeadAttachment } from "@standrig/core/illustrationHead";
import { isPlainHeadGrid,type HeadLayer } from "@standrig/core/headTransfer";
import type { AssetDefinition,RigDocument } from "@standrig/core/types";
import { RigRuntime } from "@standrig/runtime/renderer";

export function portrait(rig:RigDocument,ids:Set<string>,all=false){
  const parts=rig.parts.map(p=>p.kind==="image"&&!all&&!ids.has(p.id)?{...p,visible:false}:p);
  return {...rig,parts,physics:{...rig.physics,enabled:false,chains:[]}};
}
export function viewport(box:Box,factor=1.36):Box{
  const c=center(box),width=factor*Math.max(box.width*1.13,box.height);
  return {x:c.x-width/2,y:c.y-width/2,width,height:width};
}
const cached=new WeakMap<AssetDefinition,Box>();
async function ink(a:AssetDefinition){
  const known=cached.get(a);if(known)return known;
  const img=new Image();img.src=a.src;await img.decode();
  const w=a.width!,h=a.height!,r=Math.min(1,1200/Math.max(w,h));
  const c=document.createElement("canvas");c.width=Math.ceil(w*r);c.height=Math.ceil(h*r);
  const ctx=c.getContext("2d")!;ctx.drawImage(img,0,0,c.width,c.height);
  const data=ctx.getImageData(0,0,c.width,c.height).data;
  let l=c.width,t=c.height,b=-1,right=-1;
  for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++)if(data[4*(y*c.width+x)+3]){
    l=Math.min(l,x);t=Math.min(t,y);right=Math.max(right,x+1);b=y+1;
  }
  if(b<0)throw Error("透明なレイヤーを対象外にしてください　"+a.name);
  const box={x:l*w/c.width,y:t*h/c.height,width:(right-l)*w/c.width,height:(b-t)*h/c.height};
  cached.set(a,box);return box;
}
function bounds(points:Point[]):Box{
  const X=points.map(p=>p.x),Y=points.map(p=>p.y),x=Math.min(...X),y=Math.min(...Y);
  return {x,y,width:Math.max(...X)-x,height:Math.max(...Y)-y};
}
export async function capture(rig:RigDocument,ids:string[],stageRect:Box){
  const view=new RigRuntime(portrait(rig,new Set(ids)));
  const canvas=document.createElement("canvas");
  const size=Math.round(768/Math.min(3,Math.max(1,window.devicePixelRatio)));
  canvas.style.cssText="position:fixed;top:0;left:-9999px;max-height:none;max-width:none;width:"+size+"px;height:"+size+"px;pointer-events:none;visibility:hidden";
  document.body.append(canvas);
  try{
    await view.loadAssets();
    view.render(canvas,defaultParameterValues(rig),{fitPadding:0,transparent:true,stageRect,webglMesh:true,webglWarp:true});
    return canvas.getContext("2d")!.getImageData(0,0,canvas.width,canvas.height);
  }finally{view.dispose();canvas.remove();}
}
// Sample the ink at the two rims of the isolated skin. A painted head
// without an ink line should not acquire one when it turns.
function rimInk(base:ImageData,color:number[]){
  const {data,width,height}=base;
  const tones:number[][]=[];
  for(let y=Math.floor(height*.22);y<height*.84;y+=3)for(const direction of [-1,1]){
    let best=Infinity,at=-1,seen=0;
    for(let i=0;i<width;i++){
      const x=direction===1?i:width-1-i,k=(y*width+x)*4;
      if(data[k+3]<150)continue;
      const luminance=.21*data[k]+.72*data[k+1]+.07*data[k+2];
      if(luminance<best){best=luminance;at=k;}
      if(++seen>=width*.012)break;
    }
    if(at>=0)tones.push([data[at],data[at+1],data[at+2],best]);
  }
  const avg=tones.sort((a,b)=>a[3]-b[3])[Math.floor(tones.length/2)];
  if(avg&&.21*color[0]+.72*color[1]+.07*color[2]-avg[3]>35)return avg;
}
export async function captureDrawing(rig:RigDocument,layers:HeadLayer[]){
  const skin=layers.filter(l=>l.kind==="skin");
  if(skin.length!==1)throw Error("輪郭を取る「顔ベース」を1枚指定してください。");
  const frame=frameAt(rig,defaultParameterValues(rig)),features:Partial<Record<HeadAttachment,Point[]>>={};
  const boxes=new Map<string,Box>();
  const raw=new Set<string>();
  for(const l of layers){
    const p=rig.parts.find(a=>a.id===l.id)!,a=rig.assets.find(a=>a.id===p.assetId),st=frame.parts.get(p.id);
    if(!a?.width||!a.height||!st)throw Error("画像サイズかパーツの状態を確認してください　"+p.name);
    const rect=await ink(a);l.crop=rect;
    let points:Point[];
    // An undeformed generated grid includes two pixels of padding around
    // the ink. Re-measuring that margin as skin would move the pivots on
    // the first reload. Keep using the actual mesh for authored shapes.
    if(p.artMesh&&!p.deformerId&&!p.warp&&!rig.glue?.some(g=>g.enabled)&&
       isPlainHeadGrid(p.artMesh,a.width,a.height,l))raw.add(p.id);
    if(p.artMesh?.enabled&&!raw.has(p.id)){
      const v=projector(rig,p,frame);
      points=v.vertices.map(v.project);
    }else{
      points=[0,1].flatMap(u=>[0,1].map(v=>transformMatrixPoint(st.matrix,
        rect.x+u*rect.width-st.pose.pivotX*a.width!,rect.y+v*rect.height-st.pose.pivotY*a.height!)));
    }
    const b=bounds(points);boxes.set(p.id,b);
    if(st.visible&&st.opacity>.05)(features[l.kind]??=[]).push(center(b));
  }
  // Sample neutral artwork with the original rasterizer on the first
  // fit and every subsequent fit. Never remove grids from the saved rig.
  if(raw.size)rig={...rig,parts:rig.parts.map(p=>raw.has(p.id)?{...p,artMesh:undefined}:p)};
  const id=skin[0].id,rect=viewport(boxes.get(id)!,1.06);
  const base=await capture(rig,[id],rect),fit=fitIllustrationHead(base,rect,features);
  const hair=layers.flatMap(l=>isHeadHair(l.kind)?[{id:l.id,kind:l.kind,box:boxes.get(l.id)!}]:[]);
  // The outline of a hat must not move the scalp or the rotation axis.
  const textures=[...hair,...layers.filter(l=>l.kind==="ornament").map(l=>({
    id:l.id,kind:"frontHair" as const,box:boxes.get(l.id)!
  }))];
  let stage=viewport(fit.box);
  if(textures.length){
    fit.hair=fitHairCap(fit.box,hair);
    const middle=center(fit.box);
    const top=Math.min(fit.box.y,...textures.map(l=>l.box.y));
    // Frame the head and nape. A full-length back layer must not make the
    // face tiny, nor may it lose its UVs outside this preview window.
    const h=fit.box.height;
    const bottom=Math.min(fit.box.y+1.45*h,Math.max(fit.box.y+h,...hair.filter(l=>l.kind==="sideHair").map(l=>l.box.y+l.box.height)));
    const y=(top+bottom)/2;
    const size=Math.max(stage.width,1.28*(bottom-top),2.65*fit.hair.radius);
    stage={x:middle.x-size/2,y:y-size/2,width:size,height:size};
  }
  // Leave space below the chin for the neck and the downward arc. Keep
  // the same framing when toggling the guide and the same hair UV extent.
  const hairBottom=stage.y+stage.height+.5*fit.box.height;
  const extra=Math.max(0,fit.box.y+1.4*fit.box.height-stage.y-stage.height);
  stage={x:stage.x-extra/2,y:stage.y,width:stage.width+extra,height:stage.height+extra};
  const earIds=layers.filter(l=>l.kind==="ear").map(l=>l.id);
  const tex=await capture(rig,layers.filter(l=>l.kind!=="ear"&&l.kind!=="ornament"&&!isHeadHair(l.kind)).map(l=>l.id),stage);
  const ears=earIds.length?await capture(rig,earIds,stage):undefined;
  const surfaces:{kind:HairKind;area:Box;texture:ImageData;mount?:Point}[]=[];
  const ornaments=layers.filter(l=>l.kind==="ornament");
  const mounts=fit.hair?ornamentMounts(fit.hair,ornaments.map(l=>({id:l.id,box:boxes.get(l.id)!}))):new Map<string,Point>();
  for(const layer of ornaments)layer.mount=mounts.get(layer.id);
  // Side locks lie between the crown and the fringe. Keep these separate
  // so their tips can leave the scalp while their roots stay registered.
  const hasSides=hair.some(l=>l.kind==="sideHair");
  const order:HairKind[]=hasSides?["tiedHair","backHair","crownHair","sideHair","frontHair"]:["tiedHair","backHair","frontHair"];
  const groups:{kind:HairKind;mount?:Point}[]=order.map(kind=>({kind}));
  for(const mount of new Set(mounts.values()))groups.push({kind:"frontHair",mount});
  for(const {kind,mount} of groups){
    const group=textures.filter(l=>mounts.get(l.id)===mount&&
      (l.kind===kind||!hasSides&&kind==="frontHair"&&l.kind==="crownHair"));
    if(!group.length)continue;
    const left=Math.min(...group.map(t=>t.box.x)),top=Math.min(...group.map(t=>t.box.y));
    const right=Math.max(...group.map(t=>t.box.x+t.box.width));
    const bottom=Math.min(hairBottom,Math.max(...group.map(t=>t.box.y+t.box.height)));
    const size=Math.max(right-left,bottom-top)*1.04;
    const area={x:(left+right-size)/2,y:(top+bottom-size)/2,width:size,height:size};
    const texture=await capture(rig,group.map(t=>t.id),area);
    if(kind==="sideHair"&&fit.hair)fit.hair.sides=measureSideLocks(fit,area,texture,
      surfaces.find(s=>s.kind==="crownHair"),surfaces.find(s=>s.kind==="backHair"));
    surfaces.push({kind,area,texture,mount});
  }
  let count=0;
  const color=[0,0,0];
  for(let i=0;i<base.data.length;i+=12)if(base.data[i+3]>205){
    for(let j=0;j<3;j++)color[j]+=base.data[i+j];
    count++;
  }
  if(!count)throw Error("顔の下地が不透明なレイヤーを選んでください。");
  const skinColor=color.map(x=>x/count);
  return {fit,stage,tex,ears,surfaces,earBoxes:earIds.map(k=>boxes.get(k)!),color:skinColor,rim:rimInk(base,skinColor),layers};
}
export type Drawing=Awaited<ReturnType<typeof captureDrawing>>;
