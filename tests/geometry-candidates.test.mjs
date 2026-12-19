import {runExposureSweep} from "@standrig/core/exposureQa";
import {test} from "node:test";
import assert from "node:assert/strict";
import { geometryModel,headRequest,bodyRequest } from "./fixtures/geometry-model.mjs";
import { resolveArtMesh } from "@standrig/core/artMesh";
import { handleCandidates,previewGeometry } from "@standrig/core/geometryCandidates";
import { projectionCandidates } from "@standrig/core/depthProjection";
import { auditRigArtMeshDistortion } from "@standrig/core/artMeshDistortion";
import { geometryBackend,loadGeometryBackend } from "@standrig/core/nodeGeometry";

test("triangle kernel matches TS for stretched, inverted, collapsed and ordinary triangles",()=>{
 const rig=geometryModel(),head=rig.parts.find(p=>p.id==="head");
 if(process.env.REQUIRE_NATIVE) assert.equal(geometryBackend.active,"rust");
 assert.equal(loadGeometryBackend("typescript").active,"typescript");
 for (const x of [-14,-22,40,0]) {
   head.artMesh.bindings=[{parameter:"ParamAngleX",keys:[{input:0,offsets:[{vertexId:"v-0-1",x,y:0}]}]}];
   const a=auditRigArtMeshDistortion(rig,{ParamAngleX:0});
   assert.deepEqual(auditRigArtMeshDistortion(rig,{ParamAngleX:0},{},geometryBackend.measure),a);
   if(x===-14) assert.ok(a.degenerateTriangleCount>0);
   if(x===-22) assert.ok(a.invertedTriangleCount>0);
 }
});
test("handles preserve hard pins, locks, glue and the source rig",()=>{
 const rig=geometryModel(),p=rig.parts.find(p=>p.id==="head");
 p.artMesh.generator.quality={lockedVertexIds:["v-0-0"],pinnedVertexIds:["v-4-3"]};
 rig.glue=[{enabled:true,status:"active",partAId:"head",partBId:"body",vertexPairs:[{a:"v-4-5",b:"v-0-0"}]}];
 const original=structuredClone(rig);
 const request={partId:"head",parameter:"ParamAngleX",input:30,handles:[{vertexId:"v-4-4",x:5,y:2}]};
 const candidates=handleCandidates(rig,request);
 assert.equal(candidates.length,3);
 assert.ok(candidates[0].pass);
 for(const c of candidates){
   const key=c.operations.find(op=>op.action.input===30).action;
   assert.deepEqual(key.offsets.find(o=>o.vertexId==="v-4-4"),request.handles[0]);
   assert.ok(!key.offsets.some(o=>["v-0-0","v-4-3","v-4-5"].includes(o.vertexId)));
 }
 assert.throws(()=>handleCandidates(rig,{...request,maxOffset:2}));
 assert.throws(()=>handleCandidates(rig,{...request,handles:[{vertexId:"v-4-5",x:2,y:0}]}));
 assert.deepEqual(rig,original);
});
test("head and torso projection retain neutral and fit authored parent transforms",()=>{
 for(const req of [headRequest,bodyRequest]) {
   const rig=geometryModel();
   const parent=rig.parts.find(p=>p.id==="head-group");
   parent.bindings.push({parameter:"ParamAngleX",property:"x",additive:true,keys:[{input:-30,value:-10},{input:0,value:0},{input:30,value:10}]});
   const original=structuredClone(rig);
   const {candidates,axes}=projectionCandidates(rig,req,geometryBackend.measure);
   assert.equal(candidates.length,3);
   assert.ok(candidates[0].pass);
   assert.equal(candidates[0].poseCount,25);
   assert.ok(candidates.find(c=>c.id==="depth-1").targetError<0.0001);
   const preview=previewGeometry(rig,candidates[0].operations);
   for(const id of req.partIds){
     const p=preview.parts.find(p=>p.id===id);
     const {width,height}=rig.assets.find(a=>a.id===p.assetId);
     const mesh=resolveArtMesh(p,width,height,{[axes[0]]:0,[axes[1]]:0});
     assert.deepEqual(mesh.vertices,p.artMesh.vertices);
     assert.equal(p.artMesh.multiBindings[0].keyforms.length,9);
   }
   assert.throws(()=>projectionCandidates(preview,req),/protected/);
   assert.deepEqual(rig,original);
 }
});
test("standalone axes leave existing keys unchanged and only requested parts get XY grids",()=>{
 const rig=geometryModel(),p=rig.parts.find(p=>p.id==="head");
 p.artMesh.bindings=[{parameter:"ParamAngleX",additive:true,keys:[{input:0,offsets:[]},{input:30,offsets:[{vertexId:"v-4-4",x:2,y:1}]}]}];
 const report=projectionCandidates(rig,{...headRequest,combinedPartIds:["mouth"]});
 const ops=report.candidates[0].operations;
 assert.ok(ops.filter(o=>o.action.type==="artmesh-multi-key").every(o=>o.target.partIds[0]==="mouth"));
 assert.deepEqual(previewGeometry(rig,ops).parts.find(q=>q.id==="head").artMesh.bindings[0],p.artMesh.bindings[0]);
});

test("exposure searches keep bounds, inclusive radii and agree on the neutral image",async()=>{
  const rig=geometryModel();
  const projection=projectionCandidates(rig,headRequest);
  const preview=previewGeometry(rig,projection.candidates.find(c=>c.id==="depth-1").operations);
  const reports=[];
  for(const motionRadius of [0,4,16]) reports.push(await runExposureSweep(preview,".",{
    poses:["neutral","face-left","face-right"],regions:["full"],width:192,height:216,motionRadius
  }));
  assert.equal(reports[0].entries[0].exposedPixels,0);
  for(const i of [1,2]){
    const [a,b,c]=reports.map(r=>r.entries[i]);
    assert.ok(a.lostPixels>0 && a.gainedPixels>0);
    assert.equal(a.lostPixels,a.exposedPixels);
    assert.deepEqual(a.lostBBox,a.exposedBBox);
    assert.deepEqual(a.lostBBox,c.lostBBox);
    assert.ok(a.exposedPixels>=b.exposedPixels && b.exposedPixels>=c.exposedPixels);
  }
});
