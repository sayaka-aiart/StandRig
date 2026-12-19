// SPDX-License-Identifier: Apache-2.0
import {test} from "node:test";
import assert from "node:assert/strict";
import {operationSchema} from "@standrig/contracts";
import {geometryRequestSchema} from "@standrig/contracts/geometry";
import {resolvePartDrawOrder} from "@standrig/core/drawOrder";
import {geometryWithSway,headRequest} from "./fixtures/geometry-model.mjs";
import {fitSurface,shapeFor,projectSurface,surfaceDepth} from "@standrig/core/surfaceFit";
import {surfaceProjectionCandidates} from "@standrig/core/surfaceProjection";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {frameAt,projector} from "@standrig/core/depthProjection";
import {defaultParameterValues} from "@standrig/core/parameters";
import {createBlankRgba} from "@standrig/core/png";
import {applyContourShade} from "@standrig/core/contourShade";
import {validateRig} from "@standrig/core/inspect";

test("alpha contour rejects padding, fits tilted axes, limb joint and tapered clothing",()=>{
  const image=createBlankRgba(128,128,[0,0,0,0]);
  const fit=shape=>fitSurface("example",shape,image,{left:12,top:20,width:256,height:256});
  assert.throws(()=>fit("neck"),/visible artwork/);
  for(let y=14;y<114;y++)for(let x=0;x<128;x++) {
    if(Math.abs(x-34-.46*y)<6+.12*y)image.data[(128*y+x)*4+3]=255;
  }
  assert.equal(fit("neck").bounds.top,48);
  assert.ok(fit("neck").axis.x>.3 && fit("neck").axis.x<.6);
  const face=fit("face"), limb=fit("limb"),skirt=fit("skirt");
  assert.ok(limb.joint && limb.joint.y>limb.sections[0].y);
  assert.ok(skirt.sections.at(-1).radius>skirt.sections[0].radius);
  const shapes=["face","eye","lid","nose","mouth","ear","neck","torso","chest","limb","skirt","garment","fringe","hair","back-hair","detail"];
  const depths=shapes.map(shape=>surfaceDepth(fit(shape),face,face.center,true,.34));
  assert.ok(depths.every(Number.isFinite));
  assert.ok(depths[3]>depths[4] && depths[4]>depths[0] && depths[12]>depths[14]);
  assert.equal(shapeFor({kind:"image",name:"白目とまぶた",role:"eye-left"}),"eye");
  assert.equal(shapeFor({kind:"image",name:"右腕"}),"limb");
  assert.equal(shapeFor({kind:"image",name:"鼻"}),"nose");
  assert.equal(shapeFor({kind:"image",name:"スカート"}),"skirt");
  const atRest=projectSurface(limb,face,limb.center,false,0,0,.22,0,1000);
  assert.equal(atRest.x,limb.center.x);assert.equal(atRest.y,limb.center.y);
});

const proposal={mode:"head",partIds:headRequest.partIds,surface:{occlusion:true}};
test("surface candidates keep neutral, locks, original XY layers, and reverse the far-eye treatment",async()=>{
  const rig=geometryWithSway();
  const part=id=>rig.parts.find(p=>p.id===id);
  const mesh=part("head").artMesh;
  mesh.generator.quality={lockedVertexIds:[mesh.vertices[0].id]};
  const original=structuredClone(rig);
  geometryRequestSchema.parse({proposal});
  const {candidates,surfaces}=await surfaceProjectionCandidates(rig,".",proposal);
  assert.equal(surfaces[0].protectedCount,1);
  assert.ok(candidates.some(c=>c.pass && c.poseCount===25 && !c.inverted && !c.degenerate));
  const chosen=candidates.find(c=>c.pass);
  chosen.operations.forEach(o=>operationSchema.parse(o));
  const model=previewGeometry(rig,chosen.operations);
  assert.ok(validateRig(model).ok);
  const head=model.parts.find(p=>p.id==="head");
  assert.ok(head.artMesh.multiBindings[0].keyforms.every(k=>!k.offsets.some(o=>o.vertexId===mesh.vertices[0].id)));
  const eye=(m,id,x)=>{
    const frame=frameAt(m,{...defaultParameterValues(m),ParamAngleX:x});
    const posed=projector(m,m.parts.find(p=>p.id===id),frame);
    const xx=posed.vertices.map(v=>posed.project(v).x);
    return [Math.max(...xx)-Math.min(...xx),frame.parts.get(id).opacity];
  };
  for(const id of ["left-eye","right-eye"])assert.deepEqual(eye(rig,id,0),eye(model,id,0));
  for(const x of [-30,30]){
    const [near,far]=(x>0?["left-eye","right-eye"]:["right-eye","left-eye"]).map(id=>eye(model,id,x));
    assert.ok(near[0]>far[0] && near[1]>far[1],JSON.stringify({near,far}));
  }
  // A hand-authored far-eye squeeze is already providing the occlusion.
  const authored=structuredClone(rig);
  const right=authored.parts.find(p=>p.id==="right-eye").artMesh;
  right.bindings=[{parameter:"ParamAngleX",additive:true,keys:[{input:0,offsets:[]},
    {input:30,offsets:right.vertices.map(v=>({vertexId:v.id,x:-.38*v.x,y:0}))}]}];
  const extra=await surfaceProjectionCandidates(authored,".",{mode:"head",partIds:["right-eye"],
    surface:{compose:true,occlusion:true}});
  const amendedEye=previewGeometry(authored,extra.candidates.find(c=>c.pass).operations);
  const [width,opacity]=eye(amendedEye,"right-eye",30);
  assert.equal(opacity,1);
  assert.ok(width>.9*eye(authored,"right-eye",30)[0]);
  await assert.rejects(surfaceProjectionCandidates(model,".",proposal),/protected/);
  assert.deepEqual(rig,original);
  mesh.multiBindings=[{parameters:["ParamAngleX","ParamAngleY"],additive:true,keyforms:[
    {inputs:{ParamAngleX:0,ParamAngleY:0},offsets:[{vertexId:mesh.vertices[5].id,x:.1,y:0}]}
  ]}];
  await assert.rejects(surfaceProjectionCandidates(rig,".",proposal),/compose/);
  const other=await surfaceProjectionCandidates(rig,".",{...proposal,surface:{compose:true}});
  const amended=previewGeometry(rig,other.candidates[0].operations).parts.find(p=>p.id==="head");
  assert.deepEqual(amended.artMesh.multiBindings[0],mesh.multiBindings[0]);
  assert.equal(amended.artMesh.multiBindings.length,2);
});

test("depth effects use partial clipping and neck shading, leaving prior clips and opacity intact",async()=>{
  const rig=geometryWithSway();
  const left=rig.parts.find(p=>p.id==="left-eye"),right=rig.parts.find(p=>p.id==="right-eye");
  const nose={...structuredClone(left),id:"nose",role:"face-feature",name:"Nose",drawOrder:720,bindings:[]};
  nose.transform.x=0;nose.transform.y=8;
  delete nose.artMesh;
  const fringe={...structuredClone(nose),id:"fringe",name:"Fringe",role:"hair-front",drawOrder:730};
  fringe.transform.y=-20;
  rig.parts.push(nose,fringe);
  const ear={...structuredClone(nose),id:"ear",name:"Ear",drawOrder:210};
  ear.transform.x=-52;
  rig.parts.push(ear);
  right.clip={mode:"alpha",maskPartId:"head"};
  right.bindings.push({property:"opacity",parameter:"ParamAngleX",keys:[{input:0,value:1}],additive:false});
  const report=await surfaceProjectionCandidates(rig,".",{...proposal,partIds:["left-eye","right-eye","nose","fringe","ear","neck"]});
  const best=report.candidates[0];
  assert.ok(best.pass);
  assert.deepEqual(report.newMeshes,["nose","fringe","ear"]);
  assert.ok(!nose.artMesh);
  const model=previewGeometry(rig,best.operations);
  const byId=id=>model.parts.find(p=>p.id===id);
  assert.deepEqual(byId("right-eye").bindings,right.bindings);
  assert.deepEqual(byId("right-eye").clip,right.clip);
  assert.ok(byId("left-eye").clip.invert);
  assert.deepEqual(byId("left-eye").clip.maskPartIds,["nose","fringe"]);
  assert.deepEqual(byId("ear").clip.maskPartIds,["head"]);
  const shade=byId("neck").contourShade;
  const image=createBlankRgba(16,20,[220,171,142,255]);
  assert.equal(applyContourShade(image,shade,{}),image);
  const tilted=applyContourShade(image,shade,{ParamAngleY:30},-1);
  assert.ok(tilted.data[8*4]<220);
  assert.equal(tilted.data[8*4+3],255);
  assert.equal(tilted.data.at(-4),220);
});

test("torso depth switches a crossing sleeve without replacing an authored order",async()=>{
  const rig=geometryWithSway(),s=rig.parts.find(p=>p.id==="ribbon");
  s.name="Sleeve";s.transform.x=124;
  const request={mode:"body",partIds:[s.id],referencePartId:"body",yawDegrees:35,surface:{occlusion:true}};
  const report=await surfaceProjectionCandidates(rig,".",request);
  const best=report.candidates[0];
  assert.ok(best.pass);
  const sleeve=previewGeometry(rig,best.operations).parts.find(p=>p.id===s.id);
  assert.ok(sleeve.drawOrderBinding);
  assert.equal(resolvePartDrawOrder(sleeve,{ParamBodyAngleX:0}),s.drawOrder);
  assert.ok(resolvePartDrawOrder(sleeve,{ParamBodyAngleX:30})>100);
  s.drawOrderBinding=sleeve.drawOrderBinding;
  const preserved=await surfaceProjectionCandidates(rig,".",request);
  assert.ok(!preserved.candidates[0].operations.some(o=>o.action.type==="part-draw-order"));
});

test("existing compressed turns can use a smoother correction with unchanged QA and full angle range",async()=>{
  for(const scale of [.31,.24]){
    const rig=geometryWithSway();
    const mesh=rig.parts.find(p=>p.id==="head").artMesh;
    mesh.bindings=["ParamAngleX","ParamAngleY"].map((parameter,k)=>({parameter,additive:true,
      keys:[{input:0,offsets:[]},{input:30,offsets:mesh.vertices.map(v=>({
        vertexId:v.id,x:k?0:(scale-1)*(v.x-55),y:k?-.06*(v.y-55):0
      }))}]}));
    const original=structuredClone(mesh);
    const report=await surfaceProjectionCandidates(rig,".",{mode:"head",partIds:["head"],surface:{compose:true}});
    const fallback=report.candidates.find(c=>c.id==="surface-relaxed");
    assert.ok(report.candidates.filter(c=>c!==fallback).every(c=>!c.pass));
    assert.equal(fallback.poseCount,25);
    assert.equal(fallback.pass,scale===.31);
    assert.ok(fallback.operations.some(o=>o.action.inputs.ParamAngleX===30 && o.action.inputs.ParamAngleY===30));
    assert.deepEqual(mesh,original);
  }
});
