// SPDX-License-Identifier: Apache-2.0
import {test} from "node:test";
import assert from "node:assert/strict";
import {geometryWithSway} from "./fixtures/geometry-model.mjs";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {isValidArtMesh} from "@standrig/core/artMesh";
import {joinCandidates} from "@standrig/core/joinCandidates";
import {geometryRequestSchema} from "@standrig/contracts/geometry";
import {operationSchema} from "@standrig/contracts";

const jaw={mode:"join",region:"jaw-neck",partId:"neck",referencePartId:"head",parameter:"ParamAngleY"};
function move(rig,id,property,amount) {
  rig.parts.find(p=>p.id===id).bindings.push({parameter:jaw.parameter,property,additive:true,
    keys:[{input:-30,value:0},{input:0,value:0},{input:30,value:amount}]});
}

for(const collar of [false,true]) test("alpha contact and protected rest pose for "+(collar?"collar":"jaw"),async()=>{
  const rig=geometryWithSway(), mesh=rig.parts.find(p=>p.id==="neck").artMesh;
  move(rig,collar?"body":"head-group","y",collar?21:-22);
  const pin=mesh.vertices.find(v=>v.u===0 && v.v===(collar?1:0)).id;
  mesh.generator.quality={...mesh.generator.quality,pinnedVertexIds:[pin]};
  const proposal=collar?{...jaw,region:"neck-collar",referencePartId:"body"}:jaw;
  geometryRequestSchema.parse({proposal});
  const snapshot=structuredClone(rig);
  const result=await joinCandidates(rig,".",proposal);
  assert.equal(result.status,"correctable");
  // A narrow centre strip can still leave small notches along the neck.
  assert.ok(result.before[0].samples>=38);
  assert.ok(result.before.at(-1).overlap<0);
  const best=result.candidates[0];
  assert.ok(best.pass && best.coveragePass && best.poseCount===5);
  assert.deepEqual(best.after[0],result.before[0]);
  assert.ok(best.after.every(s=>s.overlap>=result.minOverlap));
  for(const op of best.operations){
    operationSchema.parse(op);
    assert.equal(op.action.additive,true);
    assert.ok(!op.action.offsets.some(o=>o.vertexId===pin));
  }
  assert.deepEqual(rig,snapshot);
});

test("no forced stretching over missing art, no replacement of locked points",async()=>{
  const rig=geometryWithSway(), mesh=rig.parts.find(p=>p.id==="neck").artMesh;
  assert.equal((await joinCandidates(rig,".",jaw)).status,"covered");
  move(rig,"head-group","y",-22);
  const blocked=await joinCandidates(rig,".",{...jaw,maxCorrection:1});
  assert.ok(blocked.needsArtworkReview && !blocked.candidates.length);
  mesh.generator.quality={...mesh.generator.quality,lockedVertexIds:mesh.vertices.map(v=>v.id)};
  assert.ok(!(await joinCandidates(rig,".",jaw)).candidates.some(c=>c.pass));
  rig.parts.find(p=>p.id==="head").visible=false;
  const missing=await joinCandidates(rig,".",jaw);
  assert.ok(missing.needsArtworkReview && !missing.candidates.length);
});

test("joins support either sleeve and preserve distant vertices on the same mesh",async()=>{
  for (const sign of [-1,1]) {
    const rig=geometryWithSway(), n=rig.parts.find(p=>p.id==="neck"), b=rig.parts.find(p=>p.id==="body");
    b.transform={...n.transform,x:n.transform.x+sign*20};
    b.bindings=[];
    move(rig,"body","x",sign*8);
    const proposal={...jaw,region:"sleeve",referencePartId:b.id,edge:sign>0?"right":"left"};
    for (const region of ["hair-root","back-hair","shoulder","arm","sleeve","wrist","garment","waist","thigh","knee"]) {
      geometryRequestSchema.parse({proposal:{...proposal,region}});
    }
    const result=await joinCandidates(rig,".",proposal);
    const best=result.candidates[0];
    assert.ok(best.pass && result.before.at(-1).overlap<0 && best.after.at(-1).overlap>0);
    const moved=best.operations[0].action.offsets;
    assert.ok(moved.every(o=>Math.abs(o.y)<1e-6 && o.x*sign>0));
    const outside=new Set(n.artMesh.vertices.filter(v=>v.v===0||v.v===1).map(v=>v.id));
    assert.ok(!moved.some(o=>outside.has(o.vertexId)));
  }
});

for (const axes of [["ParamAngleY","ParamBodyAngleX"],["ParamAngleY","ParamAngleX","ParamAngleZ"]]) {
  test("compound join preserves authored axes and corrects the open corner on "+axes.join("/"),async()=>{
    const rig=geometryWithSway(), mesh=rig.parts.find(p=>p.id==="neck").artMesh;
    rig.parts.find(p=>p.id==="head-group").bindings=axes.map(parameter=>({
      parameter,property:"y",additive:true,
      keys:[{input:-30,value:0},{input:0,value:0},{input:30,value:-22/axes.length}]
    }));
    const inputs=Object.fromEntries(axes.map(id=>[id,0]));
    mesh.multiBindings=[{parameters:axes,additive:true,keyforms:[
      {inputs,offsets:[{vertexId:mesh.vertices.at(-1).id,x:0.12,y:0}]}
    ]}];
    const snapshot=structuredClone(rig);
    const proposal={...jaw,additionalParameters:axes.slice(1)};
    geometryRequestSchema.parse({proposal});
    const result=await joinCandidates(rig,".",proposal), best=result.candidates[0];
    assert.equal(result.status,"correctable");
    assert.equal(result.before.length,5**axes.length);
    assert.equal(result.before.filter(s=>s.overlap<0).length,1);
    assert.ok(result.before.at(-1).overlap<0);
    assert.ok(result.before[0].contactPixels>0 && best.after.at(-1).contactPixels>result.before.at(-1).contactPixels);
    assert.ok(best.pass && best.coveragePass && best.poseCount===result.before.length);
    assert.equal(best.operations.length,3**axes.length);
    assert.ok(best.after.every(s=>s.overlap>=result.minOverlap));
    for (const [i,sample] of result.before.entries()) {
      if (Object.values(sample.inputs).some(value=>value===0)) assert.deepEqual(best.after[i],sample);
    }
    for (const op of best.operations) {
      operationSchema.parse(op);
      assert.ok(op.action.layerId && op.action.additive);
      assert.deepEqual(op.action.parameters,axes);
    }
    const copy=previewGeometry(rig,best.operations);
    const updated=copy.parts.find(p=>p.id==="neck").artMesh;
    assert.ok(isValidArtMesh(updated));
    assert.equal(updated.multiBindings.length,2);
    assert.deepEqual(updated.multiBindings[0],mesh.multiBindings[0]);
    assert.equal(updated.multiBindings[1].keyforms.length,3**axes.length);
    await assert.rejects(joinCandidates(copy,".",proposal),/protected/);
    await assert.rejects(joinCandidates(copy,".",{...proposal,parameter:axes[1],
      additionalParameters:[axes[0],...axes.slice(2)]}),/protected/);
    assert.deepEqual(rig,snapshot);
  });
}

test("compound joins reject missing and repeated axes",async()=>{
  const rig=geometryWithSway();
  await assert.rejects(joinCandidates(rig,".",{...jaw,additionalParameters:[jaw.parameter]}),/distinct/);
  await assert.rejects(joinCandidates(rig,".",{...jaw,additionalParameters:["MissingAxis"]}),/Unknown/);
  assert.throws(()=>geometryRequestSchema.parse({proposal:{...jaw,additionalParameters:["a","b","c"]}}));
});
