// SPDX-License-Identifier: Apache-2.0
import {mkdir,mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {createLocalService} from "../apps/service/dist/service.js";
import {test} from "node:test";
import assert from "node:assert/strict";
import {fitFixture} from "./fixtures/depth-fit.mjs";
import {geometryRequestSchema} from "@standrig/contracts/geometry";
import {spatialCandidates} from "@standrig/core/spatialCandidates";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {fitObjective} from "@standrig/core/fitDepth";
import {searchDepthProfiles} from "@standrig/runtime/spatialBatch";

const fixture=await fitFixture();
const {rig,proposal,render,model,target}=fixture;
const result=await spatialCandidates(rig,".",proposal);
test("multi-view calibration improves baked masks and unseen diagonals while preserving neutral",async()=>{
  geometryRequestSchema.parse({proposal});
  const c=result.candidates[0],fit=result.calibration;
  assert.ok(c.pass && c.poseCount===25 && !c.inverted && fit.after<fit.before*.6);
  assert.ok(fit.baked.mean<fit.original.mean*.5 && fit.smooth.after<fit.smooth.before);
  const tuned=previewGeometry(rig,c.operations),base=await model(proposal.depth);
  assert.deepEqual((await render(tuned,[0,0])).data,(await render(rig,[0,0])).data);
  for(const inputs of [[30,30],[-30,-30],[15,-15]]){
    const truth=(await render(target,inputs)).data;
    const error=async r=>(await render(r,inputs)).data.reduce((s,v,k)=>s+(k%4===3?Math.abs(v-truth[k]):0),0);
    assert.ok(await error(tuned)<await error(base));
  }
  assert.equal(result.previewDataUrl,undefined);
});
test("analytic soft silhouette adjoint agrees with central differences on all profile coefficients",()=>{
  const batch=result.calibration.search,coeff=[.16,.016,-.02,.05],eps=1e-5;
  const {grad}=fitObjective(batch,coeff);
  for(const i of [0,1,2,3]){
    const f=x=>fitObjective(batch,coeff.map((v,j)=>v+(i===j?x:0))).loss;
    assert.ok(Math.abs((f(eps)-f(-eps))/(2*eps)-grad[i])<.002);
  }
});
test("preview ranking supplies a CPU-verified seed, soft volume prior limits changes",async()=>{
  const batch=result.calibration.search;
  const {backend,ranking,seed}=searchDepthProfiles(batch);
  assert.equal(backend,"typescript");
  assert.equal(ranking.length,11);
  assert.ok(seed[0]>0 && Math.abs(fitObjective(batch,seed).loss-ranking[0].loss)<.001);
  const r=await spatialCandidates(rig,".",{...proposal,calibrate:{...proposal.calibrate,seed,volume:1,preview:true,previewSearch:false}});
  assert.ok(r.candidates[0].pass && r.calibration.volumeRatio<result.calibration.volumeRatio);
  assert.equal(r.calibration.search,undefined);
  assert.match(r.previewDataUrl,/^data:image\/png/);
});
test("refuse ambiguous or incompatible views, protect an already matching silhouette",async()=>{
  const same=await spatialCandidates(rig,".",{...proposal,depth:.42});
  assert.ok(!same.candidates[0].pass);
  const [a,b]=proposal.calibrate.views;
  const check=views=>spatialCandidates(rig,".",{...proposal,calibrate:{...proposal.calibrate,views}});
  await assert.rejects(check([a,a]),/different/);
  await assert.rejects(check([a,{...b,inputs:[28,30]}]),/grid views/);
  await assert.rejects(check([a,{...b,image:{file:"../ref.png",sha256:"0".repeat(64)}}]),/basename/);
});

test("read-only batch, multi-output strands, calibrated lighting, save and rollback use the same revision",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"standrig-depth-"));
  let app;
  try{
    await mkdir(path.join(dir,"public"));
    await writeFile(path.join(dir,"public","rig.json"),JSON.stringify(rig));
    app=await createLocalService({dataDir:dir,port:0});
    const call=async(route,body,status=200)=>{
      const response=await fetch(app.url+"/api/"+route,body?{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{});
      const result=await response.json();
      assert.equal(response.status,status,JSON.stringify(result).slice(0,260));
      return result;
    };
    const geometry="modeling/geometry-candidates",transaction="modeling/transaction";
    let expectedRevision=(await call("context")).context.revision;
    const qa={poses:["neutral"],width:96,height:96,physics:false};
    const motion={mode:"dynamics",strands:[{partId:"ribbon",chainId:"sway",constraints:{
      travel:.4,spatial:{depthTravel:.2,bend:.4,twist:.65,inertia:.4,outputs:[
        {at:.5,component:"bend",parameter:"ParamHairSide"},{at:.8,component:"twist",parameter:"ParamHairFront"}]}}}]};
    const searchOnly={...proposal,calibrate:{...proposal.calibrate,searchOnly:true}};
    const first=await call(geometry,{proposal:searchOnly,expectedRevision});
    assert.ok(first.readOnly && first.search && !first.operations && first.revision===expectedRevision);
    const {seed}=searchDepthProfiles(first.search);
    const tuned={...proposal,calibrate:{...proposal.calibrate,previewSearch:false,seed},
      light:{partIds:["head"],direction:{x:-1,y:-.4,z:1},local:{rim:.3,bands:4}}};
    let undo;
    for(const [request,candidateId] of [[motion,"xpbd"],[tuned,"spatial"]]){
      const {operations}=await call(geometry,{proposal:request,candidateId,expectedRevision});
      assert.ok(operations?.length);
      const preview=await call(transaction,{expectedRevision,operations,qa,commit:false});
      assert.ok(preview.ok && !preview.committed,JSON.stringify(preview.operationGateIssues));
      const saved=await call(transaction,{expectedRevision,operations,qa,commit:true});
      assert.ok(saved.committed && saved.revisionAfter===preview.revisionAfter);
      await call(geometry,{proposal:searchOnly,expectedRevision},409);
      undo={kind:"restore",expectedRevision:saved.revisionAfter,checkpointId:saved.rollbackCheckpoint.id,commit:true};
      expectedRevision=saved.revisionAfter;
    }
    const rollback=await call(transaction,undo);
    assert.ok(rollback.committed);
  }finally{await app?.close();await rm(dir,{recursive:true,force:true});}
});
