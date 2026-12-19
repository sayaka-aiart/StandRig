// Synthetic model only. No live service, editor, or user project required.
import {mkdir,writeFile} from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import {geometryWithSway,headRequest,bodyRequest,orderRequest,swayRequest} from "../tests/fixtures/geometry-model.mjs";
import {projectionCandidates} from "@standrig/core/depthProjection";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {occlusionCandidate} from "@standrig/core/occlusionCandidates";
import {swayCandidates} from "@standrig/core/swayCandidates";
import {geometryBackend} from "@standrig/core/nodeGeometry";
import {runQaCheck} from "@standrig/core/qaCheck";
import {renderRigPixels} from "@standrig/core/serverRenderer";
import {createBlankRgba,encodePng} from "@standrig/core/png";
import {previewParameterValuesForRig} from "@standrig/core/parameters";

const dir=path.resolve(process.argv[2]??"reports/geometry");
await mkdir(dir,{recursive:true});
const save=(name,value)=>writeFile(path.join(dir,name),value);
const initial=geometryWithSway();
let rig=initial;
const report={backend:geometryBackend.active,beforeBytes:Buffer.byteLength(JSON.stringify(initial)),stages:[]};
function apply(stage,{operations,...result}){
  assert.ok(result.pass,stage+" failed");
  report.stages.push({stage,keys:operations.length,...result});
  rig=previewGeometry(rig,operations);
}
const torso={...bodyRequest,partIds:["body","ribbon"],combinedPartIds:["body","ribbon"]};
const appearance={shadePartIds:["head"],reveals:[
  {partId:"left-eye",parameter:"ParamEyeLOpen",closed:0,open:1,anchor:0.65,exponent:1.3},
  {partId:"right-eye",parameter:"ParamEyeROpen",closed:0,open:1,anchor:0.65,exponent:1.3}
]};
for(const request of [{...headRequest,appearance},torso]){
  const projection=projectionCandidates(rig,request,geometryBackend.measure);
  apply(request.mode,projection.candidates.find(c=>c.id==="depth-1"));
}
apply("order",occlusionCandidate(rig,orderRequest));
const sway=swayCandidates(rig,swayRequest,geometryBackend.measure);
report.response=sway.response;
apply("sway",sway.candidates[0]);
const poses=[];
for(const body of [false,true]) for(const y of [-30,-15,0,15,30]) for(const x of [-30,-15,0,15,30]){
  if(body && !x && !y) continue;
  poses.push({poseId:!x&&!y?"neutral":(body?"body":"head")+"_"+x+"_"+y,values:body?
    {ParamBodyAngleX:x,ParamBodyAngleY:y}:{ParamAngleX:x,ParamAngleY:y}});
}
for(const x of [-30,30]) for(const y of [-30,30]) for(const side of [-1,1]){
  poses.push({poseId:"mixed_"+[x,y,side].join("_"),values:{ParamAngleX:x,ParamAngleY:y,ParamAngleZ:side*20,
    ParamBodyAngleX:side*30,ParamBodyAngleY:-y,ParamRibbon:side,ParamMouthOpen:1,ParamEyeLOpen:0}});
}
for(const [i,x] of [7.9,8,8.1,8,7.9].entries()) poses.push({poseId:"crossing_"+i,values:{ParamBodyAngleX:x}});
const qa={width:192,height:216,physics:false};
const before=await runQaCheck(initial,".",qa);
const after=await runQaCheck(rig,".",{...qa,poseSamples:poses});
report.failures=after.failed.map(({poseId,issues})=>({poseId,issues}));
report.afterBytes=Buffer.byteLength(JSON.stringify(rig));
report.hashes=Object.fromEntries(after.entries.map(e=>[e.poseId,e.baselineHash]));
report.beforeNeutral=before.entries[0].baselineHash;
console.log("Neutral",report.beforeNeutral,report.hashes.neutral,"poses",after.entries.length,"issues",report.failures);
await save("projection.json",JSON.stringify(report,null,2));
assert.ok(after.ok);
assert.equal(report.beforeNeutral,report.hashes.neutral);
assert.equal(report.hashes.crossing_0,report.hashes.crossing_4);
assert.equal(report.hashes.crossing_1,report.hashes.crossing_3);
await save("projected.standrig.json",JSON.stringify(rig));
const {width:w,height:h}=qa;
const sheet=createBlankRgba(w*5,h*4);
const render=async(model,values)=>(await renderRigPixels(model,".",{...qa,fitPadding:12,transparent:true,set:"single",
  detail:"full",focusParts:false,partIds:[],forceParts:false,physicsTime:0,physicsSteps:18,supersample:2,
  values:{...previewParameterValuesForRig(model),...values}})).image;
// Every row in this fixture's neck region needs uninterrupted coverage through the middle.
for(const pose of poses) {
  const image=await render(rig,pose.values);
  for(let y=93;y<123;y++) assert.ok(image.data[(y*w+w/2)*4+3]>128,"neck gap "+pose.poseId+" at "+y);
}
for(let row=0;row<4;row++)for(let col=0;col<5;col++){
  const x=[-30,-15,0,15,30][col];
  const values=row===3?{ParamBodyAngleX:x,ParamBodyAngleY:-x,ParamRibbon:x/30}:
    {ParamAngleX:x,ParamAngleY:row===2?x:0};
  const img=await render(row===0?initial:rig,values);
  for(let y=0;y<h;y++)sheet.data.set(img.data.subarray(y*w*4,(y+1)*w*4),4*((row*h+y)*sheet.width+col*w));
}
await save("projection.png",encodePng(sheet));
console.log("Bytes",report.beforeBytes,"->",report.afterBytes,"settled at frame",report.response.settledFrame);
