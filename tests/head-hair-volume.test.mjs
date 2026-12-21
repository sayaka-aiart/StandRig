// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { fitHairCap, hairSurface, ornamentMounts, classifyHeadHair } from "@standrig/core/headHair";
import { hairVolumeKeys } from "@standrig/core/headHairVolume";
import { applyHeadPreset, makeHeadPreset, readHeadPreset, inHeadScope } from "@standrig/core/headPreset";
import { anglesFor, bakeIllustrationHead, restoreHeadFit, readHeadSetup } from "@standrig/core/headTransfer";
import { fitIllustrationHead, createIllustrationHead, contourTransfer } from "@standrig/core/illustrationHead";
import { CUBISM_PARAMETERS } from "@standrig/core/parameters";
import { DEFAULT_TRANSFORM, RIG_SCHEMA_VERSION } from "@standrig/core/types";

const blank = Object.fromEntries(hairVolumeKeys.map(key => [key, 0]));
const parts = [
  ["face", "skin", 200, 140, 400, 500],
  ["cap", "crownHair", 150, 65, 500, 360],
  ["front", "frontHair", 165, 110, 465, 380],
  ["back", "backHair", 135, 110, 530, 650],
  ["knot", "tiedHair", 60, 232, 137, 708],
  ["pin", "ornament", 495, 250, 80, 52]
];
function fixture() {
  const rig = { schemaVersion:RIG_SCHEMA_VERSION, name:"Hair", stage:{width:800,height:980},
    parts:[], assets:[], parameters:structuredClone(CUBISM_PARAMETERS),
    metadata:{parameterConvention:"cubism"}, physics:{enabled:false,chains:[]} };
  const boxes = [], layers = [];
  for (const [id,kind,x,y,width,height] of parts) {
    const box = {x,y,width,height};
    rig.assets.push({id,name:id,type:"image",width,height});
    rig.parts.push({id,name:id,kind:"image",assetId:id,parentId:null,visible:true,drawOrder:layers.length,
      transform:{...DEFAULT_TRANSFORM,x,y,pivotX:0,pivotY:0}});
    if (kind.endsWith("Hair")) boxes.push({kind,box});
    layers.push({id,kind,...(kind==="ornament"?{mount:{x:535,y:276}}:{})});
  }
  const width=120,height=150,data=new Uint8Array(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    if(((x+.5)/60-1)**2+((y+.5)/75-1)**2<=1)data[4*(y*width+x)+3]=255;
  }
  const fit=fitIllustrationHead({width,height,data},{x:200,y:140,width:400,height:500});
  fit.hair=fitHairCap(fit.box,boxes);
  return {fit,rig,layers,boxes};
}
function projector(fit,yaw,pitch) {
  const head=createIllustrationHead(fit),mesh=head.mesh(),camera=head.camera(yaw,pitch);
  return hairSurface(fit,camera,contourTransfer(mesh)(mesh.points.map(camera)),yaw,pitch);
}
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const byId=(r,id)=>r.parts.find(p=>p.id===id);
const keys=(r,id)=>byId(r,id).artMesh.multiBindings[0].keyforms;

test("cap controls are dimensionless, validated and backward compatible",()=>{
  const {fit}=fixture(),fresh=makeHeadPreset();
  const legacy={...fresh};
  for(const key of hairVolumeKeys){
    delete legacy[key];
    assert.equal(fresh[key],1);
    for(const bad of [-.01,1.01,null,NaN,"0.6"])assert.throws(()=>readHeadPreset({...fresh,[key]:bad}));
  }
  assert.deepEqual(readHeadPreset(legacy),{...fresh,...blank});
  const p=makeHeadPreset({...fit,fringeTrim:.25,rearVolume:.69,crownPull:0});
  const other=applyHeadPreset({...fit,hair:{...fit.hair,radius:350}},p);
  assert.equal(other.hair.radius,350);
  assert.deepEqual(makeHeadPreset(other),p);
  assert.ok(!("hair" in p)&&!("mount" in p)&&!("ties" in p));
});

test("separate angular gains only affect their intended views on both sides",()=>{
  const {fit}=fixture();
  const points=[{x:400,y:220},{x:270,y:191},{x:525,y:168},{x:412,y:304}];
  for(const [yaw,pitch] of [[0,0],[40,0],[0,30],[0,-30],[40,30],[-40,30],[40,-30],[-40,-30]]){
    const full=projector(fit,yaw,pitch);
    for(const key of hairVolumeKeys){
      const reduced=projector({...fit,[key]:0},yaw,pitch);
      const delta=Math.max(...points.map(p=>distance(full(p,"frontHair"),reduced(p,"frontHair"))));
      const should=key==="capRoundness"?!!(yaw||pitch):key==="fringeTrim"?pitch>0:
        key==="rearVolume"?yaw!==0&&pitch<0:yaw!==0&&pitch>0;
      assert.equal(delta>1e-5,should,JSON.stringify({key,yaw,pitch,delta}));
    }
    if(!yaw)continue;
    const s=Math.sign(yaw);
    if(pitch<0){
      const p={x:400-s*88,y:185},old=projector({...fit,rearVolume:0},yaw,pitch);
      assert.ok((full(p,"crownHair").x-old(p,"crownHair").x)*s < -10);
      assert.ok(full(p,"crownHair").y<old(p,"crownHair").y);
    }
    if(pitch>0){
      const p={x:400+s*32,y:192},old=projector({...fit,crownPull:0},yaw,pitch);
      assert.ok((full(p,"frontHair").x-old(p,"frontHair").x)*s < -10);
    }
  }
});

test("tied hair uses the measured root without enlarging the cap, clips share a rigid mount",()=>{
  const {fit,boxes}=fixture();
  const {ties,...cap}=fit.hair;
  assert.deepEqual(cap,fitHairCap(fit.box,boxes.filter(b=>b.kind!=="tiedHair")));
  assert.ok(ties[0].x<cap.x&&ties[1].x>cap.x);
  assert.equal(classifyHeadHair({name:"a",id:"b",role:"hair-tail-left",roleStatus:"confirmed"},""),"tiedHair");
  assert.equal(classifyHeadHair({name:"リボン",id:"b"},"ツインテール"),undefined);
  assert.equal(inHeadScope("tiedHair","face"),false);
  const parts=[["pin",483,223,100,65],["bow",470,195,97,57],["other",211,222,76,67],["hat",319,7,341,191]];
  const mounts=ornamentMounts(cap,parts.map(([id,x,y,width,height])=>({id,box:{x,y,width,height}})));
  assert.equal(mounts.get("pin"),mounts.get("bow"));
  assert.notEqual(mounts.get("pin"),mounts.get("other"));
  assert.ok(!mounts.has("hat"));
  const mount=mounts.get("pin");
  for(const yaw of [-40,40])for(const pitch of [-30,0,30]){
    const surface=projector(fit,yaw,pitch);
    const clip=x=>surface({x,y:256},"frontHair",0,mount);
    const [a,b,c]=[500,520,540].map(clip);
    assert.ok(distance({x:(a.x+c.x)/2,y:(a.y+c.y)/2},b)<1e-8);
    assert.ok(distance(surface(ties[0],"tiedHair",-1),surface(ties[0],"backHair"))<.38*cap.radius);
  }
});

test("saved XY reopens without accumulating offsets, legacy setup and face-only scope keep their shape",()=>{
  const {rig,layers,fit}=fixture();
  const a=bakeIllustrationHead(rig,layers,{...fit,rearVolume:.73,crownPull:.32});
  assert.deepEqual(a.failed,[]);
  const s=readHeadSetup(a.rig);
  assert.equal(s.rearVolume,.73);
  assert.ok(s.layers.every(l=>!("mount" in l)));
  const b=bakeIllustrationHead(a.rig,layers,restoreHeadFit(fit,s));
  assert.deepEqual(b.failed,[]);
  for(const {id} of layers){
    const grid=keys(a.rig,id);
    assert.deepEqual(grid,keys(b.rig,id));
    const neutral=anglesFor(rig,0,0);
    assert.deepEqual(grid.find(k=>k.inputs.ParamAngleX===neutral.ParamAngleX&&k.inputs.ParamAngleY===neutral.ParamAngleY).offsets,[]);
  }
  const face=bakeIllustrationHead(a.rig,layers,fit,false,"face");
  for(const {id} of layers.slice(1))assert.deepEqual(keys(face.rig,id),keys(a.rig,id));
  const old=structuredClone(s);
  for(const key of hairVolumeKeys)delete old[key];
  const restored=restoreHeadFit(fit,old);
  for(const key of hairVolumeKeys)assert.equal(restored[key],0);
  const malformed=structuredClone(a.rig);
  malformed.metadata.illustrationHead.rearVolume=1.1;
  assert.equal(readHeadSetup(malformed),undefined);
  assert.ok(!rig.parts.some(p=>p.artMesh));
});

test("near temple restores measured overlap without moving the tip or filling an open hairline",()=>{
  const {fit}=fixture();
  const eye=(fit.leftEye.y+fit.rightEye.y)/2,cap=fit.hair;
  for(const sign of [-1,1]){
    const x=cap.x+sign*cap.radius;
    const edge=Array.from({length:16},(_,i)=>({x,y:eye-i*fit.box.height/55}));
    const guide={temple:x,cheek:x,tip:x,end:eye+fit.box.height*.4,edge};
    const withGuide=g=>({...fit,smoothLocks:true,hair:{...cap,sides:[g,g]}});
    const bare=withGuide({...guide,edge:[]}),measured=withGuide(guide);
    const pose=(f,yaw=-40*sign,pitch=30)=>projector(f,yaw,pitch);
    const root={x,y:eye},tip={x,y:guide.end};
    const sample=(f,p=root)=>pose(f)(p,"sideHair",sign);
    const a=sample(bare),b=sample(measured);
    assert.ok((b.x-a.x)*sign>0 && b.y>a.y);
    assert.deepEqual(sample(bare,tip),sample(measured,tip));
    const open=withGuide({...guide,edge:edge.map(p=>({...p,x:cap.x}))});
    assert.deepEqual(sample(open),a);
    assert.deepEqual(pose(measured,0,0)(root,"sideHair",sign),pose(bare,0,0)(root,"sideHair",sign));
    assert.deepEqual(pose(measured)(root,"frontHair"),pose(bare)(root,"frontHair"));
  }
});
