// SPDX-License-Identifier: Apache-2.0
import {test} from "node:test";
import assert from "node:assert/strict";
import {vec,angles,slerp,rotate3,skeleton,forward3,length3,sub3} from "@standrig/core/spatialRig";

const near=(v,w,e=1e-7)=>assert.ok(Math.abs(v-w)<e,v+" != "+w);
const bones=skeleton([
  {id:"forearm",parent:"arm",from:vec(0,2),to:vec(0,3),vertical:vec(90)},
  {id:"arm",from:vec(),to:vec(0,2),horizontal:vec(0,0,90)}
]);
test("spatial FK joins parent pivots and SLERP takes the short arc across 180 degrees",()=>{
  const mid=slerp(angles(vec(0,0,170)),angles(vec(0,0,-170)),.5);
  near(rotate3(mid,vec(1)).x,-1);
  const pose=forward3(bones,1,1);
  near(pose.get("arm").to.x,-2);
  near(length3(sub3(pose.get("arm").to,pose.get("forearm").from)),0);
  near(pose.get("forearm").to.z,1);
  near(forward3(bones,-.5,0).get("arm").to.x,Math.SQRT2);
  assert.throws(()=>skeleton([{...bones[0],parent:"forearm"},bones[1]]),/cyclic/);
  assert.throws(()=>skeleton([bones[0],bones[0]]),/unique/);
  assert.throws(()=>skeleton([{...bones[0],to:vec()}]),/rest/);
});

import {normalizeWeights,nearestBones,skin3,palette3,project3} from "@standrig/core/spatialSkin";
test("dual quaternion skinning keeps volume through opposing twists and respects locked points",()=>{
  const pair=skeleton([1,-1].map(d=>({id:String(d),from:vec(2,1),to:vec(2,4),horizontal:vec(0,70*d)})));
  const palette=palette3(pair,forward3(pair,1,0));
  const p=vec(4,3);
  const weights=nearestBones(p,pair,1);
  near(weights[0].weight,.5);
  near(length3(sub3(skin3({p,weights},palette),p)),0);
  near(skin3({p,weights:[{bone:"1",weight:1}]},palette).z,-2*Math.sin(70*Math.PI/180));
  assert.deepEqual(skin3({p,weights:[]},palette),p);
  assert.throws(()=>normalizeWeights([{bone:"other",weight:1}],new Set(["1"])),/weights/);
  assert.throws(()=>project3(vec(0,0,5),vec(),{x:0,y:0,distance:5}),/camera/);
});

import {geometryWithSway} from "./fixtures/geometry-model.mjs";
import {spatialCandidates,spatialScene} from "@standrig/core/spatialCandidates";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {geometryRequestSchema} from "@standrig/contracts/geometry";
const face={mode:"spatial",region:"head",partIds:["head","left-eye","right-eye","mouth"]};
test("silhouette fitting and hierarchical skinning produce checked additive grids without changing the source",async()=>{
  const rig=geometryWithSway(),original=structuredClone(rig);
  geometryRequestSchema.parse({proposal:face});
  const result=await spatialCandidates(rig,".",face),best=result.candidates[0];
  assert.ok(best.pass && best.poseCount===25 && result.peakDisplacement>8);
  assert.equal(best.operations.length,36);
  for(const op of best.operations){
    const {inputs,offsets}=op.action;
    if(!inputs.ParamAngleX&&!inputs.ParamAngleY)assert.ok(offsets.every(d=>d.x===0 && d.y===0));
  }
  const projected=previewGeometry(rig,best.operations);
  await assert.rejects(spatialCandidates(projected,".",face),/protected/);
  const tilted={...face,partIds:["head"],samples:5};
  assert.equal((await spatialCandidates(rig,".",tilted)).candidates[0].operations.length,25);
  assert.deepEqual(rig,original);
});

import {rasterDepth,depthOrders} from "@standrig/core/spatialDepth";
import {createBlankRgba} from "@standrig/core/png";
function plane(id,z){
  const screen=[vec(0,0,z),vec(8,0,z),vec(8,8,z),vec(0,8,z)];
  return {id,screen,world:screen,uv:screen.map(p=>({u:p.x/8,v:p.y/8})),triangles:[0,1,2,0,2,3],
    image:createBlankRgba(8,8,[100,200,50,255])};
}
test("Z raster rejects transparent texels, respects neutral order and defers ambiguous crossings",()=>{
  const a=plane("ribbon",1),b=plane("body",2);
  b.image.data[3]=0;
  const {owner}=rasterDepth([a,b],undefined,8);
  assert.equal(owner[0],0);assert.equal(owner[1],1);
  const frames=Array.from({length:25},(_,k)=>({i:Math.floor(k/5),j:k%5,meshes:[plane("ribbon",Math.floor(k/5)-2.4),plane("body",0)]}));
  const check=()=>depthOrders(geometryWithSway(),[{partId:"ribbon",referencePartId:"body"}],frames,
    ["ParamBodyAngleX","ParamBodyAngleY"],[[-30,-15,0,15,30],[-30,-15,0,15,30]]);
  const result=check();
  assert.equal(result.operations.length,1);
  near(result.reports[0].switchAt,6);
  const nearCrossing=frames[12].meshes[0];
  const outlier=plane("corner",100);
  frames[12].meshes[0]={...nearCrossing,
    screen:nearCrossing.screen.concat(outlier.screen.map(p=>vec(p.x/8,p.y/8,p.z))),
    uv:nearCrossing.uv.concat(outlier.uv),triangles:nearCrossing.triangles.concat([4,5,6,4,6,7])};
  const mixed=check();
  assert.equal(mixed.reports[0].status,"review-crossing");
  assert.equal(mixed.operations.length,0);
  frames[12].meshes[0]=nearCrossing;
  frames[0].meshes[0].opacity=0;
  assert.equal(check().reports[0].status,"retained");
  frames[0].meshes[0].opacity=1;
  frames[0].meshes[0].screen[0].z=12;
  assert.equal(check().operations.length,0);
});

import {stepStrands} from "@standrig/core/strandPhysics";
import {dynamicsCandidates,checkStrands} from "@standrig/core/dynamicsCandidates";
test("XYZ constraints respond to depth, moving shoulder capsules and independent pitch drive",()=>{
  const rig=geometryWithSway(),a=vec(.21,.72,.08),b=vec(.22,1.2,.08);
  const spatial={depthTravel:.22,viewYaw:25,colliders:[{a,b,radius:.07}]};
  const proposal={mode:"dynamics",strands:[{partId:"ribbon",chainId:"sway",constraints:{travel:.4,spatial}}]};
  geometryRequestSchema.parse({proposal});
  const result=dynamicsCandidates(rig,proposal);
  assert.ok(result.candidates[0].pass);
  const model=previewGeometry(rig,result.candidates[0].operations);
  for(const fps of [30,60,120]){
    const qa=checkStrands(model,["sway"],fps);
    const r=qa.trials[1].reports[0];
    assert.ok(qa.pass && r.maxDepth>.14 && r.contactFrames>0 && r.penetration<1e-5);
  }
  const chain=structuredClone(model.physics.chains[0]);
  const config=chain.xpbd.spatial;
  const run=(target,y)=>{
    let out;
    for(let i=0;i<60;i++)[out]=stepStrands([{chain,target,state:out?.state}],{ParamAngleY:y},1/60);
    return out;
  };
  const nearSide=run(.6,0);
  config.colliders[0].attachment={parameter:"ParamAngleY",pivot:vec(),degreesPerUnit:vec(2)};
  const away=run(.6,-30);
  assert.equal(away.state.contacts,0);
  assert.ok(nearSide.state.particles.at(-1).z>away.state.particles.at(-1).z+.03);
  config.depthInput={parameter:"ParamAngleY",scale:.02};
  assert.ok(run(0,30).value>.08);
  const trials=checkStrands({...model,physics:{enabled:true,chains:[chain]}},["sway"]).trials;
  assert.equal(trials.length,6);
  assert.ok(trials[2].reports[0].maxDepth>.08);
  config.colliders[0].a.z=NaN;
  assert.throws(()=>run(.6,0),/Invalid XPBD/);
});

test("settled drape joins depth and skinning without a runtime dependency",async()=>{
  const proposal={mode:"spatial",region:"body",partIds:["ribbon","body"],bones:[
    {id:"base",from:vec(160,250),to:vec(160,190)}],
    drapes:[{partId:"ribbon",travel:.16,depthTravel:.12}],
    occlusion:[{partId:"ribbon",referencePartId:"body"}]};
  geometryRequestSchema.parse({proposal});
  const result=await spatialCandidates(geometryWithSway(),".",proposal);
  assert.equal(result.visibility[0].samples.length,25);
  assert.ok(result.candidates[0].pass && result.peakDisplacement>4);
});

import {solveGoals3} from "@standrig/core/spatialRig";
test("two-link IK reaches the target, clamps overextension and carries a child hand",()=>{
  const chain=skeleton([...bones,{id:"hand",parent:"forearm",from:vec(0,3),to:vec(0,3.5)}]);
  const goal={upper:"arm",lower:"forearm",pole:vec(0,0,1),horizontal:vec(1,-1,0)};
  const pose=forward3(chain,0,0);
  const [hit]=solveGoals3(chain,pose,[goal],1,0);
  near(hit.miss,0);assert.ok(hit.elbow.z>0);
  near(length3(sub3(pose.get("forearm").to,vec(1,2))),0);
  near(length3(sub3(pose.get("hand").from,hit.tip)),0);
  near(length3(pose.get("arm").to),2);
  const [miss]=solveGoals3(chain,forward3(chain,0,0),[{...goal,horizontal:vec(0,3)}],1,0);
  near(miss.miss,3);
  const neutral=forward3(chain,0,0);
  assert.throws(()=>solveGoals3(chain,neutral,[goal,goal],0,0),/Overlapping/);
  assert.deepEqual(neutral,forward3(chain,0,0));
});

import {resolvePartBlendColors} from "@standrig/core/blendColors";
import {validateRig} from "@standrig/core/inspect";
test("surface lighting writes bounded color grids, preserves neutral and respects existing colors",async()=>{
  const rig=geometryWithSway(),light={partIds:["head"],direction:vec(-1,-.3,1),strength:.55};
  const request={...face,light};
  geometryRequestSchema.parse({proposal:request});
  const result=await spatialCandidates(rig,".",request);
  const report=result.lighting[0];
  assert.ok(report.min<-.03 && report.max>0 && report.maxOcclusion>0);
  const model=previewGeometry(rig,result.candidates[0].operations),head=model.parts.find(p=>p.id==="head");
  assert.equal(resolvePartBlendColors(head,{ParamAngleX:0,ParamAngleY:0}),undefined);
  assert.ok(validateRig(model).ok);
  rig.parts.find(p=>p.id==="head").blendColors={multiply:[1,.9,.8]};
  await assert.rejects(spatialCandidates(rig,".",request),/color keys/);
});

test("authored eye turns retain their centre while an unbound axis still moves",async()=>{
  const rig=geometryWithSway(),eye=rig.parts.find(p=>p.id==="left-eye");
  eye.bindings.push({parameter:"ParamAngleX",property:"x",additive:true,
    keys:[{input:-30,value:-4},{input:0,value:0},{input:30,value:4}]});
  const request={...face,partIds:[eye.id]};
  await assert.rejects(spatialCandidates(rig,".",request),/enabling compose/);
  const result=await spatialCandidates(rig,".",{...request,compose:true});
  assert.deepEqual(result.surfaces[0].authoredAxes,["ParamAngleX"]);
  const actions=result.candidates[0].operations.map(o=>o.action);
  const mean=(axis,coord)=>{
    const {offsets}=actions.find(a=>a.inputs[axis]>0 && Object.values(a.inputs).includes(0));
    return offsets.reduce((n,d)=>n+d[coord],0)/offsets.length;
  };
  near(mean("ParamAngleX","x"),0,1e-4);
  near(mean("ParamAngleX","y"),0,1e-4);
  assert.ok(Math.abs(mean("ParamAngleY","y"))>1);
});

import {createSpatialProjector} from "@standrig/runtime/spatialBatch";
test("an articulated batch accepts IK via the public contract and can run without a browser",async()=>{
  const proposal={mode:"spatial",region:"body",partIds:["ribbon"],previewBatch:true,
    bones:[{id:"arm",from:vec(120,170),to:vec(120,200)},{id:"forearm",parent:"arm",from:vec(120,200),to:vec(120,230)}],
    skins:[{partId:"ribbon",bones:["forearm"]}],
    goals:[{upper:"arm",lower:"forearm",pole:vec(0,0,1),horizontal:vec(6,-1)}]};
  geometryRequestSchema.parse({proposal});
  const {batch,goals,candidates}=await spatialCandidates(geometryWithSway(),".",proposal);
  assert.ok(goals[0].miss>1 && candidates[0].pass);
  const cpu=createSpatialProjector(batch);
  const {xyz,backend}=cpu.project([[0,0],[1,0]]);
  assert.equal(backend,"typescript");
  assert.equal(xyz.length,batch.points.length*6);
  near(xyz[0],batch.points[0].p.x,.0001);
  assert.ok(Math.abs(xyz[xyz.length/2]-xyz[0])>1);
  assert.throws(()=>cpu.project([[2,0]]));
  cpu.dispose();
  assert.throws(()=>cpu.project([[0,0]]));
  await assert.rejects(spatialCandidates(geometryWithSway(),".",{...face,samples:5,light:{partIds:["head"],direction:vec(1)}}),/100 operations/);
});
