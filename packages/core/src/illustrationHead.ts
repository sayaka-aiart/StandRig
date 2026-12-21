// SPDX-License-Identifier: Apache-2.0
import type { HairVolume } from "./headHairVolume.js";
import type { HairFit, HairKind } from "./headHair.js";
import { DEFAULT_HEAD_SHAPE } from "./headPreset.js";
import { chinDepth, headAxes, validHeadPlacement, type HeadPlacement } from "./headPlacement.js";
import { HEAD_DEPTH } from "./headTemplate.js";

export interface Point { x:number; y:number }
export interface Point3 extends Point { z:number }
export interface Box extends Point { width:number; height:number }
export interface HeadFit extends HeadPlacement, Partial<HairVolume> {
  box: Box;
  hair?: HairFit;
  neck?: {center:number;width:number;collarY:number;earY:number};
  /** Fraction of the far side lock's turn towards the cheek (0 = original projection). */
  farLockSetback?: number;
  smoothLocks?: boolean;
  /** Depth and cross-section of the curved temple-to-chin ribbon. */
  lockCurve?: number;
  /** Stage-coordinate span of the two sides, sampled from top to bottom. */
  rows: [number,number][];
  leftEye: Point; rightEye: Point; nose: Point; mouth: Point;
  depth: number; noseDepth: number; jaw: number;
}
export interface HeadMesh { points: Point3[]; indices: number[]; front: boolean[] }
export type HeadAttachment = "skin"|"outline"|"eye"|"brow"|"nose"|"mouth"|"face"|"ear"|"ornament"|HairKind;
export const HEAD_GRID = [-30,-15,0,15,30].flatMap(pitch=>[-40,-20,0,20,40].map(yaw=>({yaw,pitch})));
const {cos,sin,PI,abs,max,min,floor,atan2,exp}=Math;
const bound=(n:number,a=0,b=1)=>max(a,min(n,b));
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
const tau=2*PI;
const gauss=(v:number)=>exp(-.5*v*v);
export function center(b:Box):Point {return {x:b.x+b.width/2,y:b.y+b.height/2};}

/** Alpha is the isolated skin rendered in the neutral parent frame. Transparent
 * margins are deliberately excluded, even for a full-canvas PSD layer. */
export function fitIllustrationHead(alpha:{width:number;height:number;data:ArrayLike<number>},rect:Box,features:Partial<Record<HeadAttachment,Point[]>>={}):HeadFit {
  const {width:w,height:h,data}=alpha;
  if(!(w>0&&h>0&&rect.width>0&&rect.height>0&&data.length===w*h*4))throw Error("顔の画像範囲を確認してください。");
  const lines: [number,number][]=[];
  let top=h,bottom=-1,left=w,right=0;
  for(let y=0;y<h;y++){
    let a=w,b=-1;
    for(let x=0;x<w;x++)if(data[(y*w+x)*4+3]>=80){a=min(a,x);b=x+1;}
    lines.push([a,b]);
    if(b-a>1){top=min(top,y);bottom=y;left=min(left,a);right=max(right,b);}
  }
  if(bottom-top<12||right-left<12)throw Error("顔の輪郭を読み取れません。表示中の顔のベースを選んでください。");
  const sx=rect.width/w,sy=rect.height/h;
  const box={x:rect.x+left*sx,y:rect.y+top*sy,width:(right-left)*sx,height:(bottom-top+1)*sy};
  const spans=lines.slice(top,bottom+1);
  if(spans.some(([a,b])=>a>=b))throw Error("顔の途中に透明な行があります。頭頂から顎までつながった顔ベースを選んでください。");
  const rows=spans.map((_,i):[number,number]=>{
    const a=spans.slice(max(0,i-2),i+3);
    const edge=(j:0|1)=>rect.x+sx*a.reduce((v,s)=>v+s[j],0)/a.length;
    return [edge(0),edge(1)];
  });
  const at=(u:number,v:number)=>({x:box.x+u*box.width,y:box.y+v*box.height});
  const median=(a:number[])=>a.sort((l,r)=>l-r)[floor(a.length/2)];
  const feature=(k:HeadAttachment,u:number,v:number,side=0)=>{
    const pts=(features[k]??[]).filter(p=>p.x>=box.x&&p.x<=box.x+box.width&&p.y>=box.y&&p.y<=box.y+box.height&&
      (!side||(p.x-center(box).x)*side>box.width*.05));
    return pts.length?{x:median(pts.map(p=>p.x)),y:median(pts.map(p=>p.y))}:at(u,v);
  };
  return {box,rows,leftEye:feature("eye",.27,.63,-1),rightEye:feature("eye",.73,.63,1),nose:feature("nose",.5,.72),mouth:feature("mouth",.5,.845),...DEFAULT_HEAD_SHAPE};
}

function profile(t:number,u:number,rear:boolean){
  const v=Math.acos(bound(1-2*t,-1,1))/PI*(HEAD_DEPTH.length-1);
  const k=bound(Math.asin(bound(abs(u)))/PI*28,0,14);
  const x=rear?28-k:k,i=min(HEAD_DEPTH.length-2,floor(v)),j=min(27,floor(x));
  const sample=(r:number)=>mix(HEAD_DEPTH[r][j],HEAD_DEPTH[r][j+1],x-j);
  return mix(sample(i),sample(i+1),v-i)/10000;
}
export function createIllustrationHead(fit:HeadFit) {
  const {box,rows,leftEye,rightEye,nose,mouth}=fit;
  const R=box.width*.5,H=box.height,c=center(box);
  if(!validHeadPlacement(fit)||!(R>0&&H>0&&rows.length>1&&fit.depth>=.4&&fit.depth<=1.6&&fit.noseDepth>=0&&fit.noseDepth<=2&&abs(fit.jaw)<=.3)
    ||![...Object.values(box),...rows.flat(),...Object.values(leftEye),...Object.values(rightEye),nose.x,nose.y,mouth.x,mouth.y].every(Number.isFinite))throw Error("顔の形状値が不正です。");
  const level=(y:number)=>bound((y-box.y)/H);
  const axes=headAxes(fit),eye=axes.eye;
  const chin=chinDepth(fit),reach=chin*((fit.faceDepth??1)-1);
  const bridge=bound(level(nose.y),eye+.025,.865),lip=bound(level(mouth.y),bridge+.025,.96);
  const axis=[0,eye,bridge,lip,1],shape=[0,.633,.722,.846,1];
  const xAxis=[c.x,(leftEye.x+rightEye.x)*.5,nose.x,mouth.x,c.x];
  const span=(t:number)=>{
    const r=bound(t*rows.length-.5,0,rows.length-1),j=min(rows.length-2,floor(r));
    const a=mix(rows[j][0],rows[j+1][0],r-j),b=mix(rows[j][1],rows[j+1][1],r-j);
    return {mid:(a+b)*.5,half:t<=0||t>=1?0:(b-a)*.5};
  };
  function baseDepth(x:number,t:number,rear:boolean){
    const {mid,half}=span(t);
    if(half===0)return profile(t,0,rear)*R*fit.depth;
    let j=0;
    while(j<3&&axis[j+1]<t)j++;
    const f=(t-axis[j])/(axis[j+1]-axis[j]),v=mix(shape[j],shape[j+1],f);
    const u=bound((x-mid)/half,-1,1);
    let a=u;
    if(!rear){
      // Re-register the sockets and the sagittal ridge to the drawing
      // without changing the two measured seams of any ring.
      const ridge=bound((mix(xAxis[j],xAxis[j+1],f)-mid)/half,-.36,.36);
      const side=u<ridge?-1:1;
      const pivot=side<0?leftEye:rightEye;
      const socket=bound((pivot.x-mid)/half*side,side*ridge+.08,.92);
      const w=gauss((t-eye)/.11);
      const at=mix(.505,socket,w),d=(u-ridge)*side;
      a=side*(d<at-ridge*side ? .505*d/(at-ridge*side):.505+.495*(u*side-at)/(1-at));
    }
    let z=profile(v,a,rear);
    // The back of the lower jaw should recede towards the chin, not
    // continue the cranial dome. Blend towards the depth at the shared
    // rim, retaining some curvature and leaving the front surface intact.
    if(rear && v>.70){
      const lower=bound((v-.70)/.22);
      const weight=.82*lower*lower*(3-2*lower);
      z=mix(z,profile(v,1,true),weight);
    }
    const cheek=fit.jaw*gauss((v-.88)/.086)*(1-u*u);
    const relief=rear?0:(fit.noseDepth-1)*.118*gauss((v-.722)/.036)*gauss(a/.16);
    return R*fit.depth*(z+cheek+relief);
  }
  // Move the front surface together from chin to nose. Fade to zero at
  // the sides, leaving the back of the head and the ear anchors in place.
  function depth(x:number,t:number,rear=false){
    const z=baseDepth(x,t,rear);
    if(z<=0||!reach)return z;
    const s=min(1,z/chin);
    return z+reach*s*(2-s);
  }
  function bind(p:Point,kind:HeadAttachment="face"):Point3 {
    const t=level(p.y);
    let z=depth(p.x,t);
    if(kind==="ear")z=.012*R;
    return {...p,z};
  }
  // At the temple the outer lashes extend past the tangent of the head.
  // Keep the outer corner on a shallow continuation of the eye socket.
  // The far tip then disappears behind the skin mask instead of curling
  // back toward the nose when the projection changes orientation.
  function lashPlane(p:Point3,yaw:number){
    const t=level(p.y),{mid,half}=span(t),x=p.x-mid;
    const far=x*yaw>0?min(abs(yaw)/40,1):0;
    const pivot=(.74-.19*far)*half,d=abs(x)-pivot;
    if(d<=0||!half)return p;
    const z=depth(mid+Math.sign(x)*pivot,t)-d*(.81-.48*far);
    return {...p,z:max(z,p.z)};
  }
  function mesh(n=96,m=88):HeadMesh{
    const points:Point3[]=[],indices:number[]=[],front:boolean[]=[];
    const index=(i:number,j:number)=>i===0?0:i===m?1+n*(m-1):1+(i-1)*n+(j+n)%n;
    for(let i=0;i<=m;i++){
      const t=(1-cos(PI*i/m))/2,{mid,half}=span(t);
      for(let j=0;j<(i===0||i===m?1:n);j++){
        const a=tau*j/n,x=mid+half*sin(a);
        points.push({x,y:box.y+H*t,z:depth(x,t,cos(a)<0)});
      }
    }
    for(let i=0;i<m;i++)for(let j=0;j<n;j++){
      const a=index(i,j),b=index(i,j+1),d=index(i+1,j),e=index(i+1,j+1);
      const face=cos(tau*(j+.5)/n)>0;
      if(i>0){indices.push(a,b,d);front.push(face);}
      if(i<m-1){indices.push(b,e,d);front.push(face);}
    }
    return {points,indices,front};
  }
  function camera(yaw:number,pitch:number){
    const rad=PI/180,a=yaw*rad*.36,b=pitch*rad,d=yaw*rad*.64,cy=box.y+H*eye;
    const ca=cos(a),sa=sin(a),cb=cos(b),sb=sin(b),cd=cos(d),sd=sin(d),F=max(H*3.27,R*6.6);
    // Fixed camera, two independent rotation axes. Compose the translations
    // (I - R) * pivot in the same yaw / pitch / yaw order as the rotation.
    const h=axes.y-cy,back=-axes.z;
    const tx=back*sa,tz=back*(ca-1),k0=back+tz*cb-h*sb;
    const dx=tx*cd+k0*sd,dy=h*(1-cb)-tz*sb,dz=k0*cd-tx*sd-back;
    return (p:Point3):Point3=>{
      const x=p.x-c.x,y=p.y-cy,z=p.z,u=x*ca+z*sa,w=z*ca-x*sa;
      const v=y*cb-w*sb,k=y*sb+w*cb,Z=k*cd-u*sd+dz;
      const f=(F-z)/(F-Z);
      return {x:c.x+(u*cd+k*sd+dx)*f,y:cy+(v+dy)*f,z:Z};
    };
  }
  // At upward three-quarter angles the outer hull includes the underside
  // of the jaw. Guide the ink towards the projected chin instead. Keep
  // camera geometry intact for depth tests, texture UVs and facial features.
  function outlinePoints(posed:Point3[],yaw:number,pitch:number){
    const weight=.92*bound(abs(yaw)/35)*bound((pitch-10)/20);
    if(!weight)return posed;
    // mesh() closes its last ring with the single chin vertex.
    const tip=posed[posed.length-1],radius=H*.035;
    return posed.map(p=>{
      const back=(tip.x-p.x)*Math.sign(yaw);
      if(back<=0)return p;
      const limit=tip.y+.027*H-.10*back;
      const excess=p.y-limit;
      if(excess<=-radius)return p;
      // Quadratic transition avoids an abrupt corner at the cheek.
      const lift=excess>=radius?excess:(excess+radius)**2/(4*radius);
      return {...p,y:p.y-weight*lift*bound(back/radius)};
    });
  }
  return {bind,mesh,camera,outlinePoints,lashPlane,fit};
}

// Re-sample the outline from the rotated, closed mesh. The original UV seam
// moves onto the face when the back of the head becomes visible.
function silhouette(points:Point[],indices:number[]){
  let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity;
  for(const p of points){l=min(l,p.x);r=max(r,p.x);t=min(t,p.y);b=max(b,p.y);}
  const cx=(l+r)/2,cy=(t+b)/2,n=384;
  const ring=new Float64Array(n),step=tau/n;
  const screen=points.map(p=>({x:p.x-cx,y:p.y-cy,angle:atan2(p.y-cy,p.x-cx)/step}));
  function edge(i:number,j:number){
    const a=screen[i],q=screen[j];
    let lo=a.angle,hi=q.angle;
    if(lo-hi>n/2)hi+=n;
    if(hi-lo>n/2)lo+=n;
    const dx=q.x-a.x,dy=q.y-a.y,cross=a.x*dy-a.y*dx;
    for(let k=Math.ceil(min(lo,hi));k<=max(lo,hi);k++){
      const d=cross/(cos(k*step)*dy-sin(k*step)*dx);
      // A diameter lying on the sampled ray has no unique intersection.
      // Reject out-of-segment quotients from near-zero denominators.
      if(d>ring[(k+n)%n]&&d*d<=max(a.x*a.x+a.y*a.y,q.x*q.x+q.y*q.y)+1e-6)ring[(k+n)%n]=d;
    }
  }
  for(let k=0;k<indices.length;k+=3){
    const a=indices[k],q=indices[k+1],m=indices[k+2];
    edge(a,q);edge(q,m);edge(m,a);
  }
  return {cx,cy,radius:(angle:number)=>{
    const a=(angle/step+n)%n,i=floor(a);
    return max(.0001,mix(ring[i],ring[(i+1)%n],a-i));
  }};
}
export function contourTransfer(mesh:HeadMesh){
  const src=silhouette(mesh.points,mesh.indices);
  return (posed:Point[])=>{
    const dst=silhouette(posed,mesh.indices);
    return (p:Point):Point=>{
      const x=p.x-src.cx,y=p.y-src.cy,angle=atan2(y,x),scale=dst.radius(angle)/src.radius(angle);
      return {x:dst.cx+x*scale,y:dst.cy+y*scale};
    };
  };
}
