// SPDX-License-Identifier: Apache-2.0
import {createRectArtMesh} from "@standrig/core/artMesh";
import {bakeJawDetail,bakeJawNeck} from "@standrig/core/headNeck";
import {curvedShadowMesh,measureNeck,suggestNeckParts} from "@standrig/core/neckProfile";
import {frameAt} from "@standrig/core/depthProjection";
import {defaultParameterValues} from "@standrig/core/parameters";
import {transformMatrixPoint} from "@standrig/core/evaluator";
import type {HeadFit} from "@standrig/core/illustrationHead";
import type {RigDocument} from "@standrig/core/types";
import {capture} from "./capture";

export async function connectHead(rig:RigDocument,fit:HeadFit,ids:{neck:string;skin:string;line?:string;shadow?:string;ears:string[]},addShadow:boolean){
  const neck=rig.parts.find(p=>p.id===ids.neck);
  const asset=rig.assets.find(a=>a.id===neck?.assetId);
  if(!neck||!asset?.width||!asset.height||neck.locked)throw Error("首の肌を選択してください。");
  const frame=frameAt(rig,defaultParameterValues(rig));
  const anchor=(id:string,v:number)=>{
    const state=frame.parts.get(id),p=rig.parts.find(p=>p.id===id),a=rig.assets.find(a=>a.id===p?.assetId);
    if(!state||!a?.width||!a.height||!state.visible)return [];
    return [transformMatrixPoint(state.matrix,(.5-state.pose.pivotX)*a.width,(v-state.pose.pivotY)*a.height).y];
  };
  const collar=suggestNeckParts(rig).collar;
  const {x,y,width:w,height:h}=fit.box;
  const rect={x,y:y+h-w*.5,width:w,height:w};
  const profile=measureNeck(fit,await capture(rig,[neck.id],rect),rect,ids.ears.flatMap(id=>anchor(id,.5)),collar?anchor(collar,.3)[0]:undefined);
  const measured={...fit,neck:profile};
  const working=structuredClone(rig);
  const target=working.parts.find(p=>p.id===neck.id)!;
  target.artMesh??=createRectArtMesh(asset.width,asset.height,{preset:"outline",columns:8,rows:10});
  let shadow=ids.shadow;
  let note="影なし";
  if(shadow){
    const p=working.parts.find(p=>p.id===shadow),a=working.assets.find(a=>a.id===p?.assetId);
    if(!p||!a?.width||!a.height||p.locked||shadow===neck.id)throw Error("独立した顎下の影を指定してください。");
    if(!p.artMesh){
      const img=new Image();img.src=a.src;await img.decode();
      const c=document.createElement("canvas");c.width=a.width;c.height=a.height;
      const ctx=c.getContext("2d")!;ctx.drawImage(img,0,0);
      p.artMesh=curvedShadowMesh(ctx.getImageData(0,0,c.width,c.height));
      note="影の輪郭を計測";
    }else note="既存の影メッシュを維持";
  }else if(addShadow){
    shadow=neck.id+"-jaw-shadow";
    if(working.parts.some(p=>p.id===shadow)||working.assets.some(a=>a.id===shadow))throw Error("作成済みの顎下の影を選択してください。");
    const c=document.createElement("canvas");c.width=asset.width;c.height=asset.height;
    const ctx=c.getContext("2d")!,g=ctx.createLinearGradient(0,0,0,c.height);
    g.addColorStop(0,"rgba(95,36,49,.30)");g.addColorStop(.68,"rgba(95,36,49,.27)");g.addColorStop(.98,"rgba(95,36,49,0)");
    ctx.fillStyle=g;ctx.fillRect(0,0,c.width,c.height);
    const mesh=curvedShadowMesh(ctx.getImageData(0,0,c.width,c.height),true);
    const state=frame.parts.get(neck.id)!;
    const top=transformMatrixPoint(state.matrix,0,-state.pose.pivotY*c.height).y;
    const bottom=transformMatrixPoint(state.matrix,0,(1-state.pose.pivotY)*c.height).y;
    if(bottom<=top)throw Error("首の上下方向を確認してください。");
    const end=y+h+(profile.collarY-y-h)*.85;
    const start=y+h*.53;
    for(const v of mesh.vertices){
      // Overscan the clip so neither lateral edge can enter the visible neck.
      v.x+=(v.u-.5)*w*.85;
      v.y=(start-top+(v.y/c.height*.32+v.v*.68)*(end-start))*c.height/(bottom-top);
    }
    const name="顎下の影 [Jaw shadow]";
    working.assets.push({id:shadow,name,type:"image",src:c.toDataURL(),width:c.width,height:c.height});
    working.parts.push({id:shadow,assetId:shadow,name,kind:"image",visible:true,parentId:neck.parentId,deformerId:neck.deformerId,
      transform:{...neck.transform},artMesh:mesh,drawOrder:neck.drawOrder+.01,clip:{mode:"alpha",maskPartId:neck.id,maskOpacity:"ignore"}});
    note="首に補助影を追加";
  }
  const a=bakeJawNeck(working,measured,neck.id);
  if(a.failed.length)throw Error("首の歪みを確認してください　"+a.failed.length+" 姿勢");
  const b=bakeJawDetail(a.rig,measured,{skin:ids.skin,line:ids.line,shadow});
  if(b.failed.length)throw Error("顎下の歪みを確認してください　"+b.failed.length+" 姿勢");
  return {rig:b.rig,profile,note};
}
