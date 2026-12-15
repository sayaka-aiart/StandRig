// SPDX-License-Identifier: Apache-2.0
import {geometryWithSway} from "./geometry-model.mjs";
import {renderRigPixels} from "@standrig/core/serverRenderer";
import {encodePng} from "@standrig/core/png";
import {defaultParameterValues} from "@standrig/core/parameters";

export const axes=["ParamAngleX","ParamAngleY"];
export const stageRect={x:64,y:20,width:192,height:192};
export const ids=["left-eye","right-eye","mouth"];
export const dynamics={mode:"dynamics",strands:[{partId:"ribbon",chainId:"sway",constraints:{
  travel:.4,obstacles:[{a:{x:.21,y:.72},b:{x:.22,y:1.2},radius:.07}]
}}]};
export async function render(model,inputs,parts=[],bounds=stageRect){
  return (await renderRigPixels(model,".",{values:{...defaultParameterValues(model),[axes[0]]:inputs[0],[axes[1]]:inputs[1]},
    stageRect:bounds,width:192,height:192,partIds:parts,set:"single",detail:"full",transparent:true,physics:false,
    fitPadding:0,forceParts:false,focusParts:false,physicsSteps:0,physicsTime:0})).image;
}
export const png=image=>({png:"data:image/png;base64,"+Buffer.from(encodePng(image)).toString("base64")});
export async function fixture(layered=false){
  const rig=geometryWithSway();
  const samples=[];
  for(const sign of [1,-1]){
    const reference=structuredClone(rig),inputs=[30*sign,30*sign];
    for(const id of ids){
      const part=reference.parts.find(p=>p.id===id);
      part.transform.x+=7*sign;
      part.transform.y+=(id==="mouth"?2:4)*sign;
      if(id===(sign===1?"right-eye":"left-eye"))part.transform.scaleX*=.8;
    }
    const sample={inputs,image:png(await render(reference,inputs))};
    if(layered){
      sample.layers={};
      for(const id of ids)sample.layers[id]=png(await render(reference,inputs,[id]));
    }
    samples.push(sample);
  }
  return {rig,request:{mode:"reference",axes,stageRect,partIds:ids,samples}};
}
