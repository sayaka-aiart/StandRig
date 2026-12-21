// SPDX-License-Identifier: Apache-2.0
import { createModelBundle, modelBundleVersion, packModelBundle } from "@standrig/core/bundle";
import "./head.css";
import { openHeadXYQa } from "../headXYQa";
import { createRigFromPsdFile } from "@standrig/core/importers";
import { defaultParameterValues } from "@standrig/core/parameters";
import { parseModelFile } from "../modelFile";
import { RigRuntime } from "@standrig/runtime/renderer";
import { DEFAULT_HAIR_VOLUME, hairVolumeKeys } from "@standrig/core/headHairVolume";
import { isHeadHair } from "@standrig/core/headHair";
import { DEFAULT_HEAD_PLACEMENT, headAxes } from "@standrig/core/headPlacement";
import { applyHeadPreset, inHeadScope, makeHeadPreset, readHeadPreset, type HeadPreset, type HeadScope } from "@standrig/core/headPreset";
import { anglesFor,bakeIllustrationHead,suggestHeadLayers,readHeadSetup,restoreHeadFit,type HeadSetup,type HeadLayer } from "@standrig/core/headTransfer";
import type { HeadAttachment,HeadFit } from "@standrig/core/illustrationHead";
import type { RigDocument } from "@standrig/core/types";
import { captureDrawing,portrait,type Drawing } from "./capture";
import { bakeJawNeck, bakeJawDetail } from "@standrig/core/headNeck";
import { connectHead } from "./connectHead";
import { suggestNeckParts } from "@standrig/core/neckProfile";
import { drawNeck } from "./neck";
import { renderGrid,renderProjection,renderProfile,markers,type Marker } from "./projection";
import { loadCurrent,embedAssets,context,transfer } from "./service";
import { sampleHead } from "./sample";

const el=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const input=(id:string)=>el<HTMLInputElement>(id),btn=(id:string)=>el<HTMLButtonElement>(id);
const ref=el<HTMLCanvasElement>("ref"),out=el<HTMLCanvasElement>("out"),skin=el<HTMLSelectElement>("skin");
const kinds:Record<HeadAttachment,string>={skin:"顔ベース",outline:"輪郭・陰影",eye:"目・まつ毛",brow:"眉",nose:"鼻",mouth:"口・歯",face:"頬・化粧",ear:"耳",frontHair:"前髪",crownHair:"頭頂部",sideHair:"横髪",backHair:"後ろ髪",tiedHair:"結び髪・ツインテール",ornament:"帽子・髪飾り"};
const placementControls=["yawPivotZ","pitchPivotY","faceDepth"] as const;
const fitControls=[...placementControls,"depth","noseDepth","jaw","farLockSetback","lockCurve",...hairVolumeKeys] as const;
const [jawSkin,jawInk,jawShade]=["jawSkin","jawInk","jawShade"].map(id=>el<HTMLSelectElement>(id));
const jointNeck=el<HTMLSelectElement>("jointNeck"),jointShade=el<HTMLSelectElement>("jointShade");
const neckPart=el<HTMLSelectElement>("neckPart");
const mapping=new Map<string,HeadAttachment>();
const scope=el<HTMLSelectElement>("scope");
let assigned:HeadLayer[]=[];
let pending=makeHeadPreset();
const currentScope=()=>scope.value as HeadScope;
const preset=()=>makeHeadPreset(drawing?.fit??pending,input("light").checked,currentScope());
const poseButtons:HTMLButtonElement[]=[];
const behind=document.createElement("canvas");
let backView:RigRuntime|undefined;
const showNeck2D=()=>input("neck").checked&&!input("all").checked;
let source:RigDocument,candidate:RigDocument|undefined,view:RigRuntime|undefined,drawing:Drawing|undefined,initial:HeadFit|undefined;
let revision:string|undefined,checked:string|undefined,wide=false,busy=false,editing=false,playing=false,needRender=true;
let start=0,angle=25,pitch=10;
const pressed=(id:string,on:boolean)=>btn(id).setAttribute("aria-pressed",String(on));
function status(text:string,error=false){el("status").textContent=text;el("status").classList.toggle("error",error);}
function buttons(){
  for(const id of ["fit","auto","open","current","example","bake","apply","save","points","undo","commit"])btn(id).disabled=busy;
  for(const id of ["points","undo","bake","resetAxes"])btn(id).disabled=busy||!drawing;
  for(const id of ["fit","auto","loadPreset","standard"])btn(id).disabled=busy||!source;
  btn("savePreset").disabled=input("reuse").disabled=busy||!drawing;
  for(const id of ["apply","save","head-qa"])btn(id).disabled=busy||!candidate;
  for(const v of document.querySelectorAll<HTMLSelectElement>("aside select"))v.disabled=busy;
  for(const x of [...fitControls,"all","light","hair","neck"])input(x).disabled=busy||!drawing;
  btn("jointBake").disabled=busy||!drawing||!jointNeck.value;
  input("hideReference").disabled=busy;
  input("createShade").disabled=busy||!!jointShade.value;
  btn("jawBake").disabled=busy||!drawing||!jawSkin.value;
  btn("neckBake").disabled=busy||!drawing||!neckPart.value;
  el("volumeControls").hidden=!drawing?.surfaces.length;
  btn("volumeDefault").disabled=busy||!drawing?.surfaces.length;
  el("curveControl").hidden=el("smoothControl").hidden=el("setbackControl").hidden=!drawing?.fit.hair?.sides;
  input("hair").disabled=busy||!drawing?.surfaces.length;
  input("sides").disabled=busy||!input("hair").checked||!drawing?.fit.hair?.sides;
  input("lockCurve").disabled=input("smoothLocks").disabled=input("farLockSetback").disabled=input("sides").disabled||!input("sides").checked;
}
async function work(fn:()=>Promise<void>){
  if(busy)return;
  busy=true;buttons();
  try{await fn();}catch(e){status(e instanceof Error?e.message:String(e),true);}
  finally{busy=false;buttons();}
}
function pause(){
  playing=false;pressed("animate",false);btn("animate").textContent="▶　自動再生";
}
function edit(on:boolean){
  editing=on;pressed("points",on);document.body.classList.toggle("edit",on);
  btn("points").textContent=on?"位置合わせを終了":"目・鼻・口の位置合わせ";
  el("hint").textContent=on?"左の4点をドラッグ":"顔をドラッグして回転";
  if(on){pause();pose(0,0);}
  needRender=true;
}
function pose(x:number,y:number){
  angle=Math.max(-40,Math.min(40,Math.round(x)));pitch=Math.max(-30,Math.min(30,Math.round(y)));
  input("yaw").value=String(angle);input("pitch").value=String(pitch);
  for(const v of [input("yaw"),input("pitch")])v.nextElementSibling!.textContent=(+v.value>0?"+":"")+v.value+"°";
  poseButtons.forEach((b,i)=>b.setAttribute("aria-pressed",String(angle===(i%3-1)*40&&pitch===(1-Math.floor(i/3))*30)));
  needRender=true;
}
function invalidate(reset=false){
  candidate=undefined;checked=undefined;buttons();el("version").textContent="生成前";
  if(reset){
    if(drawing)pending=preset();
    view?.dispose();backView?.dispose();backView=view=drawing=undefined;edit(false);pause();el("hairInfo").textContent="";
    el("profile").style.visibility="hidden";
    for(const c of [ref,out])c.getContext("2d")?.clearRect(0,0,c.width,c.height);
    buttons();status("対象を変更しました。「原画に合わせる」で輪郭と顔パーツを測り直してください。");
  }else{
    el("version").textContent="再生成待ち";
    status("3Dの調整を反映するには「25姿勢のXYを生成」を押してください。");
  }
}
function filter(){
  const q=input("search").value.toLowerCase();
  let active=0,held=0;
  for(const row of el("list").querySelectorAll<HTMLLabelElement>("label")){
    const kind=mapping.get(row.dataset.id!),paused=!!kind&&!inHeadScope(kind,currentScope());
    if(paused)held++;else if(kind)active++;
    row.classList.toggle("paused",paused);
    const searchText=row.title+" "+(kind?kinds[kind]:"対象外");
    row.hidden=!!(q&&!searchText.toLowerCase().includes(q))||(input("selected").checked&&(!kind||paused));
  }
  el("scopeInfo").textContent=active+"枚を生成"+(held?"　／　範囲外 "+held+"枚の既存キーは維持":"　／　結び髪と髪飾りの割り当てを確認");
}
function list(){
  const items=source.parts.filter(p=>p.kind==="image"),assets=new Map(source.assets.map(a=>[a.id,a]));
  const base=[...mapping].find(([,v])=>v==="skin")?.[0];
  skin.replaceChildren(new Option("選択してください",""));
  el("list").replaceChildren();
  items.sort((a,b)=>Number(mapping.has(b.id))-Number(mapping.has(a.id)));
  for(const p of items){
    const asset=assets.get(p.assetId!);
    if(!asset)continue;
    const title=p.name+"  ["+p.id+"]";
    const option=new Option(p.name,p.id);option.title=title;skin.add(option);
    const row=document.createElement("label"),thumb=document.createElement("img"),span=document.createElement("span"),type=document.createElement("select");
    row.className="item";row.title=title;row.dataset.id=p.id;thumb.src=asset.src;thumb.loading="lazy";thumb.alt="";
    span.textContent=p.name;type.setAttribute("aria-label",title);
    type.add(new Option("対象外",""));
    for(const [k,v] of Object.entries(kinds))type.add(new Option(v,k));
    type.value=mapping.get(p.id)??"";type.classList.toggle("muted",!type.value);
    type.onchange=()=>{
      if(type.value==="skin"){skin.value=p.id;selectSkin();return;}
      if(type.value)mapping.set(p.id,type.value as HeadAttachment);else mapping.delete(p.id);
      if(p.id===skin.value)skin.value="";
      type.classList.toggle("muted",!type.value);filter();invalidate(true);
    };
    row.append(thumb,span,type);el("list").append(row);
  }
  skin.value=base??"";filter();buttons();
}
function selectSkin(){
  for(const [id,kind] of mapping)if(kind==="skin")mapping.delete(id);
  if(skin.value)mapping.set(skin.value,"skin");
  list();invalidate(true);
}
skin.onchange=selectSkin;
input("selected").onchange=input("search").oninput=filter;
function auto(){
  mapping.clear();for(const l of suggestHeadLayers(source))mapping.set(l.id,l.kind);
  invalidate(true);list();
}
btn("auto").onclick=auto;
function draw(){
  if(!drawing)return;
  renderProjection(ref,drawing,angle,pitch,input("wire").checked,editing,input("light").checked,input("hair").checked,input("sides").checked,input("neck").checked);
  if(!view)return;
  const rig=view.rig;
  const params={...defaultParameterValues(rig),...anglesFor(rig,angle,pitch)};
  const options={fitPadding:0,stageRect:drawing.stage,transparent:true,webglMesh:true,webglWarp:true};
  if(backView){
    backView.render(out,params,options);
    if(behind.width!==out.width||behind.height!==out.height){behind.width=out.width;behind.height=out.height;}
    const bg=behind.getContext("2d")!;
    bg.globalCompositeOperation="copy";bg.drawImage(out,0,0);
  }
  view.render(out,params,options);
  if(showNeck2D()){
    const ctx=out.getContext("2d")!;
    drawNeck(ctx,drawing,angle,pitch);
    if(backView){
      ctx.save();ctx.resetTransform();ctx.globalCompositeOperation="destination-over";ctx.drawImage(behind,0,0);ctx.restore();
      if(input("wire").checked)renderGrid(out,backView.rig,drawing,angle,pitch);
    }
  }
  if(input("wire").checked)renderGrid(out,rig,drawing,angle,pitch);
}
function tick(time:number){
  if(playing){const t=(time-start)/1900;pose(40*Math.sin(t),30*Math.sin(t*.57));}
  if(needRender){needRender=false;try{draw();}catch(e){pause();status(String(e),true);}}
  requestAnimationFrame(tick);
}
new ResizeObserver(()=>{needRender=true;}).observe(out);
async function show(rig:RigDocument){
  const visible=new Set<string>(),rear=new Set<string>();
  el("profileNeck").style.display=input("neck").checked?"":"none";
  el("realNeck").hidden=!input("neck").checked||!input("all").checked;
  for(const p of rig.parts){
    const kind=mapping.get(p.id);
    if(!kind||!inHeadScope(kind,currentScope())){if(input("all").checked)visible.add(p.id);continue;}
    if((isHeadHair(kind)||kind==="ornament")&&(!input("hair").checked||kind==="sideHair"&&!input("sides").checked))continue;
    if((kind==="backHair"||kind==="tiedHair")&&showNeck2D())rear.add(p.id);else visible.add(p.id);
  }
  const v=new RigRuntime(portrait(rig,visible),{cacheEvaluation:true});
  const back=rear.size?new RigRuntime(portrait(rig,rear),{cacheEvaluation:true}):undefined;
  try{await Promise.all([v.loadAssets(),back?.loadAssets()]);}catch(e){v.dispose();back?.dispose();throw e;}
  view?.dispose();backView?.dispose();backView=back;view=v;needRender=true;
}
const nextFrame=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
function withNeck(rig:RigDocument){
  if(!neckPart.value||!drawing)return rig;
  if(mapping.has(neckPart.value))throw Error("頭部に割り当てていない首の肌を選んでください。");
  const result=bakeJawNeck(rig,drawing.fit,neckPart.value);
  if(result.failed.length)throw Error("首の変形を確認してください。歪みのある姿勢が "+result.failed.length+" 件あります。");
  input("all").checked=true;
  return result.rig;
}
for(const control of [jawSkin,jawInk,jawShade])control.onchange=()=>invalidate();
btn("jawBake").onclick=()=>work(async()=>{
  if(!drawing||!jawSkin.value)return;
  invalidate();
  const result=bakeJawDetail(source,drawing.fit,{skin:jawSkin.value,line:jawInk.value,shadow:jawShade.value});
  if(result.failed.length)throw Error("顎下の変形に歪みのある姿勢が "+result.failed.length+" 件あります。");
  input("all").checked=true;
  await show(result.rig);
  candidate=result.rig;
  el("version").textContent="顎下を更新済み";
  status("顎下のメッシュを81姿勢で確認しました。首と髪のキーは維持しています。");
});
neckPart.onchange=()=>invalidate();
btn("neckBake").onclick=()=>work(async()=>{
  if(!drawing||!neckPart.value)return;
  invalidate();
  const result=withNeck(source);
  await show(result);
  candidate=result;
  el("version").textContent="首のみ生成済み";
  status("首のメッシュを81姿勢で確認しました。元の顔と髪のキーは維持しています。");
});
for(const control of [jointNeck,jointShade,input("createShade"),input("hideReference")])control.onchange=()=>invalidate();
btn("jointBake").onclick=()=>work(async()=>{
  if(!drawing)return;
  invalidate();status("首幅と耳・襟の位置を計測中…");await nextFrame();
  const id=(kind:HeadAttachment)=>assigned.filter(l=>l.kind===kind).map(l=>l.id);
  const line=id("outline").find(key=>/輪郭線|線画|outline|line/i.test(source.parts.find(p=>p.id===key)!.name));
  const base=bakeIllustrationHead(source,assigned,drawing.fit,input("light").checked,currentScope());
  if(base.failed.length)throw Error("頭部の歪みを確認してください　"+base.failed.length+" 姿勢");
  let hidden=0;
  if(input("hideReference").checked)base.rig.parts=base.rig.parts.map(p=>{
    const a=base.rig.assets.find(a=>a.id===p.assetId);
    if(!p.locked&&p.visible&&/^(見本|全身見本|参考画像|reference|sample)$/i.test(p.name.trim())&&a?.height&&a.height>base.rig.stage.height*.55){
      hidden++;return {...p,visible:false};
    }
    return p;
  });
  const result=await connectHead(base.rig,drawing.fit,{neck:jointNeck.value,skin:id("skin")[0],line,shadow:jointShade.value,ears:id("ear")},input("createShade").checked);
  drawing.fit.neck=result.profile;
  input("all").checked=true;sliders();await show(result.rig);candidate=result.rig;
  el("version").textContent="頭部と首を生成済み";
  status("首幅 "+Math.round(result.profile.width)+" px ／ "+result.note+" ／ 81姿勢を確認"+(hidden?" ／ 見本を非表示":""));
});
async function bake(){
  if(!drawing)return;
  if(editing)edit(false);
  invalidate();
  status("3Dの輪郭と奥行きを25姿勢に投影し、補間を含む81姿勢を検査中…");
  await nextFrame();
  const result=bakeIllustrationHead(source,assigned,drawing.fit,input("light").checked,currentScope());
  if(!result.failed.length)result.rig=withNeck(result.rig);
  await show(result.rig);
  if(result.failed.length){
    const first=result.failed[0];pose(first.yaw,first.pitch);
    el("version").textContent="要確認";
    throw Error("メッシュの歪みが "+result.failed.length+" 姿勢にあります。該当パーツ　"+first.parts.map(id=>source.parts.find(p=>p.id===id)?.name).join("、")+"。奥行きや割り当てを調整してください。");
  }
  candidate=result.rig;el("version").textContent="XY 生成済み";
  status(drawing.layers.length+" パーツ　／　"+result.vertices.toLocaleString()+" 頂点　／　25姿勢を生成　／　81姿勢でメッシュを確認"+(result.fixed?"　固定 "+result.fixed+" 頂点":""));
}
function sliders(){
  if(!drawing)return;
  const values={...preset(),pitchPivotY:headAxes(drawing.fit).pitchPivotY};
  const profile=document.querySelector<SVGSVGElement>("#profile")!;
  renderProfile(profile,drawing.fit);
  profile.style.visibility="visible";
  input("smoothLocks").checked=values.smoothLocks;
  for(const name of fitControls){
    const x=input(name);
    x.value=String(Math.round(1000*values[name])/10);
    const text=x.value+"%";
    x.closest("label")!.querySelector("output")!.textContent=text;
    x.setAttribute("aria-valuetext",text);
  }
}
async function fit(saved?:HeadSetup,settings=preset(),keepPoints=false){
  const last=keepPoints?drawing?.fit:undefined;
  invalidate(true);
  pending=settings;
  scope.value=settings.scope;
  input("light").checked=settings.shade;
  filter();
  if(!skin.value)throw Error("顔ベースを指定して「原画に合わせる」を押してください。");
  status("顔ベースの輪郭と各パーツの位置を測定中…");
  assigned=Array.from(mapping,([id,kind])=>({id,kind}));
  const layers=assigned.filter(l=>inHeadScope(l.kind,currentScope()));
  drawing=await captureDrawing(source,layers);
  input("hair").checked=drawing.surfaces.length>0;
  input("sides").checked=!!drawing.fit.hair?.sides;
  const counts=(k:HeadAttachment)=>layers.filter(l=>l.kind===k).length;
  el("hairInfo").textContent=drawing.surfaces.length?
    "前髪 "+counts("frontHair")+"　横髪 "+counts("sideHair")+"　頭頂部 "+counts("crownHair")+"　後ろ髪 "+counts("backHair")+"　結び髪 "+counts("tiedHair")+"　帽子・髪飾り "+counts("ornament"):"髪は生成対象外";
  initial=structuredClone(drawing.fit);
  drawing.fit=saved?restoreHeadFit(initial,saved):applyHeadPreset(initial,settings);
  if(last)for(const key of markers)drawing.fit[key]={...last[key]};
  sliders();needRender=true;
  await show(source);await bake();
}
async function open(rig:RigDocument,rev?:string){
  if(!rig.parts.some(p=>p.kind==="image"))throw Error("画像パーツのあるモデルを選んでください。");
  const reuse=input("reuse").checked?preset():undefined;
  const next=await embedAssets(rig);
  invalidate(true);
  source=next;revision=rev;
  const suggested=suggestNeckParts(source);
  for(const [control,label,id] of [[jointNeck,"首を選択",suggested.neck],[jointShade,"独立した影なし",suggested.shadow]] as const){
    control.replaceChildren(new Option(label,""));
    for(const p of source.parts)if(p.kind==="image"&&p.visible&&!p.locked&&p.artMesh?.enabled!==false)
      control.add(new Option(p.name+" ("+p.id+")",p.id));
    control.value=id??"";
  }
  neckPart.replaceChildren(new Option("首の転写なし",""));
  const neckOptions=source.parts.filter(p=>p.kind==="image"&&p.visible&&!p.locked&&p.artMesh?.enabled);
  neckOptions.sort((a,b)=>Number(b.role==="neck")-Number(a.role==="neck"));
  for(const p of neckOptions)neckPart.add(new Option(p.name+" ("+p.id+")",p.id));
  [jawSkin,jawInk,jawShade].forEach((control,i)=>{
    control.replaceChildren(new Option(["顔の肌を選択","別の輪郭線なし","顎下の影なし"][i],""));
    for(const p of neckOptions)control.add(new Option(p.name+" ("+p.id+")",p.id));
  });
  input("search").value="";input("selected").checked=false;input("all").checked=false;
  el("model").textContent=source.name;
  const x=source.parameters.find(p=>p.id==="ParamAngleX"),warning=el("wide-warning");
  warning.hidden=!x||x.min>=-40&&x.max<=40;
  if(!warning.hidden&&x)warning.textContent="このモデルのXは "+x.min+"° ～ "+x.max+"° です。ここで作るキーは左右40°までです。元の全範囲を動かすにはStandRig本体で読み込んでください。";
  const saved=readHeadSetup(source);
  pending=saved?makeHeadPreset(saved,saved.shade,saved.scope):reuse??makeHeadPreset();
  scope.value=pending.scope;
  input("light").checked=pending.shade;
  if(saved){
    mapping.clear();
    for(const l of saved.layers)mapping.set(l.id,l.kind);
    if(saved.hairVersion!==2){
      for(const l of suggestHeadLayers(source)){
        if((saved.hairVersion?l.kind==="sideHair":isHeadHair(l.kind))&&!mapping.has(l.id))mapping.set(l.id,l.kind);
      }
    }
    invalidate(true);list();
  }else auto();
  pose(25,10);
  await fit(saved,pending);
  if(candidate&&(saved||reuse))el("status").prepend(saved?"調整を復元　／　":"プリセットを引き継ぎ　／　");
}
btn("fit").onclick=()=>work(()=>fit());btn("bake").onclick=()=>work(bake);
scope.onchange=()=>work(()=>fit(undefined,preset(),true));
btn("standard").onclick=()=>work(()=>fit(undefined,makeHeadPreset(),true));
btn("loadPreset").onclick=()=>input("presetFile").click();
input("presetFile").onchange=()=>work(async()=>{
  const file=input("presetFile").files?.[0];input("presetFile").value="";
  if(!file)return;
  if(file.size>65536)throw Error("プリセット用の小さなJSONファイルを選んでください。");
  let value:unknown;
  try{value=JSON.parse(await file.text());}catch{throw Error("プリセットのJSONを読み取れません。");}
  const settings=readHeadPreset(value);
  await fit(undefined,settings,true);
  el("status").prepend("設定を読み込み　／　");
});
async function openCurrent(){
  status("現在のモデルを取得中…");
  const a=await loadCurrent();
  await open(a.rig,a.revision);
}
btn("current").onclick=()=>work(openCurrent);
btn("example").onclick=()=>work(async()=>{wide=!wide;await open(sampleHead(wide));});
btn("open").onclick=()=>input("input").click();
input("input").onchange=()=>work(async()=>{
  const file=input("input").files?.[0];input("input").value="";if(!file)return;
  status("原画とパーツを読み込み中…");
  await open(/\.psd$/i.test(file.name)?await createRigFromPsdFile(file):parseModelFile(await file.text()));
});
for(const key of fitControls)input(key).oninput=()=>{
  if(!drawing)return;drawing.fit[key]=Number(input(key).value)/100;invalidate();sliders();needRender=true;
};
for(const key of [...placementControls,"lockCurve","farLockSetback",...hairVolumeKeys])input(key).onchange=()=>work(bake);
btn("volumeDefault").onclick=()=>work(async()=>{
  if(!drawing)return;
  Object.assign(drawing.fit,DEFAULT_HAIR_VOLUME);
  sliders();needRender=true;await bake();
});
btn("resetAxes").onclick=()=>work(async()=>{
  if(!drawing)return;
  const {yawPivotZ,pitchPivotY}=DEFAULT_HEAD_PLACEMENT;
  Object.assign(drawing.fit,{yawPivotZ,pitchPivotY});
  sliders();needRender=true;await bake();
});
input("smoothLocks").onchange=()=>work(async()=>{
  if(!drawing)return;
  drawing.fit.smoothLocks=input("smoothLocks").checked;
  needRender=true;await bake();
});
btn("undo").onclick=()=>{if(drawing&&initial){drawing.fit=structuredClone(initial);sliders();invalidate();needRender=true;}};
btn("points").onclick=()=>edit(!editing);
input("wire").onchange=()=>{needRender=true;};
input("light").onchange=()=>{invalidate();needRender=true;};
input("neck").onchange=input("sides").onchange=input("hair").onchange=input("all").onchange=()=>work(async()=>{await show(candidate??source);if(!candidate)el("version").textContent="生成前";});
function manual(x:number,y:number){pause();edit(false);pose(x,y);}
for(const [i,ch] of Array.from("↖↑↗←•→↙↓↘").entries()){
  const b=document.createElement("button"),x=(i%3-1)*40,y=(1-Math.floor(i/3))*30;
  b.textContent=ch;b.title="X "+x+"°　Y "+y+"°";b.setAttribute("aria-label",b.title);
  b.onclick=()=>manual(x,y);el("pad").append(b);poseButtons.push(b);
}
for(const v of ["yaw","pitch"])input(v).oninput=()=>manual(+input("yaw").value,+input("pitch").value);
btn("reset").onclick=()=>manual(0,0);
btn("animate").onclick=()=>{
  if(playing){pause();return;}
  edit(false);start=performance.now();playing=true;pressed("animate",true);btn("animate").textContent="Ⅱ　停止";
};
for(const canvas of [ref,out]){
  let active:{x:number;y:number;yaw:number;pitch:number;marker?:Marker}|undefined;
  const at=(e:PointerEvent)=>{
    const box=canvas.getBoundingClientRect(),size=Math.min(box.width,box.height);
    return {x:(e.clientX-box.left-box.width/2)/size+.5,y:(e.clientY-box.top-box.height/2)/size+.5};
  };
  canvas.onpointerdown=e=>{
    if(!drawing||busy||!e.isPrimary||e.button!==0)return;
    pause();const {x,y}=at(e);
    let marker:Marker|undefined;
    if(editing&&canvas===ref){
      const {fit,stage}=drawing;
      marker=markers.find(k=>Math.hypot((fit[k].x-stage.x)/stage.width-x,(fit[k].y-stage.y)/stage.height-y)<.05);
      if(!marker)return;
    }else edit(false);
    active={x,y,yaw:angle,pitch,marker};canvas.setPointerCapture(e.pointerId);
  };
  canvas.onlostpointercapture=()=>{active=undefined;};
  canvas.onpointermove=e=>{
    if(!drawing||busy||!active||!canvas.hasPointerCapture(e.pointerId))return;
    const {x,y}=at(e);
    if(!active.marker){pose(active.yaw+115*(x-active.x),active.pitch-92*(y-active.y));return;}
    const {fit,stage}=drawing,b=fit.box;
    fit[active.marker]={x:Math.max(b.x,Math.min(b.x+b.width,stage.x+x*stage.width)),y:Math.max(b.y,Math.min(b.y+b.height,stage.y+y*stage.height))};
    invalidate();sliders();needRender=true;
  };
}
function download(data:unknown,name:string){
  const a=document.createElement("a"),url=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:"application/json"}));
  a.href=url;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}
btn("savePreset").onclick=()=>download(preset(),"StandRig_頭部XY.head.json");
btn("head-qa").onclick=()=>{
  if (!candidate || !drawing) return;
  pause();
  openHeadXYQa(candidate,{generatedIds:drawing.layers.map(l=>l.id)});
};
btn("save").onclick=()=>{
  if(!candidate)return;
  const file=modelBundleVersion(candidate)===1?candidate:packModelBundle(createModelBundle(candidate));
  download(file,candidate.name.replace(/[\\/:*?"<>|]/g,"_")+"_頭部XY.srig");
};
const dialog=el<HTMLDialogElement>("confirm");
btn("apply").onclick=()=>work(async()=>{
  if(!candidate)return;
  const state=await context();
  if(revision&&revision!==state.revision)throw Error("現在のモデルが変更されました。書き出すか、モデルを読み直してください。");
  status("StandRigで保存前の検査を実行中…");
  await transfer(candidate,state.revision,false);
  checked=state.revision;el("details").textContent="現在　"+state.summary.name+"\n反映先　"+candidate.name+"　／　"+drawing!.layers.length+" パーツのXYを生成";
  status("保存前の検査に合格しました。");dialog.showModal();
});
btn("cancel").onclick=()=>dialog.close();
btn("commit").onclick=()=>work(async()=>{
  if(!candidate||!checked)return;
  dialog.close();status("チェックポイントを作成して保存中…");
  revision=await transfer(candidate,checked,true);
  checked=undefined;source=candidate;
  status("保存して再検査しました。");
  const a=document.createElement("a");a.href="/?focus=head";a.textContent="StandRigの編集画面で確認 ↗";el("status").append("　",a);
});
pose(25,10);requestAnimationFrame(tick);
void work(new URLSearchParams(location.search).get("model")==="current"?openCurrent:()=>open(sampleHead()));
