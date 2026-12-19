// SPDX-License-Identifier: Apache-2.0
import {advanceSpin,bendStep,boxContact,projectDrive,sampleStrand,separate,validBox} from "./strandMotion.js";
import {vec,rotate3,angles,mul3,add3,sub3,type Vec3} from "./spatialRig.js";
import type { ParameterValues, PhysicsChain, StrandCapsule, StrandConstraints,SpatialStrand,RigDocument } from "./types.js";

interface Particle extends Vec3 {vx:number;vy:number;vz:number;oldX:number;oldY:number;oldZ:number;inverseMass:number}
export interface StrandState {
  signature:string;
  drive?:number;rate?:number;spin?:number[];spinRate?:number[];
  reach:{min:number;max:number};
  particles:Particle[];
  contacts:number;
  maxStretch:number;
  penetration:number;
}
export interface StrandDriver {chain:PhysicsChain;target:number;state?:StrandState}

const between=(v:number,l:number,h:number)=>Number.isFinite(v)&&l<=v&&v<=h;
const validPoint=(p:{x:number;y:number})=>p && between(p.x,-4,4) && between(p.y,-4,4);
export function validStrand(s:StrandConstraints,known?:ReadonlySet<string>){
  if(!s || !Number.isInteger(s.segments) || !between(s.segments,2,16) || !between(s.travel,.01,.55)
    || !between(s.compliance,0,.001) || !between(s.shapeCompliance,.001,.25)
    || !between(s.radius,0,.3) || !between(s.tipMass,.1,8))return false;
  if(s.spatial!==undefined){
    const d=s.spatial;
    const point=(p:Vec3)=>validPoint(p)&&between(p.z,-4,4);
    const parameter=(id:string)=>typeof id==="string" && !!id && (!known||known.has(id));
    if(!d || [d.bend,d.twist,d.inertia].some(x=>x!==undefined&&!between(x,0,1)) ||
      (d.selfCollision!==undefined && typeof d.selfCollision!=="boolean") ||
      (d.contactGroup!==undefined && (!d.contactGroup || typeof d.contactGroup.id!=="string" || !d.contactGroup.id.trim() || !point(d.contactGroup.origin))) ||
      (d.boxes!==undefined && (!Array.isArray(d.boxes) || d.boxes.length>6 || !d.boxes.every(validBox))) ||
      (d.outputs!==undefined && (!Array.isArray(d.outputs) || !d.outputs.length || d.outputs.length>4 ||
        !d.outputs.every(o=>o && parameter(o.parameter) && between(o.at,.15,.95) &&
        (o.component==="bend" || o.component==="depth" && d.depthTravel>0 || o.component==="twist" && !!d.twist)) ||
        new Set(d.outputs.map(o=>o.parameter)).size!==d.outputs.length)) ||
      !!s.obstacles?.length || !between(d.depthTravel,0,.55) || Math.hypot(s.travel,d.depthTravel)>.6 ||
      !between(d.viewYaw??0,-85,85) || !between(d.cameraDistance??5,2,100) ||
      (d.depthInput!==undefined && (!d.depthInput || !parameter(d.depthInput.parameter)||!between(d.depthInput.scale,-10,10))) ||
      (d.colliders!==undefined && (!Array.isArray(d.colliders) || d.colliders.length>8 || !d.colliders.every(c=>{
        if(!c || !point(c.a)||!point(c.b)||!between(c.radius,.0001,2))return false;
        const a=c.attachment,r=a?.degreesPerUnit;
        return a===undefined || !!(a && parameter(a.parameter) && point(a.pivot) && r && [r.x,r.y,r.z].every(k=>between(k,-180,180)));
      }))))return false;
  }
  if(s.coupling!==undefined && (!s.coupling || typeof s.coupling.group!=="string" ||
    !s.coupling.group.trim() || s.coupling.group.length>128 || !between(s.coupling.strength,0,1)))return false;
  if(s.obstacles!==undefined && (!Array.isArray(s.obstacles) || s.obstacles.length>8 ||
    !s.obstacles.every(o=>o && validPoint(o.a) && validPoint(o.b) && between(o.radius,.0001,2) &&
      (o.motion===undefined || !!o.motion && typeof o.motion.parameter==="string" && !!o.motion.parameter &&
        (!known || known.has(o.motion.parameter)) && between(o.motion.dx,-2,2) && between(o.motion.dy,-2,2)))))return false;
  return true;
}
export function validStrandChain(chain:PhysicsChain,known?:ReadonlySet<string>){
  return !!chain.xpbd && validStrand(chain.xpbd,known) && !!chain.parameterOutput &&
    !chain.segments?.length && !chain.targetPartIds?.length && !chain.targetDeformerIds?.length &&
    between(chain.mass,.01,100) && between(chain.damping,.01,500) &&
    Number.isFinite(chain.gravity) && Number.isFinite(chain.wind) && Number.isFinite(chain.parameterOutput.scale) &&
    chain.xpbd.spatial?.depthInput?.parameter!==chain.parameterOutput.parameter &&
    !chain.xpbd.spatial?.colliders?.some(c=>c.attachment?.parameter===chain.parameterOutput!.parameter) &&
    chain.parameterOutput.scale!==0 && Array.isArray(chain.sourceParameters) &&
    !chain.xpbd.spatial?.outputs?.some(o=>o.parameter===chain.parameterOutput!.parameter ||
      chain.sourceParameters.some(s=>s?.parameter===o.parameter) || chain.xpbd!.spatial?.depthInput?.parameter===o.parameter ||
      chain.xpbd!.spatial?.colliders?.some(c=>c.attachment?.parameter===o.parameter)) &&
    chain.sourceParameters.every(s=>s && Number.isFinite(s.scale) && s.parameter!==chain.parameterOutput!.parameter &&
      (!known || known.has(s.parameter))) && (!known || known.has(chain.parameterOutput.parameter));
}

export function independentSamples(rig:RigDocument,chain:PhysicsChain){
  const outputs=chain.xpbd?.spatial?.outputs;
  if(!outputs)return true;
  if(!Array.isArray(outputs))return false;
  return outputs.every(o=>{
    const id=o?.parameter,def=(rig.parameters??[]).find(p=>p.id===id);
    return def?.default===0 && def.min===-1 && def.max===1 &&
      !rig.physics?.chains.some(c=>c.enabled && (c.parameterOutput?.parameter===id ||
        c.id!==chain.id && Array.isArray(c.xpbd?.spatial?.outputs) && c.xpbd.spatial.outputs.some(s=>s?.parameter===id))) &&
      !rig.physics?.pendulum?.settings.some(s=>s.enabled!==false && s.outputs.some(u=>u.parameter===id&&u.weight>0));
  });
}

function initial(chain:PhysicsChain,signature:string):StrandState{
  const s=chain.xpbd!,n=s.segments;
  const particles=Array.from({length:n+1},(_,i)=>({x:0,y:i/n,z:0,oldX:0,oldY:i/n,oldZ:0,vx:0,vy:0,vz:0,
    inverseMass:i===0?0:1/(chain.mass*(1+(s.tipMass-1)*(i/n)**2))}));
  return {particles,signature,reach:strandLimits(s),contacts:0,maxStretch:0,penetration:0};
}
function capsuleAt(o:StrandCapsule,values:ParameterValues) {
  const v=o.motion?(values[o.motion.parameter]??0):0;
  const x=v*(o.motion?.dx??0),y=v*(o.motion?.dy??0);
  return {x:o.a.x+x,y:o.a.y+y,z:0,u:o.b.x-o.a.x,v:o.b.y-o.a.y,w:0,r:o.radius};
}
type Capsule=ReturnType<typeof capsuleAt>;
export function attachedCapsules(s:SpatialStrand,values:ParameterValues):Capsule[]{
  return (s.colliders??[]).map(c=>{
    const t=c.attachment;
    const q=t && angles(mul3(t.degreesPerUnit,values[t.parameter]??0));
    const move=(p:Vec3)=>q&&t?add3(t.pivot,rotate3(q,sub3(p,t.pivot))):p;
    const a=move(c.a),axis=sub3(move(c.b),a);
    return {...a,u:axis.x,v:axis.y,w:axis.z,r:c.radius};
  });
}

// Closest points on two closed line segments, including point capsules.
// Project the contact through the two barycentric weights of the strand edge.
type NodePosition=Vec3 & {inverseMass:number};
export function contact(a:NodePosition,b:NodePosition,c:Capsule,radius:number,solve:boolean){
  const x=a.x-c.x,y=a.y-c.y,z=a.z-c.z,u=b.x-a.x,v=b.y-a.y,f=b.z-a.z;
  const aa=u*u+v*v+f*f,bb=u*c.u+v*c.v+f*c.w,cc=c.u*c.u+c.v*c.v+c.w*c.w;
  const dd=u*x+v*y+f*z,ee=c.u*x+c.v*y+c.w*z;
  const cut=(t:number)=>Math.min(1,Math.max(0,t));
  const det=aa*cc-bb*bb;
  let t=det>1e-12?cut((bb*ee-cc*dd)/det):0;
  const q=cc>1e-12?cut((bb*t+ee)/cc):0;
  if(aa>1e-12)t=cut((bb*q-dd)/aa);
  const dx=x+u*t-c.u*q,dy=y+v*t-c.v*q,dz=z+f*t-c.w*q;
  const distance=Math.hypot(dx,dy,dz),gap=c.r+radius-distance;
  if(gap<=0)return 0;
  const w=a.inverseMass*(1-t)**2+b.inverseMass*t*t;
  if(solve && w>1e-9){
    const nx=distance>1e-9?dx/distance:(c.x>0?-1:1),ny=distance>1e-9?dy/distance:0,nz=distance>1e-9?dz/distance:0;
    const step=Math.min(gap/w,.25/Math.max(a.inverseMass,b.inverseMass));
    const ka=step*(1-t)*a.inverseMass,kb=step*t*b.inverseMass;
    a.x+=ka*nx;a.y+=ka*ny;a.z+=ka*nz;b.x+=kb*nx;b.y+=kb*ny;b.z+=kb*nz;
  }
  return gap;
}

// The same profile is used for the moving soft shape and for authoring
// parameter keys. Rest lengths are exact before the dynamics solve.
export function strandProfile(n:number,tip:number,depth=0){
  const points:Vec3[]=[vec()];
  for(let i=1;i<=n;i++){
    const t=i/n,x=tip*t*(.5+.5*t),z=depth*t*(.5+.5*t),prev=points[i-1];
    points.push({x,z,y:prev.y+Math.sqrt(Math.max(0,1/n**2-(x-prev.x)**2-(z-prev.z)**2))});
  }
  return points;
}

/** State belongs to the caller's playback instance. Simultaneous group
 * coupling reads previous positions, independent of the chain evaluation order. */
export function stepStrands(drivers:StrandDriver[],values:ParameterValues,dt:number) {
  if(!(dt>0 && dt<=.1))throw Error("Invalid strand time step");
  const steps=Math.ceil(dt*120),h=dt/steps;
  const items=drivers.map(d=>{
    if(!validStrandChain(d.chain) || !Number.isFinite(d.target))throw Error("Invalid XPBD chain "+d.chain.id);
    const s=d.chain.xpbd!,signature=JSON.stringify([s,d.chain.mass]);
    const state=d.state?.signature===signature?d.state:initial(d.chain,signature);
    state.contacts=state.maxStretch=state.penetration=0;
    const obstacles=s.spatial?attachedCapsules(s.spatial,values):(s.obstacles??[]).map(o=>capsuleAt(o,values));
    const n=s.segments;
    const sign=Math.sign(d.chain.parameterOutput!.scale);
    return {s,state,target:d.target*sign,sign,n,obstacles,damping:d.chain.damping,
      lengths:new Float64Array(n),lx:new Float64Array(n),ly:new Float64Array(n),lz:new Float64Array(n)};
  });
  for(let step=0;step<steps;step++){
    const groups=new Map<string,{sum:number;count:number}>();
    for(const {s,state,n} of items)if(s.coupling){
      const key=s.coupling.group,group=groups.get(key)??{sum:0,count:0};
      group.sum+=state.particles[n].x/s.travel;group.count++;
      groups.set(key,group);
    }
    for(const {s,state,n,target,obstacles,damping,lengths,lx,ly,lz} of items){
      const points=state.particles,link=s.coupling,g=link&&groups.get(link.group);
      let drive=target;
      if(link && g && g.count>1){
        const neighbours=(g.sum-points[n].x/s.travel)/(g.count-1);
        drive+=(neighbours-drive)*link.strength;
      }
      if(s.spatial && (s.spatial.inertia||s.spatial.twist))
        drive+=advanceSpin(state,s.spatial,Math.max(-1,Math.min(1,drive)),h);
      const input=s.spatial?.depthInput;
      const zDrive=input?(values[input.parameter]??0)*input.scale:drive;
      const shape=strandProfile(n,Math.max(-s.travel,Math.min(s.travel,drive*s.travel)),
        (s.spatial?.depthTravel??0)*Math.max(-1,Math.min(1,zDrive)));
      lengths.fill(0);lx.fill(0);ly.fill(0);lz.fill(0);
      const alpha=s.compliance/(h*h),beta=s.shapeCompliance/(h*h);
      for(let i=1;i<=n;i++){
        const p=points[i],decay=Math.exp(-damping*p.inverseMass*h);
        p.oldX=p.x;p.oldY=p.y;p.oldZ=p.z;
        p.x+=p.vx*h*decay;p.y+=p.vy*h*decay;p.z+=p.vz*h*decay;
      }
      // XPBD multipliers persist through the iterations of one substep.
      for(let pass=0;pass<10;pass++){
        for(let i=1;i<=n;i++){
          const p=points[i],j=i-1;
          const x=(shape[i].x-p.x-beta*lx[j])/(p.inverseMass+beta);
          const y=(shape[i].y-p.y-beta*ly[j])/(p.inverseMass+beta);
          const z=(shape[i].z-p.z-beta*lz[j])/(p.inverseMass+beta);
          p.z+=z*p.inverseMass;lz[j]+=z;
          p.x+=x*p.inverseMass;p.y+=y*p.inverseMass;lx[j]+=x;ly[j]+=y;
        }
        if(s.spatial?.bend)bendStep(points,s.spatial.bend);
        if(s.spatial?.selfCollision)for(let i=0;i<n;i++)for(let j=i+2;j<=n;j++)
          if(separate(points[i],points[j],vec(),2*s.radius)>1e-7)state.contacts++;
        for(let i=0;i<n;i++){
          const j=pass%2?n-1-i:i,a=points[j],b=points[j+1];
          const dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z,len=Math.hypot(dx,dy,dz);
          if(len<1e-10)continue;
          const change=(1/n-len-alpha*lengths[j])/(a.inverseMass+b.inverseMass+alpha);
          lengths[j]+=change;
          a.x-=dx/len*change*a.inverseMass;a.y-=dy/len*change*a.inverseMass;
          a.z-=dz/len*change*a.inverseMass;b.z+=dz/len*change*b.inverseMass;
          b.x+=dx/len*change*b.inverseMass;b.y+=dy/len*change*b.inverseMass;
        }
        for(const c of obstacles)for(let i=0;i<n;i++)
          if(contact(points[i],points[i+1],c,s.radius,true)>1e-7)state.contacts++;
        for(const box of s.spatial?.boxes??[])for(let i=0;i<n;i++)
          if(boxContact(points[i],points[i+1],box,s.radius,true)>1e-7)state.contacts++;
      }
    }
    for(const [k,a] of items.entries()){
      const group=a.s.spatial?.contactGroup;
      if(!group)continue;
      for(let l=k+1;l<items.length;l++){
        const b=items[l],other=b.s.spatial?.contactGroup;
        if(other?.id!==group.id)continue;
        const offset=sub3(group.origin,other.origin);
        for(const p of a.state.particles)for(const q of b.state.particles){
          if(separate(p,q,offset,a.s.radius+b.s.radius)>1e-7){
            a.state.contacts++;b.state.contacts++;
            const gap=separate(p,q,offset,a.s.radius+b.s.radius,false);
            a.state.penetration=Math.max(a.state.penetration,gap);
            b.state.penetration=Math.max(b.state.penetration,gap);
          }
        }
      }
    }
    for(const {state,s,n,obstacles} of items){
      const points=state.particles;
      for(let i=1;i<=n;i++){
        const a=points[i-1],p=points[i];
        p.vx=(p.x-p.oldX)/h;p.vy=(p.y-p.oldY)/h;p.vz=(p.z-p.oldZ)/h;
        state.maxStretch=Math.max(state.maxStretch,Math.abs(n*Math.hypot(p.x-a.x,p.y-a.y,p.z-a.z)-1));
        for(const box of s.spatial?.boxes??[])state.penetration=Math.max(state.penetration,boxContact(a,p,box,s.radius,false));
        if(s.spatial?.selfCollision)for(let j=0;j<i-1;j++)
          state.penetration=Math.max(state.penetration,separate(points[j],p,vec(),2*s.radius,false));
        for(const c of obstacles)state.penetration=Math.max(state.penetration,contact(a,p,c,s.radius,false));
      }
    }
  }
  return items.map(({s,n,state,obstacles,sign})=>{
    if(s.spatial){
      const p=state.particles[n],project=(x:number,z:number)=>projectDrive(s,x,z);
      const value=project(p.x,p.z);
      const outputs=sampleStrand(s,state,value);
      return {state,outputs,value:value*sign,velocity:sign*(value-project(p.oldX,p.oldZ))/h};
    }
    const requested=Math.min(1,Math.max(-1,state.particles[n].x/s.travel));
    const bound=Math.max(state.reach.min,Math.min(state.reach.max,requested));
    const value=limitDrive(s,bound,obstacles);
    if(value!==requested)state.contacts++;
    return {state,value:value*sign,velocity:sign*state.particles[n].vx/s.travel};
  });
}

// Legacy 2D chains use one displacement parameter per strand.
// Check the projected centreline as well as the simulated particles.
function limitDrive(s:StrandConstraints,requested:number,obstacles:Capsule[],samples=1){
  if(!obstacles.length)return requested;
  const clear=(drive:number)=>{
    const curve=strandProfile(s.segments,drive*s.travel).map(p=>({...p,inverseMass:0}));
    return obstacles.every(c=>curve.slice(1).every((p,j)=>contact(curve[j],p,c,s.radius,false)<1e-6));
  };
  // The far endpoint can clear a small obstacle after crossing it.
  // Search for the first obstruction once when computing the static reach.
  let lo=0,hi=requested;
  for(let i=1;i<=samples;i++){
    hi=requested*i/samples;
    if(!clear(hi))break;
    lo=hi;
  }
  if(lo===requested || !clear(0))return requested;
  for(let i=0;i<12;i++){
    const mid=(lo+hi)*.5;
    if(clear(mid))lo=mid;else hi=mid;
  }
  return lo;
}

// Use the same static contact limits for the deformation keys and the simulated tip.
export function strandLimits(s:StrandConstraints){
  const obstacles=(s.obstacles??[]).filter(o=>!o.motion).map(o=>capsuleAt(o,{}));
  return {min:limitDrive(s,-1,obstacles,64),max:limitDrive(s,1,obstacles,64)};
}
