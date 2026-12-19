// SPDX-License-Identifier: Apache-2.0
// Run the built renderer on an isolated synthetic page. Measure a complete batch including readback.
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {tmpdir} from "node:os";
import {dirname,join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";

const browser = process.argv[2] || process.env.CHROME_BIN;
if (!browser) throw Error("Pass the path to a Chromium browser");
const src = readFileSync(new URL("../packages/runtime/dist/webglMesh.js",import.meta.url),"utf8");
const dir = mkdtempSync(join(tmpdir(),"standrig-gl-"));
try {
  const page=join(dir,"test.html");
  writeFileSync(page,`<!doctype html><body><pre id="metrics"></pre><script type="module">
${src}
try {
  const canvas=()=>Object.assign(document.createElement("canvas"),{width:256,height:256});
  const image=canvas(), ink=image.getContext("2d");
  ink.fillStyle="#a72";ink.fillRect(8,8,230,240);ink.fillStyle="#5dc";ink.fillRect(100,10,120,150);
  const output=canvas().getContext("2d",{willReadFrequently:true});
  const glCanvas=canvas(), renderer=new WebGLArtMeshRenderer(glCanvas);
  const gl=glCanvas.getContext("webgl2"), write=gl.bufferSubData.bind(gl);
  let updates=0;
  gl.bufferSubData=(target,...args)=>{ if(target===gl.ELEMENT_ARRAY_BUFFER) updates++;return write(target,...args); };
  const n=32, vertices=[], ids=[];
  for(let y=0;y<=n;y++) for(let x=0;x<=n;x++){
    const i=vertices.length;
    vertices.push({x:x*8,y:y*8,u:x/n,v:y/n});
    if(x<n && y<n) ids.push(i,i+1,i+n+1,i+1,i+n+2,i+n+1);
  }
  function batch(forceUpload) {
    renderer.uploadedIndexCount=-1;
    updates=0;
    const start=performance.now();
    for(let frame=0;frame<20;frame++){
      for (const v of vertices) v.x=256*v.u+4*Math.sin(frame*0.3+v.v*5);
      if (forceUpload) renderer.uploadedIndexCount=-1;
      output.clearRect(0,0,256,256);
      if (!renderer.draw(output,image,vertices,ids,1)) throw Error("draw failed");
    }
    const pixels=output.getImageData(0,0,256,256).data;
    const ms=performance.now()-start;
    if(!pixels.some(v=>v!==0))throw Error("No pixels");
    return {updates,ms,hash:pixels.reduce((a,b)=>Math.imul(a^b,16777619),2166136261)>>>0};
  }
  batch(true);batch(false);
  const pairs=Array.from({length:9},(_,i)=>i%2?[batch(true),batch(false)]:[batch(false),batch(true)].reverse());
  const summarize=i=>{const times=pairs.map(p=>p[i].ms).sort((a,b)=>a-b);return {uploads:pairs[0][i].updates,medianMs:times[4],p95Ms:times[8]}};
  const ok=pairs.every(([a,b])=>a.hash===b.hash && a.updates===20 && b.updates===1);
  document.querySelector("pre").textContent=JSON.stringify({ok,frames:20,triangles:ids.length/3,always:summarize(0),reuse:summarize(1)});
  renderer.dispose();
} catch (e) {document.querySelector("pre").textContent=JSON.stringify({error:e.message});}
</script>`);
  const proc=spawnSync(browser,["--headless","--no-first-run","--disable-background-networking","--no-default-browser-check",
    "--user-data-dir="+join(dir,"profile"),"--dump-dom",pathToFileURL(page).href],{windowsHide:true,encoding:"utf8",timeout:60000});
  if (proc.error) throw proc.error;
  const match=proc.stdout.match(/<pre id="metrics">([^<]+)<\/pre>/);
  if(!match) throw Error("No browser result: "+proc.stderr.slice(-350));
  const report=JSON.parse(match[1]);
  console.log(JSON.stringify(report));
  assert.equal(report.ok,true);
} finally {
  if(dirname(resolve(dir))===resolve(tmpdir())) rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300});
}
