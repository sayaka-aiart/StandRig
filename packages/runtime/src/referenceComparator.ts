// SPDX-License-Identifier: Apache-2.0
import { compareImages,compatibleImages,imageMetrics,rgbaBytes } from "@standrig/core/imageMetrics";
import type { RgbaImage } from "@standrig/core/png";

// One fragment reduces an 8x8 tile. RGBA32UI avoids rounding and only the
// partial sums cross back to the CPU. No model texture or visible GL state is shared.
const vertex=`#version 300 es
void main(){
  gl_Position=vec4(gl_VertexID==1?3.0:-1.0,gl_VertexID==2?3.0:-1.0,0.0,1.0);
}`;
const fragment=`#version 300 es
precision highp int;
precision highp usampler2D;
uniform usampler2D referenceImage;
uniform usampler2D currentImage;
layout(location=0) out uvec4 sums;
void main(){
  ivec2 size=textureSize(referenceImage,0);
  ivec2 base=ivec2(gl_FragCoord.xy)*8;
  sums=uvec4(0u);
  for(int j=0;j<8;j++)for(int i=0;i<8;i++){
    ivec2 uv=base+ivec2(i,j);
    if(any(greaterThanEqual(uv,size)))continue;
    ivec4 a=ivec4(texelFetch(referenceImage,uv,0));
    ivec4 b=ivec4(texelFetch(currentImage,uv,0));
    ivec3 d=abs(a.rgb*a.a-b.rgb*b.a);
    int alpha=abs(a.a-b.a);
    int err=max(max(d.x,d.y),max(d.z,alpha*255));
    sums+=uvec4((err+127)/255,min(a.a,b.a)>=128?1:0,max(a.a,b.a)>=128?1:0,alpha);
  }
}`;

function gpu(gl:WebGL2RenderingContext,reference:RgbaImage){
  const {width,height}=reference,w=Math.ceil(width/8),h=Math.ceil(height/8);
  const program=gl.createProgram(),framebuffer=gl.createFramebuffer();
  const textures:WebGLTexture[]=[];
  const release=()=>{
    gl.deleteProgram(program);gl.deleteFramebuffer(framebuffer);
    for(const t of textures)gl.deleteTexture(t);
  };
  try{
    if(!program || !framebuffer || Math.max(width,height)>gl.getParameter(gl.MAX_TEXTURE_SIZE))throw Error("Unsupported comparison size");
    for(const [kind,src] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]] as const){
      const shader=gl.createShader(kind);
      if(!shader)throw Error("Missing comparison shader");
      gl.shaderSource(shader,src);gl.compileShader(shader);
      const error=gl.getShaderInfoLog(shader);
      gl.attachShader(program,shader);gl.deleteShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(error??"Shader failure");
    }
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program)??"Link failure");
    gl.useProgram(program);
    gl.disable(gl.BLEND);gl.disable(gl.DITHER);
    function texture(unit:number,format:number,width:number,height:number){
      const t=gl.createTexture();
      if(!t)throw Error("Texture allocation failed");
      textures.push(t);
      gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,t);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.texStorage2D(gl.TEXTURE_2D,1,format,width,height);
      return t;
    }
    const target=texture(2,gl.RGBA32UI,w,h);
    gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,target,0);
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error("No integer target");
    const upload=(im:RgbaImage)=>gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,width,height,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,rgbaBytes(im));
    texture(0,gl.RGBA8UI,width,height);upload(reference);
    texture(1,gl.RGBA8UI,width,height);
    gl.uniform1i(gl.getUniformLocation(program,"referenceImage"),0);
    gl.uniform1i(gl.getUniformLocation(program,"currentImage"),1);
    gl.viewport(0,0,w,h);
    const tiles=new Uint32Array(4*w*h);
    return {release,compare(im:RgbaImage){
      upload(im);gl.drawArrays(gl.TRIANGLES,0,3);
      gl.readPixels(0,0,w,h,gl.RGBA_INTEGER,gl.UNSIGNED_INT,tiles);
      if(gl.getError()!==gl.NO_ERROR || gl.isContextLost())throw Error("WebGL comparison unavailable");
      const sums=new Float64Array(4);
      for(let i=0;i<tiles.length;i++)sums[i%4]+=tiles[i];
      return imageMetrics(sums,width*height);
    }};
  }catch(e){release();throw e;}
}

/** A private context allows repeated comparisons without touching the player.
 * Loss of GPU support transparently selects the same integer CPU metrics. */
export function createReferenceComparator(source:RgbaImage,useGpu=true){
  compatibleImages(source,source);
  const reference={width:source.width,height:source.height,data:source.data.slice()};
  let active:ReturnType<typeof gpu>|undefined,disposed=false;
  let gl:WebGL2RenderingContext|null=null;
  if(useGpu && typeof document!=="undefined"){
    try{
      gl=document.createElement("canvas").getContext("webgl2",{antialias:false,depth:false});
      if(gl)active=gpu(gl,reference);
    }catch{active=undefined;}
  }
  return {
    compare(image:RgbaImage){
      if(disposed)throw Error("Reference comparator disposed");
      compatibleImages(reference,image);
      if(active){
        try{return {...active.compare(image),backend:"webgl2" as const};}
        catch{active.release();active=undefined;}
      }
      return {...compareImages(reference,image),backend:"typescript" as const};
    },
    dispose(){
      if(disposed)return;
      disposed=true;active?.release();active=undefined;
      gl?.getExtension("WEBGL_lose_context")?.loseContext();gl=null;
    }
  };
}
