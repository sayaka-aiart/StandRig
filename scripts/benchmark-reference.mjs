// SPDX-License-Identifier: Apache-2.0
// Compare identical, deterministic workloads including GPU upload and readback.
import {strict as assert} from "node:assert";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,dirname,resolve} from "node:path";
import {spawnSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {compareImages,patchCosts,rgbaBytes} from "@standrig/core/imageMetrics";
import {geometryBackend} from "@standrig/core/nodeGeometry";

function images(width,height){
  const a=new Uint8ClampedArray(width*height*4),b=new Uint8ClampedArray(a.length);
  let k=173;
  for(let i=0;i<a.length;i++){
    k=(Math.imul(1664525,k)+1013904223)>>>0;
    a[i]=k>>>24;b[i]=i%5?k>>>24:k>>>16&255;
  }
  return [{width,height,data:a},{width,height,data:b}];
}
function time(fn){
  for(let i=0;i<4;i++)fn();
  const ms=[];
  for(let i=0;i<21;i++){
    const start=performance.now();fn();ms.push(performance.now()-start);
  }
  return ms.sort((a,b)=>a-b)[10];
}
const [a,b]=images(1023,769);
const cpu=()=>compareImages(a,b);
const comparison={size:[a.width,a.height],cpuMs:time(cpu)};
if(geometryBackend.compare){
  const native=()=>compareImages(a,b,geometryBackend.compare);
  assert.deepEqual(native(),cpu());
  comparison.rustMs=time(native);
}
const x=rgbaBytes(a),y=rgbaBytes(b),pixels=Uint32Array.from({length:1500},(_,i)=>i*389);
const shifts=Int32Array.from({length:1250},(_,i)=>i%2?Math.floor(i/50)-12:Math.floor(i%50/2)-12);
const search=(fn)=>fn(x,y,a.width,pixels,shifts);
const patch={cpuMs:time(()=>search(patchCosts))};
if(geometryBackend.patches){
  assert.deepEqual(search(patchCosts),search(geometryBackend.patches));
  patch.rustMs=time(()=>search(geometryBackend.patches));
}
console.log(JSON.stringify({comparison,patch}));
const browser=process.argv[2]??process.env.CHROME_BIN;
if(browser){
  const {rolldown}=await import("rolldown");
  const bundle=await rolldown({input:"packages/runtime/dist/referenceComparator.js",platform:"browser"});
  const build=await bundle.generate({format:"iife",name:"api"});
  await bundle.close();
  const dir=mkdtempSync(join(tmpdir(),"standrig-ref-"));
  try{
    const file=join(dir,"page.html");
    writeFileSync(file,`<!DOCTYPE html><pre id="result"></pre><script>
    ${build.output[0].code}
    ${images}
    ${time}
    try {
      const [a,b]=images(1023,769);
      const cpu=api.createReferenceComparator(a,false);
      const start=performance.now();
      const gpu=api.createReferenceComparator(a,true);
      const first=gpu.compare(b);
      const same=im=>{const l=cpu.compare(im),r=gpu.compare(im);return Object.keys(l).every(k=>k==="backend"||l[k]===r[k]);};
      const initMs=performance.now()-start;
      const parity=same(a)&&same(b);
      const report={backend:first.backend,parity,initMs,cpuMs:time(()=>cpu.compare(b)),gpuMs:time(()=>gpu.compare(b))};
      document.getElementById("result").textContent=JSON.stringify(report);
      cpu.dispose();gpu.dispose();
    }catch(e){document.getElementById("result").textContent=JSON.stringify({error:e.message});}
    </script>`);
    const proc=spawnSync(browser,["--headless","--no-first-run","--disable-background-networking","--no-default-browser-check",
      "--user-data-dir="+join(dir,"profile"),"--dump-dom",pathToFileURL(file).href],{encoding:"utf8",windowsHide:true,timeout:60000});
    if(proc.error)throw proc.error;
    const answer=proc.stdout.match(/<pre id="result">([^<]+)<\/pre>/);
    assert.ok(answer,proc.stderr.slice(-320));
    const report=JSON.parse(answer[1]);
    console.log(JSON.stringify(report));
    assert.ok(report.parity);
  }finally{
    if(dirname(resolve(dir))===resolve(tmpdir()))rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300});
  }
}
