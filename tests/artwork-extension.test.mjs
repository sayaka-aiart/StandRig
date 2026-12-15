// SPDX-License-Identifier: Apache-2.0
import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {createLocalService} from "../apps/service/dist/service.js";
import {operationSchema} from "@standrig/contracts";
import {geometryRequestSchema} from "@standrig/contracts/geometry";
import {geometryWithSway} from "./fixtures/geometry-model.mjs";
import {createBlankRgba} from "@standrig/core/png";
import {loadRenderAssets} from "@standrig/core/serverRenderer";
import {executeModelingOperation} from "@standrig/core/modelingOps";
import {edgeFrame,extendPixels,prepareExtension} from "@standrig/core/artworkExtension";
import {extensionCandidates} from "@standrig/core/extensionCandidates";
import {frameAt,projector} from "@standrig/core/depthProjection";
import {defaultParameterValues} from "@standrig/core/parameters";

const proposal={mode:"extension",partId:"neck",referencePartId:"head",region:"jaw-neck",
  parameter:"ParamAngleY",additionalParameters:["ParamBodyAngleX"]};
function fixture(){
  const rig=geometryWithSway();
  // This fixture measures a static connection. The sway fixture has an unbound demonstration chain.
  rig.physics={enabled:false,chains:[]};
  rig.parts.find(p=>p.id==="head-group").bindings= [proposal.parameter,...proposal.additionalParameters].map(parameter=>({
    parameter,property:"y",additive:true,keys:[{input:0,value:0},{input:30,value:-14}]
  }));
  return rig;
}
test("only transparent edge pixels are extended, including reversed edges",()=>{
  for(const edge of ["top","bottom","left","right"]){
    const source=createBlankRgba(14,12,[128,170,204,255]);
    const frame=edgeFrame(edge,14,12);
    source.data[frame.offset(4,0)+3]=0;
    source.data[frame.offset(4,1)+3]=82;
    source.data[frame.offset(4,6)+3]=0;
    const action={type:"artwork-extend",sourceAssetId:"src",edge,start:4,lengths:[3,2],pixelHash:"0".repeat(64)};
    const {pad,image,left,top,added}=extendPixels(source,action);
    assert.equal(added,5);assert.equal(pad,2);
    const next=edgeFrame(edge,image.width,image.height);
    assert.equal(image.data[next.offset(4,0)+3],255);
    assert.equal(image.data[next.offset(4,8)+3],0);
    for(let y=0;y<12;y++)for(let x=0;x<14;x++){
      const src=(y*14+x)*4,dst=((y+top)*image.width+x+left)*4;
      if(source.data[src+3])assert.deepEqual(image.data.slice(dst,dst+4),source.data.slice(src,src+4));
    }
    assert.throws(()=>extendPixels(source,{...action,lengths:[-1]}),/Invalid/);
    assert.throws(()=>extendPixels(source,{...action,start:99}),/outside/);
  }
});

test("estimate material-space padding, preserve all old vertices, keys and shared pixels and recheck every pose",async()=>{
  const rig=fixture(),neck=rig.parts.find(p=>p.id==="neck"),body=rig.parts.find(p=>p.id==="body");
  assert.equal(neck.assetId,body.assetId);
  neck.artMesh.bindings=[{parameter:"ParamAngleX",additive:true,keys:[{input:0,offsets:[]},
    {input:30,offsets:[{vertexId:"v-0-0",x:1,y:2}]}]}];
  const original=structuredClone(rig);
  const {status,candidates,failedBefore,previewDataUrl,requiredPixels}=await extensionCandidates(rig,".",{...proposal,preview:true});
  assert.equal(status,"extendable");
  assert.ok(failedBefore && requiredPixels>0);
  assert.ok(previewDataUrl.startsWith("data:image/png;base64,"));
  const c=candidates[0],op=c.operations[0];
  operationSchema.parse(op);
  assert.ok(c.pass && c.poseCount===25 && c.failedPoses===0 && c.meshFailures===0);
  const image=(await loadRenderAssets(rig,".")).get(neck.assetId).image;
  const source={image,pixelHash:createHash("sha256").update(image.data).digest("hex")};
  const artwork=new Map([[neck.assetId,source]]);
  const dry=executeModelingOperation(rig,op,{dryRun:true,artwork});
  assert.equal(dry.changes.length,1);
  assert.throws(()=>prepareExtension(rig,neck,{...op.action,pixelHash:"a".repeat(64)},source),/changed/);
  assert.deepEqual(rig,original);
  const copy=structuredClone(rig);
  executeModelingOperation(copy,op,{artwork});
  const newPart=copy.parts.find(p=>p.id==="neck");
  assert.notEqual(newPart.assetId,neck.assetId);
  assert.deepEqual(copy.parts.find(p=>p.id==="body"),body);
  assert.deepEqual(copy.assets.slice(0,-1),original.assets);
  for(const x of [0,30]){
    const posed=(model,part)=>projector(model,part,frameAt(model,{...defaultParameterValues(model),ParamAngleX:x}));
    const a=posed(rig,neck),b=posed(copy,newPart);
    for(const [i,v] of a.vertices.entries()) assert.deepEqual(a.project(v),b.project(b.vertices[i]));
  }
  assert.equal((await extensionCandidates(copy,".",proposal)).status,"covered");
  const warped=structuredClone(rig);
  const root=warped.parts.find(p=>p.id==="root");
  root.warp={enabled:true,bendX:.08,bendY:0,taperX:0,taperY:0,grid:{columns:5,rows:5}};
  const art=(await loadRenderAssets(warped,".")).get(neck.assetId);
  assert.throws(()=>prepareExtension(warped,neck,op.action,{image:art.image,pixelHash:op.action.pixelHash}),
    /UV-dependent/);
  const tooLarge=await extensionCandidates(rig,".",{...proposal,maxPixels:1});
  assert.equal(tooLarge.status,"review-artwork");
  assert.equal(tooLarge.requiredPixels,requiredPixels);
  assert.ok(!tooLarge.candidates.length && !tooLarge.previewDataUrl);
  assert.ok(!tooLarge.exposureDataUrl);
  const measured=await extensionCandidates(rig,".",{...proposal,maxPixels:1,preview:true});
  assert.ok(measured.exposureDataUrl.startsWith("data:image/png;base64,"));
  assert.ok(!measured.previewDataUrl && !measured.candidates.length);
  rig.parts.find(p=>p.id==="head").visible=false;
  const hidden=await extensionCandidates(rig,".",proposal);
  assert.ok(hidden.missingPoses && !hidden.candidates.length);
  assert.throws(()=>geometryRequestSchema.parse({proposal:{...proposal,maxPixels:0}}));
});

test("revision-bound candidate transaction writes a separate PNG, supports rollback and rejects stale artwork",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"standrig-extension-"));
  let service;
  try{
    await mkdir(path.join(dir,"public"));
    await writeFile(path.join(dir,"public","rig.json"),JSON.stringify(fixture()));
    service=await createLocalService({dataDir:dir,port:0});
    async function call(route,body,status=200){
      const result=await fetch(service.url+"/api/"+route,body?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{});
      const data=await result.json();
      assert.equal(result.status,status,JSON.stringify(data).slice(0,510));return data;
    }
    const revision=async()=>(await call("context")).context.revision;
    const expectedRevision=await revision(),route="modeling/geometry-candidates",tx="modeling/transaction";
    const ranked=await call(route,{proposal,expectedRevision});
    assert.ok(ranked.readOnly && !ranked.previewDataUrl && !ranked.operations && ranked.candidates[0].pass);
    const {operations}=await call(route,{proposal,expectedRevision,candidateId:"extend"});
    const qa={poses:["neutral"],width:96,height:96,physics:false};
    const request={operations,qa,expectedRevision,commit:false};
    const dry=await call(tx,request);
    assert.ok(dry.ok && !dry.committed,JSON.stringify([dry.validation.issues.slice(0,3),dry.operationGateIssues,dry.qa?.failed?.slice(0,1),dry.physicsSafety?.pass]).slice(0,840));
    const wrong=structuredClone(request);
    wrong.operations[0].action.pixelHash="a".repeat(64);
    await call(tx,wrong,409);
    assert.equal(await revision(),expectedRevision);
    const saved=await call(tx,{...request,commit:true});
    assert.ok(saved.committed && saved.rollbackCheckpoint);
    assert.equal(saved.revisionAfter,dry.revisionAfter);
    assert.equal((await call(route,{proposal})).status,"covered");
    await call(route,{proposal,expectedRevision,candidateId:"extend"},409);
    const restored=await call(tx,{kind:"restore",expectedRevision:saved.revisionAfter,checkpointId:saved.rollbackCheckpoint.id,commit:true});
    assert.ok(restored.committed);
    assert.equal((await call(route,{proposal})).status,"extendable");
  }finally{
    await service?.close();
    await rm(dir,{recursive:true,force:true});
  }
});
