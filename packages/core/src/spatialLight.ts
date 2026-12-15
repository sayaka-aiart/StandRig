// SPDX-License-Identifier: Apache-2.0
import {encodeTone} from "./toneMap.js";
import {localLight,type LocalLight} from "./surfaceLightMap.js";
import {rasterDepth,type SpatialFrame} from "./spatialDepth.js";
import {cross3,dot3,length3,mul3,sub3,unit3,vec,type Vec3} from "./spatialRig.js";
import type {ModelingOperation} from "./modelingOps.js";
import type {RigDocument,RigRgb} from "./types.js";

export interface SpatialLight {
  partIds:string[];
  direction:Vec3;
  strength?:number;
  ambientOcclusion?:number;
  local?:LocalLight;
}
const directions=[[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1]];
/** Area-weighted diffuse light plus a short-range screen-space occlusion pass.
 * Only selected surfaces can cast shadows. Keep neutral texture colors unchanged. */
export function lightKeys(rig:RigDocument,frames:SpatialFrame[],axes:[string,string],light:SpatialLight){
  const ids=light.partIds,dir=unit3(light.direction),strength=light.strength??.42,ao=light.ambientOcclusion??.4;
  if(!ids.length || new Set(ids).size!==ids.length || !(strength>=0&&strength<=1&&ao>=0&&ao<=1))
    throw Error("Invalid spatial light");
  for(const id of ids)if(!frames[0].meshes.some(m=>m.id===id) || rig.parts.find(p=>p.id===id)?.blendColors)
    throw Error("Use selected images without existing color keys");
  if(light.local?.casters?.some(id=>!frames[0].meshes.some(m=>m.id===id)))throw Error("Include all shadow casters");
  const measurements=frames.map(frame=>{
    const atlas=rasterDepth(frame.meshes,undefined,128);
    const {layers,depth,width,faces,rect}=atlas;
    return ids.map(id=>{
      const index=frame.meshes.findIndex(m=>m.id===id),{world,triangles}=frame.meshes[index];
      const step=rect.size/width,plane=layers[index];
      const diffuse=new Map<number,number>();
      let total=0,count=0,blocked=0;
      for(let k=0;k<plane.length;k++){
        const t=faces[index][k];
        if(t<0)continue;
        if(!diffuse.has(t)){
          const a=world[triangles[t]],b=world[triangles[t+1]],c=world[triangles[t+2]];
          const n=cross3(sub3(b,a),sub3(c,a));
          const normal=length3(n)>1e-8?unit3(n):vec(0,0,1);
          diffuse.set(t,Math.max(0,dot3(normal.z<0?mul3(normal,-1):normal,dir)));
        }
        total+=diffuse.get(t)!;count++;
        const x=k%width,y=Math.floor(k/width);
        for(const [dx,dy] of directions){
          let angle=0;
          for(const d of [2,4,8]){
            const u=x+dx*d,v=y+dy*d;
            if(u<0||v<0||u>=width||v>=width)continue;
            const gap=(depth[v*width+u]-plane[k])/step;
            if(gap>.6 && gap<32)angle=Math.max(angle,(gap-.6)/Math.hypot(gap,dx*d,dy*d)*(1-gap/32));
          }
          blocked+=angle;
        }
      }
      if(count<4)throw Error("Insufficient light samples for "+id);
      const ambient=blocked/(count*directions.length);
      const local=light.local?localLight(frame.meshes[index],index,atlas,dir,ao,light.local,frame.meshes.map(m=>m.id)):undefined;
      return {diffuse:total/count,ambient,intensity:total/count-ao*ambient,local};
    });
  });
  const reports=ids.map((partId,i)=>{
    const samples=measurements.map(m=>m[i]);
    const neutral=samples[frames.findIndex(f=>f.i===2 && f.j===2)].intensity;
    const delta=samples.map(s=>Math.max(-.45,Math.min(.18,strength*(s.intensity-neutral))));
    return {partId,neutral,min:Math.min(...delta),max:Math.max(...delta),
      maxOcclusion:Math.max(...samples.map(s=>s.ambient)),delta,
      ...(light.local?{local:{covered:samples[0].local!.covered,
        maxShadow:Math.max(...samples.map(s=>s.local!.maxShadow)),
        peakRim:Math.max(...samples.map(s=>s.local!.peakRim)),
        peakSheen:Math.max(...samples.map(s=>s.local!.peakSheen))}}:{})};
  });
  const rgb=(v:number):RigRgb=>[v,v,v];
  const operations:ModelingOperation[]=reports.map(({partId,delta},part)=>({
    id:"spatial-light-"+partId,name:"Surface lighting",target:{partIds:[partId]},
    action:{type:"part-blend-colors",colors:{parameters:axes,
      keyforms:frames.map(({inputs},i)=>{
        if(!light.local)return {inputs,multiply:rgb(1+Math.min(0,delta[i])),screen:rgb(Math.max(0,delta[i]))};
        const neutral=measurements[frames.findIndex(f=>f.i===2 && f.j===2)][part].local!.light;
        const values=measurements[i][part].local!.light;
        return {inputs,toneMap:encodeTone(values.map((v,k)=>strength*(v-neutral[k])))};
      })}}
  }));
  return {operations,reports};
}
