// SPDX-License-Identifier: Apache-2.0
import type { Point } from "./illustrationHead.js";
import type { RigArtMesh } from "./types.js";
const {min,max,abs,hypot}=Math;

// Constrain the symmetric part of each triangle Jacobian. Positive definiteness
// is preserved by bilinear interpolation, unlike a bound on the singular
// values of individual keys. The skew component can still rotate the drawing.
export function fitProjectedMesh(mesh:RigArtMesh,goal:Point[],rest:Point[],fixed:Set<string>,iterations=110){
  const p=goal.map(v=>({...v}));
  const pinned=mesh.vertices.map(v=>fixed.has(v.id));
  for(let it=0;it<iterations;it++){
    let dirty=false;
    for(let k=0;k<mesh.triangles.length;k+=3){
      const i=mesh.triangles[k],j=mesh.triangles[k+1],l=mesh.triangles[k+2];
      const A=rest[i],B=rest[j],C=rest[l],P=p[i],Q=p[j],R=p[l];
      const u=B.x-A.x,v=B.y-A.y,w=C.x-A.x,h=C.y-A.y,det=u*h-v*w;
      if(abs(det)<1e-8)throw Error("元のメッシュに面積のない三角形があります。");
      const a=((Q.x-P.x)*h-(R.x-P.x)*v)/det,b=((Q.y-P.y)*h-(R.y-P.y)*v)/det;
      const c=((R.x-P.x)*u-(Q.x-P.x)*w)/det,d=((R.y-P.y)*u-(Q.y-P.y)*w)/det;
      const mean=(a+d)*.5,diff=(a-d)*.5,shear=(b+c)*.5,skew=(b-c)*.5;
      const radius=hypot(diff,shear),low=mean-radius,high=mean+radius;
      const lo=.385,hi=1.86;
      if(low>=lo-1e-5&&high<=hi+1e-5&&abs(skew)<=.85+1e-5)continue;
      const l2=max(lo,min(hi,low)),h2=max(lo,min(hi,high)),s=(h2-l2)*.5/(radius||1);
      const m=(l2+h2)*.5,r=max(-.85,min(.85,skew));
      const da=m+diff*s-a,db=shear*s+r-b,dc=shear*s-r-c,dd=m-diff*s-d;
      const ids=[i,j,l],gx=[(v-h)/det,h/det,-v/det],gy=[(w-u)/det,-w/det,u/det];
      let sum=0;
      for(let m=0;m<3;m++)if(!pinned[ids[m]])sum+=gx[m]**2+gy[m]**2;
      if(sum<1e-16)continue;
      for(let m=0;m<3;m++)if(!pinned[ids[m]]){
        const t=p[ids[m]];
        t.x+=1.32*(da*gx[m]+dc*gy[m])/sum;
        t.y+=1.32*(db*gx[m]+dd*gy[m])/sum;
      }
      dirty=true;
    }
    if(!dirty)break;
  }
  return p;
}
