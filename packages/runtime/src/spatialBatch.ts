// SPDX-License-Identifier: Apache-2.0
import {adjusted,rankProjections,type FitBatch} from "@standrig/core/softSilhouette";
import {forward3,solveGoals3,skeleton,type Bone3,type Goal3} from "@standrig/core/spatialRig";
import {palette3,poseSkin3,type Camera3,type SkinPoint,type Dual} from "@standrig/core/spatialSkin";

export interface SpatialBatch {
  bones:Bone3[];
  camera:Camera3;
  points:SkinPoint[];
  goals?:Goal3[];
}
type Palette=Map<string,Dual>;

// Each instance is one pose. Two adjacent RGBA texels hold the real and dual
// components of the bone's transform. Transform feedback captures projected XYZ.
const vertex=`#version 300 es
precision highp float;
precision highp sampler2D;
layout(location=0) in vec3 rest;
layout(location=1) in vec4 indices;
layout(location=2) in vec4 weights;
uniform sampler2D palette;
uniform vec3 camera;
out vec3 point;
void main(){
  gl_Position=vec4(0,0,0,1);
  if(weights.x==0.){point=rest;return;}
  vec4 r=vec4(0),d=vec4(0);
  vec4 ref=texelFetch(palette,ivec2(2*int(indices.x),gl_InstanceID),0);
  for(int j=0;j<4;j++){
    if(weights[j]<=0.)continue;
    ivec2 key=ivec2(2*int(indices[j]),gl_InstanceID);
    vec4 a=texelFetch(palette,key,0);
    float f=weights[j]*(dot(a,ref)<0.?-1.:1.);
    r+=a*f;
    d+=texelFetch(palette,key+ivec2(1,0),0)*f;
  }
  float inv=inversesqrt(dot(r,r));
  r*=inv;d*=inv;
  vec3 q=rest+2.*(cross(r.xyz,cross(r.xyz,rest)+r.w*rest)
    +r.w*d.xyz-d.w*r.xyz+cross(r.xyz,d.xyz));
  float k=camera.z/(camera.z+rest.z-q.z);
  point=(k>0.&&k<10.)?vec3(camera.xy+(q.xy-camera.xy)*k,q.z):vec3(1e30);
}`;
const fragment=`#version 300 es
precision mediump float;
out vec4 color;
void main(){color=vec4(0);}`;

function feedback(gl:WebGL2RenderingContext,model:SpatialBatch){
  const {points,bones,camera}=model;
  const prog=gl.createProgram(),src=gl.createBuffer(),dst=gl.createBuffer(),texture=gl.createTexture();
  const clean=()=>{
    gl.deleteBuffer(src);gl.deleteBuffer(dst);gl.deleteTexture(texture);gl.deleteProgram(prog);
  };
  try{
    if(!prog||!src||!dst||!texture)throw Error("3D buffers unavailable");
    for(const [kind,code] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]] as const){
      const shader=gl.createShader(kind);
      if(!shader)throw Error("Shader unavailable");
      gl.shaderSource(shader,code);gl.compileShader(shader);
      gl.attachShader(prog,shader);gl.deleteShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader)??"3D shader failure");
    }
    gl.transformFeedbackVaryings(prog,["point"],gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(prog);
    if(!gl.getProgramParameter(prog,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(prog)??"3D link failure");
    gl.useProgram(prog);
    gl.uniform3f(gl.getUniformLocation(prog,"camera"),camera.x,camera.y,camera.distance);
    gl.uniform1i(gl.getUniformLocation(prog,"palette"),0);
    const ids=new Map(bones.map((b,i)=>[b.id,i]));
    const vertices=new Float32Array(points.length*11);
    for(const [i,{p,weights}] of points.entries()){
      vertices.set([p.x,p.y,p.z],i*11);
      weights.forEach((w,j)=>{
        vertices[i*11+3+j]=ids.get(w.bone)!;
        vertices[i*11+7+j]=w.weight;
      });
    }
    gl.bindBuffer(gl.ARRAY_BUFFER,src);
    gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.STATIC_DRAW);
    for(const [i,n,start] of [[0,3,0],[1,4,3],[2,4,7]]){
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i,n,gl.FLOAT,false,44,start*4);
    }
    gl.bindTexture(gl.TEXTURE_2D,texture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA32F,bones.length*2,128);
    gl.enable(gl.RASTERIZER_DISCARD);
    let capacity=0;
    const run=(poses:Palette[])=>{
      const data=new Float32Array(poses.length*bones.length*8);
      let i=0;
      for(const pose of poses)for(const bone of bones){
        const {real:a,dual:b}=pose.get(bone.id)!;
        data.set([a.x,a.y,a.z,a.w,b.x,b.y,b.z,b.w],i);i+=8;
      }
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,bones.length*2,poses.length,gl.RGBA,gl.FLOAT,data);
      const output=new Float32Array(poses.length*points.length*3);
      gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER,dst);
      if(output.byteLength>capacity){
        gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER,output.byteLength,gl.DYNAMIC_READ);capacity=output.byteLength;
      }
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER,0,dst);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArraysInstanced(gl.POINTS,0,points.length,poses.length);
      gl.endTransformFeedback();
      gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER,0,output);
      if(gl.isContextLost() || gl.getError()!==gl.NO_ERROR || !output.every(n=>Math.abs(n)<1e29))
        throw Error("GPU projection unavailable");
      return output;
    };
    return {run,clean};
  }catch(error){clean();throw error;}
}

/** Pose-major packed XYZ. The CPU remains authoritative for committing modeling operations. */
export function createSpatialProjector(input:SpatialBatch,useGpu=true){
  const model=structuredClone(input);
  const bones=skeleton(model.bones),ids=new Set(bones.map(b=>b.id));
  const {points,camera}=model;
  if(!points.length || points.length>12000 || ![camera.x,camera.y,camera.distance].every(Number.isFinite)
    || !(camera.distance>0) || points.some(({p,weights})=>![p.x,p.y,p.z].every(Number.isFinite) ||
      weights.length>4 || weights.some(w=>!ids.has(w.bone)||!Number.isFinite(w.weight)||w.weight<=0)))
    throw Error("Invalid spatial preview data");
  let active:ReturnType<typeof feedback>|undefined,gl:WebGL2RenderingContext|null=null,disposed=false;
  const release=()=>{
    active?.clean();active=undefined;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();gl=null;
  };
  if(useGpu && typeof document!=="undefined"){
    try{
      gl=document.createElement("canvas").getContext("webgl2",{depth:false,antialias:false});
      if(gl)active=feedback(gl,model);
    }catch{release();}
  }
  return {
    project(views:[number,number][]){
      if(disposed||!views.length||views.length>128)throw Error("Invalid projection batch");
      const poses=views.map(([u,v])=>{
        const pose=forward3(bones,u,v);
        solveGoals3(bones,pose,model.goals??[],u,v);
        return palette3(bones,pose);
      });
      if(active){
        try{return {backend:"webgl2" as const,xyz:active.run(poses)};}catch{release();}
      }
      const xyz=new Float32Array(views.length*points.length*3);
      let index=0;
      for(const pose of poses)for(const p of poseSkin3(points,pose,camera).screen){
        xyz[index++]=p.x;xyz[index++]=p.y;xyz[index++]=p.z;
      }
      return {backend:"typescript" as const,xyz};
    },
    dispose(){release();disposed=true;}
  };
}

/** Project all proposed depth profiles for all views in one draw. Reuse the
 * best parameters as the seed of a server-side fit, never as a write. */
export function searchDepthProfiles(batch:FitBatch,useGpu=true){
  const {choices,points,views,bones,camera,basis}=batch;
  if(!choices.length||!points.length||points.length*choices.length>12000 ||
    !views.length || views.length>8 || points.length!==basis.length ||
    choices.some(c=>c.length!==4 || !c.every(Number.isFinite)))throw Error("Invalid depth search");
  const packed=choices.flatMap(c=>points.map((p,i)=>adjusted(p,basis[i],c)));
  const projector=createSpatialProjector({bones,camera,points:packed},useGpu);
  try{
    const {backend,xyz}=projector.project(views.map(v=>v.view));
    const ranking=rankProjections(batch,xyz);
    return {backend,ranking,seed:ranking[0].params};
  }finally{projector.dispose();}
}
