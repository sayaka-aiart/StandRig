// SPDX-License-Identifier: Apache-2.0
import {test} from "node:test";
import assert from "node:assert/strict";
import {operationSchema} from "@standrig/contracts";
import {createRectArtMesh,resolveArtMesh} from "@standrig/core/artMesh";
import {identityMatrix,resolveRigFrame} from "@standrig/core/evaluator";
import {CUBISM_PARAMETERS,defaultParameterValues} from "@standrig/core/parameters";
import {inferPartRole,PART_ROLE_DEFINITIONS} from "@standrig/core/partRoles";
import {auditPhysicsSafety} from "@standrig/core/physicsSafety";
import {DEFAULT_TRANSFORM,RIG_SCHEMA_VERSION} from "@standrig/core/types";

function fixture(parameter="ParamPhysArmL1") {
  const mesh=createRectArtMesh(100,100,{preset:"outline",columns:2,rows:2});
  mesh.enabled=true;
  mesh.blendShapes=[{id:"swing",parameter,neutralInput:0,targetInput:1,additive:true,
    offsets:[{vertexId:"v-1-1",x:4,y:1}]}];
  const part={id:"upper-arm-screen-l",name:"画面左上腕｜肩～肘",parentId:null,kind:"image",assetId:"a",
    transform:{...DEFAULT_TRANSFORM},visible:true,drawOrder:1,artMesh:mesh};
  const spring={id:"arm",name:"Swing",enabled:true,targetPartIds:[],
    sourceParameters:[{parameter:"ParamAngleX",scale:.03}],
    stiffness:45,damping:10,mass:1,gravity:0,wind:0,output:{property:"rotation",scale:1},
    parameterOutput:{parameter,scale:1,min:-1,max:1}};
  const rig={schemaVersion:RIG_SCHEMA_VERSION,name:"Arm fixture",parts:[part],stage:{width:100,height:100},
    physics:{enabled:true,chains:[spring]},assets:[{id:"a",name:"a",width:100,height:100,type:"image"}],
    metadata:{parameterConvention:"cubism"},
    parameters:[...CUBISM_PARAMETERS,{id:parameter,label:"Swing",min:-1,max:1,default:0,step:.01}]};
  return {rig,part,mesh,spring,parameter};
}

test("arm roles are available for explicit confirmation and suggestions distinguish joints and clothes",()=>{
  for(const [name,role] of [["左上腕｜肩～肘","upper-arm"],["Upper_arm_R","upper-arm"],
    ["右前腕｜肘～手首","forearm"],["forearm L","forearm"],["左手","hand"],["Hand_R","hand"],["袖口","clothing"]]){
    assert.equal(inferPartRole({kind:"image",name})?.role,role);
    assert.ok(PART_ROLE_DEFINITIONS.some(r=>r.id===role));
    assert.ok(operationSchema.safeParse({id:"confirm",name:"role",target:{partIds:["test"]},action:{type:"role-confirm",role}}).success);
  }
  for(const name of ["手首","手前","手袋","handbag","腕時計"])assert.notEqual(inferPartRole({kind:"image",name})?.role,"hand");
});

test("confirmed limb roles use arbitrary mesh parameters, move under drive and settle without rigid rotation",()=>{
  for (const role of ["upper-arm","forearm","hand"]) {
    const {rig,part,parameter}=fixture("CustomOutput");
    Object.assign(part,{role,roleStatus:"confirmed",id:"custom",name:"layer"});
    const report=auditPhysicsSafety(rig);
    assert.ok(report.pass,report.issues.join(","));
    assert.ok(report.policy.armMeshRoles.includes(role));
    const state=new Map(),base=defaultParameterValues(rig);
    const sample=(i,input)=>resolveRigFrame(rig,{...base,ParamAngleX:input},identityMatrix(),
      {physicsState:state,physicsDt:1/60,physicsTime:i/60});
    let frame=sample(0,0);
    for(let i=1;i<=40;i++)frame=sample(i,24);
    assert.ok(frame.values[parameter]>.1);
    const points=(values)=>resolveArtMesh(part,100,100,values).vertices;
    assert.notDeepEqual(points(frame.values),points(base));
    assert.equal(frame.parts.get(part.id).pose.rotation,part.transform.rotation);
    for(let i=41;i<=280;i++)frame=sample(i,0);
    assert.ok(Math.abs(frame.values[parameter])<.001);
  }
});

test("unlabelled legacy meshes are matched by role, side and arm channel without mutating the rig",()=>{
  for(const [stem,name,role] of [["upper-arm","上腕","upper-arm"],["forearm","前腕","forearm"],
    ["hand","手","hand"],["sleeve-body","袖","clothing"]]){
    for(const side of ["l","r"]){
      const {rig,part}=fixture("ParamPhysArm"+side.toUpperCase()+"1");
      part.id=stem+"-screen-"+side;part.name="画面"+(side==="l"?"左":"右")+name;
      const original=structuredClone(rig);
      const report=auditPhysicsSafety(rig);
      assert.ok(report.pass,report.issues.join(","));
      assert.equal(report.chains[0].targets[0].legacyMeshRole,role);
      assert.deepEqual(rig,original);
    }
  }
});

test("the legacy path rejects ambiguous roles, mismatched sides and unrelated parameters",()=>{
  for(const patch of [{roleStatus:"suggested",role:"upper-arm"},{role:"unknown"},
    {role:"face",roleStatus:"suggested"},{role:"neck",roleStatus:"confirmed"},
    {name:"画面右上腕"},{name:"右手"},{name:"胴体"},{id:"upper-arm-screen-r"},{id:"root"}]){
    const {rig,part}=fixture();
    Object.assign(part,patch);
    assert.equal(auditPhysicsSafety(rig).pass,false,JSON.stringify(patch));
  }
  for(const id of ["Other","ParamPhysHandL1","ParamPhysArmR1"])assert.equal(auditPhysicsSafety(fixture(id).rig).pass,false);
});

test("a mesh exception cannot unlock rigid, shared deformer, warp pin or glue outputs",()=>{
  for(const confirmed of [false,true]) {
    for(const unsafe of ["mixed","direct","deformer","pin","glue","unbound"]){
      const {rig,part,mesh,spring,parameter}=fixture();
      if(confirmed)Object.assign(part,{role:"upper-arm",roleStatus:"confirmed"});
      const binding={parameter,property:"x",keys:[{input:0,value:0},{input:1,value:2}]};
      if(unsafe==="mixed")part.bindings=[binding];
      if(unsafe==="direct"){delete spring.parameterOutput;spring.targetPartIds=[part.id];}
      if(unsafe==="deformer")rig.deformers=[{id:"d",name:"d",kind:"warp",parentId:null,visible:true,origin:{x:0,y:0},
        transform:{...DEFAULT_TRANSFORM},targetPartIds:[part.id],bindings:[binding]}];
      if(unsafe==="pin")part.warp={enabled:true,grid:{columns:2,rows:2},bendX:0,bendY:0,taperX:0,taperY:0,
        pins:[{id:"a",name:"a",enabled:true,u:.5,v:.5,offsetX:0,offsetY:0,radius:.4,strength:1,bindings:[{...binding,property:"offsetX"}]}]};
      if(unsafe==="glue")rig.glue=[{id:"g",enabled:true,status:"active",partAId:part.id,partBId:"other",blendShapes:[{parameter}]}];
      if(unsafe==="unbound")mesh.enabled=false;
      const report=auditPhysicsSafety(rig);
      assert.equal(report.pass,false,unsafe);
      if(unsafe!=="unbound")assert.ok(report.rootLock.violations.some(t=>t.partId===part.id),unsafe);
    }
  }
});
