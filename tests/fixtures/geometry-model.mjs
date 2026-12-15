import { readFileSync } from "node:fs";
import { createRectArtMesh } from "@standrig/core/artMesh";
export function geometryModel() {
  const rig=JSON.parse(readFileSync(new URL("../../examples/sample.standrig.json",import.meta.url)));
  const roles={body:"torso",head:"face","left-eye":"eye-left","right-eye":"eye-right",mouth:"mouth"};
  for(const p of rig.parts.filter(p=>p.assetId)){
    const asset=rig.assets.find(a=>a.id===p.assetId);
    p.role=roles[p.id];
    p.artMesh=createRectArtMesh(asset.width,asset.height,{preset:"face-feature",columns:8,rows:8});
    p.drawOrder*=100;
  }
  return rig;
}
export const headRequest={mode:"head",partIds:["head","left-eye","right-eye","mouth"],combinedPartIds:["head","left-eye","right-eye","mouth"]};
export const bodyRequest={mode:"body",partIds:["body"],combinedPartIds:["body"]};

export function geometryWithSway(){
  const rig=geometryModel();
  // The generic sample has a floating head. Use a short, overlapping neck to exercise joint coverage.
  const neck=structuredClone(rig.parts.find(p=>p.id==="body"));
  neck.id="neck";
  neck.name="Neck";
  neck.role="neck";
  neck.drawOrder=50;
  neck.transform={...neck.transform,x:160,y:177,scaleX:0.3,scaleY:0.5};
  neck.bindings=[];
  rig.parts.push(neck);
  const strand=structuredClone(rig.parts.find(p=>p.id==="left-eye"));
  strand.id="ribbon";
  strand.name="Ribbon";
  strand.parentId="root";
  strand.role="accessory";
  strand.roleStatus="confirmed";
  strand.drawOrder=90;
  strand.transform={...strand.transform,x:120,y:230,scaleY:2.5};
  strand.bindings=[];
  rig.parts.push(strand);
  rig.physics={enabled:true,chains:[{
    id:"sway",name:"Ribbon",enabled:true,targetPartIds:[],
    sourceParameters:[{parameter:"ParamBodyAngleX",scale:0.02}],
    stiffness:40,damping:8,mass:1,gravity:0,wind:0,
    output:{property:"rotation",scale:1},parameterOutput:{parameter:"ParamRibbon",scale:1,min:-1,max:1}
  }]};
  return rig;
}
export const orderRequest={mode:"occlusion",partId:"ribbon",referencePartId:"body",parameter:"ParamBodyAngleX",frontAt:"max",switchAt:8};
export const swayRequest={mode:"sway",chainId:"sway",partId:"ribbon",tipOffset:{x:4,y:0}};
