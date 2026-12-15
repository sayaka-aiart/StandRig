import {test} from "node:test";
import assert from "node:assert/strict";
import {geometryWithSway} from "./fixtures/geometry-model.mjs";
import {auditPhysicsSafety} from "@standrig/core/physicsSafety";
import {runPhysicsSettlingQa} from "@standrig/core/physicsSettlingQa";
import {auditModelingRig} from "@standrig/core/modelingAudit";

function fixture(){
  const rig=geometryWithSway();
  const setting={id:"fabric",inputs:[{parameter:"ParamRibbon",type:"angle",weight:100}],
    outputs:[{parameter:"ParamHairSide",type:"angle",vertexIndex:1,scale:1,weight:100}],
    particles:[{mobility:1,delay:1,acceleration:1,radius:0},{mobility:0.85,delay:0.9,acceleration:1.5,radius:15}],
    normalization:{position:{minimum:-10,default:0,maximum:10},angle:{minimum:-30,default:0,maximum:30}}};
  rig.physics.pendulum={settings:[setting],fps:60};
  const face=rig.parts.find(p=>p.id==="head"), ribbon=rig.parts.find(p=>p.id==="ribbon");
  ribbon.alphaReveal={parameter:"ParamHairSide",closed:-1,open:1,exponent:1};
  return {rig,setting,face,ribbon};
}
test("a spring feeding a pendulum reaches its confirmed accessory and settles in isolation",()=>{
  const {rig}=fixture(), original=structuredClone(rig);
  const report=auditPhysicsSafety(rig);
  assert.ok(report.pass,report.issues.join(","));
  assert.equal(report.temporal.enabledChains,2);
  assert.deepEqual(report.chains.map(c=>c.targets.map(t=>t.partId)),[["ribbon"],["ribbon"]]);
  assert.ok(!auditModelingRig(rig).issues.some(i=>i.id.startsWith("physics-output-unbound-")));
  const settling=runPhysicsSettlingQa(rig,{chainIds:["fabric"]});
  assert.ok(settling.pass,settling.issues.join(","));
  assert.ok(settling.chains[0].settledFrame>0 && settling.chains[0].finite);
  assert.deepEqual(rig,original);
});
test("root locks include appearance and ordered relays, excluding muted outputs",()=>{
  const {rig,setting,face}=fixture();
  face.contourShade={color:"#987654",width:0.1,strength:0.4,axisStrength:0.6,maxYaw:1,maxPitch:30,
    yawParameter:"ParamHairSide",pitchParameter:"ParamAngleY"};
  const report=auditPhysicsSafety(rig);
  assert.ok(!report.pass && !report.rootLock.pass);
  assert.ok(report.chains.every(c=>c.targets.some(t=>t.partId===face.id && t.structural)));
  assert.ok(!auditPhysicsSafety(rig,{chainIds:["sway"]}).pass);
  setting.outputs[0].weight=0;
  assert.equal(auditPhysicsSafety(rig).rootLock.violations.length,0);
  setting.outputs[0].weight=100;
  setting.enabled=false;
  assert.equal(auditPhysicsSafety(rig).rootLock.violations.length,0);
  setting.enabled=true;
  rig.physics.enabled=false;
  assert.ok(auditPhysicsSafety(rig).pass);
});
test("each pendulum output is checked, including missing, disabled and invalid bindings",()=>{
  const {rig,setting,ribbon}=fixture();
  setting.outputs.push({...setting.outputs[0],parameter:"ParamHairFront"});
  ribbon.artMesh.enabled=false;
  ribbon.artMesh.bindings=[{parameter:"ParamHairFront",keys:[]}];
  const report=auditPhysicsSafety(rig);
  assert.ok(!report.pass && report.issues.some(i=>i.includes("unbound: ParamHairFront")));
  setting.outputs[1].parameter="missing-output";
  assert.ok(auditPhysicsSafety(rig).issues.some(i=>i.includes("unknown output parameter")));
});
test("an apparently safe folder or nested deformer cannot move the face",()=>{
  const {rig,face}=fixture(),group=rig.parts.find(p=>p.id==="head-group");
  group.role="accessory";group.roleStatus="confirmed";
  const chain=rig.physics.chains[0];
  delete chain.parameterOutput;
  chain.targetPartIds=[group.id];
  const violation=()=>auditPhysicsSafety(rig).rootLock.violations.some(t=>t.partId===face.id);
  assert.ok(violation());
  chain.targetPartIds=[];
  chain.targetDeformerIds=["outer"];
  rig.deformers=["outer","inner"].map((id,i)=>({id,name:id,kind:"rotation",parentId:i?"outer":null,
    visible:true,transform:structuredClone(face.transform),origin:{x:0,y:0},targetPartIds:i?[face.id]:[]}));
  assert.ok(violation());
});
