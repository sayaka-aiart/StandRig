import {test} from "node:test";
import assert from "node:assert/strict";
import {geometryModel,headRequest} from "./fixtures/geometry-model.mjs";
import {geometryRequestSchema} from "@standrig/contracts/geometry";
import {operationSchema} from "@standrig/contracts";
import {projectionCandidates} from "@standrig/core/depthProjection";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {runQaCheck} from "@standrig/core/qaCheck";

test("projection appearance follows depth and blink, is opt-in, and protects authored settings",async()=>{
  const rig=geometryModel();
  const aperture={partId:"left-eye",parameter:"ParamEyeLOpen",closed:0,open:1,exponent:1.5,anchor:0.6};
  const proposal={...headRequest,appearance:{shadePartIds:["head"],reveals:[aperture]}};
  geometryRequestSchema.parse({proposal});
  const candidates=projectionCandidates(rig,proposal).candidates;
  const sample=id=>candidates.find(c=>c.id==="depth-"+id);
  const strength=id=>sample(id).operations.find(o=>o.action.shade).action.shade.strength;
  assert.ok(strength(0.85)<strength(1) && strength(1)<strength(1.15));
  const ops=sample(1).operations;
  ops.forEach(o=>operationSchema.parse(o));
  const plain=previewGeometry(rig,ops.filter(o=>!o.action.shade && !o.action.reveal));
  const projected=previewGeometry(rig,ops);
  const hashes=async model=>(await runQaCheck(model,".",{width:320,height:360,physics:false,
    poseSamples:[{}, {ParamAngleX:30},{ParamAngleY:-30,ParamAngleX:-30},{ParamEyeLOpen:0.5}]
      .map((values,i)=>({poseId:"p"+i,values}))})).entries.map(e=>e.baselineHash);
  const a=await hashes(plain), b=await hashes(projected);
  assert.equal(a[0],b[0]);
  for(let i=1;i<4;i++)assert.notEqual(a[i],b[i]);
  assert.ok(!rig.parts.some(p=>p.alphaReveal||p.contourShade));
  rig.parts.find(p=>p.id==="head").contourShade=projected.parts.find(p=>p.id==="head").contourShade;
  assert.throws(()=>projectionCandidates(rig,proposal),/protected/);
  assert.throws(()=>projectionCandidates(rig,{...headRequest,appearance:{reveals:[{...aperture,open:3}]}}),/aperture/);
  assert.throws(()=>projectionCandidates(rig,{...headRequest,appearance:{shadePartIds:["body"]}}),/projected image/);
});
