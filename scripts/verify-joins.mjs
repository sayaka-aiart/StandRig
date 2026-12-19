// SPDX-License-Identifier: Apache-2.0
// Synthetic only. Top row: gaps before the correction. Bottom row: the winning candidates.
import assert from "node:assert/strict";
import {mkdir,writeFile} from "node:fs/promises";
import path from "node:path";
import {geometryWithSway} from "../tests/fixtures/geometry-model.mjs";
import {joinCandidates} from "@standrig/core/joinCandidates";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {renderRigPixels} from "@standrig/core/serverRenderer";
import {encodePng,createBlankRgba} from "@standrig/core/png";
import {defaultParameterValues} from "@standrig/core/parameters";

const dir=path.resolve(process.argv[2]??"reports/geometry");
await mkdir(dir,{recursive:true});
const sheet=createBlankRgba(6*180,2*180,[245,245,245,255]);
const checks=[];
for(const [col,edge] of ["top","bottom","left","right","top","top"].entries()){
  const rig=geometryWithSway();
  const neck=rig.parts.find(p=>p.id==="neck"), body=rig.parts.find(p=>p.id==="body");
  const head=rig.parts.find(p=>p.id==="head-group");
  const horizontal=col===2 || col===3,sign=edge==="left"?-1:1;
  // Re-use the fixture's two solid regions to reproduce left/right sleeve contact.
  if(horizontal)body.transform={...neck.transform,x:neck.transform.x+sign*20};
  const moving=edge==="top"?head:body;
  const axes=col===5 ? ["ParamAngleY","ParamAngleX","ParamAngleZ"]
    : col===4 ? ["ParamAngleY","ParamBodyAngleX"] : ["ParamAngleY"];
  const amount=[-22,21,-8,8,-22,-22][col];
  moving.bindings=axes.map(parameter=>({parameter,property:horizontal?"x":"y",additive:true,
    keys:[{input:0,value:0},{input:30,value:amount/axes.length}]}));
  const request={mode:"join",region:edge==="top"?"jaw-neck":col===1?"neck-collar":"sleeve",
    partId:"neck",referencePartId:edge==="top"?"head":"body",edge,parameter:axes[0],
    ...(axes.length>1 ? {additionalParameters:axes.slice(1)} : {})};
  const {before,candidates}=await joinCandidates(rig,".",request);
  const best=candidates[0];
  assert.ok(best?.pass && before.at(-1).overlap<0 && best.after.at(-1).overlap>0,edge);
  checks.push({edge,poses:before.length,before:before.at(-1).overlap,after:best.after.at(-1).overlap});
  const stageRect={x:horizontal?160+sign*14-20:140,y:horizontal?157:edge==="top"?128:185,width:40,height:40};
  for(const [row,model] of [rig,previewGeometry(rig,best.operations)].entries()){
    const {image}=await renderRigPixels(model,".",{values:{...defaultParameterValues(model),...Object.fromEntries(axes.map(id=>[id,30]))},
      fitPadding:0,transparent:false,stageRect,width:178,height:178,set:"single",focusParts:false,
      partIds:["neck",request.referencePartId],forceParts:false,physics:false,physicsTime:0,physicsSteps:0,supersample:2});
    for(let y=0;y<178;y++)sheet.data.set(image.data.subarray(y*178*4,(y+1)*178*4),4*(sheet.width*(row*180+y)+col*180));
  }
}
await writeFile(path.join(dir,"joins.png"),encodePng(sheet));
console.table(checks);
