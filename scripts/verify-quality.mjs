// SPDX-License-Identifier: Apache-2.0
// Reproducible synthetic-only checks. No writes to a workspace or source model.
import {mkdir,writeFile} from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import {geometryWithSway} from "../tests/fixtures/geometry-model.mjs";
import {fitFixture} from "../tests/fixtures/depth-fit.mjs";
import {geometryRequestSchema} from "@standrig/contracts/geometry";
import {spatialCandidates} from "@standrig/core/spatialCandidates";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {dynamicsCandidates,checkStrands} from "@standrig/core/dynamicsCandidates";
import {geometryBackend} from "@standrig/core/nodeGeometry";
import {validateRig} from "@standrig/core/inspect";
import {comparisonSheet} from "@standrig/core/referenceCandidates";
import {renderRigPixels} from "@standrig/core/serverRenderer";
import {defaultParameterValues} from "@standrig/core/parameters";

const dir=path.resolve(process.argv[2]??"reports/quality");
await mkdir(dir,{recursive:true});
const save=(name,data)=>writeFile(path.join(dir,name),data);
const png=(name,data)=>save(name,Buffer.from(data.split(",")[1],"base64"));
const rig=geometryWithSway();
const assemble=async(source,proposal)=>{
  geometryRequestSchema.parse({proposal});
  const result=proposal.mode==="dynamics"?dynamicsCandidates(source,proposal,geometryBackend.measure):
    await spatialCandidates(source,".",proposal,geometryBackend.measure);
  const {operations,...score}=result.candidates[0];
  assert.ok(score.pass,JSON.stringify(score));
  return {model:previewGeometry(source,operations),result,score};
};
const faceParts=["left-eye","right-eye","mouth"];
const face={mode:"spatial",region:"head",partIds:["head",...faceParts],
  face:{bind:faceParts,contour:.65,depthFit:.6},
  eyes:[{iris:"left-eye",blink:"ParamEyeLOpen",aperture:true},{iris:"right-eye",blink:"ParamEyeROpen",aperture:true}],
  correctives:[{partId:"mouth",axes:["ParamAngleX","ParamMouthForm"],samples:[
    {inputs:[30,1],x:1,y:-1},{inputs:[30,0],x:0,y:0},{inputs:[0,1],x:0,y:0}]}],
  light:{partIds:["head"],direction:{x:-1,y:-.6,z:1},strength:.4,ambientOcclusion:.35,
    local:{casters:["head"],shadow:0,rim:.25}}};
const head=await assemble(rig,face);
const motion={mode:"dynamics",strands:[{partId:"ribbon",chainId:"sway",constraints:{
  travel:.4,spatial:{depthTravel:.21,viewYaw:20,twist:.65,bend:.48,inertia:.4,selfCollision:true,
    boxes:[{center:{x:.242,y:.91,z:.108},half:{x:.04,y:.2,z:.044},round:.012}],
    outputs:[{parameter:"ParamHairSide",component:"bend",at:.52},{parameter:"ParamHairBack",component:"depth",at:.64},
      {parameter:"ParamHairFront",component:"twist",at:.83}]}}}]};
const strand=await assemble(head.model,motion);
const rates=[30,60,120].map(fps=>checkStrands(strand.model,["sway"],fps));
assert.ok(rates.every(r=>r.pass) && validateRig(strand.model).ok);
const cloth=await assemble(rig,{mode:"spatial",region:"body",partIds:["ribbon"],
  bones:[{id:"cloth",from:{x:120,y:140,z:0},to:{x:120,y:190,z:0}}],
  drapes:[{partId:"ribbon",travel:.22,depthTravel:.18,cloth:{columns:4,rows:6,selfCollision:true}}]});
const {rig:base,proposal,render,model,target}=await fitFixture();
proposal.calibrate.previewSearch=false;
const fit=await assemble(base,proposal),initial=await model(proposal.depth);
const rows=[],test=[];
for(const inputs of [[-30,0],[30,0],[30,30],[-30,-30],[15,-15]]){
  const [goal,before,after]=await Promise.all([target,initial,fit.model].map(r=>render(r,inputs)));
  const error=img=>{
    let diff=0,area=0;
    for(let i=3;i<img.data.length;i+=4){
      diff+=Math.abs(img.data[i]-goal.data[i]);area+=Math.max(img.data[i],goal.data[i]);
    }
    return diff/area;
  };
  const record={inputs,before:error(before),after:error(after)};
  assert.ok(record.after<record.before);
  test.push(record);rows.push([goal,before,after]);
}
const faces=[];
for(const [p,gaze,opening] of [[-30,-1,1],[0,0,.5],[30,1,1]]){
  const row=[];
  for(const yaw of [-30,0,30]){
    const values={...defaultParameterValues(strand.model),ParamAngleX:yaw,ParamAngleY:p,ParamEyeBallX:gaze,
      ParamEyeLOpen:opening,ParamEyeROpen:opening,ParamMouthForm:yaw===30?1:0};
    row.push((await renderRigPixels(strand.model,".",{width:192,height:192,stageRect:{x:70,y:39,width:180,height:180},
      values,set:"single",detail:"full",partIds:[],transparent:true,fitPadding:0,physics:false,forceParts:false,
      focusParts:false,physicsSteps:0,physicsTime:0})).image);
  }
  faces.push(row);
}
const summary={backend:geometryBackend.active,face:head.score,attachments:head.result.attachments,
  light:head.result.lighting[0].local,physics:strand.score,rates,cloth:cloth.score,
  fit:fit.score,calibration:fit.result.calibration,test};
await save("quality.json",JSON.stringify(summary,null,2));
await save("face-and-motion.srig",JSON.stringify(strand.model));
await save("cloth.srig",JSON.stringify(cloth.model));
await png("depth.png",comparisonSheet(rows));
await png("face.png",comparisonSheet(faces));
console.log(JSON.stringify({backend:summary.backend,face:head.score.poseCount,cloth:cloth.score.poseCount,
  motion:rates.map(t=>t.fps),before:summary.calibration.original.mean,after:summary.calibration.baked.mean,test}));
