// SPDX-License-Identifier: Apache-2.0
import { isValidArtMesh } from "./artMesh.js";
import { identityMatrix, resolveRigFrame } from "./evaluator.js";
import { defaultParameterValues } from "./parameters.js";
import { encodeDataUrl } from "./assetManifest.js";
import { createBlankRgba, encodePng, type RgbaImage } from "./png.js";
import type { RigDocument, RigPart, RigArtMeshVertexOffset } from "./types.js";

export type ExtensionAction = import("./operationRegistry.js").ModelingActionRegistry["artwork-extend"];
export type Edge = ExtensionAction["edge"];
export interface SourceArtwork {image:RgbaImage;pixelHash:string}

export function edgeFrame(edge:Edge,width:number,height:number){
  const horizontal=edge==="left"||edge==="right";
  const reverse=edge==="right"||edge==="bottom";
  const count=horizontal?height:width, size=horizontal?width:height;
  const offset=(column:number,row:number)=>{
    const t=reverse?size-1-row:row;
    return 4*(horizontal ? column*width+t : t*width+column);
  };
  return {horizontal,reverse,count,size,offset};
}

/** Trace from the outside towards the first painted pixel. Keep holes in
 * the original silhouette intact. All distances are in source image pixels. */
export function edgeStarts(image:RgbaImage,edge:Edge){
  const {count,size,offset}=edgeFrame(edge,image.width,image.height);
  const starts=new Int32Array(count).fill(size);
  for(let c=0;c<count;c++)for(let i=0;i<size;i++){
    if(image.data[offset(c,i)+3]){starts[c]=i;break;}
  }
  return starts;
}

export function validateExtension(action:ExtensionAction){
  if(!action.sourceAssetId || !/^[0-9a-f]{64}$/.test(action.pixelHash) ||
    !["left","right","top","bottom"].includes(action.edge) || !Number.isSafeInteger(action.start) || action.start<0 ||
    !Array.isArray(action.lengths) || !action.lengths.length || action.lengths.length>16384 ||
    !action.lengths.some(v=>v>0) || action.lengths.some(v=>!Number.isInteger(v)||v<0||v>2048))
    throw Error("Invalid artwork extension");
}

/** Continue the local colour just inside the edge, excluding translucent
 * antialiasing and outlines. Never repaint an existing source pixel. */
export function extendPixels(source:RgbaImage,action:ExtensionAction){
  validateExtension(action);
  const {edge,start,lengths}=action;
  const src=edgeFrame(edge,source.width,source.height);
  if(start+lengths.length>src.count)throw Error("Extension outside source");
  const first=edgeStarts(source,edge);
  let pad=0;
  for(const [i,n] of lengths.entries()){
    if(n && first[start+i]===src.size)throw Error("No source colour on extension line");
    pad=Math.max(pad,n-first[start+i]);
  }
  const width=source.width+(src.horizontal?pad:0),height=source.height+(src.horizontal?0:pad);
  if(width>16384 || height>16384 || width*height>67108864)throw Error("Extension too large");
  const image=createBlankRgba(width,height,[0,0,0,0]);
  const left=edge==="left"?pad:0,top=edge==="top"?pad:0;
  for(let y=0;y<source.height;y++)image.data.set(source.data.subarray(y*source.width*4,(y+1)*source.width*4),
    ((y+top)*width+left)*4);
  const dst=edgeFrame(edge,width,height);
  let added=0;
  for(const [i,n] of lengths.entries()){
    if(!n)continue;
    const c=start+i;
    const samples:number[]=[];
    for(let j=first[c];j<Math.min(src.size,first[c]+8);j++){
      const a=src.offset(c,j);
      if(!source.data[a+3])break;
      if(source.data[a+3]>=192)samples.push(a);
    }
    if (!samples.length)throw Error("Transparent source edge needs painted artwork");
    for(let step=1;step<=n;step++){
      const dstIndex=dst.offset(c,first[c]+pad-step);
      const idx=Math.min(step,samples.length-1);
      const neighbour=samples[Math.min(idx+1,samples.length-1)];
      for(let channel=0;channel<3;channel++)image.data[dstIndex+channel]=
        .75*source.data[samples[idx]+channel]+.25*source.data[neighbour+channel];
      image.data[dstIndex+3]=source.data[samples[idx]+3];
      added++;
    }
  }
  return {image,added,pad,left,top};
}

function adaptCanvas(part:RigPart,edge:Edge,source:RgbaImage,out:ReturnType<typeof extendPixels>){
  const mesh=part.artMesh!;
  const {pad,left,top,image:{width,height}}=out;
  const horizontal=edge==="left"||edge==="right",reverse=edge==="bottom"||edge==="right";
  const key=horizontal?"u":"v",other=horizontal?"v":"u";
  const boundary=mesh.vertices.map((v,i)=>({v,i})).filter(({v})=>Math.abs(v[key]-Number(reverse))<1e-6)
    .sort((a,b)=>a.v[other]-b.v[other]);
  const pairs=new Set<string>();
  const pair=(a:number,b:number)=>Math.min(a,b)+":"+Math.max(a,b);
  for(let i=0;i<mesh.triangles.length;i+=3){
    for(let j=0;j<3;j++)pairs.add(pair(mesh.triangles[i+j],mesh.triangles[i+(j+1)%3]));
  }
  if(boundary.length<2 || boundary[0].v[other]>1e-6 || boundary.at(-1)!.v[other]<.999999 ||
    boundary.some((item,i)=>i>0&&!pairs.has(pair(item.i,boundary[i-1].i))))
    throw Error("Rebuild the mesh boundary before padding this artwork");
  const pose=part.transform;
  pose.pivotX=(pose.pivotX*source.width+left)/width;
  pose.pivotY=(pose.pivotY*source.height+top)/height;
  for(const v of mesh.vertices){
    v.x+=left;v.y+=top;
    v.u=(v.u*source.width+left)/width;v.v=(v.v*source.height+top)/height;
  }
  // Append an outer strip. The original triangles, IDs, weights, pose and
  // material coordinates still address the exact same visible artwork.
  const copies=new Map<string,string>();
  const ids=new Set(mesh.vertices.map(v=>v.id));
  const sign=reverse?1:-1;
  const originalCount=mesh.vertices.length;
  for(const [j,{v,i}] of boundary.entries()){
    let id="ext-"+v.id;
    while(ids.has(id))id="ext-"+id;
    ids.add(id);copies.set(v.id,id);
    const index=mesh.vertices.length;
    mesh.vertices.push({...v,id,x:v.x+(horizontal?sign*pad:0),y:v.y+(horizontal?0:sign*pad),[key]:Number(reverse)});
    if(mesh.skinning?.vertexWeights[v.id])mesh.skinning.vertexWeights[id]=structuredClone(mesh.skinning.vertexWeights[v.id]);
    if(j){
      const prev=boundary[j-1].i;
      const triangles=reverse!==horizontal?[prev,i,index,prev,index,index-1]:[prev,index,i,prev,index-1,index];
      mesh.triangles.push(...triangles);
    }
  }
  const propagate=(offsets:RigArtMeshVertexOffset[])=>{
    const extra=offsets.flatMap(o=>copies.has(o.vertexId)?[{...o,vertexId:copies.get(o.vertexId)!}]:[]);
    offsets.push(...extra);
  };
  for(const binding of mesh.bindings??[])for(const key of binding.keys)propagate(key.offsets);
  for(const binding of mesh.multiBindings??[])for(const key of binding.keyforms)propagate(key.offsets);
  for(const shape of mesh.blendShapes??[])propagate(shape.offsets);
  const boundaryIds=mesh.generator.quality?.boundaryVertexIds;
  if(boundaryIds){
    const inner=new Set(boundary.slice(1,-1).map(({v})=>v.id));
    mesh.generator.quality!.boundaryVertexIds=[...boundaryIds.filter(id=>!inner.has(id)),...mesh.vertices.slice(originalCount).map(v=>v.id)];
  }
}

export function prepareExtension(rig:RigDocument,original:RigPart,action:ExtensionAction,source?:SourceArtwork){
  if(!source || original.assetId!==action.sourceAssetId || source.pixelHash!==action.pixelHash)
    throw Error("Artwork has changed or is unavailable");
  if(!original.artMesh?.enabled || !isValidArtMesh(original.artMesh))throw Error("Extension requires a valid mesh");
  const out=extendPixels(source.image,action);
  const part=structuredClone(original);
  if(out.pad){
    // Warps and soft seams use image-relative pin coordinates. Moving the
    // local origin also changes the translation seen by skinning matrices.
    const frame=resolveRigFrame(rig,defaultParameterValues(rig),identityMatrix(),{physics:false});
    const seam=rig.glue?.some(g=>g.enabled && g.status==="active" && g.mode==="soft-seam" &&
      (g.partAId===part.id || g.partBId===part.id));
    if(seam || frame.parts.get(part.id)?.warp?.enabled ||
      ((out.left || out.top) && part.artMesh?.skinning) ||
      part.artPaths?.length || part.artMesh?.bindings?.some(b=>b.composition==="surface") ||
      part.artMesh?.multiBindings?.some(b=>b.composition==="surface"))
      throw Error("Review UV-dependent artwork before padding");
    adaptCanvas(part,action.edge,source.image,out);
  }
  const mesh=part.artMesh!;
  if(!isValidArtMesh(mesh))throw Error("Invalid extension mesh");
  const {width,height,data}=out.image;
  let x0=width,x1=-1,y0=height,y1=-1;
  for(let i=3;i<data.length;i+=4)if(data[i]){
    const x=(i>>2)%width,y=Math.floor((i>>2)/width);
    x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
  }
  mesh.generator.alphaBounds={left:x0,top:y0,width:x1-x0+1,height:y1-y0+1};
  let id="extended-"+part.id;
  const existing=new Set(rig.assets.map(a=>a.id));
  while(existing.has(id))id+="-next";
  part.assetId=id;
  const asset={id,name:part.name+" (extension)",type:"image" as const,width,height,src:encodeDataUrl("image/png",encodePng(out.image))};
  return {...out,part,asset};
}
