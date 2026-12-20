// SPDX-License-Identifier: Apache-2.0
export function renderer(canvas) {
  const g = canvas.getContext('webgl2', { alpha: true, antialias: true, preserveDrawingBuffer: true });
  if (!g) throw Error('WebGL 2 が使えるブラウザで開いてください。');
  const pr = g.createProgram();
  const vertex = `#version 300 es
 precision highp float;
 uniform vec4 rotate;
 uniform vec4 view;
 layout(location=0) in vec3 p;
 layout(location=1) in vec3 normal;
 layout(location=2) in vec2 st;
 out vec3 N;
 out vec2 uv;
 out float level;
 vec3 rot(vec3 v){
  float x=v.x*rotate.x+v.z*rotate.y;
  float z=v.z*rotate.x-v.x*rotate.y;
  return vec3(x,v.y*rotate.z-z*rotate.w,v.y*rotate.w+z*rotate.z);
 }
 void main(){
  vec3 v=rot(p-vec3(0.,view.z,0.));
  gl_Position=vec4((v.xy-vec2(view.w,0.))*view.xy,-v.z/3200.,1.);
  N=rot(normal);
  level=p.y;
  uv=st;
 }`;
  const fragment = `#version 300 es
 precision highp float;
 in vec3 N;
 in vec2 uv;
 in float level;
 uniform vec3 color;
 uniform float wire;
 out vec4 pixel;
 float grid(float a,float w){
  float d=abs(fract(a+.5)-.5)/max(1.e-6,fwidth(a));
  return 1.-smoothstep(w*.15,w+.25,d);
 }
 void main(){
  vec3 n=normalize(N);
  if(!gl_FrontFacing)n=-n;
  float key=dot(n,normalize(vec3(-.48,.64,.68)));
  float fill=max(0.,dot(n,normalize(vec3(.77,.45,-.27))));
  float shine=pow(max(0.,dot(n,normalize(vec3(-.38,.37,1.)))),22.);
  float rim=pow(1.-abs(n.z),3.);
  vec3 c=color*(.73+.19*n.y+.20*key+.10*max(key,0.)+.12*fill)+vec3(.04,.055,.076)+.105*shine;
  c=mix(c,vec3(.10,.18,.25),.19*rim);
  if(wire>.5&&length(uv)>.6){
   float ang=atan(uv.x,uv.y)/6.2831853;
   float lines=max(grid(level/55.,.84),.6*grid(ang*12.,.66));
   c=mix(c,vec3(.035,.17,.23),.64*lines);
  }
  pixel=vec4(c,1.);
 }`;
  for (let [type, src] of [
    [g.VERTEX_SHADER, vertex],
    [g.FRAGMENT_SHADER, fragment]
  ]) {
    const sh = g.createShader(type);
    g.shaderSource(sh, src);
    g.compileShader(sh);
    if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) throw Error(g.getShaderInfoLog(sh));
    g.attachShader(pr, sh);
  }
  g.linkProgram(pr);
  if (!g.getProgramParameter(pr, g.LINK_STATUS)) throw Error(g.getProgramInfoLog(pr));
  g.useProgram(pr);
  g.enable(g.DEPTH_TEST);
  g.depthFunc(g.LEQUAL);
  const [rotate, view, color, wire] = ['rotate', 'view', 'color', 'wire'].map((n) => g.getUniformLocation(pr, n));
  let list = [];
  function upload(meshes) {
    for (let { vao, buffers } of list) {
      g.deleteVertexArray(vao);
      buffers.forEach((b) => g.deleteBuffer(b));
    }
    list = meshes.map((m) => {
      let vao = g.createVertexArray(),
        buffers = [];
      g.bindVertexArray(vao);
      for (let [i, n, data] of [
        [0, 3, m.xyz],
        [1, 3, m.nrm],
        [2, 2, m.uv],
        [3, 1, m.tri]
      ]) {
        const buf = g.createBuffer(),
          type = i === 3 ? g.ELEMENT_ARRAY_BUFFER : g.ARRAY_BUFFER;
        buffers.push(buf);
        g.bindBuffer(type, buf);
        g.bufferData(type, data, g.STATIC_DRAW);
        if (i !== 3) {
          g.enableVertexAttribArray(i);
          g.vertexAttribPointer(i, n, g.FLOAT, false, 0, 0);
        }
      }
      return { m, vao, buffers };
    });
    g.bindVertexArray(null);
  }
  function draw(yaw, fr, sections) {
    let a = (yaw * Math.PI) / 180,
      t = 0;
    g.viewport(0, 0, canvas.width, canvas.height);
    g.clearColor(0, 0, 0, 0);
    g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT);
    g.uniform4f(rotate, Math.cos(a), Math.sin(a), Math.cos(t), Math.sin(t));
    g.uniform4f(view, 2 / fr.w, 2 / fr.h, 2008 - fr.cy, fr.cx);
    g.uniform1f(wire, sections ? 1 : 0);
    for (const { m, vao } of list) {
      g.bindVertexArray(vao);
      g.uniform3f(color, 0.45, 0.72, 0.7);
      g.drawElements(g.TRIANGLES, m.tri.length, g.UNSIGNED_SHORT, 0);
    }
    g.bindVertexArray(null);
  }
  return { draw, upload, gl: g };
}
