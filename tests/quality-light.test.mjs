// SPDX-License-Identifier: Apache-2.0
import {test} from "node:test";
import assert from "node:assert/strict";
import {geometryWithSway} from "./fixtures/geometry-model.mjs";
import {spatialCandidates} from "@standrig/core/spatialCandidates";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {sampleTone,applyTone} from "@standrig/core/toneMap";
import {validateRig} from "@standrig/core/inspect";
import {geometryRequestSchema} from "@standrig/contracts/geometry";
import {renderRigPixels} from "@standrig/core/serverRenderer";
import {defaultParameterValues} from "@standrig/core/parameters";
import {migrateRigDocument} from "@standrig/core/migration";

const light={partIds:["head"],direction:{x:-1,y:-.6,z:1},strength:.55,ambientOcclusion:.5,local:{shadow:.55,rim:.4,anisotropy:.26,bands:4}};
const proposal={mode:"spatial",region:"head",partIds:["head","left-eye","right-eye","mouth"],light};
test("UV lighting survives a save, interpolates smoothly, leaves neutral and alpha intact",async()=>{
  const r=geometryWithSway();
  geometryRequestSchema.parse({proposal});
  const result=await spatialCandidates(r,".",proposal);
  const l=result.lighting[0].local;
  assert.ok(l.peakRim>0 && l.peakSheen>0 && l.maxShadow>.1 && l.covered>400);
  const saved=previewGeometry(r,result.candidates[0].operations);
  const variant=migrateRigDocument(JSON.parse(JSON.stringify(saved)));
  assert.ok(validateRig(variant).ok);
  const colors=variant.parts.find(p=>p.id==="head").blendColors;
  assert.equal(sampleTone(colors,{}),undefined);
  const full=sampleTone(colors,{ParamAngleX:15}),mid=sampleTone(colors,{ParamAngleX:7.5});
  assert.ok(Math.max(...full)-Math.min(...full)>5);
  assert.ok(mid.every((x,i)=>Math.abs(x-full[i]*.5)<.001));
  const image={width:32,height:32,data:new Uint8Array(32*32*4).fill(128)};
  const shaded=applyTone(image,full);
  assert.ok(image.data.every(x=>x===128));
  assert.ok(shaded.data.some(x=>x!==128) && shaded.data.every((v,k)=>k%4!==3||v===128));
  const before=structuredClone(variant);
  delete before.parts.find(p=>p.id==="head").blendColors;
  const render=async(model,x)=>(await renderRigPixels(model,".",{
    values:{...defaultParameterValues(model),ParamAngleX:x},width:128,height:128,stageRect:{x:70,y:39,width:180,height:180},
    set:"single",detail:"full",partIds:[],transparent:true,fitPadding:0,physics:false,forceParts:false,focusParts:false,
    physicsSteps:0,physicsTime:0})).image.data;
  assert.deepEqual(await render(variant,0),await render(before,0));
  const a=await render(variant,30),b=await render(before,30);
  assert.ok(a.some((x,i)=>x!==b[i]) && a.every((x,i)=>i%4!==3 || x===b[i]));
  colors.keyforms[0].toneMap="bad";
  assert.equal(validateRig(variant).ok,false);
});
test("an explicit caster list excludes unrelated parts and unknown IDs",async()=>{
  const r=geometryWithSway();
  const local={...light.local,casters:["head"]};
  const request={...proposal,light:{...light,local}};
  assert.equal((await spatialCandidates(r,".",request)).lighting[0].local.maxShadow,0);
  local.casters=["missing"];
  await assert.rejects(spatialCandidates(r,".",request),/casters/);
});
