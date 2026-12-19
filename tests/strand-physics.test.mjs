// SPDX-License-Identifier: Apache-2.0
import {test} from "node:test";
import assert from "node:assert/strict";
import {geometryWithSway} from "./fixtures/geometry-model.mjs";
import {dynamics} from "./fixtures/automation.mjs";
import {dynamicsCandidates,checkStrands} from "@standrig/core/dynamicsCandidates";
import {previewGeometry} from "@standrig/core/geometryCandidates";
import {resolvePhysicsFrame} from "@standrig/core/evaluator";
import {stepStrands,strandLimits} from "@standrig/core/strandPhysics";
import {validateRig} from "@standrig/core/inspect";
import {auditPhysicsSafety} from "@standrig/core/physicsSafety";
import {geometryRequestSchema} from "@standrig/contracts/geometry";

function setup(){
  const rig=geometryWithSway();
  const original=structuredClone(rig);
  const result=dynamicsCandidates(rig,dynamics);
  const model=previewGeometry(rig,result.candidates[0].operations);
  assert.deepEqual(rig,original);
  return {rig,model,result,chain:model.physics.chains[0]};
}
test("motion keys hold roots, limit the contact side, settle at 30/60/120 Hz and survive serialization",()=>{
  geometryRequestSchema.parse({proposal:dynamics});
  const {model,chain,result}=setup();
  assert.ok(result.candidates[0].pass && result.motion.pass && result.safety.pass);
  const limits=strandLimits(chain.xpbd);
  assert.ok(limits.min===-1 && limits.max>0 && limits.max<.4);
  const mesh=model.parts.find(p=>p.id==="ribbon").artMesh;
  const binding=mesh.bindings.find(b=>b.parameter==="ParamRibbon");
  const root=new Set(mesh.vertices.filter(v=>v.v<=.2).map(v=>v.id));
  assert.ok(root.size);
  for(const key of binding.keys)assert.ok(!key.offsets.some(d=>root.has(d.vertexId)));
  assert.deepEqual(binding.keys.at(-1).offsets,binding.keys.at(-2).offsets);
  const restored=JSON.parse(JSON.stringify(model));
  assert.ok(validateRig(restored).ok && auditPhysicsSafety(restored).pass);
  for(const fps of [30,60,120]){
    const r=checkStrands(restored,["sway"],fps);
    assert.ok(r.pass);
    const [negative,positive]=r.trials.map(t=>t.reports[0]);
    assert.ok(positive.contactFrames>0 && !negative.contactFrames);
    assert.ok(positive.peak<negative.peak && positive.penetration<1e-5 && positive.maxStretch<.01);
  }
  assert.throws(()=>dynamicsCandidates(model,dynamics),/existing/);
});

test("static reach stops at a narrow intermediate obstruction and existing recipients are protected",()=>{
  const {rig,model,chain}=setup();
  const obstacle={a:{x:.115,y:.85},b:{x:.115,y:.9},radius:.01};
  const limit=strandLimits({...chain.xpbd,radius:.005,obstacles:[obstacle]});
  assert.ok(limit.max>0 && limit.max<.5 && limit.min===-1);
  const other=rig.parts.find(p=>p.id==="left-eye");
  other.artMesh.bindings=structuredClone(model.parts.find(p=>p.id==="ribbon").artMesh.bindings);
  assert.throws(()=>dynamicsCandidates(rig,dynamics),/Existing physics targets/);
});

test("coupled neighbours exchange motion independently of chain order, mass slows the tip and a moving shoulder releases it",()=>{
  const {chain}=setup();
  const strand=(mass,coupled=true)=>({...chain,xpbd:{...chain.xpbd,obstacles:[],tipMass:mass,
    coupling:coupled?{group:"hair",strength:.33}:undefined}});
  const pair=[{chain:strand(1),target:.75},{chain:strand(1),target:0}];
  const advance=(set,frames)=>{
    let drivers=set,out;
    for(let i=0;i<frames;i++){
      out=stepStrands(drivers,{},1/60);
      drivers=drivers.map((driver,j)=>({...driver,state:out[j].state}));
    }
    return out.map(s=>s.value);
  };
  const values=advance(pair,35);
  assert.ok(values[1]>.05 && values[1]<values[0]);
  assert.deepEqual(values,advance([...pair].reverse(),35).reverse());
  const [light,heavy]=advance([1,3].map(mass=>({chain:strand(mass,false),target:.7})),10);
  assert.ok(heavy<light);
  chain.xpbd.obstacles[0].motion={parameter:"ParamAngleX",dx:.02,dy:0};
  const response=yaw=>{
    const state=new Map();let value;
    for(let i=0;i<60;i++)value=resolvePhysicsFrame({physics:{enabled:true,chains:[chain]}},
      {ParamBodyAngleX:30,ParamAngleX:yaw},state,1/60,i/60).parameterOffsets.ParamRibbon;
    return value;
  };
  assert.ok(response(30)>response(0)+.2);
});
test("incompatible chains, unstable constraints, unsafe targets and impossible contacts cannot pass",()=>{
  const {rig,model,chain}=setup();
  const invalid=structuredClone(dynamics);
  invalid.strands[0].constraints.segments=200;
  assert.throws(()=>geometryRequestSchema.parse({proposal:invalid}));
  assert.throws(()=>dynamicsCandidates(rig,invalid),/Invalid/);
  const blocked=structuredClone(dynamics);
  blocked.strands[0].constraints.obstacles=[{a:{x:0,y:0},b:{x:.02,y:0},radius:.4}];
  assert.ok(!dynamicsCandidates(rig,blocked).candidates[0].pass);
  const owner=rig.parts.find(p=>p.id==="ribbon");
  owner.role="neck";
  assert.throws(()=>dynamicsCandidates(rig,dynamics),/secondary-motion/);
  owner.role="accessory";
  rig.physics.chains.push({...structuredClone(rig.physics.chains[0]),id:"second"});
  assert.throws(()=>dynamicsCandidates(rig,dynamics),/single driver/);
  chain.xpbd.compliance=-1;
  assert.equal(validateRig(model).ok,false);
  assert.equal(auditPhysicsSafety(model).pass,false);
})
