// SPDX-License-Identifier: Apache-2.0
import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp,mkdir,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {createLocalService} from "../apps/service/dist/service.js";
import {fixture,render,ids,png,dynamics} from "./fixtures/automation.mjs";
import {geometryRequestSchema} from "@standrig/contracts/geometry";
import {operationSchema} from "@standrig/contracts";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {loadGeometryBackend} from "@standrig/core/nodeGeometry";
import {referenceCandidates} from "@standrig/core/referenceCandidates";
import {compareImages,rgbaBytes,patchCosts} from "@standrig/core/imageMetrics";
import {createReferenceComparator} from "@standrig/runtime";
import {createBlankRgba} from "@standrig/core/png";

test("premultiplied comparisons, offscreen shifts and optional native kernels agree",()=>{
  const a=createBlankRgba(31,27,[5,44,6,0]),b=createBlankRgba(31,27,[50,140,90,0]);
  assert.equal(compareImages(a,b).meanError,0);
  const ref=createReferenceComparator(a);
  for(let i=0;i<a.data.length;i++){a.data[i]=(29*i)%256;b.data[i]=(17*i+45)%256;}
  const cpu=compareImages(a,b),native=loadGeometryBackend();
  assert.deepEqual(compareImages(a,b,native.compare),cpu);
  assert.equal(ref.compare(b).meanError,compareImages(createBlankRgba(31,27,[0,0,0,0]),b).meanError);
  ref.dispose();
  assert.throws(()=>ref.compare(b),/disposed/);
  const args=[rgbaBytes(a),rgbaBytes(b),31,Uint32Array.of(0,30,800),Int32Array.of(0,0,1,0,-2,3,31,-27)];
  if(native.patches){
    assert.deepEqual(native.patches(...args),patchCosts(...args));
    assert.throws(()=>native.patches(...args.slice(0,3),Uint32Array.of(9999),args[4]),/Invalid/);
  }
});

test("two poses recover eye and mouth drift with and without isolated layers, protecting neutral and authored grids",async()=>{
  for(const layered of [false,true]){
    const {rig,request}=await fixture(layered);
    const left=rig.parts.find(p=>p.id===ids[0]);
    left.artMesh.multiBindings=[{parameters:request.axes,layerId:"art",additive:true,keyforms:[
      {inputs:{ParamAngleX:0,ParamAngleY:0},offsets:[{vertexId:left.artMesh.vertices[3].id,x:.1,y:0}]}]}];
    const before=structuredClone(rig);
    geometryRequestSchema.parse({proposal:request});
    const report=await referenceCandidates(rig,".",request);
    const cpu=await referenceCandidates(rig,".",request,loadGeometryBackend("typescript"));
    assert.equal(report.status,"improved");
    assert.deepEqual(cpu.candidates,report.candidates);
    assert.equal(report.previewDataUrl,undefined);
    const best=report.candidates[0];
    assert.ok(best.pass && best.poseCount===25 && best.targetError<.5*report.objective);
    assert.ok(best.after.every((a,i)=>a.objective<report.before[i].objective));
    for(const op of best.operations)operationSchema.parse(op);
    const model=previewGeometry(rig,best.operations);
    assert.deepEqual(model.parts.find(p=>p.id===left.id).artMesh.multiBindings[0],left.artMesh.multiBindings[0]);
    for(const inputs of [[0,0],[30,0],[-30,0]])assert.deepEqual(await render(rig,inputs),await render(model,inputs));
    await assert.rejects(referenceCandidates(model,".",request),/Protect/);
    assert.deepEqual(rig,before);
  }
});

test("a pinned eye resists a conflicting large translation without accepting stretched artwork",async()=>{
  const {rig,request}=await fixture(true);
  const left=rig.parts.find(p=>p.id===ids[0]),pin=left.artMesh.vertices[0].id;
  left.artMesh.generator.quality={pinnedVertexIds:[pin]};
  const result=await referenceCandidates(rig,".",request);
  assert.ok(result.candidates.length && result.candidates.every(c=>!c.pass && !c.inverted));
  for(const c of result.candidates)for(const op of c.operations)
    if(op.target.partIds[0]===left.id)assert.ok(!op.action.offsets.some(d=>d.vertexId===pin));
});

test("reject identity changes, unregistered crops, invalid poses and candidates losing required contact",async()=>{
  const {rig,request}=await fixture();
  const mismatch=structuredClone(request);
  mismatch.samples[0].image=png(createBlankRgba(192,192,[245,19,22,255]));
  assert.equal((await referenceCandidates(rig,".",mismatch)).candidates.length,0);
  await assert.rejects(referenceCandidates(rig,".",{...request,stageRect:{...request.stageRect,width:111}}),/aspect/);
  await assert.rejects(referenceCandidates(rig,".",{...request,samples:[{...request.samples[0],inputs:[0,0]}]}),/non-neutral/);
  const report=await referenceCandidates(rig,".",{...request,contacts:[{a:"left-eye",b:"mouth",minPixels:1}]});
  assert.ok(report.candidates.length && report.candidates.every(c=>!c.pass && c.contactFailures===25));
  const matched=await referenceCandidates(rig,".",{...request,samples:[{inputs:[30,0],image:png(await render(rig,[30,0]))}]});
  assert.equal(matched.status,"matched");
});

test("spatial keys, file-pinned references and dynamics use revision checks, transactions and rollback",async()=>{
  const {rig,request}=await fixture();
  const dir=await mkdtemp(path.join(tmpdir(),"standrig-fit-"));
  let app;
  try{
    await mkdir(path.join(dir,"public"));await mkdir(path.join(dir,"references"));
    await writeFile(path.join(dir,"public","rig.json"),JSON.stringify(rig));
    app=await createLocalService({dataDir:dir,port:0});
    const call=async(route,body,status=200)=>{
      const r=await fetch(app.url+"/api/"+route,body?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{});
      const d=await r.json();
      assert.equal(r.status,status,JSON.stringify(d).slice(0,370));return d;
    };
    const route="modeling/geometry-candidates",tx="modeling/transaction";
    let rev=(await call("context")).context.revision;
    const bytes=Buffer.from(request.samples[0].image.png.split(",")[1],"base64");
    const file=path.join(dir,"references","goal.png");
    request.samples[0].image={file:"goal.png",sha256:createHash("sha256").update(bytes).digest("hex")};
    await writeFile(file,bytes);
    const qa={poses:["neutral"],width:96,height:96,physics:false};
    const spatial={mode:"spatial",region:"body",partIds:["body"],light:{partIds:["body"],direction:{x:-1,y:-1,z:1}}};
    const spatialSway=structuredClone(dynamics);
    const c=spatialSway.strands[0].constraints;
    c.spatial={depthTravel:.22,viewYaw:25,colliders:c.obstacles.map(o=>({...o,a:{...o.a,z:.08},b:{...o.b,z:.08}}))};
    delete c.obstacles;
    const preview=await call(route,{proposal:{...spatial,previewBatch:true}});
    assert.ok(preview.batch.points.length>0 && !preview.operations);
    for(const [proposal,candidateId] of [[spatialSway,"xpbd"],[spatial,"spatial"],[request,"fit-1"]]){
      const summary=await call(route,{proposal});
      assert.ok(summary.readOnly && summary.candidates.some(c=>c.id===candidateId && c.pass));
      assert.ok(!summary.operations && !summary.previewDataUrl && !summary.batch);
      if(proposal.mode==="reference"){
        assert.equal(typeof summary.backend,"string");
        assert.match(summary.referenceBackend.matching,/^(rust|typescript)$/);
      }
      const select={proposal,candidateId,expectedRevision:rev};
      const {operations}=await call(route,select);
      const dry=await call(tx,{operations,expectedRevision:rev,commit:false,qa});
      assert.ok(dry.ok && !dry.committed,JSON.stringify({candidateId,issues:dry.operationGateIssues,physics:dry.physicsSafety?.issues,validation:dry.validation?.issues,qa:dry.qa?.failed}).slice(0,550));
      const saved=await call(tx,{operations,expectedRevision:rev,commit:true,qa});
      assert.equal(saved.revisionAfter,dry.revisionAfter);
      await call(route,select,409);
      rev=saved.revisionAfter;
      if(proposal===request){
        const rollback=await call(tx,{kind:"restore",expectedRevision:rev,checkpointId:saved.rollbackCheckpoint.id,commit:true});
        assert.ok(rollback.committed);
      }
    }
    await writeFile(file,Buffer.from("changed"));
    await call(route,{proposal:request},400);
    request.samples[0].image.file="../outside.png";
    await call(route,{proposal:request},400);
  }finally{await app?.close();await rm(dir,{recursive:true,force:true});}
});
