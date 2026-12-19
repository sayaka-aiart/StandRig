// SPDX-License-Identifier: Apache-2.0
import { frameAt,projector } from "@standrig/core/depthProjection";
import { transformMatrixPoint } from "@standrig/core/evaluator";
import { defaultParameterValues } from "@standrig/core/parameters";
import type { RigDocument } from "@standrig/core/types";

// Work in the neutral parent frame so the camera stays put during a turn.
export function faceBounds(rig:RigDocument){
  const setup=rig.metadata?.illustrationHead as {layers?:{id:string;kind:string}[]}|undefined;
  const skin=Array.isArray(setup?.layers)?setup.layers.find(l=>l?.kind==="skin")?.id:undefined;
  const isImage=(p:RigDocument["parts"][number])=>p.kind==="image"&&p.visible&&p.assetId;
  const part=rig.parts.find(p=>isImage(p)&&p.id===skin)??rig.parts.find(p=>isImage(p)&&p.role==="face")??
    rig.parts.find(p=>isImage(p)&&/顔ベース|輪郭と素肌|face[-_ ]?(skin|base)/i.test(p.name+" "+p.id));
  if(!part)return;
  const asset=rig.assets.find(a=>a.id===part.assetId);
  if(!asset?.width||!asset.height)return;
  const frame=frameAt(rig,defaultParameterValues(rig)),state=frame.parts.get(part.id);
  if(!state?.visible)return;
  const mesh=part.artMesh?.enabled?projector(rig,part,frame):undefined;
  const points=mesh?mesh.vertices.map(mesh.project):[0,1].flatMap(u=>[0,1].map(v=>
    transformMatrixPoint(state.matrix,(u-state.pose.pivotX)*asset.width!,(v-state.pose.pivotY)*asset.height!)));
  let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
  for(const p of points){l=Math.min(l,p.x);r=Math.max(r,p.x);t=Math.min(t,p.y);b=Math.max(b,p.y);}
  if(r>l&&b>t)return {x:(l+r)/2,y:(t+b)/2,width:r-l,height:b-t};
}
