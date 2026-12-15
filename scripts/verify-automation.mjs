// SPDX-License-Identifier: Apache-2.0
// Generate a synthetic reference-fitting and secondary-motion regression fixture.
import {writeFile,mkdir} from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import {fixture,dynamics,render} from "../tests/fixtures/automation.mjs";
import {referenceCandidates} from "@standrig/core/referenceCandidates";
import {dynamicsCandidates,checkStrands} from "@standrig/core/dynamicsCandidates";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {loadGeometryBackend} from "@standrig/core/nodeGeometry";
import {resolvePhysicsFrame} from "@standrig/core/evaluator";
import {encodePng,createBlankRgba} from "@standrig/core/png";
import {validateRig} from "@standrig/core/inspect";
const dir=path.resolve(process.argv[2]??"reports/automation");
await mkdir(dir,{recursive:true});
const save=(name,data)=>writeFile(path.join(dir,name),data);
const {rig,request}=await fixture(true);
const ref=await referenceCandidates(rig,".",{...request,preview:true});
const cpu=await referenceCandidates(rig,".",request,loadGeometryBackend("typescript"));
assert.deepEqual(ref.candidates,cpu.candidates);
const best=ref.candidates[0];
assert.ok(best?.pass,JSON.stringify(ref.issues??ref.before));
const fitted=previewGeometry(rig,best.operations);
const dyn=dynamicsCandidates(fitted,dynamics);
assert.ok(dyn.candidates[0].pass);
const model=previewGeometry(fitted,dyn.candidates[0].operations);
assert.ok(validateRig(model).ok);
const rates=[30,60,120].map(fps=>checkStrands(model,["sway"],fps));
assert.ok(rates.every(row=>row.pass));
const report={backend:ref.backend,improvement:best.improvement,before:ref.objective,after:best.targetError,
  samples:best.after,meshPoses:best.poseCount,strands:dyn.strands,rates};
console.log(JSON.stringify({before:ref.objective,after:best.targetError,backend:ref.backend,pass:rates.map(r=>r.pass)}));
await save("checks.json",JSON.stringify(report,null,2));
await save("automated.srig",JSON.stringify(model));
await save("reference.png",Buffer.from(ref.previewDataUrl.split(",")[1],"base64"));

// The comparison uses the same aspect and root. Only the right-side stop differs.
const sheet=createBlankRgba(192*5,192*2,[233,237,239,255]);
for(const [row,active] of [false,true].entries()){
  const trial=structuredClone(dynamics);
  if(!active)trial.strands[0].constraints.obstacles=[];
  const motion=previewGeometry(fitted,dynamicsCandidates(fitted,trial).candidates[0].operations);
  const state=new Map();
  for(let i=0;i<=160;i++){
    const frame=resolvePhysicsFrame(motion,{ParamBodyAngleX:i<60?30:0},state,1/60,i/60);
    const col=[0,12,40,75,160].indexOf(i);
    if(col<0)continue;
    const ribbon=motion.parts.find(p=>p.id==="ribbon");
    const image=await render({...motion,parameters:motion.parameters.map(p=>p.id==="ParamRibbon"?
      {...p,default:frame.parameterOffsets.ParamRibbon}:p)},[0,0],[ribbon.id],{x:76,y:188,width:92,height:92});
    for(let y=1;y<191;y++)for(let x=1;x<191;x++){
      const j=4*(192*(5*(192*row+y)+col)+x),k=4*(192*y+x);
      if(image.data[k+3])sheet.data.set(image.data.subarray(k,k+4),j);
    }
  }
}
await save("dynamics.png",encodePng(sheet));
