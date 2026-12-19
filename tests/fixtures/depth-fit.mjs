// SPDX-License-Identifier: Apache-2.0
import {geometryWithSway} from "./geometry-model.mjs";
import {spatialCandidates} from "@standrig/core/spatialCandidates";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {defaultParameterValues} from "@standrig/core/parameters";
import {renderRigPixels} from "@standrig/core/serverRenderer";
import {encodePng} from "@standrig/core/png";

export async function fitFixture(){
  const rig=geometryWithSway(),stageRect={x:66,y:28,width:188,height:188};
  const base={mode:"spatial",region:"head",partIds:["head"],samples:5};
  const model=async depth=>{
    const c=(await spatialCandidates(rig,".",{...base,depth})).candidates[0];
    if(!c.pass)throw Error("Invalid fixture depth "+depth);
    return previewGeometry(rig,c.operations);
  };
  const target=await model(.42);
  const render=async(r,[ParamAngleX,ParamAngleY])=>(await renderRigPixels(r,".",{
    width:160,height:160,stageRect,values:{...defaultParameterValues(r),ParamAngleX,ParamAngleY},fitPadding:0,
    set:"single",partIds:["head"],detail:"full",physics:false,transparent:true,
    forceParts:false,focusParts:false,physicsTime:0,physicsSteps:0})).image;
  const views=[];
  for(const inputs of [[-30,0],[30,0],[0,30],[0,-30]]){
    const image=await render(target,inputs);
    views.push({inputs,image:{png:"data:image/png;base64,"+Buffer.from(encodePng(image)).toString("base64")}});
  }
  const proposal={...base,depth:.28,calibrate:{stageRect,views,previewSearch:true}};
  return {rig,proposal,render,model,target};
}
