// SPDX-License-Identifier: Apache-2.0
import type { RigArtMesh, RigArtMeshVertex, RigArtMeshVertexOffset } from "./types.js";

export type PcgKernel=(rows:Uint32Array,cols:Uint32Array,values:Float64Array,initial:Float64Array,
  residual:Float64Array,diagonal:Float64Array,config:Float64Array)=>Float64Array;
function dot(a:Float64Array,b:Float64Array){
  let s=0;
  for(let i=0;i<a.length;i++)s+=a[i]*b[i];
  return s;
}

// Jacobi-preconditioned CG with the native module's result header.
const solve:PcgKernel=(rows,cols,values,initial,b,diag,config)=>{
  const out=new Float64Array(b.length+5),x=out.subarray(5),r=b.slice();
  x.set(initial);
  const z=r.map((v,i)=>v/diag[i]),p=z.slice(),ap=r.slice();
  const norm=Math.sqrt(dot(r,r));
  let rz=dot(r,z);
  for(let k=1;k<=config[0];k++){
    for(let i=0;i<b.length;i++){
      let sum=0;
      for(let j=rows[i];j<rows[i+1];j++)sum+=values[j]*p[cols[j]];
      ap[i]=sum;
    }
    const alpha=rz/dot(p,ap);
    for(let i=0;i<b.length;i++){
      x[i]+=alpha*p[i]; r[i]-=alpha*ap[i]; z[i]=r[i]/diag[i];
    }
    out[1]=k;out[2]=Math.sqrt(dot(r,r));
    if(out[2]/norm<=config[1])return out;
    const next=dot(r,z);
    for(let i=0;i<p.length;i++)p[i]=z[i]+(next/rz)*p[i];
    rz=next;
  }
  out[0]=3;
  return out;
};

/** Minimize weighted tracking error plus variation along mesh edges.
 * Eliminate fixed vertices as hard zero boundaries. Unobserved disconnected
 * islands stay at rest through a small positive diagonal prior. */
export function smoothMesh(mesh:RigArtMesh,fixed:Set<string>,observations:{x:number;y:number;weight:number}[],
    maxOffset:number,pcg:PcgKernel=solve){
  const n=mesh.vertices.length;
  if(observations.length!==n || !n || !(maxOffset>0))throw Error("Invalid reference observations");
  const adjacent=Array.from({length:n},()=>new Set<number>());
  for(let i=0;i<mesh.triangles.length;i+=3)for(let j=0;j<3;j++){
    const a=mesh.triangles[i+j],b=mesh.triangles[i+(j+1)%3];
    adjacent[a].add(b);adjacent[b].add(a);
  }
  const rows=new Uint32Array(n+1),cols:number[]=[],entries:number[]=[];
  const diagonal=new Float64Array(n),x=new Float64Array(n),y=new Float64Array(n);
  const locked=mesh.vertices.map(v=>fixed.has(v.id));
  for(let i=0;i<n;i++){
    const {x:dx,y:dy,weight}=observations[i];
    if(!Number.isFinite(dx+dy+weight) || weight<0)throw Error("Invalid reference displacement");
    diagonal[i]=1;
    if(!locked[i]){
      const smooth=.22;
      diagonal[i]=weight+.015+smooth*adjacent[i].size;
      x[i]=weight*dx;y[i]=weight*dy;
      for(const j of adjacent[i])if(!locked[j]){cols.push(j);entries.push(-smooth);}
    }
    cols.push(i);entries.push(diagonal[i]);rows[i+1]=cols.length;
  }
  const column=Uint32Array.from(cols),values=Float64Array.from(entries);
  const iterations:number[]=[];
  const [u,v]=[x,y].map(rhs=>{
    if(dot(rhs,rhs)<1e-20){iterations.push(0);return rhs;}
    const out=pcg(rows,column,values,new Float64Array(n),rhs,diagonal,new Float64Array([180,1e-8,181,1]));
    if(out.length!==n+5 || out[0]!==0 || !out.every(Number.isFinite))throw Error("Reference fit did not converge");
    iterations.push(out[1]);
    return out.subarray(5);
  });
  const offsets:RigArtMeshVertexOffset[]=[];
  for(const [i,vertex] of mesh.vertices.entries())if(!locked[i]){
    const k=Math.min(1,maxOffset/Math.max(1e-12,Math.hypot(u[i],v[i])));
    offsets.push({vertexId:vertex.id,x:u[i]*k,y:v[i]*k});
  }
  return {offsets,iterations};
}

// A compressed keyform may have very little room for another deformation.
// Bound the local gradient of the additional displacement in the *posed*
// triangle. Preserve its mean motion when free and zero at fixed vertices.
// Shared vertices couple triangles, so verify the resulting grid separately.
export function relaxCorrection(vertices:RigArtMeshVertex[],triangles:number[],offsets:RigArtMeshVertexOffset[],limit=.05) {
  const movable=new Map(offsets.map(o=>[o.vertexId,o]));
  const zero={x:0,y:0};
  const deltas=vertices.map(v=>movable.get(v.id)??zero);
  for(let sweep=0;sweep<48;sweep++){
    let changed=false;
    for(let i=0;i<triangles.length;i+=3){
      const a=triangles[i],b=triangles[i+1],c=triangles[i+2];
      const u=vertices[b].x-vertices[a].x,v=vertices[b].y-vertices[a].y;
      const w=vertices[c].x-vertices[a].x,h=vertices[c].y-vertices[a].y;
      const det=Math.abs(u*h-v*w);
      if(det<1e-9)continue;
      const p=deltas[a],q=deltas[b],r=deltas[c];
      const dx=q.x-p.x,dy=q.y-p.y,ex=r.x-p.x,ey=r.y-p.y;
      const norm=Math.hypot(dx*h-ex*v,ex*u-dx*w,dy*h-ey*v,ey*u-dy*w)/det;
      if(norm<=limit)continue;
      const fixed=p===zero || q===zero || r===zero;
      const x=fixed?0:(p.x+q.x+r.x)/3,y=fixed?0:(p.y+q.y+r.y)/3;
      for(const d of [p,q,r])if(d!==zero){
        d.x=x+(d.x-x)*limit/norm; d.y=y+(d.y-y)*limit/norm;
      }
      changed=true;
    }
    if(!changed)break;
  }
}
