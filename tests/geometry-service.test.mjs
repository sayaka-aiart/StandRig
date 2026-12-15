import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdir,mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {createLocalService} from "../apps/service/dist/service.js";
import {geometryWithSway,orderRequest,swayRequest,headRequest,bodyRequest} from "./fixtures/geometry-model.mjs";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {occlusionCandidate} from "@standrig/core/occlusionCandidates";
import {swayCandidates} from "@standrig/core/swayCandidates";
import {resolvePartDrawOrder} from "@standrig/core/drawOrder";
import {geometryRequestSchema} from "@standrig/contracts/geometry";

test("occlusion switches once in either direction, preserves neutral, validates masks and groups",()=>{
  const rig=geometryWithSway(), original=structuredClone(rig);
  const result=occlusionCandidate(rig,{...orderRequest,maskPartId:"head"});
  assert.ok(result.pass);
  const preview=previewGeometry(rig,result.operations);
  const part=preview.parts.find(p=>p.id==="ribbon");
  assert.equal(part.clip.maskPartId,"head");
  const order=x=>resolvePartDrawOrder(part,{ParamBodyAngleX:x});
  assert.equal(order(0),90);
  assert.deepEqual([-30,7.9,8.1,30,8.1,7.9,-30].map(order),[90,90,101,101,101,90,90]);
  assert.throws(()=>occlusionCandidate(preview,orderRequest),/Existing/);
  assert.throws(()=>occlusionCandidate(rig,{...orderRequest,parameter:"missing"}));
  assert.throws(()=>occlusionCandidate(rig,{...orderRequest,maskPartId:"ribbon"}));
  assert.ok(occlusionCandidate(rig,{...orderRequest,frontAt:"min",switchAt:-5}).pass);
  assert.deepEqual(rig,original);
  rig.parts.find(p=>p.id==="head-group").drawOrderGroup=true;
  assert.throws(()=>occlusionCandidate(rig,{...orderRequest,referencePartId:"head"}),/group/);
});

test("secondary motion needs measured settling and preserves locks, roots and authored channels",()=>{
  const rig=geometryWithSway(), ribbon=rig.parts.at(-1);
  ribbon.artMesh.generator.quality={pinnedVertexIds:["v-8-4"]};
  const original=structuredClone(rig);
  // A large tip motion beside an interior pin actually folds this narrow strip.
  assert.ok(swayCandidates(rig,swayRequest).candidates.every(c=>!c.pass && c.inverted>0));
  const report=swayCandidates(rig,{...swayRequest,tipOffset:{x:0.5,y:0}});
  assert.equal(report.candidates.length,3);
  assert.ok(report.response.pass && report.candidates[0].pass);
  assert.equal(report.anchoredVertices,19);
  for(const {operations} of report.candidates){
    const offsets=operations[2].action.offsets;
    assert.ok(!offsets.some(o=>/^v-[01]-/.test(o.vertexId) || o.vertexId==="v-8-4"));
    assert.equal(offsets.find(o=>o.vertexId==="v-8-7").x,0.5);
    assert.ok(operations[1].action.offsets.every(o=>o.x===0 && o.y===0));
    assert.throws(()=>swayCandidates(previewGeometry(rig,operations),swayRequest),/protected/);
  }
  assert.deepEqual(rig,original);
  assert.throws(()=>swayCandidates(rig,{...swayRequest,partId:"body"}),/confirmed/);
  rig.physics.chains[0].parameterOutput.scale=0;
  const silent=swayCandidates(rig,{...swayRequest,tipOffset:{x:0.5,y:0}});
  assert.ok(!silent.response.pass && silent.candidates.every(c=>!c.pass && !c.inverted));
});

test("geometry API returns bounded summaries, enforces revision and supports transaction dry runs",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"standrig-geo-"));
  let service;
  try {
    await mkdir(path.join(dir,"public"));
    const sample=geometryWithSway();
    sample.parts.find(p=>p.id==="head-group").bindings.push({parameter:"ParamAngleY",property:"y",additive:true,keys:[{input:0,value:0},{input:30,value:-22}]});
    await writeFile(path.join(dir,"public","rig.json"),JSON.stringify(sample));
    service=await createLocalService({dataDir:dir,port:0});
    const call=async(route,body)=>{
      const r=await fetch(service.url+"/api/"+route,body?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{});
      return {status:r.status,data:await r.json()};
    };
    const revision=(await call("context")).data.context.revision;
    const propose=body=>call("modeling/geometry-candidates",body);
    assert.equal((await propose({proposal:orderRequest,commit:true})).status,400);
    assert.equal((await propose({proposal:orderRequest,expectedRevision:"stale"})).status,409);
    assert.equal((await propose({proposal:orderRequest,candidateId:"occlusion"})).status,400);
    const join={mode:"join",region:"jaw-neck",partId:"neck",referencePartId:"head",parameter:"ParamAngleY"};
    const surface={mode:"head",partIds:headRequest.partIds,surface:{occlusion:true}};
    assert.equal((await propose({proposal:surface})).status,400); // The parent already turns on AngleY.
    for(const proposal of [join,{...join,additionalParameters:["ParamBodyAngleX"]},orderRequest,swayRequest,bodyRequest,headRequest,
      {...surface,surface:{occlusion:true,compose:true}},{mode:"handles",partId:"head",parameter:"ParamAngleY",input:-30,handles:[{vertexId:"v-4-4",x:3,y:1}]}]) {
      const request=geometryRequestSchema.parse({proposal,expectedRevision:revision});
      const result=await propose(request);
      assert.equal(result.status,200,JSON.stringify(result.data).slice(0,350));
      const item=result.data.candidates[0];
      assert.ok(result.data.readOnly && result.data.requiresVisualCheck && item.pass && item.operationCount);
      assert.ok(!item.operations && !result.data.operations);
      const selected=await propose({...request,candidateId:item.id});
      assert.equal(selected.data.operations.length,item.operationCount);
      const dry=await call("modeling/transaction",{operations:selected.data.operations,expectedRevision:revision,commit:false,
        qa:{poses:["neutral"],width:96,height:96,physics:false}});
      assert.equal(dry.status,200,JSON.stringify(dry.data).slice(0,550));
      assert.equal(dry.data.committed,false);
      assert.equal((await call("context")).data.context.revision,revision);
    }
  } finally {
    await service?.close();
    await rm(dir,{recursive:true,force:true});
  }
});
