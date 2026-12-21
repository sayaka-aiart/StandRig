// SPDX-License-Identifier: Apache-2.0
import {test} from "node:test";
import assert from "node:assert/strict";
import {jawNeckSurface,bakeJawNeck,bakeJawDetail} from "@standrig/core/headNeck";
import {fitIllustrationHead} from "@standrig/core/illustrationHead";
import {createRectArtMesh} from "@standrig/core/artMesh";
import {DEFAULT_TRANSFORM,RIG_SCHEMA_VERSION} from "@standrig/core/types";
import {CUBISM_PARAMETERS} from "@standrig/core/parameters";

const fit=fitIllustrationHead({width:100,height:135,data:new Uint8ClampedArray(100*135*4).fill(255)},
  {x:100,y:0,width:400,height:540});
test("jaw rotates while the base stays in torso space",()=>{
  const a=jawNeckSurface(fit,0,0),b=jawNeckSurface(fit,40,30);
  assert.deepEqual(a.points.slice(-a.sides),b.points.slice(-b.sides));
  assert.notEqual(a.points[0].x,b.points[0].x);
  assert.ok(b.indices.every(i=>i>=0&&i<b.points.length));
});
test("neck correction is additive, neutral-safe and repeatable",()=>{
  const source={schemaVersion:RIG_SCHEMA_VERSION,name:"test",stage:{width:600,height:800},
    parts:[{id:"neck",name:"neck",assetId:"neck",kind:"image",visible:true,parentId:null,drawOrder:0,
      transform:{...DEFAULT_TRANSFORM,x:230,y:450,pivotX:0,pivotY:0},
      artMesh:{...createRectArtMesh(140,220,{preset:"face-feature",columns:6,rows:8}),enabled:true}}],
    assets:[{id:"neck",name:"neck",width:140,height:220,type:"image"}],
    parameters:structuredClone(CUBISM_PARAMETERS),metadata:{parameterConvention:"cubism"},physics:{enabled:false,chains:[]}};
  const {rig}=bakeJawNeck(source,fit,"neck");
  const grid=rig.parts[0].artMesh.multiBindings.at(-1);
  assert.equal(grid.keyforms.length,25);
  assert.ok(grid.keyforms.some(k=>k.offsets.some(o=>Math.abs(o.x)>0.01)));
  assert.ok(grid.keyforms.filter(k=>!k.inputs.ParamAngleY).every(k=>!k.offsets.length));
  assert.deepEqual(bakeJawNeck(rig,fit,"neck").rig,rig);
  const detail=bakeJawDetail(source,fit,{skin:"neck"}).rig;
  const keys=detail.parts[0].artMesh.multiBindings.at(-1).keyforms;
  assert.ok(keys.some(k=>k.offsets.some(o=>Math.abs(o.y)>.01)));
  assert.ok(keys.filter(k=>!k.inputs.ParamAngleY).every(k=>!k.offsets.length));
  assert.deepEqual(bakeJawDetail(detail,fit,{skin:"neck"}).rig,detail);
  assert.throws(()=>bakeJawDetail(source,fit,{skin:"neck",line:"neck"}));
  source.parts[0].locked=true;
  assert.throws(()=>bakeJawNeck(source,fit,"neck"));
});
test("jaw and neck overlap without shared triangles",()=>{
  const {points,indices,neckStart,neckIndex,sides}=jawNeckSurface(fit,0,0);
  assert.ok(indices.slice(0,neckIndex).every(i=>i<neckStart));
  assert.ok(indices.slice(neckIndex).every(i=>i>=neckStart));
  assert.ok(points[neckStart].y<points[sides].y);
  assert.ok(points[neckStart].z<points[sides].z);
});

import {measureNeck,curvedShadowMesh,suggestNeckParts} from "@standrig/core/neckProfile";
import {isValidArtMesh} from "@standrig/core/artMesh";
test("measure trimmed neck spans in stage coordinates, ignoring transparent borders",()=>{
  const data=new Uint8ClampedArray(100*100*4);
  for(let j=0;j<100;j++)for(let i=35;i<65;i++)data[(100*j+i)*4+3]=255;
  const profile=measureNeck(fit,{width:100,height:100,data},{x:100,y:340,width:400,height:400},[390,395],610);
  assert.equal(profile.width,120);
  assert.equal(profile.center,300);
  assert.equal(profile.collarY,610);
  assert.throws(()=>measureNeck(fit,{width:100,height:100,data:data.fill(0)},fit.box,[]));
});
test("shadow grids round a sharp edge, and support an auxiliary shadow",()=>{
  const data=new Uint8ClampedArray(224*100*4);
  for(let i=0;i<224;i++)for(let j=0;j<90-Math.abs(i-112)*.5;j++)data[(224*j+i)*4+3]=255;
  for(const generated of [true,false]){
    const mesh=curvedShadowMesh({data,width:224,height:100},generated);
    assert.ok(isValidArtMesh(mesh));
    const row=mesh.vertices.slice(-17);
    if(generated)assert.ok(row[8].y>row[0].y);
    else assert.ok(row[8].y<100);
  }
});
test("neck assignment avoids wrist and clothing layers",()=>{
  const parts=["手首","首輪","顎下の影","襟","首"].map(name=>({name,id:name,kind:"image",visible:true}));
  assert.deepEqual(suggestNeckParts({parts}),{neck:"首",collar:"襟",shadow:"顎下の影"});
});
