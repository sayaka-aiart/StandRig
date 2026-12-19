// SPDX-License-Identifier: Apache-2.0
// Same synthetic poses for each backend. Unique IDs bypass the QA result cache.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRectArtMesh } from "@standrig/core/artMesh";
import { auditRigArtMeshDistortion } from "@standrig/core/artMeshDistortion";
import { runQaCheck } from "@standrig/core/qaCheck";
import { geometryBackend } from "@standrig/core/nodeGeometry";
console.log(geometryBackend.active);
const sample = JSON.parse(readFileSync(new URL("../examples/sample.standrig.json", import.meta.url)));
const stats = values => {
  const a=[...values].sort((a,b)=>a-b);
  return { medianMs:a[Math.floor(a.length/2)], p95Ms:a[Math.ceil(a.length*0.95)-1] };
};
for (const [count,size] of [[1,4],[8,12],[32,16]]) {
  const rig=structuredClone(sample), head=rig.parts.find(p=>p.id==="head");
  for (let i=0;i<count;i++) {
    const part=i===0?head:{...head,id:"head-"+i};
    const mesh=part.artMesh=createRectArtMesh(112,104,{preset:"face-feature",columns:size,rows:size});
    mesh.bindings=[{parameter:"ParamAngleX",additive:true,keys:[-30,0,30].map(input=>({input,
      offsets:mesh.vertices.map(v=>({vertexId:v.id,x:input*(v.u-0.5)*0.25,y:input*v.u*v.v*0.05}))}))}];
    if(i) rig.parts.push(part);
  }
  const geometry=[],total=[];
  const poseValues=[-30,-15,0,15,30].map(ParamAngleX=>({ParamAngleX,ParamAngleY:ParamAngleX/2}));
  const hash=createHash("sha256");
  for(let round=-2;round<11;round++) {
    const start=performance.now();
    const audits=poseValues.map(values=>auditRigArtMeshDistortion(rig,values,{},geometryBackend.measure));
    const end=performance.now();
    if(audits.some(a=>a.triangleCount!==2*size*size*count)) throw Error('Fixture was not evaluated');
    const report=await runQaCheck(rig,".",{poseSamples:poseValues.map((values,i)=>({poseId:"sample-"+round+"-"+i,values})),width:160,height:180});
    if(report.cache==="hit") throw Error("unexpected cached result");
    if(round>=0) {
      geometry.push(end-start);total.push(performance.now()-end);
      hash.update(JSON.stringify([audits,report.entries]));
    }
  }
  console.log(JSON.stringify({triangles:2*size*size*count,geometry:stats(geometry),total:stats(total),maxRSSKiB:process.resourceUsage().maxRSS,sha256:hash.digest("hex")}));
}
