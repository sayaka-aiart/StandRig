// SPDX-License-Identifier: Apache-2.0
import {test} from "node:test";
import assert from "node:assert/strict";
import {geometryWithSway} from "./fixtures/geometry-model.mjs";
import {spatialCandidates} from "@standrig/core/spatialCandidates";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {geometryRequestSchema} from "@standrig/contracts/geometry";
import {radialField} from "@standrig/core/poseFields";
import {recoverRelief} from "@standrig/core/faceBinding";
import {defaultParameterValues} from "@standrig/core/parameters";
import {frameAt,projector} from "@standrig/core/depthProjection";
import {validateRig} from "@standrig/core/inspect";

const ids=["left-eye","right-eye","mouth"];
const req={mode:"spatial",region:"head",partIds:[...ids,"head"],face:{bind:ids,contour:.65,depthFit:.6}};
const combo={...req,compose:true,eyes:[{iris:"left-eye",blink:"ParamEyeLOpen",aperture:true},{iris:"right-eye",blink:"ParamEyeROpen",aperture:true}],correctives:[{partId:"mouth",axes:["ParamAngleX","ParamMouthForm"],samples:[{inputs:[30,1],x:1,y:-1},{inputs:[30,0],x:0,y:0},{inputs:[0,1],x:0,y:0}]}]};
const point=(r,id,values)=>{
  const p=r.parts.find(p=>p.id===id);
  const view=projector(r,p,frameAt(r,{...defaultParameterValues(r),...values}));
  return view.project(view.vertices[40]);
};
test("surface attachments, contour, gaze and pose fields bake to ordinary layers",async()=>{
  const r=geometryWithSway(),source=structuredClone(r);
  geometryRequestSchema.parse({proposal:combo});
  const a=await spatialCandidates(r,".",combo),c=a.candidates[0];
  assert.ok(c.pass && c.poseCount>=80 && !c.inverted);
  assert.equal(a.correctiveLayers,3);
  assert.ok(a.attachments.every(m=>m.bound===81));
  assert.equal(a.relief.maxAdjustment,0);
  const model=previewGeometry(r,c.operations);
  assert.ok(validateRig(model).ok);
  for(const id of combo.partIds)assert.deepEqual(point(model,id,{}),point(r,id,{}));
  const look=point(model,ids[0],{ParamEyeBallX:1});
  assert.ok(look.x>point(r,ids[0],{}).x+1);
  const mouth=point(model,"mouth",{ParamAngleX:30,ParamMouthForm:1});
  const rest=point(model,"mouth",{ParamAngleX:30});
  assert.ok(Math.abs(mouth.x-rest.x-1)<1e-5 && Math.abs(mouth.y-rest.y+1)<1e-5);
  assert.deepEqual(source,r);
  await assert.rejects(spatialCandidates(model,".",combo),/protected/);
  await assert.rejects(spatialCandidates(r,".",{...req,partIds:ids}),/Include the face/);
  await assert.rejects(spatialCandidates(r,".",{...combo,samples:5}),/100 operations/);
});
test("a bound feature follows a locally pinned face rather than an independent turn",async()=>{
  const r=geometryWithSway(),face=r.parts.find(p=>p.id==="head");
  const m=face.artMesh;
  m.generator.quality={...m.generator.quality,pinnedVertexIds:m.vertices.slice(0,-2).map(v=>v.id)};
  const result=async follow=>{
    const a=await spatialCandidates(r,".",{...req,face:{...req.face,follow}});
    return point(previewGeometry(r,a.candidates[0].operations),"mouth",{ParamAngleX:30});
  };
  const on=await result(1),off=await result(0);
  assert.ok(Math.abs(on.x-point(r,"mouth",{}).x)<.001 && Math.abs(off.x-on.x)>2);
});
test("RBF interpolates sparse mixed poses and pins neutral exactly",()=>{
  const node={inputs:[.5,-.8,1],x:3,y:1};
  const f=radialField([node,{inputs:[-.4,.4,0],x:-2,y:0}],.55);
  assert.ok(Math.abs(f(node.inputs).x-3)<1e-7 && Math.abs(f([0,0,0]).x)<1e-7);
  assert.throws(()=>radialField([node,node],1),/Separate/);
});
test("opposite views recover relief, reject camera pans and respect pins",()=>{
  const points=[0,1,2,3,4].map(i=>({p:{x:i,y:0,z:i},weights:i?[{}]:[]}));
  const views=[-1,1,0,0].map(s=>points.map(({p})=>({x:p.x+s*(3+2*p.z*Math.sin(24*Math.PI/180)),y:0})));
  const result=recoverRelief(points,views,.5,80,1);
  assert.ok(result.confidence[0]>.99 && result.confidence[1]===0);
  assert.equal(points[0].p.z,0);
  assert.ok(Math.abs(points[4].p.z-5)<1e-6);
});
test("upper, lower and shine use separate blink and gaze layers",async()=>{
  const rig=geometryWithSway(),iris=rig.parts.find(p=>p.id==="left-eye");
  for(const [id,dy] of [["upper",-9],["lower",9],["shine",0]]){
    const p=structuredClone(iris);
    p.id=id;p.bindings=[];p.transform.y+=dy;
    if(dy)p.transform.scaleY=.25;
    rig.parts.push(p);
  }
  const eye={iris:iris.id,upper:"upper",lower:"lower",shine:"shine",blink:"ParamEyeLOpen",aperture:true};
  const p={...req,partIds:["head",iris.id,"upper","lower","shine"],face:{bind:[iris.id]},eyes:[eye]};
  const result=await spatialCandidates(rig,".",p);
  assert.equal(result.correctiveLayers,4);
  assert.ok(result.candidates[0].pass);
  const model=previewGeometry(rig,result.candidates[0].operations);
  const gap=v=>point(model,"lower",v).y-point(model,"upper",v).y;
  assert.ok(gap({ParamEyeLOpen:0})<gap({}));
  assert.ok(point(model,"shine",{ParamEyeBallX:1}).x<point(model,iris.id,{ParamEyeBallX:1}).x);
});
