// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { makeHeadPreset,readHeadPreset,applyHeadPreset } from "@standrig/core/headPreset";
import { headAxes } from "@standrig/core/headPlacement";
import assert from "node:assert/strict";
import { createRectArtMesh,resolveArtMesh } from "@standrig/core/artMesh";
import { classifyHeadHair,fitHairCap,hairSurface,isHeadHair,measureSideLocks } from "@standrig/core/headHair";
import { auditHeadXY } from "@standrig/core/headXYQa";
import { auditRigArtMeshDistortion } from "@standrig/core/artMeshDistortion";
import { frameAt,inverseDelta,projector } from "@standrig/core/depthProjection";
import { HEAD_GRID,contourTransfer,createIllustrationHead,fitIllustrationHead } from "@standrig/core/illustrationHead";
import { HEAD_LAYER,anglesFor,bakeIllustrationHead,isPlainHeadGrid,readHeadSetup,restoreHeadFit,suggestHeadLayers } from "@standrig/core/headTransfer";
import { CUBISM_PARAMETERS,defaultParameterValues } from "@standrig/core/parameters";
import { DEFAULT_TRANSFORM,RIG_SCHEMA_VERSION } from "@standrig/core/types";

const rect={x:80,y:20,width:640,height:800};
function mask(rx=115){
  const width=320,height=400,data=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    if(((x+.5-160)/rx)**2+((y+.5-200)/160)**2<=1)data[4*(x+y*width)+3]=255;
  }
  return {width,height,data};
}
const landmarks={eye:[{x:280,y:488},{x:512,y:491}],mouth:[{x:405,y:635}],nose:[{x:400,y:554}]};
const illustration=()=>fitIllustrationHead(mask(),rect,landmarks);
function model(){
  const r={schemaVersion:RIG_SCHEMA_VERSION,name:"Fixture",stage:{width:800,height:850},parts:[],assets:[],
    parameters:structuredClone(CUBISM_PARAMETERS),metadata:{parameterConvention:"cubism",notes:"retain"},physics:{enabled:false,chains:[]}};
  r.parts.push({id:"root",kind:"group",name:"Head",visible:true,parentId:null,drawOrder:0,transform:{...DEFAULT_TRANSFORM},
    bindings:[{parameter:"ParamAngleX",property:"x",additive:true,keys:[{input:-40,value:-28},{input:0,value:0},{input:40,value:28}]}]});
  function add(id,name,x,y,width,height){
    r.assets.push({id,name,width,height,type:"image"});
    r.parts.push({id,name,kind:"image",assetId:id,parentId:"root",visible:true,drawOrder:r.parts.length,
      transform:{...DEFAULT_TRANSFORM,x,y,pivotX:0,pivotY:0}});
  }
  add("ear","右耳",133,430,76,122);
  add("skin","顔ベース",80,20,640,800);
  add("eye","まつ毛",210,430,160,124);
  add("lip","口",350,600,100,64);
  add("nose","鼻",392,546,16,16);
  add("tail","ツインテール・結び髪",250,210,300,250);
  add("leg","履き口の奥",30,740,60,40);
  add("knot","結び目",0,0,100,100);
  return r;
}
const get=(r,id)=>r.parts.find(p=>p.id===id);
function layers(r){
  const a=suggestHeadLayers(r);
  a.find(l=>l.kind==="skin").crop={x:90,y:80,width:460,height:640};
  return a;
}
const projected=(r,id)=>get(r,id).artMesh.multiBindings.filter(b=>b.layerId===HEAD_LAYER);

test("head transfer recovers a shared warp inverse when local steps oscillate across grid cells",()=>{
  const rig=model(), part=get(rig,"eye");
  part.deformerId="turn";
  part.artMesh=createRectArtMesh(160,124,{preset:"eye",columns:4,rows:4});
  // Three adjacent cells map x = 0, 10, 20, 30 to 0, 4, 16, 20.
  // Full Newton steps for a target of 10 alternate between 25 and 5.
  const controlPoints=[0,1].flatMap(row=>[0,-6,-4,-10].map((offsetX,column)=>({
    id:row+"-"+column,row,column,offsetX,offsetY:0,enabled:true
  })));
  rig.deformers=[{id:"turn",name:"Turn",kind:"warp",parentId:null,visible:true,origin:{x:0,y:0},
    transform:{...DEFAULT_TRANSFORM},sharedWarp:{version:1,enabled:true,controlPoints,
      bounds:{left:210,top:430,width:30,height:124},grid:{columns:3,rows:1}}}];
  const view=projector(rig,part,frameAt(rig,defaultParameterValues(rig)));
  const v=view.vertices[0],goal={x:220,y:430};
  assert.throws(()=>inverseDelta(v,view.project,goal),/could not be inverted/);
  const delta=inverseDelta(v,view.project,goal,view.sharedWarpMatrix);
  const p=view.project({...v,x:v.x+delta.x,y:v.y+delta.y});
  assert.ok(Math.hypot(p.x-goal.x,p.y-goal.y)<1e-5);
  assert.ok(Math.abs(delta.x-15)<1e-5);
  assert.throws(()=>inverseDelta(v,()=>({x:0,y:0}),goal,view.sharedWarpMatrix),/could not be inverted/);
});

test("PSD iris and lid crease layers follow the eye even without a role or folder",()=>{
  const rig=model();
  for(const [i,name] of ["虹彩右","虹彩左","二重線右","二重線左"].entries())
    rig.parts.push({...get(rig,"eye"),id:"part-"+i,name});
  assert.deepEqual(layers(rig).filter(l=>l.id.startsWith("part-")).map(l=>l.kind),Array(4).fill("eye"));
});

test("head turns follow a closed eye while QA still detects an additive fold at a diagonal",()=>{
  const source=model(), eye=get(source,"eye");
  const mesh=eye.artMesh=createRectArtMesh(160,124,{preset:"eye",columns:6,rows:4});
  mesh.enabled=true;
  const offsets=mesh.vertices.map(v=>({vertexId:v.id,x:0,y:(62-v.y)*.6}));
  mesh.bindings=[{parameter:"ParamEyeLOpen",additive:true,keys:[{input:0,offsets},{input:1,offsets:[]}]}];
  const {rig,failed}=bakeIllustrationHead(source,layers(source),illustration());
  assert.deepEqual(failed,[]);
  assert.ok(auditRigArtMeshDistortion(rig,{...defaultParameterValues(rig),ParamEyeLOpen:0}).pass);
  const settings={samples:9,partIds:["eye"],minJumpPx:1e5};
  const [turn]=projected(rig,"eye");
  assert.equal(turn.composition,"surface");
  const composed=auditHeadXY(rig,settings);
  assert.equal(composed.poseCount,162);
  assert.equal(composed.distortionCount,0);
  for(const {yaw,pitch} of HEAD_GRID){
    const values={...defaultParameterValues(rig),...anglesFor(rig,yaw,pitch),ParamEyeLOpen:0};
    const audit=auditRigArtMeshDistortion(rig,values);
    assert.equal(audit.composed.invertedTriangleCount,0);
    assert.equal(audit.composed.degenerateTriangleCount,0);
  }
  // Simulate a legacy additive head layer on the same expression.
  delete turn.composition;
  assert.ok(auditHeadXY(rig,{...settings,expressions:[]}).pass);
  const report=auditHeadXY(rig,settings);
  assert.equal(report.poseCount,162);
  assert.equal(report.pass,false);
  assert.ok(report.distortionCount>0);
  const [hit]=report.findings;
  assert.equal(hit.kind,"distortion");
  assert.equal(hit.partId,"eye");
  assert.equal(hit.expressionId,"blink");
  assert.ok(hit.points[0].x && hit.points[0].y);
});

test("a hidden scaled mouth interior is registered at its visible size",()=>{
  const source=model(),mouth=get(source,"lip"),fit=illustration();
  const expected=bakeIllustrationHead(source,layers(source),fit).rig;
  mouth.bindings=[
    {parameter:"ParamMouthOpenY",property:"scaleY",additive:false,keys:[{input:0,value:.28},{input:1,value:1}]},
    {parameter:"ParamMouthOpenY",property:"opacity",additive:false,keys:[{input:0,value:0},{input:1,value:1}]}
  ];
  const {rig,failed}=bakeIllustrationHead(source,layers(source),fit);
  assert.deepEqual(failed,[]);
  assert.deepEqual(get(rig,"lip").bindings,mouth.bindings);
  assert.deepEqual(projected(rig,"lip"),projected(expected,"lip"));
  const front=frameAt(rig,defaultParameterValues(rig));
  assert.equal(front.parts.get("lip").opacity,0);
});

test("registration follows skin alpha, landmarks, aspect ratio and a closed head surface",()=>{
  const a=illustration(),b=fitIllustrationHead(mask(150),rect,{nose:[{x:408,y:542}]});
  assert.deepEqual(a.box,{x:170,y:100,width:460,height:640});
  assert.equal(b.box.width,600);
  assert.deepEqual(a.leftEye,landmarks.eye[0]);
  assert.deepEqual(b.nose,{x:408,y:542});
  const head=createIllustrationHead(a),mesh=head.mesh(),edges=new Map();
  assert.notEqual(head.bind(a.nose).z,createIllustrationHead(b).bind(a.nose).z);
  for(let i=0;i<mesh.indices.length;i+=3)for(let j=0;j<3;j++){
    const x=mesh.indices[i+j],y=mesh.indices[i+(j+1)%3],e=Math.min(x,y)+"-"+Math.max(x,y);
    edges.set(e,(edges.get(e)??0)+1);
  }
  assert.ok([...edges.values()].every(count=>count===2));
  const neutral=head.camera(0,0)(head.bind(a.nose));
  assert.ok(Math.hypot(neutral.x-a.nose.x,neutral.y-a.nose.y)<1e-8);
  const transfer=contourTransfer(mesh);
  for(const {yaw,pitch} of HEAD_GRID){
    const project=transfer(mesh.points.map(head.camera(yaw,pitch)));
    const left=project({x:170,y:420}),right=project({x:630,y:420});
    assert.ok(right.x-left.x>320,"silhouette seam collapsed");
    assert.ok(Math.abs(project({x:170,y:419.9}).x-left.x)<2,"jump at negative X axis");
  }
  const invalid=mask();invalid.data.fill(0,4*320*177,4*320*178);
  assert.throws(()=>fitIllustrationHead(invalid,rect),/透明な行/);
});

test("head defaults place the axes relative to the skin and advance only the front surface",()=>{
  const a=illustration(),head=createIllustrationHead(a);
  const {x,y,width,height}=a.box,tip={x:x+width/2,y:y+height};
  const old=createIllustrationHead({...a,faceDepth:1});
  assert.equal(a.faceDepth,1.3);
  assert.equal(headAxes(a).z,-.052*width);
  assert.equal(headAxes(a).y,y+.84*height);
  assert.equal(headAxes({...a,leftEye:a.mouth,rightEye:a.mouth}).y,headAxes(a).y);
  assert.ok(Math.abs(head.bind(tip).z/old.bind(tip).z-1.3)<1e-12);
  const lift=head.bind(tip).z-old.bind(tip).z;
  assert.ok(Math.abs(head.bind(a.nose).z-old.bind(a.nose).z-lift)<1e-9);
  const before=old.mesh(),after=head.mesh();
  for(const [i,p] of before.points.entries()){
    const q=after.points[i];
    if(p.z<=0)assert.equal(p.z,q.z);
    assert.equal(p.x,q.x);assert.equal(p.y,q.y);
  }
  assert.deepEqual(head.bind(a.leftEye,"ear"),old.bind(a.leftEye,"ear"));
});

test("pitch and yaw turn about separate axes with a fixed camera, including mixed poses",()=>{
  const a={...illustration(),pitchPivotY:.95,yawPivotZ:-.15},head=createIllustrationHead(a);
  const cx=a.box.x+a.box.width/2,{y,z,eye}=headAxes(a),cy=a.box.y+a.box.height*eye;
  const tip=head.bind(a.mouth);
  const close=(p,q)=>assert.ok(Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z)<1e-8);
  for(const {yaw,pitch} of HEAD_GRID){
    const project=head.camera(yaw,pitch);
    if(!pitch)close(project({x:cx,y:cy,z}),{x:cx,y:cy,z});
    if(!yaw)close(project({x:cx,y,z:0}),{x:cx,y,z:0});
    // Independent reference: translate to each pivot, rotate, translate back.
    const turn=(p,deg)=>{
      const c=Math.cos(deg*Math.PI/180),s=Math.sin(deg*Math.PI/180);
      return {x:cx+(p.x-cx)*c+(p.z-z)*s,y:p.y,z:z+(p.z-z)*c-(p.x-cx)*s};
    };
    const p=turn(tip,.36*yaw),c=Math.cos(pitch*Math.PI/180),s=Math.sin(pitch*Math.PI/180);
    const q=turn({x:p.x,y:y+(p.y-y)*c-p.z*s,z:p.z*c+(p.y-y)*s},.64*yaw);
    const F=Math.max(a.box.width*3.3,a.box.height*3.27),k=(F-tip.z)/(F-q.z);
    close(project(tip),{x:cx+(q.x-cx)*k,y:cy+(q.y-cy)*k,z:q.z});
  }
  const front=createIllustrationHead({...a,yawPivotZ:.12}),high=createIllustrationHead({...a,pitchPivotY:.42});
  close(head.camera(0,30)(tip),front.camera(0,30)(tip));
  close(head.camera(40,0)(tip),high.camera(40,0)(tip));
  assert.ok(head.camera(40,0)(tip).x>front.camera(40,0)(tip).x);
});

test("model placement survives re-fitting, legacy setups and presets keep the original eye pivot",()=>{
  const r=model(),a={...illustration(),faceDepth:1.18,yawPivotZ:-.115,pitchPivotY:.932};
  const first=bakeIllustrationHead(r,layers(r),a);
  assert.deepEqual(first.failed,[]);
  const setup=readHeadSetup(JSON.parse(JSON.stringify(first.rig)));
  const fresh=fitIllustrationHead(mask(144),{x:35,y:18,width:800,height:900});
  const restored=restoreHeadFit(fresh,setup);
  assert.equal(headAxes(restored).z,fresh.box.width*a.yawPivotZ);
  assert.equal(headAxes(restored).y,fresh.box.y+fresh.box.height*a.pitchPivotY);
  assert.equal(restored.faceDepth,a.faceDepth);
  const legacy=makeHeadPreset(a);
  for(const key of ["faceDepth","yawPivotZ","pitchPivotY"]){delete setup[key];delete legacy[key];}
  for(const fit of [restoreHeadFit(fresh,setup),applyHeadPreset(fresh,readHeadPreset(legacy))]){
    const axes=headAxes(fit);
    assert.equal(axes.z,0);assert.equal(fit.faceDepth,1);
    assert.equal(axes.y,(fit.leftEye.y+fit.rightEye.y)/2);
    assert.equal(headAxes(applyHeadPreset(a,readHeadPreset(JSON.parse(JSON.stringify(makeHeadPreset(fit)))))).y,
      (a.leftEye.y+a.rightEye.y)/2);
  }
  for(const bad of [{faceDepth:0},{faceDepth:1.61},{yawPivotZ:-.31},{yawPivotZ:null},{pitchPivotY:1.21},{pitchPivotY:NaN}]){
    assert.throws(()=>readHeadPreset({...makeHeadPreset(),...bad}),/プリセット/);
    assert.throws(()=>createIllustrationHead({...a,...bad}),/形状/);
    const invalid=structuredClone(first.rig);
    Object.assign(invalid.metadata.illustrationHead,bad);
    assert.equal(readHeadSetup(invalid),undefined);
  }
});

test("portable head settings never carry over the other drawing's surface, parts or markers",()=>{
  const a=illustration(),b=fitIllustrationHead(mask(141),rect);
  a.depth=.9;a.noseDepth=1.1;a.jaw=.03;a.lockCurve=.82;a.farLockSetback=.37;a.smoothLocks=false;
  a.faceDepth=1.14;a.yawPivotZ=.063;a.pitchPivotY=.74;
  const original=structuredClone(b);
  assert.deepEqual(makeHeadPreset(),JSON.parse(readFileSync(new URL("../templates/head-xy.head.json",import.meta.url),"utf8")));
  const saved=makeHeadPreset(a,true,"withoutSides");
  const p=readHeadPreset({...saved,markers:{leftEye:a.leftEye},layers:[{id:"old"}],box:a.box});
  assert.deepEqual(p,saved);
  for(const key of ["rows","hair","leftEye","box","markers","layers","assets","name"])assert.ok(!(key in p));
  const applied=applyHeadPreset(b,p);
  for(const key of ["box","rows","leftEye","rightEye","nose","mouth"])assert.deepEqual(applied[key],b[key]);
  assert.deepEqual(makeHeadPreset(applied,p.shade,p.scope),p);
  assert.deepEqual(b,original);
  for(const patch of [{depth:2},{jaw:NaN},{shade:0},{scope:"unknown"},{lockCurve:-1},{version:2},{smoothLocks:null},{farLockSetback:undefined}])
    assert.throws(()=>readHeadPreset({...saved,...patch}),/プリセット/);
  assert.throws(()=>readHeadPreset(null),/プリセット/);
});

test("mixed folder names and confirmed face roles survive auto assignment",()=>{
  const r=model();
  r.parts.push({...get(r,"root"),id:"face",name:"顔",parentId:"root"},
    {...get(r,"root"),id:"eyes",name:"左目",parentId:"face"},
    {...get(r,"lip"),id:"face-highlight",name:"光",parentId:"eyes"},
    {...get(r,"lip"),id:"face-unknown",name:"無名",role:"brow-right",roleStatus:"confirmed",parentId:"face"},
    {...get(r,"lip"),id:"face-skin-extra",name:"顔ベース",parentId:"eyes",locked:true});
  const found=suggestHeadLayers(r);
  assert.equal(found.find(x=>x.id==="face-highlight")?.kind,"eye");
  assert.equal(found.find(x=>x.id==="face-unknown")?.kind,"brow");
  assert.equal(found.some(x=>x.id==="face-skin-extra"),false);
  get(r,"eyes").locked=true;
  assert.equal(suggestHeadLayers(r).some(x=>x.id==="face-highlight"),false);
});

test("changing transfer scope keeps manual hair assignments and protects excluded meshes",()=>{
  const r=model(),fit=illustration(),selected=layers(r);
  for(const id of ["fringe","side"]){
    const p={...get(r,"lip"),id,name:"custom-"+id,transform:{...get(r,"lip").transform,x:148,y:116}};
    r.parts.push(p);
    r.assets.push({id,name:id,width:220,height:560,type:"image"});
    p.assetId=id;
  }
  selected.push({id:"fringe",kind:"frontHair"},{id:"side",kind:"sideHair"});
  fit.lockCurve=.42;
  const first=bakeIllustrationHead(r,selected,fit,true,"face").rig;
  assert.equal(get(first,"fringe").artMesh,undefined);
  assert.equal(get(first,"side").artMesh,undefined);
  const setup=readHeadSetup(first);
  assert.equal(setup.scope,"face");
  assert.deepEqual(setup.layers.slice(-2),selected.slice(-2));
  assert.equal(restoreHeadFit(illustration(),setup).lockCurve,.42);
  const next=bakeIllustrationHead(first,setup.layers,fit,false,"withoutSides").rig;
  assert.equal(projected(next,"fringe").length,1);
  assert.equal(get(next,"side").artMesh,undefined);
  const all=bakeIllustrationHead(next,setup.layers,fit).rig;
  assert.equal(projected(all,"fringe").length,1);
  assert.equal(projected(all,"side").length,1);
  const saved=structuredClone(get(all,"side"));
  const face=bakeIllustrationHead(all,setup.layers,{...fit,depth:.82},false,"face").rig;
  assert.deepEqual(get(face,"side"),saved);
  assert.throws(()=>bakeIllustrationHead(r,[...selected,selected.at(-1)],fit,false,"face"),/割り当て/);
  face.metadata.illustrationHead.scope="invalid";
  assert.equal(readHeadSetup(face),undefined);
});

test("PSD mapping, XY grid, parent compensation, re-bake and saved adjustments",()=>{
  const r=model(),a=layers(r),fit=illustration();
  assert.deepEqual(a.map(l=>l.kind),["ear","skin","eye","mouth","nose"]);
  const original=structuredClone(r);
  fit.depth=.92;fit.jaw=.03;fit.noseDepth=.72;
  const first=bakeIllustrationHead(r,a,fit),s=first.rig;
  assert.deepEqual(r,original);
  assert.deepEqual(first.failed,[]);
  assert.equal(first.poses,25);
  assert.equal(s.parameters.find(p=>p.id==="ParamAngleX").max,40);
  assert.equal(s.parameters.find(p=>p.id==="ParamAngleX").min,-40);
  assert.equal(s.metadata.notes,"retain");
  assert.equal(get(s,"tail").artMesh,undefined);
  assert.equal(get(s,"eye").clip.maskPartId,"skin");
  assert.ok(get(s,"ear").drawOrderBinding);
  for(const l of a){
    const [grid]=projected(s,l.id);
    assert.equal(grid.keyforms.length,25);
    assert.deepEqual(grid.keyforms.find(k=>!k.inputs.ParamAngleX&&!k.inputs.ParamAngleY).offsets,[]);
  }
  const f=frameAt(s,{...defaultParameterValues(s),...anglesFor(s,40,15)});
  const view=projector(s,get(s,"nose"),f),v=view.vertices[8];
  const actual=view.project(v),head=createIllustrationHead(fit),rest=get(s,"nose").artMesh.vertices[8];
  const wanted=head.camera(40,15)(head.bind({x:392+rest.x,y:546+rest.y}));
  assert.ok(Math.hypot(actual.x-wanted.x,actual.y-wanted.y)<.01);
  const setup=readHeadSetup(s),newFit=restoreHeadFit(fitIllustrationHead(mask(150),rect),setup);
  assert.equal(newFit.jaw,.03);
  assert.equal(newFit.depth,.92);
  assert.ok(Math.abs((newFit.mouth.x-400)/600-(fit.mouth.x-400)/460)<1e-8);
  const second=bakeIllustrationHead(s,setup.layers,fit);
  assert.deepEqual(second.failed,[]);
  for(const l of a)assert.deepEqual(projected(second.rig,l.id),projected(s,l.id));
  assert.deepEqual(get(second.rig,"ear").bindings,get(s,"ear").bindings);
  const invalid=structuredClone(s);
  invalid.metadata.illustrationHead.markers.nose.x=Infinity;
  assert.equal(readHeadSetup(invalid),undefined);
  invalid.metadata.illustrationHead.markers.nose.x=0;
  invalid.parts=invalid.parts.filter(p=>p.id!=="nose");
  assert.equal(readHeadSetup(invalid),undefined);
});

test("only an untouched generated grid can use the original ink bounds when measuring again",()=>{
  const source=model(),assigned=layers(source),skin=assigned.find(l=>l.kind==="skin");
  const m=get(bakeIllustrationHead(source,assigned,illustration()).rig,"skin").artMesh;
  const plain=grid=>isPlainHeadGrid(grid,640,800,skin);
  assert.ok(plain(m));
  for(const change of [
    g=>g.vertices[0].u+=.01,g=>g.vertices[1].x++,g=>g.triangles.pop(),
    g=>g.multiBindings.push(structuredClone(g.multiBindings[0])),
    g=>g.multiBindings[0].keyforms.find(f=>!f.inputs.ParamAngleX&&!f.inputs.ParamAngleY)
      .offsets.push({vertexId:g.vertices[0].id,x:1,y:0})
  ]){
    const copy=structuredClone(m);change(copy);assert.equal(plain(copy),false);
  }
});

test("authored keys, wider ranges, locked vertices and the legacy Y convention survive transfer",()=>{
  const r=model(),p=get(r,"skin"),eye=get(r,"eye");
  delete r.metadata.parameterConvention;
  const def=r.parameters.find(a=>a.id==="ParamAngleX");def.min=-90;def.max=90;
  p.artMesh=createRectArtMesh(640,800,{preset:"outline",columns:8,rows:8,quality:{pinnedVertexIds:["v-4-4"]}});
  eye.artMesh=createRectArtMesh(160,124,{preset:"eye",columns:6,rows:4});
  eye.artMesh.multiBindings=[{layerId:"prior",composition:"surface",additive:true,parameters:["ParamAngleX","ParamAngleY"],
    keyforms:[-40,0,40].flatMap(x=>[-30,0,30].map(y=>({inputs:{ParamAngleX:x,ParamAngleY:y},offsets:[{vertexId:"v-2-3",x:x*.015,y:y*.025}]})))}];
  eye.artMesh.bindings=[{parameter:"ParamEyeLOpen",additive:true,keys:[{input:0,offsets:[{vertexId:"v-1-3",x:0,y:8}]},{input:1,offsets:[]}]}];
  const a=layers(r),first=bakeIllustrationHead(r,a,illustration()),s=first.rig;
  assert.deepEqual(first.failed,[]);
  assert.equal(first.fixed,1);
  assert.ok(projected(s,"skin")[0].keyforms.every(k=>!k.offsets.some(o=>o.vertexId==="v-4-4")));
  assert.equal(s.parameters.find(p=>p.id==="ParamAngleX").max,90);
  assert.equal(anglesFor(s,0,30).ParamAngleY,-30);
  const newEye=get(s,"eye");
  assert.deepEqual(newEye.artMesh.bindings,eye.artMesh.bindings);
  assert.deepEqual(newEye.artMesh.multiBindings[0],eye.artMesh.multiBindings[0]);
  assert.equal(projected(s,"eye")[0].composition,"surface");
  const values={ParamAngleX:0,ParamAngleY:0,ParamEyeLOpen:0};
  assert.deepEqual(resolveArtMesh(newEye,160,124,values).vertices,resolveArtMesh(eye,160,124,values).vertices);
  eye.locked=true;
  assert.throws(()=>bakeIllustrationHead(r,a,illustration()),/ロック/);
  assert.throws(()=>bakeIllustrationHead(r,[],illustration()),/顔ベース/);
});

test("cheek mattes and optional chin shade follow regeneration without replacing authored artwork",()=>{
  const r=model(),fit=illustration(),p=get(r,"eye");
  p.name="頬";p.id="cheek";p.blendMode="multiply";
  p.transform.x=168;p.transform.y=435;
  const a=layers(r),first=bakeIllustrationHead(r,a,fit,true);
  assert.deepEqual(first.failed,[]);
  const s=first.rig,mask=get(s,get(s,"cheek").rasterMaskPartId);
  assert.ok(mask&&!mask.visible);
  assert.equal(mask.parentId,get(s,"cheek").parentId);
  assert.equal(s.assets.length,r.assets.length+1);
  assert.deepEqual(s.assets.slice(0,-1),r.assets);
  assert.ok(get(s,"skin").contourShade.upShadowStrength>0);
  assert.equal(readHeadSetup(s).shade,true);
  fit.jaw=.08;
  const next=bakeIllustrationHead(s,a,fit,false).rig;
  assert.equal(next.parts.length,s.parts.length);
  assert.equal(next.assets.length,s.assets.length);
  assert.deepEqual(projected(next,mask.id),projected(next,"cheek"));
  assert.equal(get(next,"skin").contourShade,undefined);
  get(s,"skin").contourShade.strength=.4;
  const authored=bakeIllustrationHead(s,a,fit,false).rig;
  assert.deepEqual(get(authored,"skin").contourShade,get(s,"skin").contourShade);
});

test("hair detection uses child names in mixed PSD folders and respects scope",()=>{
  for(const [name,folder,want] of [
    ["後ろ髪ベース","","backHair"],["前髪のベース","","frontHair"],["髪ベース","","crownHair"],
    ["paint","Back Hair Base","backHair"],["頭頂部","前髪","crownHair"],
    ["頭頂と分け目","前髪・横髪","crownHair"],["中央の前髪","前髪・横髪","frontHair"],
    ["後頭部と襟足","","backHair"],["赤いメッシュ","前髪・横髪","frontHair"],
    ["paint","Front Hair","frontHair"],["Bangs L","","frontHair"],["Hair_Cap","","crownHair"],
    ["BackHair","","backHair"],["横髪","前髪・横髪","sideHair"],["前髪と横髪の落ち影","前髪・横髪"],
    ["巻き髪","左ツインテール"],["前髪用のピン","髪飾り"],["Crown","Accessories"],
    ["奥髪","結び髪"],["Side Hair R","Hair","sideHair"],["L","横髪","sideHair"],["サイド L","髪","sideHair"],
    ["横髪ピン","横髪"],["Sidelock","Pigtails"],["Side bangs","Hair","sideHair"],["もみあげ","","sideHair"],
    ["前髪の両脇・右","髪","sideHair"],["前髪横の長い髪","","sideHair"],["後ろ髪リボン","Hair"]
  ])assert.equal(classifyHeadHair({name,id:"item"},folder),want,name);
  assert.equal(classifyHeadHair({name:"Fringe",id:"side",role:"hair-side"},""),"sideHair");
  assert.equal(classifyHeadHair({name:"Layer 1",id:"x",role:"hair-back"},""),"backHair");
});

test("side guides measure the visible ink of each lock independently, including joined artwork",()=>{
  const fit=illustration(),{width,height,data}=mask();
  data.fill(0);
  for(let y=175;y<=345;y++){
    for(let k=-5;k<=5;k++){
      const x=50+k+Math.max(0,Math.round((y-235)*.45));
      data[4*(x+y*width)+3]=255;
      if(y<=313)data[4*(257+k+y*width)+3]=255;
      data[4*(290+k+y*width)+3]=27; // faint fringe from filtering
    }
  }
  const [left,right]=measureSideLocks(fit,rect,{width,height,data});
  assert.equal(left.end,711);assert.equal(right.end,647);
  assert.ok(left.temple<left.cheek&&left.cheek<left.tip);
  assert.ok(left.tip<400&&right.tip>400);
  assert.equal(right.temple,595);assert.equal(right.cheek,right.tip);
  fit.hair={...fitHairCap(fit.box,[]),sides:[left,right]};
  const head=createIllustrationHead(fit),mesh=head.mesh(),outline=contourTransfer(mesh);
  for(const {yaw,pitch} of HEAD_GRID){
    const project=head.camera(yaw,pitch),f=hairSurface(fit,project,outline(mesh.points.map(project)),yaw,pitch);
    const root={x:257,y:170};
    assert.deepEqual(f(root,"sideHair"),f(root,"frontHair"));
    const widthAt=x=>f({x:x+16,y:530},"sideHair").x-f({x:x-16,y:530},"sideHair").x;
    const a=widthAt(left.temple),b=widthAt(right.temple);
    assert.ok(a>15&&b>15);
    if(Math.abs(yaw)===40)assert.ok((a-b)*Math.sign(yaw)>9);
    for(const side of [left,right]){
      const p={x:side.tip,y:side.end},q=f(p,"sideHair");
      if(!yaw&&!pitch)assert.ok(Math.hypot(p.x-q.x,p.y-q.y)<1e-6);
      if(!yaw&&pitch)assert.ok((q.y-p.y)*pitch<0);
    }
  }
});

test("side and crown join across a temple notch in stage space without moving the tips or fringe",()=>{
  const fit=illustration(),width=800,height=850,area={x:0,y:0,width,height};
  const blank=()=>({width,height,data:new Uint8ClampedArray(width*height*4)});
  const locks=blank(),crown=blank(),eye=(fit.leftEye.y+fit.rightEye.y)*.5;
  const cap=fit.hair={x:400,top:60,radius:260,bottom:750};
  for(let y=130;y<715;y++){
    const t=(y-cap.top)/(eye-cap.top);
    for(const sign of [-1,1]){
      // Closed at the split, but with a recess at the outer seam.
      for(const [layer,rad] of [[locks,220+100*(t-.6)],[crown,220-100*(t-.6)]]){
        const radius=Math.round(Math.min(252,rad));
        for(let k=0;k<40;k++)layer.data[4*(width*y+400+sign*(radius-k))+3]=255;
      }
    }
  }
  cap.sides=measureSideLocks(fit,area,locks,{area,texture:crown});
  const head=createIllustrationHead(fit),mesh=head.mesh(),turn=contourTransfer(mesh);
  for(const yaw of [-40,0,40]){
    const project=head.camera(yaw,0),outline=turn(mesh.points.map(project)),sign=yaw<0?-1:1;
    const surface=hairSurface(fit,project,outline,yaw,0);
    const old=hairSurface({...fit,smoothLocks:false},project,outline,yaw,0);
    const p={x:400+sign*220,y:cap.top+.60*(eye-cap.top)};
    for(const kind of ["sideHair","crownHair"]){
      const amount=sign*(surface(p,kind).x-old(p,kind).x);
      if(yaw)assert.ok(amount>4&&amount<32,kind+" "+amount);
      else assert.equal(amount,0);
    }
    for(const y of [130,eye,615,710]){
      const q={x:p.x,y};
      assert.deepEqual(surface(q,"sideHair"),old(q,"sideHair"));
    }
    for(const kind of ["frontHair","backHair"])assert.deepEqual(surface(p,kind),old(p,kind));
  }
});

test("setback reaches the far tip gradually without moving the near lock, eye line or roots",()=>{
  const fit=illustration(),head=createIllustrationHead(fit),mesh=head.mesh(),turn=contourTransfer(mesh);
  fit.hair=fitHairCap(fit.box,[]);
  for(const {yaw,pitch} of HEAD_GRID){
    const project=head.camera(yaw,pitch),outline=turn(mesh.points.map(project));
    const surfaces=[0,.35,.7,1].map(farLockSetback=>hairSurface({...fit,farLockSetback},project,outline,yaw,pitch));
    for(const sign of [-1,1]){
      const x=fit.hair.x+sign*.78*fit.hair.radius;
      const at=y=>surfaces.map(f=>f({x,y},"sideHair"));
      for(const y of [210,480]){
        const points=at(y);
        for(const p of points)assert.deepEqual(p,points[0]);
      }
      const tips=at(738);
      if(yaw*sign<=0){
        for(const p of tips)assert.deepEqual(p,tips[0]);
        const inside={x:fit.hair.x+sign*.25*fit.hair.radius,y:710};
        assert.deepEqual(surfaces[0](inside,"sideHair"),surfaces[3](inside,"sideHair"));
        continue;
      }
      for(let i=1;i<tips.length;i++)assert.ok(sign*(tips[i-1].x-tips[i].x)>1);
      const cheek=at(570);
      assert.ok(Math.abs(cheek[0].x-cheek[2].x)<.4*Math.abs(tips[0].x-tips[2].x));
    }
  }
});

test("the curved temple ribbon rounds through the cheek and keeps its roots and frontal poses",()=>{
  const fit=illustration(),eye=(fit.leftEye.y+fit.rightEye.y)/2;
  const sides=[-1,1].map(d=>({temple:400+d*212,cheek:400+d*190,tip:400+d*137,end:725}));
  fit.hair={x:400,top:50,radius:264,bottom:755,sides};
  const head=createIllustrationHead(fit),mesh=head.mesh(),turn=contourTransfer(mesh);
  for(const {yaw,pitch} of HEAD_GRID){
    const project=head.camera(yaw,pitch),outline=turn(mesh.points.map(project));
    const [legacy,curved]=[0,1].map(lockCurve=>hairSurface({...fit,lockCurve},project,outline,yaw,pitch));
    for(const [i,sign] of [-1,1].entries()){
      const {temple,cheek,tip,end}=sides[i];
      const line=[{x:temple,y:eye},{x:cheek,y:(eye+end)/2},{x:tip,y:end}];
      for(const p of [{x:400+sign*112,y:145},...line]){
        if(!yaw||p.y<eye)assert.deepEqual(curved(p,"sideHair"),legacy(p,"sideHair"));
        for(const kind of ["backHair","frontHair"])assert.deepEqual(curved(p,kind),legacy(p,kind));
        assert.deepEqual(curved(p,"sideHair"),curved(p,"sideHair",sign));
      }
      if(Math.abs(yaw)===40){
        const bow=f=>{
          const [a,b,c]=line.map(p=>f(p,"sideHair"));
          return sign*(b.x-a.x-(c.x-a.x)*(b.y-a.y)/(c.y-a.y));
        };
        assert.ok(bow(curved)>bow(legacy),[sign,yaw,pitch,bow(curved),bow(legacy)]);
        assert.notEqual(curved(line[0],"sideHair").z,legacy(line[0],"sideHair").z);
      }
      // Signed area on the painted strip and across the curled inside edge.
      for(let y=eye-136;y<end;y+=18)for(let dx=-85;dx<=50;dx+=10){
        const t=Math.max(0,(y-eye)/(end-eye)),x=temple+(tip-temple)*t+dx;
        const sample=(x,y)=>curved({x,y},"sideHair");
        const p=sample(x,y),u=sample(x+2,y),v=sample(x,y+2);
        assert.ok((u.x-p.x)*(v.y-p.y)>(v.x-p.x)*(u.y-p.y),[yaw,pitch,sign,x,y,p.x,p.y,u.x,u.y,v.x,v.y]);
      }
    }
  }
});

test("the parting and fringe share their projected roots without folding the rear hair",()=>{
  assert.equal(classifyHeadHair({id:"scalp",name:"後ろ髪と頭頂"},""),"backHair");
  assert.equal(classifyHeadHair({id:"paint",name:"Layer 1"},"Back Hair Base"),"backHair");
  const fit=fitIllustrationHead(mask(133),rect,landmarks);
  fit.hair=fitHairCap(fit.box,[{kind:"backHair",box:{x:115,y:56,width:570,height:642}}]);
  const {x:cx,top,radius}=fit.hair;
  const span=(fit.leftEye.y+fit.rightEye.y)/2-top;
  for(const dims of [{},{depth:1.35,faceDepth:1.6}]){
    const setup={...fit,...dims},head=createIllustrationHead(setup),mesh=head.mesh(),outline=contourTransfer(mesh);
    for(const {yaw,pitch} of HEAD_GRID){
      const project=head.camera(yaw,pitch);
      const f=hairSurface(setup,project,outline(mesh.points.map(project)),yaw,pitch);
      for(const u of [-.50,0,.50])for(const v of [.10,.25]){
        const p={x:cx+radius*u,y:top+span*v};
        const back=f(p,"backHair"),front=f(p,"frontHair");
        assert.ok(Math.hypot(back.x-front.x,back.y-front.y)<1e-6);
        assert.ok(back.z<front.z);
      }
      // The downwards diagonal turn compresses the transition the most.
      if(pitch!==-30)continue;
      for(let i=-24;i<24;i++)for(let j=0;j<52;j++){
        const sample=(u,v)=>f({x:cx+radius*u/24,y:top+span*v/40},"backHair");
        const a=sample(i,j),b=sample(i+1,j),c=sample(i,j+1);
        assert.ok((b.x-a.x)*(c.y-a.y)>(b.y-a.y)*(c.x-a.x),[yaw,pitch,i,j]);
      }
    }
  }
});

test("the baked hair roots also stay registered between keyforms",()=>{
  const r=model(),fit=illustration();
  const box={x:115,y:56,width:570,height:642};
  fit.hair=fitHairCap(fit.box,[{kind:"backHair",box}]);
  for(const [id,name] of [["bangs","前髪"],["rear","後ろ髪"]]){
    r.assets.push({id,name,width:box.width,height:box.height,type:"image"});
    r.parts.push({...get(r,"lip"),id,name,assetId:id,drawOrder:r.parts.length,
      transform:{...get(r,"lip").transform,x:box.x,y:box.y}});
  }
  const {rig,failed}=bakeIllustrationHead(r,layers(r),fit);
  assert.deepEqual(failed,[]);
  for(const x of [-40,-30,0,30,40])for(const y of [-30,-7.5,0,22.5,30]){
    const frame=frameAt(rig,{...defaultParameterValues(rig),...anglesFor(rig,x,y)});
    const [a,b]=["bangs","rear"].map(id=>projector(rig,get(rig,id),frame));
    const roots=a.vertices.map((v,i)=>({v,i})).filter(({v})=>v.v===.125&&Math.abs(v.u-.5)<=.125);
    assert.ok(roots.length>0);
    for(const {v,i} of roots){
      const p=a.project(v),q=b.project(b.vertices[i]);
      assert.ok(Math.hypot(p.x-q.x,p.y-q.y)<1,[x,y,i,p.x-q.x,p.y-q.y]);
    }
  }
});

test("four fitted hair zones share the hairline, preserve neutral and remain editable across reloads",()=>{
  const r=model(),fit=illustration();
  const boxes=[];
  for(const [id,name,kind,x,y,width,height] of [
    ["bangs","前髪","frontHair",210,120,380,360],
    ["crown","頭頂部","crownHair",115,56,570,430],
    ["back-hair","後ろ髪","backHair",127,85,546,642],
    ["side-l","横髪 L","sideHair",411,120,234,583],
    ["side-r","横髪 R","sideHair",131,130,225,601]
  ]){
    const part={...get(r,"lip"),id,name,assetId:id,drawOrder:r.parts.length,transform:{...get(r,"lip").transform,x,y}};
    r.assets.push({id,name,width,height,type:"image"});r.parts.push(part);
    boxes.push({kind,box:{x,y,width,height}});
  }
  fit.hair=fitHairCap(fit.box,boxes);
  assert.equal(fit.hair.top,56);
  assert.equal(fit.hair.separateCrown,true);
  const selected=layers(r),head=createIllustrationHead(fit),mesh=head.mesh(),turn=contourTransfer(mesh);
  assert.deepEqual(selected.filter(l=>isHeadHair(l.kind)).map(l=>l.kind),["frontHair","crownHair","backHair","sideHair","sideHair"]);
  const anchor={x:400,y:334};
  for(const {yaw,pitch} of HEAD_GRID){
    const project=head.camera(yaw,pitch),f=hairSurface(fit,project,turn(mesh.points.map(project)),yaw,pitch);
    const a=f(anchor,"frontHair"),b=f(anchor,"backHair");
    const root={x:400,y:150};
    if(yaw&&pitch===0)assert.ok((f(root,"crownHair").x-f(root,"backHair").x)*yaw>0);
    assert.deepEqual(a,f(anchor,"crownHair"));
    if(!yaw&&!pitch)assert.ok(Math.abs(a.x-anchor.x)+Math.abs(a.y-anchor.y)<1e-6);
    if(yaw&&pitch===0)assert.ok((a.x-b.x)*yaw>0);
    if(pitch&&yaw===0)assert.ok((a.y-b.y)*pitch<0);
    // The dense projected front surface must not fold at the far temple.
    for(let x=150;x<640;x+=20)for(let y=92;y<510;y+=20){
      const p=f({x,y},"frontHair"),q=f({x:x+2,y},"frontHair"),t=f({x,y:y+2},"frontHair");
      assert.ok((q.x-p.x)*(t.y-p.y)-(q.y-p.y)*(t.x-p.x)>0);
    }
  }
  const first=bakeIllustrationHead(r,selected,fit);
  assert.deepEqual(first.failed,[]);
  const settings=readHeadSetup(first.rig);
  assert.equal(settings.hairVersion,2);
  assert.equal(settings.farLockSetback,.70);
  assert.equal(settings.smoothLocks,true);
  assert.equal(settings.lockCurve,1);
  assert.equal(restoreHeadFit(fit,{...settings,lockCurve:.55}).lockCurve,.55);
  assert.equal(restoreHeadFit(fit,{...settings,smoothLocks:false}).smoothLocks,false);
  assert.equal(restoreHeadFit(fit,{...settings,farLockSetback:.35}).farLockSetback,.35);
  const previous=structuredClone(settings);
  delete previous.farLockSetback;
  delete previous.smoothLocks;
  delete previous.lockCurve;
  assert.equal(restoreHeadFit(fit,previous).lockCurve,0);
  assert.equal(restoreHeadFit(fit,previous).smoothLocks,false);
  assert.equal(restoreHeadFit(fit,previous).farLockSetback,0);
  previous.layers=previous.layers.filter(l=>l.kind!=="sideHair");
  assert.equal(restoreHeadFit(fit,previous).farLockSetback,.70);
  const invalid=structuredClone(first.rig);invalid.metadata.illustrationHead.farLockSetback=1.1;
  assert.equal(readHeadSetup(invalid),undefined);
  invalid.metadata.illustrationHead.farLockSetback=.70;
  invalid.metadata.illustrationHead.lockCurve=-.01;
  assert.equal(readHeadSetup(invalid),undefined);
  const before=bakeIllustrationHead(r,selected,{...fit,farLockSetback:0}).rig;
  for(const [id,sign] of [["side-l",1],["side-r",-1]]){
    const [old]=projected(before,id),[next]=projected(first.rig,id);
    const changed=next.keyforms.filter((k,i)=>JSON.stringify(k)!==JSON.stringify(old.keyforms[i]));
    assert.equal(changed.length,10);
    assert.ok(changed.every(k=>k.inputs.ParamAngleX*sign>0));
  }
  const again=bakeIllustrationHead(first.rig,settings.layers,fit);
  assert.deepEqual(again.failed,[]);
  assert.equal(get(again.rig,"tail").artMesh,undefined);
  for(const id of ["bangs","crown","back-hair","side-l","side-r"]){
    const [grid]=projected(first.rig,id);
    assert.equal(grid.keyforms.length,25);
    assert.equal(grid.keyforms.filter(k=>k.offsets.length>0).length,24);
    assert.deepEqual(projected(again.rig,id),[grid]);
    assert.equal(get(r,id).artMesh,undefined);
  }
});

test("lower jaw tapers from the skull to the chin without crossing the front surface",()=>{
  const fit=illustration(), n=48, m=80;
  const {points}=createIllustrationHead(fit).mesh(n,m);
  const ring=(i,j)=>points[1+(i-1)*n+j];
  for(let i=1;i<m;i++){
    for(let j=0;j<n/4;j++){
      assert.ok(ring(i,j).z>=ring(i,n/2-j).z);
    }
  }
  // Near the chin the underside stays close to the lateral rim. The
  // cranium above the jaw still extends well behind the same rim.
  const depthBehindRim=i=>ring(i,n/4).z-ring(i,n/2).z;
  assert.ok(depthBehindRim(40)>fit.box.width*.25);
  assert.ok(depthBehindRim(66)>0 && depthBehindRim(66)<fit.box.width*.04);
});

test("upward turns lift the underside contour on either side without moving the chin or camera mesh",()=>{
  const head=createIllustrationHead(illustration()),mesh=head.mesh();
  for(const yaw of [-40,0,40])for(const pitch of [-30,0,30]){
    const pose=mesh.points.map(head.camera(yaw,pitch));
    const original=pose.map(p=>({...p}));
    const ink=head.outlinePoints(pose,yaw,pitch);
    assert.deepEqual(pose,original);
    assert.deepEqual(ink.at(-1),pose.at(-1));
    if(!yaw||pitch<=0)assert.deepEqual(ink,pose);
    else {
      assert.ok(ink.some((p,i)=>p.y<pose[i].y-1));
      assert.ok(ink.every((p,i)=>p.x===pose[i].x&&p.y<=pose[i].y));
    }
  }
});
