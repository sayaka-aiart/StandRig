// SPDX-License-Identifier: Apache-2.0
import { partParameterTrackUses } from "./drawOrder.js";
import type { RigPart, RigPendulumSetting } from "./types.js";

export function partUsesPhysicsParameter(part:RigPart, parameter:string):boolean {
  return partUsesMeshParameter(part,parameter) || partUsesNonMeshParameter(part,parameter);
}

export function partUsesMeshParameter(part:RigPart, parameter:string):boolean {
  const mesh=part.artMesh?.enabled ? part.artMesh : undefined;
  return (mesh?.bindings??[]).some(b=>b.parameter===parameter) ||
    (mesh?.multiBindings??[]).some(b=>b.parameters.includes(parameter)) ||
    (mesh?.blendShapes??[]).some(s=>s.parameter===parameter);
}

export function partUsesNonMeshParameter(part:RigPart, parameter:string):boolean {
  return part.alphaReveal?.parameter===parameter ||
    part.contourShade?.yawParameter===parameter || part.contourShade?.pitchParameter===parameter ||
    partParameterTrackUses(part,parameter) ||
    (part.bindings??[]).some(b=>b.parameter===parameter) ||
    (part.multiBindings??[]).some(b=>b.parameters.includes(parameter)) ||
    (part.blendShapes??[]).some(s=>s.parameter===parameter) ||
    (part.affineBindings??[]).some(b=>b.parameters.includes(parameter)) ||
    (part.warp?.enabled && (part.warp.pins??[]).some(pin=>pin.enabled !== false && (
      (pin.bindings??[]).some(b=>b.parameter===parameter) ||
      (pin.multiBindings??[]).some(b=>b.parameters.includes(parameter))))) ||
    (part.artPaths??[]).some(p=>p.enabled!==false && (
      (p.bindings??[]).some(b=>b.parameter===parameter) ||
      (p.blendShapes??[]).some(s=>s.parameter===parameter) ||
      (p.points??[]).some(point=>(point.bindings??[]).some(b=>b.parameter===parameter))));
}

/** Springs run first. A pendulum may feed only later settings in the same step.
 * At full weight an independent writer replaces the upstream contribution. */
export function downstreamParameters(settings:RigPendulumSetting[], parameter:string, start=0) {
  const reached=new Set([parameter]);
  for(let index=start;index<settings.length;index++) {
    const setting=settings[index];
    if(setting.enabled===false) continue;
    const driven=(setting.inputs??[]).some(i=>i.weight>0 && reached.has(i.parameter));
    for(const output of setting.outputs??[]) {
      if(output.weight>=100) reached.delete(output.parameter);
      if(driven && output.weight>0 && output.scale!==0) reached.add(output.parameter);
    }
  }
  return reached;
}
