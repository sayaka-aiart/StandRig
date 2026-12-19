import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSharedWarpSampler,sampleSharedWarpField} from '../packages/core/dist/sharedWarp.js';
import {createSharedWarpProjector,projectSharedWarpPoint} from '../packages/core/dist/sharedWarpProjection.js';
import {resolveSharedShape} from '@standrig/core/extendedBlendShape';
import {EvaluationCache,withEvaluationCache} from '@standrig/core/evaluationCache';
const field={version:1,enabled:true,bounds:{left:-10,top:-20,width:100,height:80},grid:{columns:2,rows:2},controlPoints:[{id:'a',column:0,row:0,offsetX:3,offsetY:-4},{id:'b',column:1,row:1,offsetX:8,offsetY:9},{id:'c',column:2,row:2,offsetX:20,offsetY:-5,enabled:false},{id:'d',column:1,row:1,offsetX:-3,offsetY:2}]};
test('prepared projection exactly matches reference with nested, sparse, duplicate and disabled controls',()=>{
 const part={a:.8,b:.3,c:-.2,d:1.2,e:14,f:-9},base={a:2,b:.1,c:.2,d:1.5,e:40,f:20};
 for(const fields of [undefined,[],[field],[field,{...field,enabled:false}],[field,{...field,bounds:{...field.bounds,left:30}}]]){
 const project=createSharedWarpProjector(part,base,fields);
 for(let x=-100;x<=200;x+=7)for(let y=-100;y<=200;y+=11)assert.deepEqual(project({x,y}),projectSharedWarpPoint({x,y},part,base,fields));
 }
});
test('prepared samples are frame snapshots and rebuilding sees edits',()=>{
 const f=structuredClone(field),sample=createSharedWarpSampler(f),before=sample(40,20);
 assert.deepEqual(before,sampleSharedWarpField(f,40,20));
 f.controlPoints[3].offsetX=50;f.bounds.width=120;
 assert.deepEqual(sample(40,20),before);assert.deepEqual(createSharedWarpSampler(f)(40,20),sampleSharedWarpField(f,40,20));
 assert.notDeepEqual(sampleSharedWarpField(f,40,20),before);
});

test('shared XY weights follow each frame and only equivalent control layouts share samples',()=>{
 const binding=(property,scale)=>({
   property,parameters:['x','y'],additive:property==='offsetX',interpolation:'linear',
   keyforms:[-1,0,1].flatMap(x=>[-1,0,1].map(y=>({inputs:{x,y},value:(x*3+y*.8)*scale})))
 });
 const poses=[{x:-1,y:1},{x:.45,y:-.15},{x:0,y:.05},{x:.1,y:1},{x:0,y:0}];
 for(const vary of [
   ()=>{},
   b=>b.keyforms.reverse(),
   b=>b.keyforms.splice(1,1),
   b=>{b.parameters=['y','x']},
   b=>{b.interpolation='smoothstep'},
   b=>{b.keyforms[1].inputs.y=.2},
   b=>{b.curve={controlPoints:[{t:0,value:0},{t:.5,value:.8},{t:1,value:1}]};b.interpolation='curve'}
 ]) {
   const candidate=structuredClone(field);
   for(const [i,p] of candidate.controlPoints.entries())p.multiBindings=[binding('offsetX',i+1),binding('offsetY',i-2)];
   vary(candidate.controlPoints[1].multiBindings[1]);
   const source=structuredClone(candidate);
   const evaluate=()=>poses.map(values=>resolveSharedShape(candidate,[],values));
   const expected=evaluate();
   assert.deepEqual(withEvaluationCache(new EvaluationCache(),evaluate),expected);
   assert.deepEqual(candidate,source);
 }
});
