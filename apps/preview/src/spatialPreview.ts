// SPDX-License-Identifier: Apache-2.0
import {depthFit} from "./depthFit";
import {createSpatialProjector,type SpatialBatch} from "@standrig/runtime";
import type {RigDocument} from "@standrig/core/types";

interface Response3 {
  batch:SpatialBatch & {meshes:{id:string;count:number;triangles:number[]}[]};
  candidates:{pass:boolean}[];
}
export function spatialPreview(after:HTMLElement){
  const panel=document.createElement("details");
  panel.className="spatial-preview";
  panel.innerHTML=`<summary>3D投影を確認</summary>
    <p>選んだパーツの輪郭から奥行きを推定し、正面を中央に25方向のメッシュを表示します。既存の動きは含みません。</p>
    <div class="motion-controls"><label>パーツ <select data-part></select></label>
      <label>形状 <select data-region><option value="head">顔</option><option value="body">胴体</option></select></label>
      <button type="button" disabled>25方向を計算</button></div>
    <label hidden data-range>回転幅 <input type="range" min="0" max="100" value="100"> <output>100%</output></label>
    <p role="status" aria-live="polite"></p>
    <canvas width="1000" height="1000" hidden aria-label="3D投影の25方向のメッシュ"></canvas>`;
  after.after(panel);
  const select=panel.querySelector<HTMLSelectElement>("[data-part]")!;
  const region=panel.querySelector<HTMLSelectElement>("[data-region]")!;
  const button=panel.querySelector("button")!,canvas=panel.querySelector("canvas")!;
  const label=panel.querySelector<HTMLElement>('[role="status"]')!;
  const updateFit=depthFit(panel,select,region);
  const range=panel.querySelector<HTMLElement>("[data-range]")!;
  const slider=range.querySelector("input")!,amount=range.querySelector("output")!;
  let revision=0,model:RigDocument|undefined,release:(()=>void)|undefined;
  function reset(){
    revision++;
    release?.();release=undefined;slider.oninput=null;
    range.hidden=true;slider.value="100";amount.value="100%";
    button.disabled=!select.value;canvas.hidden=true;label.textContent="";
  }
  function change(){
    reset();
    region.value=model?.parts.find(p=>p.id===select.value)?.role==="torso"?"body":"head";
  }
  select.onchange=()=>{change();updateFit(model,true);};
  region.onchange=()=>{reset();updateFit(model,true);};
  panel.ontoggle=()=>{if(!panel.open){reset();updateFit(model);}};
  button.onclick=async()=>{
    reset();
    const version=revision;
    button.disabled=true;canvas.hidden=true;label.textContent="輪郭と奥行きを計算中…";
    try{
      const id=select.value;
      const response=await fetch("/api/modeling/geometry-candidates",{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({proposal:{mode:"spatial",region:region.value,partIds:[id],referencePartId:id,
          shapes:{[id]:region.value==="head"?"face":"torso"},compose:true,previewBatch:true}})});
      const json=await response.json();
      if(version!==revision)return;
      if(!response.ok || !json.batch)throw Error(json.error??"このパーツの投影を確認できません。");
      const {batch,candidates}=json as Response3;
      const projector=createSpatialProjector(batch);
      release=()=>projector.dispose();
      const draw=()=>{
        const extent=slider.valueAsNumber/100;
        amount.value=slider.value+"%";
        const views=Array.from({length:25},(_,i):[number,number]=>[(i%5/2-1)*extent,(1-Math.floor(i/5)/2)*extent]);
        const {xyz,backend}=projector.project(views);
        const {camera,points,meshes}=batch;
        const ctx=canvas.getContext("2d")!;
        let radius=1;
        for(let k=0;k<xyz.length;k+=3)radius=Math.max(radius,Math.abs(xyz[k]-camera.x),Math.abs(xyz[k+1]-camera.y));
        const scale=91/radius;
        ctx.fillStyle="#101920";ctx.fillRect(0,0,1000,1000);
        for(let i=0;i<25;i++){
          const x=i%5*200+100,y=Math.floor(i/5)*200+100;
          ctx.fillStyle=i===12?"#23443f":"#192833";ctx.fillRect(x-98,y-98,196,196);
          ctx.strokeStyle=i===12?"#adebd3":"#8ac0d5";ctx.lineWidth=.85;ctx.beginPath();
          const at=(index:number)=>{
            const k=(i*points.length+index)*3;
            return [x+(xyz[k]-camera.x)*scale,y+(xyz[k+1]-camera.y)*scale] as const;
          };
          const triangles=meshes[0].triangles;
          for(let t=0;t<triangles.length;t+=3){
            ctx.moveTo(...at(triangles[t]));ctx.lineTo(...at(triangles[t+1]));ctx.lineTo(...at(triangles[t+2]));ctx.closePath();
          }
          ctx.stroke();
        }
        canvas.hidden=false;
        label.textContent=(backend==="webgl2"?"WebGL 2":"CPU")+" ／ "+points.length+"頂点 ／ "+
          "回転幅100%での"+(candidates[0].pass?"補正候補のメッシュ検査に合格":"補正候補の変形に要確認箇所あり")+"。モデルへの変更はありません。";
      };
      draw();range.hidden=false;
      slider.oninput=()=>{
        try{draw();}catch(e){reset();label.textContent=e instanceof Error?e.message:String(e);}
      };
    }catch(e){
      if(version===revision){reset();label.textContent=e instanceof Error?e.message:String(e);}
    }finally{if(version===revision)button.disabled=false;}
  };
  return (rig:RigDocument)=>{
    model=rig;select.replaceChildren();
    for(const p of rig.parts)if(p.assetId && p.kind==="image" && p.visible && !p.locked)
      select.add(new Option(p.name,p.id,false,p.role==="face"));
    change();updateFit(model,true);
  };
}
