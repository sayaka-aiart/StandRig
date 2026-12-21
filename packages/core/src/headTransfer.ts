// SPDX-License-Identifier: Apache-2.0
import { hairVolume, type HairVolume } from "./headHairVolume.js";
import { JAW_DETAIL_LAYER } from "./headNeck.js";
import { fitProjectedMesh } from "./headMeshFit.js";
import {headPlacement,type HeadPlacement} from "./headPlacement.js";
import {DEFAULT_FAR_LOCK_SETBACK,classifyHeadHair,hairSurface,isHeadHair} from "./headHair.js";
import {headScopes,inHeadScope,makeHeadPreset,validHeadShape,type HeadScope} from "./headPreset.js";
import { encodeDataUrl } from "./assetManifest.js";
import { createBlankRgba,encodePng } from "./png.js";
import { createRectArtMesh } from "./artMesh.js";
import { auditRigArtMeshDistortion } from "./artMeshDistortion.js";
import { frameAt, inverseDelta, projector } from "./depthProjection.js";
import { geometryPart } from "./geometryCandidates.js";
import { defaultParameterValues, facePitchUpSign, mouthOpenParameterForRig, parameterDefinitionsForRig } from "./parameters.js";
import { EvaluationCache, withEvaluationCache } from "./evaluationCache.js";
import { center, contourTransfer, createIllustrationHead, HEAD_GRID, type Box, type HeadAttachment, type HeadFit, type Point } from "./illustrationHead.js";
import type { RigArtMesh, RigArtMeshMultiBinding, RigDocument, RigPart, RigContourShade } from "./types.js";

export interface HeadLayer { id:string; kind:HeadAttachment; crop?:Box; mount?:Point }
export const HEAD_LAYER="standrig.head.projected.v1";
export const anglesFor=(rig:RigDocument,yaw:number,pitch:number)=>({ParamAngleX:yaw,ParamAngleY:facePitchUpSign(rig)*pitch});
const {min,max,abs,hypot}=Math;
const round=(v:number)=>Math.round(v*1e5)/1e5;

const markers=["leftEye","rightEye","nose","mouth"] as const;
const kinds:HeadAttachment[]=["skin","outline","eye","brow","nose","mouth","face","ear","frontHair","crownHair","backHair","sideHair","tiedHair","ornament"];
export interface HeadSetup extends HeadPlacement, Partial<HairVolume> {
  version:1;
  shade:boolean;
  hairVersion?:1|2;
  /** Full assignment is retained when only part of it is being generated. */
  scope?:HeadScope;
  farLockSetback?:number;
  smoothLocks?:boolean;
  lockCurve?:number;
  layers:Pick<HeadLayer,"kind"|"id">[];
  markers:Record<typeof markers[number],Point>;
  depth:number;
  noseDepth:number;
  jaw:number;
}

/** Only material registrations are persisted. Re-measure the actual skin
 * on load so a different stage size or a moved parent still works. */
function headSetup(layers:HeadLayer[],fit:HeadFit,shade:boolean,scope:HeadScope):HeadSetup{
  const {box,depth,noseDepth,jaw}=fit,points={} as HeadSetup["markers"];
  for(const key of markers)points[key]={x:(fit[key].x-box.x)/box.width,y:(fit[key].y-box.y)/box.height};
  return {version:1,shade,hairVersion:2,scope,...headPlacement(fit),...hairVolume(fit),
    ...(layers.some(l=>l.kind==="sideHair")?{
      farLockSetback:fit.farLockSetback??DEFAULT_FAR_LOCK_SETBACK,smoothLocks:fit.smoothLocks!==false,lockCurve:fit.lockCurve??1
    }:{}),
    layers:layers.map(({id,kind})=>({id,kind})),markers:points,depth,noseDepth,jaw};
}
export function readHeadSetup(rig:RigDocument):HeadSetup|undefined{
  const s=rig.metadata?.illustrationHead as HeadSetup|undefined;
  if(s?.version!==1||typeof s.shade!=="boolean"||!Array.isArray(s.layers)||!s.markers)return;
  const ids=new Set(rig.parts.filter(p=>p.kind==="image").map(p=>p.id));
  if(!s.layers.every(l=>l&&ids.delete(l.id)&&kinds.includes(l.kind))||s.layers.filter(l=>l.kind==="skin").length!==1)return;
  const inRange=(n:number,a=0,b=1)=>Number.isFinite(n)&&n>=a&&n<=b;
  if(s.scope!==undefined&&!headScopes.includes(s.scope))return;
  if(!validHeadShape(makeHeadPreset(s)))return;
  if(!markers.every(k=>inRange(s.markers[k]?.x)&&inRange(s.markers[k]?.y)))return;
  return s;
}
export function restoreHeadFit(auto:HeadFit,s:HeadSetup):HeadFit{
  const {box}=auto,fit={...auto,...headPlacement(s),...hairVolume(s,s.layers.some(l=>isHeadHair(l.kind)||l.kind==="ornament")),depth:s.depth,noseDepth:s.noseDepth,jaw:s.jaw};
  // Preserve already baked side locks when opening a pre-control file.
  // A fresh fit or an older registration without sides uses the new profile.
  if(s.layers.some(l=>l.kind==="sideHair")){
    fit.farLockSetback=s.farLockSetback??0;
    fit.smoothLocks=s.smoothLocks??false;
    fit.lockCurve=s.lockCurve??0;
  }
  for(const key of markers)fit[key]={x:box.x+s.markers[key].x*box.width,y:box.y+s.markers[key].y*box.height};
  return fit;
}

export function suggestHeadLayers(rig:RigDocument):HeadLayer[]{
  const scored:{id:string;kind:HeadAttachment;score:number}[]=[];
  const parts=new Map(rig.parts.map(p=>[p.id,p])),assets=new Map(rig.assets.map(a=>[a.id,a]));
  for(const p of rig.parts){
    if(p.kind!=="image"||p.locked||p.artMesh?.enabled===false||!p.assetId||!p.visible)continue;
    let parent=p.parentId,context="",hidden=false;
    const seen=new Set<string>();
    while(parent&&!seen.has(parent)){
      seen.add(parent);
      const q=parts.get(parent);
      if(!q||!q.visible||q.locked){hidden=true;break;}
      context+=" "+q.name;
      parent=q.parentId;
    }
    if(hidden)continue;
    const name=(p.name+" "+p.id).normalize("NFKC").toLowerCase(),role=p.role??"unknown";
    // Auxiliary repair patches drawn only under their original XY poses
    // cannot be registered from neutral artwork.
    if(/jaw.?shade|chin.?repair|頬の輪郭の補い|耳の付け根|auricle-root|ear-helix|横向きで見える耳/.test(name)&&
      (p.bindings?.some(b=>b.property==="opacity"&&/^ParamAngle[XY]$/.test(b.parameter))||
       p.multiBindings?.some(b=>b.property==="opacity"&&b.parameters.includes("ParamAngleX"))))continue;
    // A confirmed eye or mouth may be a nameless highlight in a mixed
    // PSD group. Keep that registration ahead of path-based guesses.
    if(p.roleStatus==="confirmed"){
      const known=role.startsWith("eye-")?"eye":role.startsWith("brow-")?"brow":role==="mouth"?"mouth":undefined;
      if(known){scored.push({id:p.id,kind:known,score:0});continue;}
    }
    const hair=classifyHeadHair(p,context);
    if(hair){scored.push({id:p.id,kind:hair,score:0});continue;}
    if(/hair|髪|前髪|毛束|もみあげ|bangs|fringe|ribbon|リボン|earring|結び目|縫い目|腰|履き口|靴|leg[srl_-]|foot|襟|袖|手首|手袋|足首|肩口|袖口|スカート|ブーツ|ベルト|knot|boots|skirt|waist|belt|耳飾|ピアス|イヤリング|neck|首|体|body|胴|collar|服|衣装|肩|torso|occlusion|遮蔽|profile-|mandible-shadow|key-shadow|耳の影|ear-(shadow|lit|depth)|jawedge|jawlight/.test(name)||
       /^(hair|neck|torso|clothing|accessory|soft-tissue)/.test(role))continue;
    const classify=(s:string):HeadAttachment|undefined=>{
      if(/眉|brow/.test(s)&&!/lash|まつげ|睫/.test(s))return "brow";
      if(/目|瞳|虹彩|二重線|眼|睫|まつげ|まつ毛|マツゲ|ハイライト.*瞳|eye|iris|pupil|sclera|lash/.test(s))return "eye";
      if(/口|唇|歯|舌|mouth|lips?|teeth|tongue/.test(s))return "mouth";
      if(/鼻|nose/.test(s))return "nose";
      if(/耳|(?:^|[ _-])ear(?:l|r|left|right)?(?:$|[ _-])|auricle/.test(s))return "ear";
      if(/頬|ほほ|チーク|そばかす|blush|cheek|freckle/.test(s))return "face";
      if(/輪郭線|顔線|顔.*線画|face.?base.?line|顔.*影|skin-line|face.?line|顔.*光|顔.*赤|face.?tone/.test(s))return "outline";
    };
    const label=p.name.normalize("NFKC").toLowerCase();
    const folder=context.normalize("NFKC").toLowerCase();
    const baseName=/顔(ベース|肌|下地|素体)|face[-_ ]?(base|skin)|head[-_ ]?skin/;
    const specific=classify(label)??(baseName.test(label)?"skin":classify(name));
    let kind:HeadAttachment|undefined=specific;
    if(!kind){
      if(role.startsWith("eye-"))kind="eye";
      else if(role.startsWith("brow-"))kind="brow";
      else if(role==="mouth")kind="mouth";
      else if(role==="face")kind="skin";
      else {
        // PSD ids contain the whole Latin path but can drop the Japanese
        // folder name. Check e.g. Face / 左目 / 光 before matching "face".
        kind=classify(folder);
        if(!kind&&role==="face-feature")kind="face";
        if(!kind&&!/shadow|shade|mask|expr|マスク/.test(name)&&
          (/顔|輪郭|face[-_ ]?(base|skin)|head[-_ ]?skin|\bface\b/.test(name)||
           /顔|\bface\b/.test(folder)&&/肌|下地|素体|^skin$|^base$/.test(label)))kind="skin";
      }
    }
    if(!kind)continue;
    const a=assets.get(p.assetId);
    const priority=baseName.test(name)?4:role==="face"?2:1;
    scored.push({id:p.id,kind,score:(a?.width??1)*(a?.height??1)*priority});
  }
  const skin=scored.filter(t=>t.kind==="skin").sort((a,b)=>b.score-a.score)[0];
  return scored.map(({id,kind})=>({id,kind:kind==="skin"&&id!==skin?.id?"outline":kind}));
}
function initialMesh(w:number,h:number,{kind,crop}:HeadLayer){
  const skin=kind==="skin"||kind==="outline",hair=isHeadHair(kind)||kind==="ornament";
  const grid=createRectArtMesh(w,h,{preset:skin?"outline":kind==="eye"?"eye":kind==="mouth"?"mouth":"face-feature",
    columns:skin||hair?16:kind==="eye"?9:5,rows:skin||hair?16:kind==="eye"?6:kind==="face"?10:4});
  if(crop){
    const x=max(0,Math.floor(crop.x)-2),y=max(0,Math.floor(crop.y)-2);
    const width=min(w,Math.ceil(crop.x+crop.width)+2)-x,height=min(h,Math.ceil(crop.y+crop.height)+2)-y;
    if(!(width>0&&height>0))throw Error("透明部分の範囲を確認してください。");
    for(const v of grid.vertices){
      v.x=x+v.u*width;v.y=y+v.v*height;v.u=v.x/w;v.v=v.y/h;
    }
    grid.generator.alphaBounds={left:x,top:y,width,height};
  }
  return grid;
}

/** Only an unchanged, tool-generated rectangle can be measured as raw ink.
 * Keep authored silhouettes, edited UVs and additional deformation layers. */
export function isPlainHeadGrid(m:RigArtMesh,w:number,h:number,layer:HeadLayer){
  if(!m.enabled||!layer.crop||m.skinning||m.bindings?.length||m.blendShapes?.length||
     !m.multiBindings?.length||m.multiBindings[0].layerId!==HEAD_LAYER||m.multiBindings.slice(1).some(b=>b.layerId!==JAW_DETAIL_LAYER))return false;
  const neutral=m.multiBindings[0].keyforms.find(k=>k.inputs.ParamAngleX===0&&k.inputs.ParamAngleY===0);
  if(!neutral||neutral.offsets.length)return false;
  const base=initialMesh(w,h,layer);
  return m.triangles.length===base.triangles.length&&m.triangles.every((v,i)=>v===base.triangles[i])&&
    m.vertices.length===base.vertices.length&&m.vertices.every(({x,y,u,v},i)=>{
      const p=base.vertices[i];return p.x===x&&p.y===y&&p.u===u&&p.v===v;
    });
}

// A separated cheek overlay can contain fragments of the outline. Fade
// those fragments on an independent matte that follows the cheek, keeping
// the original layer and mesh UVs intact. Never replace an authored mask.
function cheekMatte(rig:RigDocument,part:RigPart,fit:HeadFit,neutral:ReturnType<typeof frameAt>,fresh:boolean){
  const tag=HEAD_LAYER+".matte",mesh=part.artMesh!;
  if(part.rasterMaskPartId){
    const i=rig.parts.findIndex(p=>p.id===part.rasterMaskPartId&&p.tags?.includes(tag));
    if(i<0)return;
    const mask=rig.parts[i];
    if(mask.locked||!mask.artMesh||mask.artMesh.vertices.length!==mesh.vertices.length)return;
    const prev=mask.artMesh.multiBindings??[];
    const bindings=[...prev.filter(g=>g.layerId!==HEAD_LAYER),structuredClone(mesh.multiBindings!.find(g=>g.layerId===HEAD_LAYER)!)];
    rig.parts[i]={...mask,artMesh:{...mask.artMesh,multiBindings:bindings}};
    return;
  }
  if(!fresh||part.clip||part.clippingBaseId||part.blendMode!=="multiply"||part.warp||part.deformerId)return;
  const asset=rig.assets.find(a=>a.id===part.assetId)!,width=asset.width!,height=asset.height!;
  if(width*height>4_000_000)return;
  const view=projector(rig,part,neutral),{box,rows}=fit;
  const v=view.vertices[0],a=view.project(v),b=view.project({...v,x:v.x+width}),c=view.project({...v,y:v.y+height});
  if(abs(a.y-b.y)>.01||abs(a.x-c.x)>.01||b.x<=a.x||c.y<=a.y)return;
  const sx=(b.x-a.x)/width,sy=(c.y-a.y)/height;
  const bitmap=createBlankRgba(width,height,[255,255,255,255]);
  let needsMask=false;
  for(let y=0;y<height;y++){
    const k=Math.floor((a.y+(y+.5-v.y)*sy-box.y)/box.height*rows.length);
    if(k<0||k>=rows.length)continue;
    for(let x=0;x<width;x++){
      const px=a.x+(x+.5-v.x)*sx,d=min(px-rows[k][0],rows[k][1]-px)/box.width;
      const t=max(0,min(1,(d-.014)/.084));
      if(t<1)bitmap.data[(y*width+x)*4+3]=Math.round(255*t*t*(3-2*t));
      if(d<.018)needsMask=true;
    }
  }
  if(!needsMask)return;
  const id="head-matte-"+part.id,assetId=id+"-asset",name=part.name+"・輪郭ぼかし";
  if(rig.parts.some(p=>p.id===id)||rig.assets.some(a=>a.id===assetId))return;
  rig.assets.push({id:assetId,name,width,height,type:"image",src:encodeDataUrl("image/png",encodePng(bitmap))});
  rig.parts.push({id,assetId,name,kind:"image",parentId:part.parentId,visible:false,drawOrder:part.drawOrder-.01,
    transform:{...part.transform,opacity:1},tags:[tag],artMesh:structuredClone(mesh)});
  part.rasterMaskPartId=id;
}

// Fit the residual in the posed frame, then evaluate that affine field on
// the original material UVs so the turn follows any authored expressions.
// This avoids extrapolating a sharp tangent across a very thin closed lash.
function surfaceResidual(rest:Point[],current:Point[],fitted:Point[]){
  const mean=(a:Point[])=>a.reduce((m,p)=>({x:m.x+p.x/a.length,y:m.y+p.y/a.length}),{x:0,y:0});
  const c=mean(current),d=mean(fitted);
  let xx=1e-6,xy=0,yy=1e-6,ux=0,uy=0,vx=0,vy=0;
  current.forEach((p,i)=>{
    const x=p.x-c.x,y=p.y-c.y,u=fitted[i].x-d.x-x,v=fitted[i].y-d.y-y;
    xx+=x*x;xy+=x*y;yy+=y*y;ux+=u*x;uy+=u*y;vx+=v*x;vy+=v*y;
  });
  const det=xx*yy-xy*xy,a=(ux*yy-uy*xy)/det,b=(uy*xx-ux*xy)/det;
  const e=(vx*yy-vy*xy)/det,f=(vy*xx-vx*xy)/det;
  const gain=min(1,.53/(hypot(a,b,e,f)||1e-12));
  return rest.map(p=>({x:d.x-c.x+gain*(a*(p.x-c.x)+b*(p.y-c.y)),y:d.y-c.y+gain*(e*(p.x-c.x)+f*(p.y-c.y))}));
}
function prepare(original:RigDocument,layers:HeadLayer[]){
  const byId=new Map(layers.map(l=>[l.id,l]));
  const rig:RigDocument={...original,assets:[...original.assets],parts:original.parts.map(p=>byId.has(p.id)?structuredClone(p):p),parameters:structuredClone(original.parameters)};
  for(const [id,limit] of [["ParamAngleX",40],["ParamAngleY",30]] as const){
    let d=rig.parameters.find(a=>a.id===id);
    if(!d){d=structuredClone(parameterDefinitionsForRig(rig).find(a=>a.id===id)!);rig.parameters.push(d);}
    if(d.default!==0)throw Error(id+" の基準値を0にしてください。");
    d.min=min(-limit,d.min);d.max=max(limit,d.max);
  }
  for(const p of rig.parts){
    const l=byId.get(p.id);if(!l)continue;
    const asset=rig.assets.find(a=>a.id===p.assetId);
    if(!asset?.width||!asset.height||p.locked||p.artMesh?.enabled===false)throw Error("画像・ロック・メッシュを確認してください　"+p.name);
    if(!p.artMesh)p.artMesh=initialMesh(asset.width,asset.height,l);
    const m=p.artMesh;
    // Project against the uncorrected skin. Restore the separate jaw pass after fitting.
    m.multiBindings=(m.multiBindings??[]).filter(b=>b.layerId!==HEAD_LAYER&&b.layerId!==JAW_DETAIL_LAYER);
    if(m.bindings?.some(b=>b.composition==="surface")||m.blendShapes?.some(b=>b.additive===false))
      throw Error("合成済みの表面変形があります。保護するパーツを対象外にしてください　"+p.name);
  }
  return rig;
}

const generatedShade:RigContourShade={
  profile:"cheek",color:"#a46061",width:.10,strength:.24,axisStrength:.75,
  yawParameter:"ParamAngleX",pitchParameter:"ParamAngleY",maxYaw:40,maxPitch:30,upShadowStrength:.50
};
function applyShade(part:RigPart,enabled:boolean){
  const tag=HEAD_LAYER+".shade";
  const own=part.tags?.includes(tag)&&JSON.stringify(part.contourShade)===JSON.stringify(generatedShade);
  if(enabled&&!part.contourShade){
    part.contourShade={...generatedShade};
    part.tags=Array.from(new Set([...(part.tags??[]),tag]));
  }else if(!enabled&&own){
    delete part.contourShade;
    part.tags=part.tags?.filter(t=>t!==tag);
  }
}

export function bakeIllustrationHead(original:RigDocument,assigned:HeadLayer[],fit:HeadFit,shade=false,scope:HeadScope="all") {
  if(!headScopes.includes(scope)||!validHeadShape(makeHeadPreset(fit)))throw Error("頭部XYの生成範囲または立体の設定値を確認してください。");
  const images=new Set(original.parts.filter(p=>p.kind==="image").map(p=>p.id));
  if(assigned.filter(l=>l.kind==="skin").length!==1||!assigned.every(l=>images.delete(l.id)&&kinds.includes(l.kind)))
    throw Error("顔ベースを1枚選び、パーツの割り当てを確認してください。");
  const layers=assigned.filter(l=>inHeadScope(l.kind,scope));
  const rig=prepare(original,layers),df=defaultParameterValues(rig);
  const head=createIllustrationHead(fit),shell=head.mesh(),silhouette=contourTransfer(shell);
  const neutral=frameAt(rig,df);
  const openId=mouthOpenParameterForRig(rig);
  const openMax=parameterDefinitionsForRig(rig).find(p=>p.id===openId)?.max??df[openId];
  const openValues={...df,[openId]:openMax};
  let openRest:ReturnType<typeof frameAt>|undefined;
  const plans=layers.map(layer=>{
    const {part,mesh,fixed}=geometryPart(rig,layer.id);
    if(fixed.size===mesh.vertices.length)throw Error("すべての頂点が固定されています　"+part.name);
    // A hidden mouth interior may be vertically compressed while closed.
    // Inverting that scale would magnify the head offset when the mouth opens.
    let reference=neutral;
    if(layer.kind==="mouth"&&openMax>df[openId]&&neutral.parts.get(part.id)?.opacity===0&&
        part.bindings?.some(b=>b.parameter===openId&&(b.property==="scaleY"||b.property==="scaleX"))){
      openRest??=frameAt(rig,openValues);
      if((openRest.parts.get(part.id)?.opacity??0)>0)reference=openRest;
    }
    const rest=projector(rig,part,reference);
    const points=rest.vertices.map(v=>head.bind(rest.project(v),layer.kind));
    const grid:RigArtMeshMultiBinding={layerId:HEAD_LAYER,parameters:["ParamAngleX","ParamAngleY"],interpolation:"linear",additive:true,keyforms:[]};
    if(mesh.multiBindings?.some(b=>b.composition==="surface")){
      if(fixed.size)throw Error("固定頂点を含む合成済みパーツです　"+part.name);
      grid.composition="surface";
    }else if(!fixed.size&&(layer.kind==="eye"||layer.kind==="brow"||layer.kind==="mouth")){
      // A blink or mouth shape moves the material before the turn. Adding a
      // second displacement at the original vertex can fold a closed eyelid.
      const expression=(id:string)=>id!=="ParamAngleX"&&id!=="ParamAngleY";
      if(mesh.bindings?.some(b=>expression(b.parameter))||mesh.blendShapes?.some(b=>expression(b.parameter))||
          mesh.multiBindings?.some(b=>b.parameters.some(expression)))grid.composition="surface";
    }
    let half=0;
    if((layer.kind==="sideHair"||layer.kind==="tiedHair")&&fit.hair){
      const {x,radius}=fit.hair;
      // Allow a small overlap at the parting. Layers spanning both
      // temples use the same continuous field as the 3D view.
      if(points.every(p=>p.x>=x-.06*radius))half=1;
      else if(points.every(p=>p.x<=x+.06*radius))half=-1;
    }
    return {layer,part,mesh,points,grid,fixed,half,open:reference!==neutral};
  });
  // Read every frame from the unmodified source. Never feed one pose's
  // correction back into the following pose, or into a subsequent re-fit.
  for(const {yaw,pitch} of HEAD_GRID){
    const inputs=anglesFor(rig,yaw,pitch),frame=frameAt(rig,{...df,...inputs});
    const project=head.camera(yaw,pitch),outline=silhouette(head.outlinePoints(shell.points.map(project),yaw,pitch));
    const cap=hairSurface(fit,project,outline,yaw,pitch);
    let openFrame:ReturnType<typeof frameAt>|undefined;
    for(const {layer,part,mesh,points,grid,fixed,half,open} of plans){
      if(!yaw&&!pitch){grid.keyforms.push({inputs,offsets:[]});continue;}
      const posed=open?(openFrame??=frameAt(rig,{...openValues,...inputs})):frame;
      const view=projector(rig,part,posed);
      const goals=view.vertices.map((v,i)=>{
        if(fixed.has(v.id))return {x:v.x,y:v.y};
        const pt=points[i];
        let aim:Point=layer.kind==="skin"||layer.kind==="outline"?outline(pt):project(pt);
        if(layer.kind==="eye"||layer.kind==="brow")aim=project(head.lashPlane(pt,yaw));
        if(isHeadHair(layer.kind))aim=cap(pt,layer.kind,half);
        if(layer.kind==="ornament")aim=cap(pt,"frontHair",half,layer.mount);
        const delta=inverseDelta(v,view.project,aim,view.sharedWarpMatrix);
        return {x:v.x+delta.x,y:v.y+delta.y};
      });
      const current=view.vertices;
      // Wide, shallow cheek overlays need more relaxation passes at full depth.
      // The solver still exits early as soon as every triangle is in bounds.
      const fitted=fitProjectedMesh(mesh,goals,grid.composition==="surface"?current:mesh.vertices,fixed,
        layer.kind==="face"?220:undefined);
      const delta=grid.composition==="surface"?surfaceResidual(mesh.vertices,current,fitted)
        :fitted.map((p,i)=>({x:p.x-current[i].x,y:p.y-current[i].y}));
      const offsets=current.map((v,i)=>({vertexId:v.id,x:round(delta[i].x),y:round(delta[i].y)}))
        .filter(v=>!fixed.has(v.vertexId)&&(v.x!==0||v.y!==0));
      if(offsets.some(v=>!Number.isFinite(v.x)||!Number.isFinite(v.y)))throw Error("投影できない頂点があります　"+part.name);
      grid.keyforms.push({inputs,offsets});
    }
  }
  const skin=layers.find(l=>l.kind==="skin")!;
  for(const {part,mesh,grid,layer} of plans){
    mesh.multiBindings!.push(grid);
    const detail=original.parts.find(p=>p.id===part.id)?.artMesh?.multiBindings?.find(b=>b.layerId===JAW_DETAIL_LAYER);
    if(detail)mesh.multiBindings!.push(structuredClone(detail));
    if(layer.kind==="skin")applyShade(part,shade);
    if(layer.kind==="ear"&&!part.drawOrderBinding){
      const avg=plans.find(p=>p.part===part)!.points;
      const sign=avg.reduce((a,v)=>a+v.x,0)/avg.length<center(fit.box).x?1:-1;
      const skinOrder=rig.parts.find(p=>p.id===skin.id)!.drawOrder;
      if(part.drawOrder<skinOrder){
        const base=rig.parts.find(p=>p.id===skin.id)!;
        const parent=rig.parts.find(p=>p.id===part.parentId),face=rig.parts.find(p=>p.id===base.parentId);
        // PSD folders sort their own children. A selected ear may move between
        // two equivalent, unanimated pass-through folders only.
        const plain=(p:RigPart)=>p.compositing==="pass-through"&&p.visible&&!p.bindings?.length&&!p.multiBindings?.length&&
          !p.deformerId&&!p.warp&&!p.clip&&!p.rasterMaskPartId&&!p.locked&&p.transform.opacity===1;
        if(parent&&face&&parent.parentId===face.parentId&&plain(parent)&&plain(face)&&!part.clippingBaseId&&
          JSON.stringify(parent.transform)===JSON.stringify(face.transform)&&!rig.parts.some(p=>p.clippingBaseId===part.id))part.parentId=face.id;
        if(!part.bindings?.some(b=>b.parameter==="ParamAngleX"&&b.property==="opacity")){
          (part.bindings??=[]).push({parameter:"ParamAngleX",property:"opacity",composition:"multiply",interpolation:"linear",
            keys:[{input:-36*sign,value:0},{input:-23*sign,value:1},{input:0,value:1}].sort((a,b)=>a.input-b.input)});
        }
        const order=max(...plans.filter(x=>x.layer.kind==="skin"||x.layer.kind==="outline").map(x=>x.part.drawOrder))+.25;
        part.drawOrderBinding={parameters:["ParamAngleX"],keyforms:[-40,-16,0,16,40].map(x=>({inputs:{ParamAngleX:x},value:x*sign>=16?order:part.drawOrder}))};
      }
    }
    if(layer.kind==="face")cheekMatte(rig,part,fit,neutral,!original.parts.find(p=>p.id===part.id)?.artMesh);
    // Preserve PSD clipping stacks, existing masks and all expression keys.
    if(!part.clip&&!part.clippingBaseId&&(!part.rasterMaskPartId||rig.parts.some(p=>p.id===part.rasterMaskPartId&&p.tags?.includes(HEAD_LAYER+".matte")))&&["eye","brow","mouth","nose","face"].includes(layer.kind)){
      part.clip={mode:"alpha",maskPartId:skin.id,maskOpacity:"ignore"};
    }
  }
  const selected={...rig,parts:plans.map(x=>x.part)};
  const failed:{yaw:number;pitch:number;parts:string[];worst:ReturnType<typeof auditRigArtMeshDistortion>["violations"][number]}[]=[];
  withEvaluationCache(new EvaluationCache(),()=>{
    for(let yaw=-40;yaw<=40;yaw+=10)for(let pitch=-30;pitch<=30;pitch+=7.5){
      const a=auditRigArtMeshDistortion(selected,{...df,...anglesFor(rig,yaw,pitch)});
      if(!a.pass)failed.push({yaw,pitch,parts:[...new Set(a.violations.map(v=>v.partId))],worst:a.violations[0]});
    }
  });
  rig.metadata={...rig.metadata,illustrationHead:headSetup(assigned,fit,shade,scope)};
  return {rig,failed,vertices:plans.reduce((n,p)=>n+p.mesh.vertices.length,0),fixed:plans.reduce((n,p)=>n+p.fixed.size,0),poses:HEAD_GRID.length};
}
