// SPDX-License-Identifier: Apache-2.0
import {createHash} from "node:crypto";
import {edgeFrame,edgeStarts,prepareExtension,type ExtensionAction} from "./artworkExtension.js";
import {encodeDataUrl} from "./assetManifest.js";
import {auditRigArtMeshDistortion,type TriangleKernel} from "./artMeshDistortion.js";
import {defaultParameterValues} from "./parameters.js";
import {frameAt} from "./depthProjection.js";
import {geometryPart} from "./geometryCandidates.js";
import {joinCandidates,type JoinExposure,type JoinRequest} from "./joinCandidates.js";
import type {ModelingOperation} from "./modelingOps.js";
import {createBlankRgba,encodePng,type RgbaImage} from "./png.js";
import {loadRenderAssets} from "./serverRenderer.js";
import type {RigArtMesh,RigDocument} from "./types.js";

export interface ExtensionRequest extends Omit<JoinRequest,"mode"|"maxCorrection"> {
  mode:"extension";
  maxPixels?:number;
  preview?:boolean;
}

// Recover the texture coordinates from the posed triangle containing the
// opaque boundary. Extrapolate only that triangle's local frame into the gap.
function mapGaps(mesh:RigArtMesh,{points,edge,gaps}:JoinExposure,image:RgbaImage,lengths:number[],starts:Int32Array){
  const {horizontal,reverse,size,count}=edgeFrame(edge,image.width,image.height);
  const triangles=mesh.triangles;
  let unmapped=0;
  for(const gap of gaps){
    // The rasterizer includes samples up to half a pixel outside a triangle.
    // Locate the triangle one pixel inside and keep the same target point.
    const {pixel}=gap;
    const x=gap.x-Math.sign(gap.dx)*pixel, y=gap.y-Math.sign(gap.dy)*pixel;
    const dx=gap.x+gap.dx-x,dy=gap.y+gap.dy-y;
    let found=false;
    for(let i=0;i<triangles.length;i+=3){
      const ia=triangles[i],ib=triangles[i+1],ic=triangles[i+2];
      const a=points[ia],b=points[ib],c=points[ic];
      if(x<Math.min(a.x,b.x,c.x)||x>Math.max(a.x,b.x,c.x)||y<Math.min(a.y,b.y,c.y)||y>Math.max(a.y,b.y,c.y))continue;
      const ux=b.x-a.x,uy=b.y-a.y,vx=c.x-a.x,vy=c.y-a.y;
      const det=ux*vy-uy*vx;
      if(Math.abs(det)<1e-7)continue;
      const first=((x-a.x)*vy-(y-a.y)*vx)/det,second=((y-a.y)*ux-(x-a.x)*uy)/det;
      if(first<-.0001 || second<-.0001 || first+second>1.0001)continue;
      const p=mesh.vertices[ia],q=mesh.vertices[ib],r=mesh.vertices[ic];
      const at=(key:"u"|"v",sx=0,sy=0)=>p[key]+(q[key]-p[key])*(first+(sx*vy-sy*vx)/det)
        +(r[key]-p[key])*(second+(sy*ux-sx*uy)/det);
      const t=horizontal?"v":"u",n=horizontal?"u":"v";
      const col=at(t)*count;
      const half=Math.max(.55,Math.abs(at(t,horizontal?0:pixel,horizontal?pixel:0)*count-col)*.65);
      const end=size*at(n,dx,dy),goal=reverse?size-end:end;
      if((end-size*at(n))*(reverse?1:-1)<=0 || Math.abs(at(t,dx,dy)*count-col)>Math.abs(end-size*at(n)))break;
      for(let j=Math.max(0,Math.floor(col-half));j<Math.min(count,Math.ceil(col+half));j++){
        if(starts[j]>=size)continue;
        const amount=Math.max(0,Math.ceil(starts[j]-goal));
        lengths[j]=Math.max(lengths[j],amount);
        found ||= amount>0;
      }
      break;
    }
    if(!found)unmapped++;
  }
  return unmapped;
}

/** A failed estimate may still locate some exposed columns. Visualize
 * those measurements directly without allocating an unbounded padded image
 * or suggesting a fill for missing columns. */
function exposureMap(source:RgbaImage,edge:ExtensionAction["edge"],starts:Int32Array,lengths:number[]){
  const frame=edgeFrame(edge,source.width,source.height);
  let margin=0;
  for(const [i,n] of lengths.entries())margin=Math.max(margin,n-starts[i]);
  margin=Math.min(frame.size,margin);
  const dim=240, image=createBlankRgba(dim,dim,[236,238,241,255]);
  const scale=(dim-8)/Math.max(frame.count,frame.size+margin);
  for(let y=0;y<dim;y++)for(let x=0;x<dim;x++){
    const along=frame.horizontal?y:x,across=frame.horizontal?x:y;
    const col=Math.floor((along+.5-dim/2)/scale+frame.count/2);
    const row=Math.floor(((frame.reverse?dim-1-across:across)+.5-dim/2)/scale+(frame.size-margin)/2);
    if(col<0 || col>=frame.count || row< -margin || row>=frame.size)continue;
    const dst=4*(y*dim+x);
    if(row>=starts[col]-lengths[col] && row<starts[col]){
      image.data.set([255,62,90,255],dst);
    }else if(row>=0){
      const src=frame.offset(col,row);
      if(source.data[src+3])image.data.set(source.data.subarray(src,src+4),dst);
    }
  }
  return encodeDataUrl("image/png",encodePng(image));
}

function preview(source:RgbaImage,out:ReturnType<typeof prepareExtension>){
  const dim=192, sheet=createBlankRgba(dim*3,dim,[236,238,241,255]);
  const {width,height,data}=out.image,scale=Math.max(width,height)/(dim-8);
  for(let y=0;y<dim;y++)for(let x=0;x<dim;x++){
    const u=Math.floor((x-dim/2)*scale+width/2),v=Math.floor((y-dim/2)*scale+height/2);
    if(u<0||v<0||u>=width||v>=height)continue;
    const index=4*(v*width+u);
    if(!data[index+3])continue;
    const a=u-out.left,b=v-out.top;
    const old=a>=0&&b>=0&&a<source.width&&b<source.height&&source.data[4*(b*source.width+a)+3]>0;
    for(const k of old?[0,1,2]:[1,2]){
      const dst=4*(y*sheet.width+x+k*dim);
      sheet.data.set(!old&&k===1?[255,62,90,255]:data.subarray(index,index+4),dst);
    }
  }
  return encodeDataUrl("image/png",encodePng(sheet));
}

export async function extensionCandidates(rig:RigDocument,publicDir:string,request:ExtensionRequest,kernel?:TriangleKernel){
  const {maxPixels=256,preview:withImage,...selection}=request;
  const join:JoinRequest={...selection,mode:"join"};
  const {part,mesh}=geometryPart(rig,join.partId);
  const assets=await loadRenderAssets(rig,publicDir);
  const image=assets.get(part.assetId!)?.image;
  if(!image)throw Error("Missing extension artwork");
  const edge=join.edge??(join.region==="neck-collar"?"bottom":"top");
  const frame=edgeFrame(edge,image.width,image.height);
  const lengths=Array<number>(frame.count).fill(0),starts=edgeStarts(image,edge);
  let unmapped=0;
  const report=await joinCandidates(rig,publicDir,join,undefined,{assets,onPose:pose=>{
    unmapped+=mapGaps(mesh,pose,image,lengths,starts);
  }});
  const failures=report.before.filter(p=>p.overlap===null||p.overlap<report.minOverlap);
  const missing=failures.filter(p=>p.missing>0).length;
  // Meet the same material shoulder with a tapered edge, instead of a
  // rectangular tab at each end of the sampled strip. Stop at alpha islands.
  for(const direction of [-1,1]){
    const origin=direction<0?lengths.findIndex(n=>n>0):lengths.length-1-[...lengths].reverse().findIndex(n=>n>0);
    if(origin<0 || origin>=lengths.length)continue;
    const reach=Math.min(Math.ceil(frame.count*.18),Math.max(2,lengths[origin]));
    for(let i=1;i<=reach;i++){
      const j=origin+direction*i;
      if(j<0 || j>=frame.count || starts[j]>=frame.size || Math.abs(starts[j]-starts[origin])>1+i*.25)break;
      const t=i/(reach+1);
      lengths[j]=Math.ceil(lengths[origin]*(1-t*t));
    }
  }
  const start=lengths.findIndex(n=>n>0),last=lengths.length-1-[...lengths].reverse().findIndex(n=>n>0);
  const requiredPixels=lengths.reduce((a,b)=>Math.max(a,b),0);
  const summary={partId:part.id,referencePartId:join.referencePartId,axes:report.axes,edge,poseCount:report.before.length,
    failedBefore:failures.length,missingPoses:missing,unmapped,requiredPixels,
    range:start<0?null:[start,last],minOverlap:report.minOverlap,failures:failures.slice(0,8)};
  if(!failures.length)return {...summary,status:"covered",candidates:[]};
  const review=(reason:string)=>({...summary,status:"review-artwork",reason,candidates:[],
    ...(withImage && start>=0?{exposureDataUrl:exposureMap(image,edge,starts,lengths)}:{})});
  if(start<0 || requiredPixels>maxPixels || missing || unmapped)
    return review(requiredPixels>maxPixels?"pixel-budget":"unmeasured-boundary");
  const pixelHash=createHash("sha256").update(image.data).digest("hex");
  const action:ExtensionAction={type:"artwork-extend",sourceAssetId:part.assetId!,pixelHash,edge,start,lengths:lengths.slice(start,last+1)};
  const operation:ModelingOperation={id:"extend-"+part.id,name:"Extend hidden artwork",target:{partIds:[part.id]},action};
  let out;
  try{out=prepareExtension(rig,part,action,{image,pixelHash});}
  catch(error){return review(String(error));}
  const defaults=defaultParameterValues(rig);
  const values=report.before.map(row=>({...defaults,...(row.inputs??{[join.parameter]:row.input})}));
  if(out.pad && values.some(v=>frameAt(rig,v).parts.get(part.id)?.warp?.enabled))
    return review("Padding changes the coordinates of inherited warp pins");
  const candidate={...rig,assets:[...rig.assets,out.asset],parts:rig.parts.map(p=>p===part?out.part:p)};
  const updated=new Map(assets);
  updated.set(out.asset.id,{asset:out.asset,image:out.image});
  const check=await joinCandidates(candidate,publicDir,{...join,minOverlap:report.minOverlap},undefined,{assets:updated,measurementRig:rig});
  const failed=check.before.filter(p=>p.overlap===null||p.overlap<report.minOverlap);
  const meshFailures=values.filter(v=>!auditRigArtMeshDistortion({...candidate,parts:[out.part]},v,{},kernel).pass).length;
  const pass=failed.length===0 && meshFailures===0;
  return {...summary,status:pass?"extendable":"review-artwork",addedPixels:out.added,padding:out.pad,
    ...(withImage?{previewDataUrl:preview(image,out)}:{}),candidates:[{id:"extend",operations:[operation],
      pass,poseCount:check.before.length,meshFailures,failedPoses:failed.length,failures:failed.slice(0,8)}]};
}
