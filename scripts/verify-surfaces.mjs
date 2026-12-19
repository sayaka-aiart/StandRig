// SPDX-License-Identifier: Apache-2.0
// Test projection and occlusion on reproducible synthetic geometry.
import assert from "node:assert/strict";
import {mkdir,writeFile} from "node:fs/promises";
import path from "node:path";
import {geometryWithSway,headRequest} from "../tests/fixtures/geometry-model.mjs";
import {surfaceProjectionCandidates} from "@standrig/core/surfaceProjection";
import {extensionCandidates} from "@standrig/core/extensionCandidates";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {executeModelingOperation} from "@standrig/core/modelingOps";
import {projectionCandidates} from "@standrig/core/depthProjection";
import {loadRenderAssets,renderRigPixels} from "@standrig/core/serverRenderer";
import {encodePng,createBlankRgba} from "@standrig/core/png";
import {defaultParameterValues} from "@standrig/core/parameters";

const dir=path.resolve(process.argv[2]??"reports/geometry");
await mkdir(dir,{recursive:true});
const rig=geometryWithSway();
rig.physics={enabled:false,chains:[]};
rig.parts=rig.parts.filter(p=>p.id!=="ribbon");
const simple=projectionCandidates(rig,headRequest).candidates.find(c=>c.pass);
const face=await surfaceProjectionCandidates(rig,".",{mode:"head",partIds:[...headRequest.partIds,"neck"],
  surface:{occlusion:true},appearance:{shadePartIds:["head"]}});
const best=face.candidates.find(c=>c.pass);
assert.ok(simple && best);
const baseline=previewGeometry(rig,simple.operations),posed=previewGeometry(rig,best.operations);
const body=await surfaceProjectionCandidates(posed,".",{mode:"body",partIds:["body"],surface:{}});
const torso=body.candidates.find(c=>c.pass);
assert.ok(torso);
const model=previewGeometry(posed,torso.operations);
// Check inverted face masks and the moving sleeve's render order together.
const effects=geometryWithSway();
effects.physics={enabled:false,chains:[]};
const eye=effects.parts.find(p=>p.id==="left-eye");
const nose={...structuredClone(eye),id:"nose",role:"face-feature",name:"Nose",drawOrder:720,bindings:[]};
delete nose.artMesh;
nose.transform.x=0;nose.transform.y=8;
effects.parts.push(nose);
const sleeve=effects.parts.find(p=>p.id==="ribbon");
sleeve.name="Sleeve";sleeve.transform.x=124;
const masks=await surfaceProjectionCandidates(effects,".",{mode:"head",partIds:["left-eye","right-eye","nose"],
  surface:{occlusion:true}});
const masked=previewGeometry(effects,masks.candidates.find(c=>c.pass).operations);
assert.deepEqual(masked.parts.find(p=>p.id==="left-eye").clip.maskPartIds,["nose"]);
const order=await surfaceProjectionCandidates(masked,".",{mode:"body",partIds:["ribbon"],
  referencePartId:"body",yawDegrees:35,surface:{occlusion:true}});
const occluded=previewGeometry(masked,order.candidates.find(c=>c.pass).operations);
assert.ok(occluded.parts.find(p=>p.id==="ribbon").drawOrderBinding);

const patchRig=structuredClone(rig);
const axes=["ParamAngleY","ParamBodyAngleX"];
patchRig.parts.find(p=>p.id==="head-group").bindings=axes.map(parameter=>({parameter,property:"y",additive:true,
  keys:[{input:0,value:0},{input:30,value:-14}]}));
const extension=await extensionCandidates(patchRig,".",{mode:"extension",region:"jaw-neck",partId:"neck",
  referencePartId:"head",parameter:axes[0],additionalParameters:axes.slice(1),preview:true});
assert.ok(extension.candidates[0]?.pass);
const corrected=structuredClone(patchRig);
const op=extension.candidates[0].operations[0];
const src=(await loadRenderAssets(patchRig,".")).get(op.action.sourceAssetId);
const artwork=new Map([[src.asset.id,{image:src.image,pixelHash:op.action.pixelHash}]]);
executeModelingOperation(corrected,op,{artwork});
const stats={projection:best.poseCount,body:torso.poseCount,inverted:best.inverted+torso.inverted,
  degenerate:best.degenerate+torso.degenerate,extension:extension.poseCount,requiredPixels:extension.requiredPixels,
  addedPixels:extension.addedPixels,before:extension.failedBefore,after:extension.candidates[0].failedPoses};
console.log(stats);
for(const [file,value] of [["surfaces.srig",model],["padded.srig",corrected],["occlusion.srig",occluded],["surfaces.json",stats]])
  await writeFile(path.join(dir,file),JSON.stringify(value));
await writeFile(path.join(dir,"added.png"),Buffer.from(extension.previewDataUrl.split(",")[1],"base64"));
const size=184,sheet=createBlankRgba(5*size,4*size,[232,236,241,255]);
for(const [row,m] of [baseline,model,patchRig,corrected].entries()){
  const angles=row<2?[[-30,0],[-30,-30],[0,0],[30,30],[30,0]]:[[0,0],[30,0],[0,30],[15,30],[30,30]];
  for(const [col,[u,v]] of angles.entries()){
    const values={...defaultParameterValues(m),...(row<2?{ParamAngleX:u,ParamAngleY:v}:{ParamAngleY:u,ParamBodyAngleX:v})};
    const {image}=await renderRigPixels(m,".",{values,width:size-3,height:size-3,fitPadding:0,
      stageRect:row<2?{x:74,y:35,width:172,height:172}:{x:140,y:128,width:40,height:40},
      set:"single",transparent:false,detail:"full",partIds:row<2?[]:["head","neck"],forceParts:false,
      focusParts:false,physics:false,physicsTime:0,physicsSteps:0,supersample:2});
    for(let y=0;y<image.height;y++)sheet.data.set(image.data.subarray(4*y*image.width,4*(y+1)*image.width),
      4*(sheet.width*(row*size+y)+col*size));
  }
}
await writeFile(path.join(dir,"surfaces.png"),encodePng(sheet));
