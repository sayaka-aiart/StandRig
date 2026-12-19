// SPDX-License-Identifier: Apache-2.0
// Exercise the same spatial batch on a clean browser profile with and without GL.
import {strict as assert} from "node:assert";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,dirname,resolve} from "node:path";
import {spawnSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {rolldown} from "rolldown";
import {spatialScene} from "@standrig/core/spatialCandidates";
import {geometryWithSway} from "../tests/fixtures/geometry-model.mjs";
import {createRectArtMesh} from "@standrig/core/artMesh";
const browser=process.argv[2]??process.env.CHROME_BIN;
if(!browser)throw Error("Pass a browser executable");
const rig=geometryWithSway();
const body=rig.parts.find(p=>p.id==="body");
body.artMesh=createRectArtMesh(88,112,{preset:"face-feature",columns:16,rows:16});
const layers=Number(process.argv[3]??1);
assert.ok(Number.isInteger(layers) && layers>=1 && layers<=9,"Choose 1–9 layers");
const partIds=["body","ribbon"];
for(let i=1;i<layers;i++){
  const layer=structuredClone(body);
  layer.id="layer-"+i;layer.transform.x+=i;layer.drawOrder+=i;
  rig.parts.push(layer);partIds.push(layer.id);
}
const scene=await spatialScene(rig,".",{mode:"spatial",region:"body",partIds});
const {bones,camera,entries}=scene;
const points=entries.flatMap(e=>e.points);
points[0].weights=[];
const bundle=await rolldown({input:"packages/runtime/dist/spatialBatch.js",platform:"browser"});
const build=await bundle.generate({format:"iife",name:"api"});
await bundle.close();
const dir=mkdtempSync(join(tmpdir(),"standrig-batch-"));
try{
  const file=join(dir,"batch.html");
  writeFileSync(file,`<!doctype html><pre id="result"></pre><script>
  ${build.output[0].code}
  const el=document.getElementById("result");
  try{
    const data=${JSON.stringify({bones,camera,points})};
    const views=Array.from({length:25},(_,i)=>[Math.floor(i/5)/2-1,(i%5)/2-1]);
    const cpu=api.createSpatialProjector(data,false);
    const a=cpu.project(views).xyz,start=performance.now();
    const gpu=api.createSpatialProjector(data),b=gpu.project(views);
    const initMs=performance.now()-start;
    let maxError=0;
    if(a.length!==b.xyz.length)throw Error("Partial GPU output");
    for(let i=0;i<a.length;i++)maxError=Math.max(maxError,Math.abs(a[i]-b.xyz[i]));
    function time(projector){
      const samples=[];
      for(let i=0;i<14;i++){
        const t=performance.now();
        const {xyz}=projector.project(views);
        if(i>=3)samples.push(performance.now()-t);
        if(xyz[0]!==a[0])throw Error("Pin moved");
      }
      return samples.sort((a,b)=>a-b)[5];
    }
    const cpuMs=time(cpu),batchMs=time(gpu);
    el.textContent=JSON.stringify({backend:b.backend,vertices:data.points.length,poses:views.length,maxError,initMs,cpuMs,batchMs});
    cpu.dispose();gpu.dispose();
  }catch(e){el.textContent=JSON.stringify({error:e.message});}
  </script>`);
  const result=spawnSync(browser,["--headless","--no-first-run","--disable-background-networking","--no-default-browser-check",
    "--user-data-dir="+join(dir,"profile"),"--dump-dom",pathToFileURL(file).href],{encoding:"utf8",windowsHide:true,timeout:60000,maxBuffer:8e6});
  const answer=result.stdout?.match(/<pre id="result">([^<]+)<\/pre>/);
  assert.ok(answer,result.error?.message??result.stderr?.slice(-300));
  const report=JSON.parse(answer[1]);
  console.log(JSON.stringify(report));
  assert.ok(report.maxError<=.002);
}finally{
  if(dirname(resolve(dir))===resolve(tmpdir()))rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300});
}
