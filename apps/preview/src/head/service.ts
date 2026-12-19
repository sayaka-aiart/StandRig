// SPDX-License-Identifier: Apache-2.0
import { jsonRequest } from "@standrig/core/httpTransport";
import { anglesFor } from "@standrig/core/headTransfer";
import { migrateRigDocument } from "@standrig/core/migration";
import type { RigDocument } from "@standrig/core/types";

async function api(route:string,body?:unknown){
  const response=await fetch("/api/"+route,body?{method:"POST",...await jsonRequest(body)}:{cache:"no-store"});
  const result=await response.json();
  if(!response.ok||result.ok===false){
    const issue=result.validation?.issues?.find((i:{severity:string})=>i.severity==="error")?.message;
    throw Error(issue||result.qa?.failed?.[0]?.message||result.error||"StandRigの検査で問題が見つかりました。");
  }
  return result;
}
export async function context():Promise<{revision:string;summary:{name:string}}>{
  const state=(await api("context")).context;
  if(!state?.revision)throw Error("StandRigの保存状態を取得できません。");
  return state;
}
async function ensureRevision(rev:string){
  const changes=await api("changes?since="+encodeURIComponent(rev));
  if(changes.changed||changes.resyncRequired)throw Error("読み込み後にモデルが変わりました。現在のモデルを読み直してください。");
}
export async function loadCurrent(){
  const {revision}=await context(),bundle=await api("bundle");
  await ensureRevision(revision);
  const rig=migrateRigDocument(bundle.rig);
  if(!rig.assets.length)throw Error("現在のモデルには画像がありません。PSDまたは.srigを開いてください。");
  return {rig,revision};
}
export async function transfer(rig:RigDocument,expectedRevision:string,commit:boolean){
  await ensureRevision(expectedRevision);
  const poseSamples=[0,30,-30].flatMap(y=>[0,-40,40].map(x=>({poseId:"head_"+x+"_"+y,values:anglesFor(rig,x,y)})));
  const qa={poseSamples,regions:["full"],width:240,height:240,physics:false,checkTriangleDistortion:true};
  const reply=await api("modeling/transaction",{kind:"import",rig,expectedRevision,commit,qa});
  if(!reply.validation?.ok||!reply.physicsSafety?.pass||!reply.qa?.ok||reply.committed!==commit||commit&&!reply.rollbackCheckpoint)
    throw Error("モデル検査または保存結果を確認できません。StandRigの状態を確認してください。");
  if(commit){
    const qaResult=await api("qa/check",qa);
    const golden=await api("qa/golden");
    if(qaResult.revision!==reply.revisionAfter||qaResult.failed?.length||!golden.ok)throw Error("保存後のモデル検査で差が見つかりました。チェックポイントを確認してください。");
  }
  return reply.revisionAfter as string;
}

export async function embedAssets(rig:RigDocument){
  // No remote texture fetches. Referenced files must belong to this StandRig.
  const assets=[];
  for(const a of rig.assets){
    if(/^data:image\/png;base64,/i.test(a.src)){assets.push(a);continue;}
    const url=new URL(a.src,location.href);
    if(url.origin!==location.origin||!url.pathname.startsWith("/assets/"))throw Error("画像込みの.srigか、このStandRigの画像を使ってください　"+a.name);
    const r=await fetch(url,{redirect:"error"});
    if(!r.ok)throw Error("画像がありません　"+a.name);
    const blob=await r.blob();
    if(blob.type!=="image/png")throw Error("PNG画像が必要です　"+a.name);
    const src=await new Promise<string>((resolve,reject)=>{
      const f=new FileReader();f.onload=()=>resolve(String(f.result));f.onerror=reject;f.readAsDataURL(blob);
    });
    assets.push({...a,src});
  }
  return {...rig,assets};
}
