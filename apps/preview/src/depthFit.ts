// SPDX-License-Identifier: Apache-2.0
import {searchDepthProfiles} from "@standrig/runtime";
import {parameterDefinitionsForRig,defaultParameterValues} from "@standrig/core/parameters";
import type {RigDocument} from "@standrig/core/types";

async function png(file?:File){
  if(!file || file.size>4*1024*1024 || file.type!=="image/png")throw Error("左右の透過PNGを選択してください（各4 MBまで）。");
  const reader=new FileReader();
  return new Promise<string>((resolve,reject)=>{
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(Error("画像を読み込めません。"));
    reader.readAsDataURL(file);
  });
}

export function depthFit(panel:HTMLElement,part:HTMLSelectElement,region:HTMLSelectElement){
  const fit=document.createElement("details");
  fit.className="depth-fit";
  fit.innerHTML=`<summary>左右の参考画像で奥行きを調整</summary>
    <p>顔または胴体の単体パーツを選択してください。左右の端で同じ範囲を切り出した透過PNGを使います。画像は現在のStandRigサービスで計算し、保存しません。</p>
    <label>X 最小 <input type="file" accept="image/png"></label>
    <label>X 最大 <input type="file" accept="image/png"></label>
    <fieldset><legend>画像の範囲（ステージ座標）</legend>
      <label>左 <input type="number" value="0"></label><label>上 <input type="number" value="0"></label>
      <label>幅 <input type="number" min="1"></label><label>高さ <input type="number" min="1"></label>
    </fieldset>
    <button type="button" disabled>奥行き候補を比較</button>
    <p role="status" aria-live="polite"></p>
    <figure hidden><img alt="左右の参考画像、調整前、調整後"><figcaption>左から参考画像、調整前、調整後。上段はX最小、下段はX最大。</figcaption></figure>`;
  panel.append(fit);
  const files=Array.from(fit.querySelectorAll<HTMLInputElement>('input[type="file"]'));
  const [x,y,w,h]=Array.from(fit.querySelectorAll<HTMLInputElement>('input[type="number"]'));
  const button=fit.querySelector("button")!,label=fit.querySelector("p[role]")!,image=fit.querySelector("img")!,figure=fit.querySelector("figure")!;
  let version=0,rig:RigDocument|undefined;
  const reset=()=>{
    version++;
    button.disabled=!part.value||files.some(el=>!el.files?.length);
    label.textContent="";figure.hidden=true;image.removeAttribute("src");
  };
  fit.oninput=reset;
  const request=async(proposal:object,expectedRevision?:string)=>{
    const res=await fetch("/api/modeling/geometry-candidates",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({proposal,expectedRevision})});
    const data=await res.json();
    if(!res.ok)throw Error(data.error??"参考画像を確認してください。");
    return data;
  };
  button.onclick=async()=>{
    const ticket=++version;
    if(!rig)return;
    button.disabled=true;label.textContent="輪郭を読み取り中…";figure.hidden=true;
    try{
      const id=part.value,head=region.value==="head";
      const stageRect={x:x.valueAsNumber,y:y.valueAsNumber,width:w.valueAsNumber,height:h.valueAsNumber};
      if(!(stageRect.width>0 && stageRect.height>0 && Object.values(stageRect).every(Number.isFinite)))throw Error("切り出し範囲を指定してください。");
      const axes=head?["ParamAngleX","ParamAngleY"]:["ParamBodyAngleX","ParamBodyAngleY"];
      const def=parameterDefinitionsForRig(rig).find(p=>p.id===axes[0]),vertical=defaultParameterValues(rig)[axes[1]];
      if(!def)throw Error("左右の軸がありません。");
      const views=await Promise.all(files.map(async(el,i)=>({inputs:[i?def.max:def.min,vertical],image:{png:await png(el.files?.[0])}})));
      if(ticket!==version)return;
      const proposal={mode:"spatial",region:region.value,partIds:[id],referencePartId:id,shapes:{[id]:head?"face":"torso"},samples:5};
      const first=await request({...proposal,calibrate:{stageRect,views,searchOnly:true}});
      if(ticket!==version)return;
      const search=searchDepthProfiles(first.search);
      const backend=search.backend==="webgl2"?"WebGL 2":"CPU";
      label.textContent=backend+" で候補を比較しました。25姿勢を検査中…";
      const result=await request({...proposal,calibrate:{stageRect,views,seed:search.seed,preview:true}},first.revision);
      if(ticket!==version)return;
      const report=result.calibration,percent=(v:number)=>(v*100).toFixed(2)+"%";
      label.textContent=backend+" ／ 輪郭の不一致 "+percent(report.original.mean)+" → "+percent(report.baked.mean)+
        (result.candidates[0].pass?" ／ 検査合格":" ／ 要確認")+"。モデルは変更していません。";
      if(result.previewDataUrl){image.src=result.previewDataUrl;figure.hidden=false;}
    }catch(e){
      if(ticket===version)label.textContent=e instanceof Error?e.message:String(e);
    }finally{if(ticket===version)button.disabled=false;}
  };
  return (model?:RigDocument,clear=false)=>{
    if(rig!==model||clear){
      rig=model;
      for(const file of files)file.value="";
      x.value=y.value="0";w.value=String(rig?.stage?.width??"");h.value=String(rig?.stage?.height??"");
    }
    reset();
  };
}
