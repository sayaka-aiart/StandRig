// SPDX-License-Identifier: Apache-2.0
import {test} from "node:test";
import assert from "node:assert/strict";
import {geometryWithSway} from "./fixtures/geometry-model.mjs";
import {dynamicsCandidates,checkStrands} from "@standrig/core/dynamicsCandidates";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {geometryRequestSchema} from "@standrig/contracts/geometry";
import {resolvePhysicsFrame} from "@standrig/core/evaluator";
import {stepStrands} from "@standrig/core/strandPhysics";
import {boxField,boxContact} from "@standrig/core/strandMotion";
import {spatialCandidates} from "@standrig/core/spatialCandidates";
import {validateRig} from "@standrig/core/inspect";
import {auditPhysicsSafety} from "@standrig/core/physicsSafety";
const rig=geometryWithSway();const box={center:{x:.242,y:.91,z:.108},half:{x:.04,y:.2,z:.044},round:.012};
const spatial={depthTravel:.21,viewYaw:20,twist:.65,bend:.48,inertia:.4,boxes:[box],selfCollision:true,outputs:[{parameter:"ParamHairSide",component:"bend",at:.52},{parameter:"ParamHairBack",component:"depth",at:.64},{parameter:"ParamHairFront",component:"twist",at:.83}]};
const proposal={mode:"dynamics",strands:[{partId:"ribbon",chainId:"sway",constraints:{travel:.4,spatial}}]};
const cloth={mode:"spatial",region:"body",partIds:["ribbon"],bones:[{id:"cloth",from:{x:120,y:140,z:0},to:{x:120,y:190,z:0}}],drapes:[{partId:"ribbon",travel:.22,depthTravel:.18,cloth:{columns:4,rows:6,selfCollision:true}}]};
function model(){
  geometryRequestSchema.parse({proposal});
  const r=dynamicsCandidates(rig,proposal);
  assert.ok(r.candidates[0].pass);
  return previewGeometry(rig,r.candidates[0].operations);
}
test("mid-strand bend, depth and torsion reach distinct mesh channels and settle",()=>{
  const r=JSON.parse(JSON.stringify(model()));
  assert.ok(validateRig(r).ok);
  for(const fps of [30,60,120]){
    const qa=checkStrands(r,["sway"],fps),m=qa.trials[1].reports[0];
    assert.ok(qa.pass && m.samplePeak>.2 && m.sampleTail<.001 && m.contactFrames>0 && m.penetration<.001);
  }
  const state=new Map();
  const peaks=spatial.outputs.map(()=>0);
  for(let i=0;i<120;i++){
    const frame=resolvePhysicsFrame(r,{ParamBodyAngleX:i<60?30:-30},state,1/60,i/60);
    spatial.outputs.forEach((s,j)=>peaks[j]=Math.max(peaks[j],Math.abs(frame.parameterOffsets[s.parameter])));
  }
  assert.ok(peaks.every(v=>v>.001&&v<=1));
  assert.equal(rig.physics.chains[0].xpbd,undefined);
  r.physics.chains[0].xpbd.spatial.outputs[1].parameter="ParamRibbon";
  assert.ok(!validateRig(r).ok && !auditPhysicsSafety(r).pass);
});
test("distance field detects a small obstacle between two particles",()=>{
  assert.ok(boxField(box.center,box).distance<0);
  const a={...box.center,x:-.4,inverseMass:0},b={...box.center,x:.6,inverseMass:1};
  assert.ok(boxContact(a,b,box,.02,false)>.065);
  boxContact(a,b,box,.02,true);
  assert.equal(a.x,-.4);
  assert.notEqual(b.y+Math.abs(b.x-.6)+Math.abs(b.z-box.center.z),box.center.y);
});
test("two strands can collide in a shared frame and stay separate at different depths",()=>{
  const chain=model().physics.chains[0];
  const config=chain.xpbd.spatial;
  delete config.boxes;
  const run=z=>{
    const pair=[-.18,.18].map((x,i)=>({...chain,id:"s"+i,xpbd:{...chain.xpbd,spatial:{...config,
      depthTravel:0,outputs:undefined,contactGroup:{id:"hair",origin:{x,y:0,z:i*z}}}}}));
    let states,contacts=0;
    for(let i=0;i<45;i++){
      states=stepStrands(pair.map((c,k)=>({chain:c,target:k?-1:1,state:states?.[k]?.state})),{},1/60);
      contacts+=states[0].state.contacts;
    }
    return contacts;
  };
  assert.ok(run(0)>0);
  assert.equal(run(.5),0);
});
test("cloth binds a pinned row, deforms across the width and checks all 25 poses",async()=>{
  geometryRequestSchema.parse({proposal:cloth});
  const a=await spatialCandidates(rig,".",cloth),c=a.candidates[0];
  assert.ok(c.pass && c.poseCount===25 && c.worst<2);
  const offsets=c.operations.at(-1).action.offsets;
  assert.ok(offsets.slice(0,9).every(o=>!o.x&&!o.y));
  assert.ok(Math.abs(offsets.at(-1).y-offsets.at(-9).y)>.02);
  const unsafe=structuredClone(cloth);
  unsafe.drapes[0].cloth.boxes=[{center:{x:0,y:0,z:0},half:{x:.1,y:.2,z:.3},round:.01}];
  await assert.rejects(spatialCandidates(rig,".",unsafe),/Cloth/);
});
