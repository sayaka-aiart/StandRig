// SPDX-License-Identifier: Apache-2.0
import {mkdir,writeFile} from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import {geometryWithSway} from "../tests/fixtures/geometry-model.mjs";
import {spatialCandidates} from "@standrig/core/spatialCandidates";
import {dynamicsCandidates,checkStrands} from "@standrig/core/dynamicsCandidates";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {resolvePhysicsFrame} from "@standrig/core/evaluator";
import {renderRigPixels} from "@standrig/core/serverRenderer";
import {defaultParameterValues} from "@standrig/core/parameters";
import {encodePng,createBlankRgba} from "@standrig/core/png";
import {validateRig} from "@standrig/core/inspect";
import {geometryBackend} from "@standrig/core/nodeGeometry";
const dir=path.resolve(process.argv[2]??"reports/spatial");
await mkdir(dir,{recursive:true});
const save=(name,data)=>writeFile(path.join(dir,name),data);
const original=geometryWithSway();
const face={mode:"spatial",region:"head",partIds:["head","left-eye","right-eye","mouth","neck"],
  light:{partIds:["head","neck"],direction:{x:-1,y:-.5,z:1},strength:.5,ambientOcclusion:.45}};
const head=await spatialCandidates(original,".",face,geometryBackend.measure);
const summarize=({candidates,...report})=>({...report,candidates:candidates.map(({operations,...c})=>({...c,operations:operations.length}))});
assert.ok(head.candidates[0].pass,JSON.stringify(summarize(head).candidates));
const turned=previewGeometry(original,head.candidates[0].operations);
const trunk=await spatialCandidates(turned,".",{mode:"spatial",region:"body",partIds:["body"],samples:5},geometryBackend.measure);
assert.ok(trunk.candidates[0].pass,JSON.stringify(summarize(trunk).candidates));
const posed=previewGeometry(turned,trunk.candidates[0].operations);
const traces=[];
let final;
for(const z of [.08,.16,-.3]){
  const spatial={depthTravel:.22,viewYaw:25,colliders:[{a:{x:.21,y:.72,z},b:{x:.22,y:1.2,z},radius:.07}]};
  const result=dynamicsCandidates(posed,{mode:"dynamics",strands:[{partId:"ribbon",chainId:"sway",constraints:{travel:.4,spatial}}]});
  assert.ok(result.candidates[0].pass);
  const model=previewGeometry(posed,result.candidates[0].operations);
  assert.ok(validateRig(model).ok);
  const rates=[30,60,120].map(fps=>checkStrands(model,["sway"],fps));
  assert.ok(rates.every(r=>r.pass));
  const state=new Map(),tip=[];
  for(let i=0;i<180;i++){
    const f=resolvePhysicsFrame(model,{ParamBodyAngleX:i<60?30:0},state,1/60,i/60);
    const {x,y,z}=state.get(JSON.stringify(["xpbd","sway"])).strand.particles.at(-1);
    tip.push({x,y,z,projected:f.parameterOffsets.ParamRibbon});
  }
  traces.push({z,rates,tip});
  final??=model;
}
const report={backend:geometryBackend.active,head:summarize(head),body:summarize(trunk),traces};
await save("checks.json",JSON.stringify(report,null,2));
await save("spatial.srig",JSON.stringify(final));
console.log(JSON.stringify({head:report.head.candidates,body:report.body.candidates,
  contactFrames:traces.map(t=>t.rates[1].trials[1].reports[0].contactFrames)}));

const sheet=createBlankRgba(960,576,[227,234,239,255]);
for(let row=0;row<3;row++)for(let col=0;col<5;col++){
  const values={...defaultParameterValues(final),ParamAngleX:(col-2)*15,ParamAngleY:(row-1)*30};
  const {image}=await renderRigPixels(final,".",{width:192,height:192,values,
    stageRect:{x:70,y:39,width:180,height:180},set:"single",detail:"full",partIds:[],transparent:true,
    physics:false,fitPadding:0,forceParts:false,focusParts:false,physicsSteps:0,physicsTime:0});
  for(let y=1;y<191;y++)for(let x=1;x<191;x++){
    const from=4*(192*y+x),to=4*((row*192+y)*960+col*192+x),alpha=image.data[from+3]/255;
    for(let c=0;c<3;c++)sheet.data[to+c]=alpha*image.data[from+c]+(1-alpha)*sheet.data[to+c];
  }
}
await save("poses.png",encodePng(sheet));
