// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { qaSchema } from "@standrig/contracts";
import { createRectArtMesh } from "@standrig/core/artMesh";
import { auditHeadXY, headXYExpressions } from "@standrig/core/headXYQa";
import { CUBISM_PARAMETERS } from "@standrig/core/parameters";
import { encodePng } from "@standrig/core/png";
import { runQaCheck } from "@standrig/core/qaCheck";
import { DEFAULT_TRANSFORM, RIG_SCHEMA_VERSION } from "@standrig/core/types";
import { runServiceQa } from "../apps/service/dist/qaRunner.js";

const data = new Uint8ClampedArray(100*100*4).fill(255);
const src = "data:image/png;base64," + Buffer.from(encodePng({width:100,height:100,data})).toString("base64");
const settings = {samples:9, minJumpPx:2};
function model(amount = 0) {
  const mesh = createRectArtMesh(100,100,{preset:"eye",columns:2,rows:2});
  mesh.enabled = true;
  // Only one off-axis key affects the centre vertex. Both single-axis sweeps miss it.
  mesh.multiBindings = [{
    parameters:["ParamAngleX","ParamAngleY"], additive:true,
    keyforms:[-30,0,15,30].flatMap(x=>[-30,-15,0,30].map(y=>({
      inputs:{ParamAngleX:x,ParamAngleY:y},
      offsets:x===15 && y===-15 ? [{vertexId:"v-1-1",x:amount,y:0}] : []
    })))
  }];
  return {
    schemaVersion:RIG_SCHEMA_VERSION,name:"Test",stage:{width:128,height:128},
    parameters:structuredClone(CUBISM_PARAMETERS),metadata:{parameterConvention:"cubism"},
    assets:[{id:"a",name:"Eye",type:"image",src,width:100,height:100}],
    parts:[
      {id:"head",kind:"group",name:"Head",visible:true,parentId:null,drawOrder:0,transform:{...DEFAULT_TRANSFORM}},
      {id:"eye",kind:"image",name:"Eye",assetId:"a",parentId:"head",drawOrder:1,visible:true,
        transform:{...DEFAULT_TRANSFORM,x:14,y:14,pivotX:0,pivotY:0},artMesh:mesh}
    ],
    physics:{enabled:false,chains:[]}
  };
}

test("constant-speed head travel passes while a vertex spike on the moving parent is localized",()=>{
  const rig = model(8);
  rig.parts[0].bindings = [{parameter:"ParamAngleX",property:"x",additive:true,
    keys:[{input:-30,value:-300},{input:30,value:300}]},
    {parameter:"ParamAngleY",property:"y",additive:true,keys:[{input:-30,value:-240},{input:30,value:240}]}];
  const before = structuredClone(rig), rows=[];
  const q = auditHeadXY(rig,settings,{},(done,total)=>rows.push([done,total]));
  assert.deepEqual(rows.at(-1),[81,81]);
  assert.deepEqual(rig,before);
  assert.equal(q.pass,false);
  assert.equal(q.distortionCount,0);
  assert.equal(q.jumpPartCount,1);
  assert.ok(q.jumpCount>0);
  assert.equal(q.findings.length,1);
  const [issue]=q.findings;
  assert.equal(issue.vertexId,"v-1-1");
  assert.equal(issue.kind,"jump");
  assert.equal(issue.points.length,3);
  assert.equal(issue.points[1].x,15);
  assert.equal(issue.points[1].y,-15);
  assert.ok(issue.changePx>8);
  assert.ok(auditHeadXY(rig,{...settings,minJumpPx:20}).pass);
  rig.parts[1].artMesh.multiBindings=[];
  assert.ok(auditHeadXY(rig,settings).pass);
});

test("targeting one part exposes separate angles and dense violations cannot hide another part",()=>{
  const rig=model(8);
  const grid=rig.parts[1].artMesh.multiBindings[0];
  grid.keyforms.find(k=>k.inputs.ParamAngleX===0 && k.inputs.ParamAngleY===0).offsets=[{vertexId:"v-1-1",x:7,y:0}];
  const detailed=auditHeadXY(rig,{...settings,partIds:["eye"]});
  const angles=detailed.findings.map(f=>[f.points[1].x,f.points[1].y].join(","));
  assert.ok(angles.includes("0,0") && angles.includes("15,-15"));
  assert.equal(new Set(angles).size,angles.length);
  const eye=rig.parts[1];
  const dense=eye.artMesh=createRectArtMesh(100,100,{columns:6,rows:6,preset:"eye"});
  dense.enabled=true;
  const offsets=dense.vertices.map(v=>({vertexId:v.id,x:0,y:-.95*v.y}));
  dense.bindings=[{parameter:"ParamEyeLOpen",additive:true,keys:[{input:0,offsets},{input:1,offsets:[]}]}];
  rig.parts.push({...structuredClone(eye),id:"other",drawOrder:2});
  const audit=auditHeadXY(rig,settings);
  assert.equal(audit.distortionCount,81);
  assert.deepEqual(audit.findings.map(f=>f.partId).sort(),["eye","other"]);
});

test("a smooth reversal with constant acceleration does not count as a jump",()=>{
  const rig=model();
  rig.parts[0].bindings=[{parameter:"ParamAngleX",property:"x",additive:true,
    keys:Array.from({length:9},(_,i)=>({input:7.5*(i-4),value:4*(i-4)**2}))}];
  const q=auditHeadXY(rig,settings);
  assert.ok(q.pass);
  assert.equal(q.jumpCount,0);
});

test("an off-axis pop only halfway through a blink is reproduced at the nominal input values",()=>{
  const rig=model(8);
  const binding=rig.parts[1].artMesh.multiBindings[0];
  binding.parameters.push("ParamEyeLOpen");
  binding.keyforms=binding.keyforms.flatMap(k=>[0,.5,1].map(eye=>({
    inputs:{...k.inputs,ParamEyeLOpen:eye},offsets:eye===.5?k.offsets:[]
  })));
  assert.ok(auditHeadXY(rig,settings).pass);
  const q=auditHeadXY(rig,{...settings,includeHalf:true});
  assert.equal(q.poseCount,243);
  assert.equal(q.findings.length,1);
  assert.equal(q.findings[0].expressionId,"half:blink");
  assert.deepEqual(q.expressions[1].values,{ParamEyeLOpen:.5});
  const [a,b,c]=q.findings[0].points;
  assert.deepEqual([b.x,b.y],[15,-15]);
  assert.deepEqual([a.y,c.y],[-22.5,-7.5]);
  assert.deepEqual([a.x,c.x].sort((x,y)=>x-y),[7.5,22.5]);
});

test("only bound expressions are auto-selected and saved blends start at defaults",()=>{
  const rig=model();
  rig.parameters.push({id:"ParamARKitJawOpen",default:0,min:0,max:1,step:.01});
  rig.parts[1].artMesh.bindings=["ParamEyeLOpen","ParamEyeROpen","ParamMouthOpenY","ParamARKitJawOpen"]
    .map(parameter=>({parameter,keys:[{input:0,offsets:[]},{input:1,offsets:[]}]}));
  rig.facialPresets={visemes:{presets:[{id:"A",values:{ParamMouthOpenY:.8}}]},
    expressions:[{id:"sleep",name:"Sleep",document:{Parameters:[
      {Id:"ParamEyeLOpen",Value:.3,Blend:"Multiply"},{Id:"ParamEyeROpen",Value:-.8,Blend:"Add"},
      {Id:"ParamMouthOpenY",Value:.25,Blend:"Overwrite"},{Id:"ParamAngleY",Value:-20,Blend:"Overwrite"}
    ]}}]};
  const poses=headXYExpressions(rig);
  assert.deepEqual(poses.map(p=>p.id),["blink","wink-left","wink-right","mouth-open","blink-open","arkit-mouth-open","viseme:A","expression:sleep"]);
  assert.deepEqual(poses.at(-1).values,{ParamEyeLOpen:.3,ParamEyeROpen:1-.8,ParamMouthOpenY:.25});
  assert.deepEqual(poses[0].values,{ParamEyeLOpen:0,ParamEyeROpen:0});
  const q=auditHeadXY(rig,{...settings,expressions:[poses.at(-1)]});
  assert.ok(q.pass);
  assert.equal(q.poseCount,162);
  assert.equal(q.expressions[0].id,"neutral");
  const half=auditHeadXY(rig,{...settings,includeHalf:true,expressions:[poses[4]]});
  assert.equal(half.poseCount,243);
  assert.deepEqual(half.expressions[1],{id:"half:blink-open",values:{ParamEyeLOpen:.5,ParamEyeROpen:.5,ParamMouthOpenY:.5}});
  assert.deepEqual(half.expressions[2],poses[4]);
  rig.facialPresets.visemes.presets=Array.from({length:20},(_,i)=>({id:String(i),values:{ParamMouthOpenY:.1+i*.04}}));
  const automatic=auditHeadXY(rig,settings);
  assert.equal(automatic.omittedExpressions,11);
  assert.equal(automatic.poseCount,17*81);
});

test("reject invalid sampling, empty scope, hidden geometry, and ambiguous expression inputs",()=>{
  const rig=model();
  for(const opt of [{samples:13},{includeHalf:"false"},{minJumpPx:0},{partIds:[]},{partIds:["head"]},{partIds:["eye","eye"]},
    {expressions:[{id:"neutral",values:{ParamEyeLOpen:0}}]},
    {expressions:[{id:"bad",values:{ParamAngleX:0}}]},
    {expressions:[{id:"bad",values:{ParamEyeLOpen:2}}]},
    {expressions:[{id:"bad",values:{missing:1}}]}]) {
    assert.throws(()=>auditHeadXY(rig,opt));
  }
  rig.parts[0].visible=false;
  assert.throws(()=>auditHeadXY(rig,settings),/表示中/);
  assert.equal(qaSchema.safeParse({headXY:{samples:15}}).success,false);
  assert.equal(qaSchema.safeParse({headXY:settings}).success,true);
});

test("head XY is opt-in, contributes to QA status, and has matching serial and worker results",async()=>{
  const rig=model(8);
  const request={poseSamples:[{poseId:"neutral",values:{}},{poseId:"turn",values:{ParamAngleX:30}}],
    regions:["full"],width:96,height:96,physics:false};
  const normal=await runQaCheck(rig,".",request);
  assert.equal(normal.headXY,undefined);
  assert.ok(normal.ok);
  const input={...request,headXY:settings};
  const serial=await runQaCheck(rig,".",input);
  assert.equal(serial.ok,false);
  assert.deepEqual(serial.issues,["head-xy-jump"]);
  assert.deepEqual(serial.failed,[]);
  const result=await runServiceQa(rig,".",input,{workers:2});
  assert.deepEqual(result.headXY,serial.headXY);
  assert.deepEqual(result.issues,serial.issues);
  assert.equal(result.ok,false);
});
