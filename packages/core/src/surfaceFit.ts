// SPDX-License-Identifier: Apache-2.0
import type { HeadProxyBounds } from "./headProxy.js";
import type { RgbaImage } from "./png.js";
import { inferPartRole } from "./partRoles.js";
import type { RigPart } from "./types.js";

export type SurfaceShape = "face" | "eye" | "lid" | "nose" | "mouth" | "ear" | "neck" |
  "torso" | "chest" | "limb" | "skirt" | "garment" | "fringe" | "hair" | "back-hair" | "detail";
export interface SurfaceOptions {
  shapes?: Record<string,SurfaceShape>;
  occlusion?: boolean;
  compose?: boolean;
}
export interface Section { x:number; y:number; radius:number }
export interface Surface {
  id:string; shape:SurfaceShape;
  bounds:HeadProxyBounds;
  center:{x:number;y:number};
  /** Centreline samples and half-widths in principal-axis coordinates. */
  axis:{x:number;y:number};
  sections:Section[];
  joint?:Section;
  fill:number;
}

export function shapeFor(part:RigPart):SurfaceShape {
  const name=[part.name,part.id,...part.tags??[]].join(" ").toLowerCase();
  if (/sclera|iris|pupil|白目|虹彩|瞳孔/.test(name)) return "eye";
  if (/eyelid|eyelash|brow|lid[-_]|まぶた|睫|まつげ|眉/.test(name)) return "lid";
  if (/nose|鼻/.test(name)) return "nose";
  if (/\bear(s|[rl])?\b|耳/.test(name) && !/earring|イヤリング|耳飾/.test(name)) return "ear";
  if (/skirt|スカート/.test(name)) return "skirt";
  if (/arm|sleeve|leg|thigh|shin|wrist|腕|脚|太もも|膝|袖|すね/.test(name)) return "limb";
  if (part.role==="accessory") return "detail";
  if (/chest|bust|胸/.test(name)) return "chest";
  const role=part.role && part.role!=="unknown"?part.role:inferPartRole(part)?.role;
  switch(role){
    case "face":return "face";
    case "eye-left":case "eye-right":return "eye";
    case "brow-left":case "brow-right":return "lid";
    case "mouth":return "mouth";
    case "neck":return "neck";
    case "torso":return "torso";
    case "soft-tissue":return "chest";
    case "clothing":return "garment";
    case "hair-front":return "fringe";
    case "hair-back":return "back-hair";
    case "hair-side":case "hair-tail-left":case "hair-tail-right":return "hair";
    default:return "detail";
  }
}

const clamp=(v:number,a=0,b=1)=>Math.max(a,Math.min(b,v));
const sq=(v:number)=>v*v;
const falloff=(x:number,y:number)=>Math.exp(-sq(x)-sq(y));

/** Fit to the rendered alpha, so transparent PSD margins, pivots, ancestor
 * transforms and neutral mesh keys do not inflate the inferred surface. */
export function fitSurface(id:string,shape:SurfaceShape,image:RgbaImage,rect:HeadProxyBounds):Surface {
  const {width,height,data}=image, sx=rect.width/width,sy=rect.height/height;
  let n=0,x=0,y=0,xx=0,xy=0,yy=0,l=width,t=height,r=-1,b=-1;
  const pixels=(visit:(u:number,v:number,i:number,j:number)=>void)=>{
    for(let j=0;j<height;j++)for(let i=0;i<width;i++)if(data[(j*width+i)*4+3]>=16)visit((i+.5)*sx,(j+.5)*sy,i,j);
  };
  pixels((u,v,i,j)=>{
    n++; x+=u; y+=v; xx+=u*u; yy+=v*v; xy+=u*v;
    l=Math.min(l,i);t=Math.min(t,j);r=Math.max(r,i);b=Math.max(b,j);
  });
  if(n<4)throw Error("Not enough visible artwork to fit "+id);
  x/=n;y/=n;
  const bounds={left:rect.left+l*sx,top:rect.top+t*sy,width:(r-l+1)*sx,height:(b-t+1)*sy};
  const tilted=["limb","hair","neck"].includes(shape);
  const angle=tilted ? .5*Math.atan2(2*(xy/n-x*y),yy/n-y*y-xx/n+x*x) : 0;
  const axis={x:Math.sin(angle),y:Math.cos(angle)};
  const along=(u:number,v:number)=>(u-x)*axis.x+(v-y)*axis.y;
  const across=(u:number,v:number)=>(u-x)*axis.y-(v-y)*axis.x;
  let lo=Infinity,hi=-Infinity;
  pixels((u,v)=>{const a=along(u,v);lo=Math.min(a,lo);hi=Math.max(a,hi);});
  const bins=Array.from({length:9},()=>({min:Infinity,max:-Infinity}));
  pixels((u,v)=>{
    const bin=bins[Math.floor(8.999*clamp((along(u,v)-lo)/Math.max(1e-8,hi-lo)))],q=across(u,v);
    bin.min=Math.min(bin.min,q);bin.max=Math.max(bin.max,q);
  });
  const sections=bins.flatMap(({min,max},i)=>max<min?[]:[{
    x:(min+max)/2,y:lo+(hi-lo)*(i+.5)/bins.length,radius:(max-min+Math.min(sx,sy))/2
  }]);
  // A narrow section between the two long segments is a joint candidate.
  const joint=shape==="limb"?sections.slice(2,-2).sort((a,b)=>
    a.radius-b.radius+.15*(Math.abs(a.y)-Math.abs(b.y)))[0]:undefined;
  return {id,shape,bounds,axis,sections,joint,center:{x:x+rect.left,y:y+rect.top},fill:n/((r-l+1)*(b-t+1))};
}

type Point={x:number;y:number};
const mid=(a:number,b:number,w:number)=>a+(b-a)*w;
export function sectionAt(s:Surface,y:number){
  const a=s.sections;
  const i=a.findIndex(p=>p.y>=y);
  if(i<=0)return i===0?a[0]:a[a.length-1];
  const v=a[i-1],w=a[i],t=clamp((y-v.y)/(w.y-v.y));
  return {x:mid(v.x,w.x,t),radius:mid(v.radius,w.radius,t)};
}

/** A rounded profile with a finite slope along the silhouette and on padded vertices. */
function dome(x:number,y=0){
  const d=x*x+y*y;
  // Keep a true ellipsoidal centre. Continue the tangent through the
  // peripheral half of the image so the silhouette and padded vertices
  // remain single-valued even under combined yaw and pitch.
  return d<=.25 ? Math.sqrt(1-d) : Math.sqrt(.75)/(1+(d-.25)/1.5);
}
function patch(s:Surface,p:Point){
  const x=p.x-s.center.x,y=p.y-s.center.y;
  const along=s.axis.x*x+s.axis.y*y;
  const cross=s.axis.y*x-s.axis.x*y;
  const cut=sectionAt(s,along),radius=Math.max(.001,cut.radius);
  const axial=clamp((along-s.sections[0].y)/Math.max(.001,s.sections.at(-1)!.y-s.sections[0].y));
  return {radius,axial,cross:cross-cut.x,u:(cross-cut.x)/radius,along,lateral:cross};
}

/** All layers share one centre of rotation. Local relief is measured relative
 * to the reference face or trunk, not the size of a padded texture. */
export function surfaceDepth(s:Surface,ref:Surface,p:Point,head:boolean,depth:number) {
  const {width:w,height:h,left,top}=ref.bounds;
  const nx=(p.x-left)*2/w-1, ny=(p.y-top)*2/h-1;
  const local=patch(s,p), scale=w*depth;
  const refCut=sectionAt(ref,p.y-ref.center.y);
  const width=clamp(refCut.radius*2/w,.58,1.1);
  const off=clamp((ref.center.x+refCut.x-left)/w-.5,-.18,.18);
  const u=(nx-.32*off)/(.72+.28*width);
  const cheek=falloff((Math.abs(u)-.52)/.36,(ny-.24)/.37);
  const face=scale*(dome(u,ny*.84)+.065*cheek+.035*falloff(u/.6,(ny+.48)/.38)
    -.065*falloff(u/.45,(ny-.91)/.26));
  const torso=scale*(.52*dome(u,(ny+.45)*1.6)+.38*dome(u*1.28,ny*1.55)+.29*dome(u,(ny-.65)*1.85));
  const base=head?face:torso;
  const a=(p.x-s.center.x)/Math.max(.01,s.bounds.width*.5),b=(p.y-s.center.y)/Math.max(.01,s.bounds.height*.5);
  const relief=Math.min(s.bounds.width,s.bounds.height);
  switch(s.shape){
    case "face":return face;
    case "eye":case "lid":return face+w*.012+relief*(s.shape==="lid"?.09:.15)*dome(a,b);
    case "nose":return face+w*.042+Math.min(.025*w,.15*relief)*dome(a,b);
    case "mouth":return face+w*.014+Math.min(.021*w,.07*relief)*dome(a,b);
    case "ear":return .16*scale+.14*relief*dome(a,b);
    case "neck":return .45*scale+.54*local.radius*dome(local.u);
    case "torso":return torso;
    case "chest":return torso+.12*relief*dome((Math.abs(a)-.42)*1.7,b);
    case "limb":{
      // Adjacent tapered capsules share their joint and tangent.
      if(!s.joint)return scale*.60+local.radius*.6*dome(local.u);
      const j=s.joint;
      const segment=(to:Section)=>{
        const dx=to.x-j.x,dy=to.y-j.y;
        const t=clamp(((local.lateral-j.x)*dx+(local.along-j.y)*dy)/Math.max(.001,dx*dx+dy*dy));
        const r=Math.max(.001,mid(j.radius,to.radius,t));
        return r*dome((local.lateral-j.x-t*dx)/r,(local.along-j.y-t*dy)/r);
      };
      return scale*.60+.62*Math.max(segment(s.sections[0]),segment(s.sections.at(-1)!));
    }
    case "skirt":{
      const radius=mid(s.sections[0].radius,s.sections.at(-1)!.radius,local.axial);
      return .5*scale+.34*radius*dome(local.cross/Math.max(.01,radius));
    }
    case "garment":return torso+.022*w;
    case "fringe":case "hair":case "back-hair":{
      const layer=s.shape==="fringe"?.068:s.shape==="hair"?.025:-.22;
      return face+clamp((ny+1)*1.55)*(w*layer+.07*local.radius*dome(local.u));
    }
    default:return base;
  }
}

export function projectSurface(s:Surface,ref:Surface,p:Point,head:boolean,yaw:number,pitch:number,
  depth:number,offset:number,distance:number,existingNarrowing=0) {
  const {width:w,height:h,left,top}=ref.bounds;
  const cx=left+w/2,cy=top+h/2, x=p.x-cx,y=p.y-cy;
  const z=surfaceDepth(s,ref,p,head,depth)+offset*w;
  const rx=x*Math.cos(yaw)+z*Math.sin(yaw),rz=z*Math.cos(yaw)-x*Math.sin(yaw);
  const ry=y*Math.cos(pitch)-rz*Math.sin(pitch),z2=rz*Math.cos(pitch)+y*Math.sin(pitch);
  const k=distance/(distance+z-z2);
  if(!(k>0 && k<10))throw Error("Surface crossed the camera plane");
  const side=clamp((s.center.x-cx)/(.15*w),-1,1);
  const far=clamp(side*Math.sin(yaw));
  const narrow=["eye","lid"].includes(s.shape)?Math.max(0,.38*far-existingNarrowing):0;
  const follow=head && s.shape==="neck"?sq(1-clamp((p.y-s.bounds.top)/s.bounds.height)):1;
  return {x:mid(p.x,cx+rx*k-narrow*(p.x-s.center.x),follow),y:mid(p.y,cy+ry*k,follow),z:z2};
}
