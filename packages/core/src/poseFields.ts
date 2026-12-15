// SPDX-License-Identifier: Apache-2.0
import type {SpatialScene} from "./spatialCandidates.js";
import {frameAt,inverseDelta,projector} from "./depthProjection.js";
import {parameterDefinitionsForRig,facePitchUpSign} from "./parameters.js";
import type {ModelingOperation} from "./modelingOps.js";
import type {ParameterValues} from "./types.js";

type Point={x:number;y:number};
type Axes=[string,string]|[string,string,string];
export interface PoseField {
  partId:string;
  axes:Axes;
  samples:{inputs:number[];x:number;y:number}[];
  centre?:Point;
  radius?:number;
  spread?:number;
}
export interface Orbit {
  iris:string;upper?:string;lower?:string;shine?:string;
  gaze?:[string,string];blink?:string;
  strength?:number;
  aperture?:boolean;
}

// Gaussian interpolation with the rest pose as a hard zero observation.
// Pivoting rejects coincident/ill-conditioned poses instead of extrapolating.
export function radialField(samples:{inputs:number[];x:number;y:number}[],spread:number){
  if(!samples.length || samples.length>12 || !(spread>=.1&&spread<=2))throw Error("Invalid corrective samples");
  const nodes=[{inputs:samples[0].inputs.map(()=>0),x:0,y:0},...samples],n=nodes.length;
  const kernel=(a:number[],b:number[])=>Math.exp(-a.reduce((s,x,i)=>s+(x-b[i])**2,0)/(2*spread**2));
  const mat=nodes.map(a=>[...nodes.map(b=>kernel(a.inputs,b.inputs)),a.x,a.y]);
  for(let j=0;j<n;j++){
    let pivot=j;
    for(let i=j+1;i<n;i++)if(Math.abs(mat[i][j])>Math.abs(mat[pivot][j]))pivot=i;
    [mat[j],mat[pivot]]=[mat[pivot],mat[j]];
    const div=mat[j][j];
    if(!(Math.abs(div)>1e-7))throw Error("Separate corrective samples from each other and neutral");
    for(let k=j;k<n+2;k++)mat[j][k]/=div;
    for(let i=0;i<n;i++)if(i!==j){
      const gain=mat[i][j];
      for(let k=j;k<n+2;k++)mat[i][k]-=gain*mat[j][k];
    }
  }
  return (inputs:number[])=>{
    const p={x:0,y:0};
    for(let i=0;i<n;i++){
      const g=kernel(inputs,nodes[i].inputs);
      p.x+=g*mat[i][n];p.y+=g*mat[i][n+1];
    }
    return p;
  };
}

export function poseFields(scene:SpatialScene,corrections:PoseField[],eyes:Orbit[],budget:number,compose=false){
  const {rig,defaults,entries,axes,grid}=scene;
  const defs=parameterDefinitionsForRig(rig),operations:ModelingOperation[]=[],poses:ParameterValues[]=[];
  const layers=new Set<string>(),eyeParts=new Set<string>();
  const limits=(id:string)=>{
    const d=defs.find(v=>v.id===id);
    if(!d || !(d.min<d.max))throw Error("Unknown corrective axis "+id);
    return {lo:d.min,mid:defaults[id],hi:d.max};
  };
  const unit=(id:string,v:number)=>{
    const {lo,mid,hi}=limits(id);
    if(!Number.isFinite(v)||v<lo||v>hi)throw Error("Corrective pose outside "+id);
    return v===mid?0:(v-mid)/(v>mid?hi-mid:mid-lo);
  };
  const entry=(id:string)=>{
    const e=entries.find(e=>e.part.id===id);
    if(!e)throw Error("Include the corrective part "+id);
    return e;
  };
  const emit=(id:string,kind:string,keys:Axes,samples:number[][],delta:(q:number[],point:Point)=>Point)=>{
    const e=entry(id),layerId=JSON.stringify([kind,id,...[...keys].sort()]);
    if(layers.has(layerId)||e.mesh.multiBindings?.some(b=>b.layerId===layerId)||new Set(keys).size!==keys.length)
      throw Error("Repeated or existing pose layer");
    layers.add(layerId);
    let rows:number[][]=[[]];
    for(const [i,key] of keys.entries()){
      const {lo,mid,hi}=limits(key);
      const values=[...new Set([lo,mid,hi,...samples.map(s=>s[i])])].sort((a,b)=>a-b);
      if(values.some((x,j)=>j>0&&x-values[j-1]<.0001))throw Error("Adjacent input keys are too close");
      if(rows.length*values.length+operations.length>budget)throw Error("Split corrections to stay within 100 operations");
      rows=rows.flatMap(r=>values.map(x=>[...r,x]));
    }
    for(const row of rows){
      const inputs=Object.fromEntries(keys.map((key,i)=>[key,row[i]]));
      const normalized=keys.map((key,i)=>unit(key,row[i]));
      const values={...defaults,...inputs};
      const view=projector(rig,e.part,frameAt(rig,values));
      const offsets=view.vertices.flatMap((vertex,k)=>{
        const {p,weights}=e.points[k];
        if(!weights.length)return [];
        const current=view.project(vertex),d=delta(normalized,p);
        if(kind!=="pose" && !compose && Math.hypot(current.x-p.x,current.y-p.y)>1e-4)
          throw Error("Review existing eye motion before enabling compose");
        if(!(Math.hypot(d.x,d.y)<=scene.bounds.width*.4))throw Error("Excessive corrective displacement");
        return [inverseDelta(vertex,view.project,{x:current.x+d.x,y:current.y+d.y})];
      });
      operations.push({id:kind+"-"+operations.length,name:"Pose corrective",target:{partIds:[id]},
        action:{type:"artmesh-multi-key",parameters:keys,inputs,offsets,layerId,additive:true,interpolation:"linear"}});
      poses.push(values);
    }
    for(const sign of [0,4])for(const row of [rows[0],rows.at(-1)!]){
      poses.push({...defaults,[axes[0]]:grid[0][sign],[axes[1]]:grid[1][sign],
        ...Object.fromEntries(keys.map((key,i)=>[key,row[i]]))});
    }
  };
  for(const c of corrections){
    if(c.samples.some(s=>s.inputs.length!==c.axes.length) || c.centre && !(c.radius!>0) || c.radius && !c.centre)
      throw Error("Check corrective axis count and brush radius");
    const field=radialField(c.samples.map(s=>({...s,inputs:s.inputs.map((v,i)=>unit(c.axes[i],v))})),c.spread??.64);
    const rows=c.samples.map(s=>s.inputs);
    // Include halfway nodes to retain the radial falloff between cardinal poses.
    if(c.axes.length===2){
      for(const side of ["lo","hi"] as const)rows.push(c.axes.map(key=>{
        const d=limits(key);return (d[side]+d.mid)/2;
      }));
    }
    const result=new Map<number[],Point>();
    emit(c.partId,"pose",c.axes,rows,(q,p)=>{
      if(!result.has(q))result.set(q,field(q));
      const d=result.get(q)!;
      const f=c.centre?Math.exp(-.5*((p.x-c.centre.x)**2+(p.y-c.centre.y)**2)/c.radius!**2):1;
      return {x:d.x*f,y:d.y*f};
    });
  }
  for(const eye of eyes){
    const {iris,upper,lower,shine,blink,strength=1,gaze=["ParamEyeBallX","ParamEyeBallY"]}=eye;
    const ids=[iris,upper,lower,shine].filter((x):x is string=>!!x);
    if(gaze.some(id=>{const d=limits(id);return !(d.lo<d.mid&&d.mid<d.hi);})||gaze.some(id=>axes.includes(id)))
      throw Error("Use independent centred gaze axes");
    for(const id of ids){
      if(eyeParts.has(id))throw Error("Duplicate orbital part");
      eyeParts.add(id);
    }
    const e=entry(iris),b=e.surface.bounds,centre=e.surface.center;
    const rx=.87*b.width,ry=.86*b.height,sign=facePitchUpSign(rig);
    if(blink && (limits(blink).mid!==limits(blink).hi || gaze.includes(blink)||axes.includes(blink)))
      throw Error("Blink must default to fully open");
    for(const id of ids){
      const lid=id===upper || id===lower;
      if(lid && blink){
        const border=entry(id).surface.bounds;
        const distance=centre.y-(id===upper?border.top+border.height:border.top);
        emit(id,"blink",[gaze[1],blink],[],([pitch,open],p)=>{
          const t=Math.min(1,Math.abs((p.x-centre.x)/(.74*b.width)));
          // Limit shear on very thin lash strips. Most of the travel is rigid.
          const arch=Math.min(.26,.13*border.height/Math.max(1,Math.abs(distance)));
          return {x:0,y:strength*(1-arch*t*t)*(distance*(-open)-sign*pitch*ry*.085*(1+open))};
        });
      }else emit(id,"orbit",gaze,[],([yaw,pitch],p)=>{
        const x=p.x-centre.x,y=p.y-centre.y;
        const a=yaw*.29,beta=-sign*pitch*.23;
        // Continue the ellipsoid past its central cap with a bounded slope.
        // Real iris textures often have large transparent corners.
        const r=(x/rx)**2+(y/ry)**2;
        const z=r<=.16?Math.sqrt(1-r):Math.sqrt(.84)/(1+(r-.16)/1.68);
        const f=strength*(lid?.24:id===shine?.68:1);
        return {x:f*(x*(Math.cos(a)-1)+rx*z*Math.sin(a)),
          y:f*(y*(Math.cos(beta)-1)+ry*(z*Math.cos(a)-x/rx*Math.sin(a))*Math.sin(beta))};
      });
    }
    if(blink)for(const amount of [limits(blink).lo,(limits(blink).lo+limits(blink).hi)/2]){
      for(const side of [0,4])poses.push({...defaults,[blink]:amount,[gaze[0]]:side===0?limits(gaze[0]).hi:limits(gaze[0]).lo,
        [axes[0]]:grid[0][side],[axes[1]]:grid[1][side]});
    }
    if(eye.aperture){
      if(!blink)throw Error("Specify the blink parameter");
      for(const id of [iris,...(shine?[shine]:[])]){
        if(entry(id).part.alphaReveal)throw Error("Existing aperture is protected");
        operations.push({id:"aperture-"+id,name:"Eye aperture",target:{partIds:[id]},action:{type:"part-alpha-reveal",
          reveal:{parameter:blink,closed:limits(blink).lo,open:limits(blink).hi,anchor:.5,exponent:1}}});
      }
    }
  }
  return {poses,operations,layers:layers.size};
}
