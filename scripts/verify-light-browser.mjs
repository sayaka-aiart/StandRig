// SPDX-License-Identifier: Apache-2.0
// Check the actual runtime after switching away from a locally lit pose.
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,join,resolve} from "node:path";
import {createServer} from "node:http";
import {spawn} from "node:child_process";
import {rolldown} from "rolldown";
import {geometryWithSway} from "../tests/fixtures/geometry-model.mjs";
import {spatialCandidates} from "@standrig/core/spatialCandidates";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {defaultParameterValues} from "@standrig/core/parameters";

const browser=process.argv[2]??process.env.CHROME_BIN;
if(!browser)throw Error("Pass a browser executable");
const rig=geometryWithSway();
const light={partIds:["head"],direction:{x:-1,y:-.6,z:1},strength:.55,ambientOcclusion:.5,
  local:{shadow:.55,rim:.4,anisotropy:.26,bands:4}};
const {candidates}=await spatialCandidates(rig,".",{
  mode:"spatial",region:"head",partIds:["head","left-eye","right-eye","mouth"],light});
assert.ok(candidates[0].pass);
const model=previewGeometry(rig,candidates[0].operations);
model.physics={enabled:false,chains:[]};
const bundle=await rolldown({input:"packages/runtime/dist/renderer.js",platform:"browser"});
const build=await bundle.generate({format:"iife",name:"api"});
await bundle.close();
const html=`<!doctype html><script>
${build.output[0].code}
(async()=>{
  const report=data=>fetch("/result",{method:"POST",body:JSON.stringify(data)});
  try{
    const rig=${JSON.stringify(model)},runtime=new api.RigRuntime(rig);
    const baseline=structuredClone(rig);
    delete baseline.parts.find(p=>p.id==="head").blendColors;
    async function render(variant){
      await runtime.setRig(variant);
      const canvas=document.createElement("canvas");
      canvas.width=canvas.height=320;
      canvas.style.width=canvas.style.height="320px";
      document.body.appendChild(canvas);
      const ctx=canvas.getContext("2d");
      // Initialize canvas size, asset caches and the render clock before sampling.
      runtime.render(canvas,${JSON.stringify(defaultParameterValues(model))},{transparent:true});
      ctx.getImageData(0,0,canvas.width,canvas.height);
      return [false,true].map(webglMesh=>[0,30,0].map(ParamAngleX=>{
        runtime.render(canvas,{...${JSON.stringify(defaultParameterValues(model))},ParamAngleX},{transparent:true,webglMesh});
        return ctx.getImageData(0,0,canvas.width,canvas.height).data;
      }));
    }
    const lit=await render(rig),unlit=await render(baseline);
    const changes=lit.map((series,i)=>series.map((pixels,j)=>{
      const other=unlit[i][j];
      let changed=0;
      for(let k=0;k<pixels.length;k++)if(pixels[k]!==other[k])changed++;
      return changed;
    }));
    runtime.dispose();
    await report({changes});
  }catch(e){await report({error:String(e)});}
})();
</script>`;
const dir=await mkdtemp(join(tmpdir(),"standrig-light-"));
let timer,child,receive;
const posted=new Promise(resolve=>receive=resolve);
const server=createServer((req,res)=>{
  if(req.method==="POST"&&req.url==="/result"){
    let text="";
    req.on("data",part=>{if(text.length<4096)text+=part;});
    req.on("end",()=>{res.end("ok");receive(text);});
  }else if(req.url==="/"){
    res.setHeader("Content-Type","text/html");
    res.end(html);
  }else{res.statusCode=404;res.end();}
});
try{
  await new Promise((ok,fail)=>{server.once("error",fail);server.listen(0,"127.0.0.1",ok);});
  child=spawn(browser,["--headless","--no-first-run","--disable-background-networking","--no-default-browser-check",
    "--user-data-dir="+dir,"http://127.0.0.1:"+server.address().port+"/"],{stdio:"ignore",windowsHide:true});
  const result=JSON.parse(await Promise.race([posted,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error("Lighting preview timeout")),20000);
    child.once("error",reject);
  })]));
  console.log(JSON.stringify(result));
  assert.ok(result.changes?.length===2 && result.changes.every(([a,b,c])=>a===0 && b>0 && c===0));
}finally{
  clearTimeout(timer);
  child?.kill();
  server.closeAllConnections();server.close();
  if(dirname(resolve(dir))===resolve(tmpdir()))await rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:180});
}
