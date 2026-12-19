// SPDX-License-Identifier: Apache-2.0
import { createRectArtMesh } from "./artMesh.js";
import { chinDepth } from "./headPlacement.js";
import { fitProjectedMesh } from "./headMeshFit.js";
import type { Box, HeadFit, Point, Point3 } from "./illustrationHead.js";
import type { RigPart } from "./types.js";

export const DEFAULT_FAR_LOCK_SETBACK=.70;
export const hairKinds=["frontHair","crownHair","backHair","sideHair"] as const;
export type HairKind=typeof hairKinds[number];
export function isHeadHair(kind:string):kind is HairKind{
  return (hairKinds as readonly string[]).includes(kind);
}

const normalize=(s:string)=>s.normalize("NFKC").toLowerCase();
const sideLock=/横髪|横の髪|前髪の?(?:両)?(?:脇|横|サイド)|サイド(?:ヘア|バング|の髪|髪|毛)|もみあげ|モミアゲ|触角|顔(?:周り|まわり)の?髪|髪[ _-]*(?:横|サイド)|side[-_ ]?(?:hair|lock|bang|burn)|hair[-_ ]?side|temple[-_ ]?hair|face[-_ ]?framing/;
const other=/おくれ毛|後れ毛|アホ毛|あほ毛|跳ね毛|ツイン|ポニー|テール|結び|三つ編|お団子|リボン|ピン|飾り|アクセ|王冠|髪留|髪どめ|ヘアピン|帽子|遮蔽|マスク|落ち影|落影|影落|twin|ponytail|pigtail|ahoge|wisp|bun\b|braid|ribbon|accessor|crosspin|hair[-_ ]?(pin|clip|shade)|occlusion|mask|cast[-_ ]?shadow|drop[-_ ]?shadow/;
const top=/頭頂|頭のてっぺん|分け目|つむじ|頭の上の髪|上髪|かぶせ髪|crown|scalp|hair[-_ ]?(cap|top)|top[-_ ]?hair/;
const hairBase=/髪の?ベース|hair[-_ ]?base/;
const back=/後頭|後ろ髪|うしろ髪|後髪|襟足|えりあし|バックヘア|髪[ _-]*後|(?:back|rear)[-_ ]?hair|hair[-_ ]?(?:back|rear)|nape/;
const fringe=/前髪|まえがみ|前がみ|前毛|髪[ _-]*前|前の髪|フロントヘア|fringe|bangs?|forelock|front[-_ ]?hair|hair[-_ ]?front/;
export function classifyHeadHair(part:RigPart,parents:string):HairKind|undefined{
  if(part.role&&/^(?:hair-tail|clothing|accessory|neck|torso|soft-tissue)/.test(part.role))return;
  const name=normalize(part.name+" "+part.id),context=normalize(parents);
  // A PSD folder can contain both the fringe and side locks. Prefer an
  // explicit piece name, then use the folder for anonymous paint layers.
  if(other.test(name)||/twin|pigtail|ponytail|ツイン|テール|結び髪|髪飾|髪留|accessor|リボン/.test(context))return;
  const sideInFolder=/^(?:サイド|side)(?:[ _-]?[lr左右])?$/.test(normalize(part.name))&&/hair|髪/.test(context);
  if(part.role==="hair-side"||sideLock.test(name)||sideInFolder)return "sideHair";
  // A generic hair base can also be a named section, e.g. 後ろ髪ベース.
  if(top.test(name))return "crownHair";
  if(back.test(name))return "backHair";
  if(fringe.test(name))return "frontHair";
  if(hairBase.test(name))return "crownHair";
  if(part.role==="hair-back")return "backHair";
  if(part.role==="hair-front")return "frontHair";
  if(other.test(context)&&!fringe.test(context)&&!back.test(context))return;
  if(sideLock.test(context)&&!fringe.test(context))return "sideHair";
  if(top.test(context))return "crownHair";
  if(back.test(context))return "backHair";
  if(fringe.test(context))return "frontHair";
  if(hairBase.test(context))return "crownHair";
  if(/hair|髪/.test(context+" "+name)&&/streak|sheen|メッシュ|前束|ハイライト|つや|ツヤ/.test(name))return "frontHair";
}

interface Alpha { width:number; height:number; data:ArrayLike<number> }
interface HairEdge extends Point { crown?:number; back?:number }
interface HairTexture { area:Box; texture:Alpha }
export interface LockGuide { temple:number; cheek:number; tip:number; end:number; edge?:HairEdge[] }
export interface HairFit { x:number; top:number; radius:number; bottom:number; sides?:[LockGuide,LockGuide] }
const {min,max,abs}=Math;
const clamp=(x:number)=>max(0,min(x,1));
export function fitHairCap(face:Box,boxes:{kind:HairKind;box:Box}[]):HairFit{
  const crown=boxes.filter(l=>l.kind==="crownHair");
  const shell=crown.length?crown:boxes.filter(l=>l.kind!=="sideHair");
  const mid=face.x+face.width/2;
  const lo=min(mid,...shell.map(l=>l.box.x)),hi=max(mid,...shell.map(l=>l.box.x+l.box.width));
  const y=min(face.y-face.height*.045,...boxes.filter(l=>l.kind!=="sideHair").map(l=>l.box.y));
  const bottom=max(face.y+face.height*.9,...boxes.filter(l=>l.kind==="backHair").map(l=>l.box.y+l.box.height));
  return {x:mid+max(-.05*face.width,min(.05*face.width,(hi+lo)/2-mid)),
    top:max(face.y-.38*face.height,y),radius:max(.54*face.width,min(.87*face.width,(hi-lo)/2)),bottom};
}

// Measure each lock from its visible ink in the neutral stage. The same
// guide serves both single-layer and split left/right artwork. Avoid any
// left/right naming convention: coordinates are relative to the screen.
export function measureSideLocks(fit:HeadFit,area:Box,alpha:Alpha,crown?:HairTexture,back?:HairTexture):[LockGuide,LockGuide]{
  const cap=fit.hair??fitHairCap(fit.box,[]),eye=(fit.leftEye.y+fit.rightEye.y)*.5;
  const {width:w,height:h,data}=alpha;
  const guide=(sign:number)=>{
    const rows:{x:number;y:number}[]=[];
    const split=Math.round(w*clamp((cap.x-area.x)/area.width));
    for(let y=0;y<h;y++){
      const sy=area.y+(y+.5)*area.height/h;
      if(sy<eye-fit.box.height*.11)continue;
      let sum=0,mass=0;
      for(let x=sign<0?0:split;x<(sign<0?split:w);x++){
        const a=data[4*(y*w+x)+3];
        if(a<48)continue;
        sum+=a*(x+.5);mass+=a;
      }
      if(mass>255)rows.push({x:area.x+sum/mass*area.width/w,y:sy});
    }
    const end=max(eye+.18*fit.box.height,rows.at(-1)?.y??fit.box.y+fit.box.height);
    const sample=(t:number,fallback:number)=>{
      const band=rows.filter(p=>abs(p.y-eye-t*(end-eye))<.053*fit.box.height).map(p=>p.x).sort((a,b)=>a-b);
      return band.length?band[Math.floor(band.length/2)]:fallback;
    };
    const temple=sample(0,cap.x+sign*.82*cap.radius);
    // Trace both drawings in stage space. At a parting the crown may
    // overlap one temple much more than the other. Ignore isolated specks.
    function outside(box:Box,pixels:Alpha,y:number){
      const {width,height,data}=pixels,j=Math.floor((y-box.y)*height/box.height);
      if(j<0||j>=height)return;
      for(let i=0;i<width-1;i++){
        const k=sign<0?i:width-i-1;
        const x=box.x+(k+.5)*box.width/width;
        if(sign*(x-cap.x)<.48*cap.radius)return;
        const a=4*(j*width+k)+3;
        if(data[a]>=104&&data[a-4*sign]>=104)return x;
      }
    }
    const edge:HairEdge[]=[];
    for(let i=6;i<=40;i++){
      const y=cap.top+(eye-cap.top)*i/40,x=outside(area,alpha,y);
      if(x!==undefined)edge.push({x,y,
        crown:crown&&outside(crown.area,crown.texture,y),back:back&&outside(back.area,back.texture,y)});
    }
    return {temple,cheek:sample(.47,temple),tip:sample(.93,temple),end,edge};
  };
  return [guide(-1),guide(1)];
}

// A shared cap avoids separate pivots for fringe, sheen and parting.
// Front and rear shells meet around the top. At the silhouette, blend
// towards the moving contour to account for material revealed by the turn.
export function hairSurface(fit:HeadFit,project:(p:Point3)=>Point3,outline:(p:Point)=>Point,yaw:number,pitch:number){
  const cap=fit.hair??fitHairCap(fit.box,[]);
  const eye=(fit.leftEye.y+fit.rightEye.y)/2,R=fit.box.width*.5*fit.depth;
  const reach=chinDepth(fit)*((fit.faceDepth??1)-1);
  const turn=yaw/40,tilt=pitch/30;
  const smooth=(a:number)=>{const x=clamp(a);return x*x*(3-2*x);};
  const projected=(p:Point,kind:HairKind):Point3=>{
    const back=kind==="backHair";
    const u=min(1.1,abs(p.x-cap.x)/cap.radius),v=clamp((p.y-cap.top)/max(1,eye-cap.top));
    const lower=clamp((p.y-eye)/max(1,cap.bottom-eye));
    const lift=back?0:reach*(.35+.58*smooth(v))*(1-.45*smooth(u));
    const z=R*(back?-1.10:1.13)*(1-.42*u*u-.53*(1-v)**2-.16*lower*lower)+lift;
    const q=project({...p,z}),rim=outline(p);
    const lock=back?.25+.31*lower:(.20+.80*v*(2-v))*(1-.61*u*u);
    const x= rim.x+(q.x-rim.x)*lock,y=rim.y+(q.y-rim.y)*lock;
    if(back)return {x,y,z:q.z};
    // Material slides around the dome as the visible meridian changes.
    // Keep the hairline on the temples and the far corner over the brow.
    const root=smooth(v/.24)*(1-smooth((v-.24)/.52))*(1-smooth(u));
    const sweep=smooth((v-.22)/.75)*(.30+.70*smooth((u-.03)/.79));
    const far=clamp((p.x-cap.x)*turn/cap.radius);
    return {x:x+turn*R*(.15*root-.175*sweep),
      y:y-tilt*R*.22*v*v*far,z:q.z};
  };
  // Regularize one material surface before splitting it into the original
  // ArtMeshes. Highlights and narrow strands then see the same tangent at a
  // given UV even when one layer has much denser topology than the other.
  const n=16,width=2.16*cap.radius,height=max(.55*fit.box.height,eye-cap.top+.17*fit.box.height);
  const left=cap.x-width*.5,top=cap.top-.025*fit.box.height;
  let field:Point3[]|undefined;
  function build(){
    const grid=createRectArtMesh(1,1,{preset:"face-feature",columns:n,rows:n});
    const rest=grid.vertices.map(v=>({x:left+width*v.u,y:top+height*v.v}));
    const goal=rest.map(p=>projected(p,"frontHair"));
    const fitted=fitProjectedMesh(grid,goal,rest,new Set(),50);
    return fitted.map((p,i)=>({x:p.x-rest[i].x,y:p.y-rest[i].y,z:goal[i].z}));
  }
  function front(p:Point):Point3{
    const points=field??=build();
    const x=n*clamp((p.x-left)/width),y=n*clamp((p.y-top)/height);
    const i=min(n-1,Math.floor(x)),j=min(n-1,Math.floor(y)),k=j*(n+1)+i,u=x-i,v=y-j;
    const a=points[k],b=points[k+1],c=points[k+n+1],d=points[k+n+2];
    const sample=(key:keyof Point3)=>(a[key]*(1-u)+b[key]*u)*(1-v)+(c[key]*(1-u)+d[key]*u)*v;
    return {x:p.x+sample("x"),y:p.y+sample("y"),z:sample("z")};
  }
  // The root is on the same dome as the fringe. Below the temple a lock
  // follows its own curved centreline, with the tip hanging from the bend
  // instead of being stretched over the chin.
  function lock(p:Point,sign:number,half:number):Point3{
    const g=cap.sides?.[sign<0?0:1];
    const temple=g?.temple??cap.x+sign*cap.radius*.82,cheek=g?.cheek??temple,tip=g?.tip??temple;
    const span=max(.18*fit.box.height,(g?.end??fit.box.y+fit.box.height)-eye);
    const t=clamp((p.y-eye)/span),s=turn*sign,far=max(0,s),near=max(0,-s);
    // Use the three measured stations as points on one continuous arc.
    // The cheek is a point on the arc, not the Bezier control point.
    const curve=clamp(fit.lockCurve??1),amount=curve*abs(turn);
    const flat=temple+(cheek-temple)*smooth(t*2)+(tip-cheek)*smooth(t*2-1);
    const arc=temple+(tip-temple)*t+4*t*(1-t)*(cheek-(temple+tip)/2);
    const mid=flat+(arc-flat)*amount;
    // In a three-quarter view the near lock wraps back towards the ear,
    // then rolls forward below the cheek. Keep the far lock at the brow
    // and let the tapered end turn in later, below the short inner tuft.
    const brow=smooth((eye-p.y)/(.48*max(1,eye-cap.top)));
    // Give the inner tuft its own depth across the width of the ribbon.
    // It rises with the cheek and falls clear of the eyelid when looking down.
    const inner=smooth(sign*(mid-p.x)/(.35*cap.radius));
    const wrap=near*(.18+.075*brow-(.14+.10*tilt)*t*t)
      +far*(.092+.025*brow-.05*t+.032*tilt*tilt*(1-smooth(t))-(.105+.06*max(0,tilt))*inner);
    const z=R*(.63+.14*t-.08*clamp((eye-p.y)/fit.box.height)-curve*wrap)+reach*.38;
    const anchor=project({x:mid,y:eye,z}),strand=project({x:mid,y:p.y,z});
    const gravity=smooth(t)*.67;
    // The far end turns around the cheek instead of continuing forward
    // with the bangs. Its height hangs from the temple, so reproject the
    // depth for the horizontal turn without pitching the tip a second time.
    // At positive pitch the rising jaw is closer to the hanging tip.
    const straight=.30*t+.70*smooth((t-.15)/.85);
    const sweep=straight+amount*(t*(.18+.82*t)-straight);
    // Keep a split lock's full mesh (including its transparent margin)
    // on the same side. A steep gradient in that margin would force the
    // mesh solver to pull the painted tip forward. On a combined image
    // transition smoothly to zero near the centre seam.
    const side=half?Number(half===sign):smooth(sign*(p.x-cap.x)/(.36*cap.radius));
    const bend=side*far*clamp(fit.farLockSetback??DEFAULT_FAR_LOCK_SETBACK)*sweep*(1-.18*max(0,tilt));
    const depth=z-.54*R*bend;
    const end=bend?project({x:mid,y:p.y,z:depth}):strand;
    const pivot=bend?project({x:mid,y:eye,z:depth}):anchor;
    const dx=end.x+(pivot.x-end.x)*gravity-mid;
    // Foreshorten only the strand tipping away from the camera so that
    // the two ends stay near the jaw even in the diagonal poses.
    const hang=gravity*(1-.78*curve*max(0,s*tilt)*abs(tilt));
    const dy=strand.y+(anchor.y+p.y-eye-strand.y)*hang-p.y;
    const squeeze=.43*far*far+.06*near-curve*(.14*near+.075*far);
    return {x:p.x+dx*(1-.20*near)-(p.x-mid)*squeeze,
      y:p.y+dy*(1-.20*t)+R*(.035*far-.028*near-.078*bend*far),z:end.z};
  }
  function onLock(p:Point,half:number){
    const root=front(p);
    // Give the near temple more length to turn into the hanging lock.
    // A late switch from the cap makes a sharp S bend just above the ear.
    const near=clamp((cap.x-p.x)*turn/cap.radius);
    const start=fit.smoothLocks===false ? .43 : .43-.16*near;
    const fall=smooth(((p.y-cap.top)/span-start)/(.97-start));
    if(!fall)return root;
    const mix=smooth(.5+(p.x-cap.x)/cap.radius);
    const a=lock(p,-1,half),b=lock(p,1,half);
    const blend=(k:keyof Point3)=>root[k]+((a[k]*(1-mix)+b[k]*mix)-root[k])*fall;
    return {x:blend("x"),y:blend("y"),z:blend("z")};
  }

  // A joined drawing needs a continuous sheet between the two locks.
  // Interpolate between the projected margins below the temples. Blending
  // the two depths here would reverse the UVs when the far tip tucks in.
  function sidePoint(p:Point,half:number):Point3{
    const q=onLock(p,half);
    if(half||!turn||p.y<=eye)return q;
    const axis=Math.sign(turn)*cap.radius,u=(p.x-cap.x)/axis;
    const lo=-.25,hi=.44;
    if(u<=lo||u>=hi)return q;
    const a=onLock({x:cap.x+axis*lo,y:p.y},0),b=onLock({x:cap.x+axis*hi,y:p.y},0);
    const t=(u-lo)/(hi-lo),weight=smooth(abs(turn))*smooth((p.y-eye)/(.2*fit.box.height));
    const blend=(k:keyof Point3)=>q[k]+weight*(a[k]+(b[k]-a[k])*t-q[k]);
    return {x:blend("x"),y:blend("y"),z:blend("z")};
  }

  // Filter displacements along the strand, never the painted texture.
  // Taper out before the ends to preserve their authored position.
  const span=max(1,eye-cap.top);
  function strand(p:Point,half:number):Point3{
    const q=sidePoint(p,half);
    const v=(p.y-cap.top)/span;
    const weight=abs(turn)*smooth((v-.30)/.23)*(1-smooth((v-.82)/.18));
    if(!weight)return q;
    let dx=0,dy=0;
    for(const i of [-2,-1,1,2]){
      const h=i*min(.083*span,(eye-p.y)*.48),k=abs(i)===1?4:1;
      const a=sidePoint({x:p.x,y:p.y+h},half);
      dx+=k*(a.x-q.x);dy+=k*(a.y-h-q.y);
    }
    return {x:q.x+weight*dx/16,y:q.y+weight*dy/16,z:q.z};
  }

  // Match the crown to the far lock and to the back hair above the near
  // ear. Only use the exposed arcs in the camera's view of each side.
  function templeCurve(sign:number){
    const far=turn*sign>0;
    const edge=cap.sides?.[sign<0?0:1].edge;
    if(!edge||edge.length<6)return;
    const side=far?edge.map(p=>({v:(p.y-cap.top)/span,...strand(p,sign)})):
      edge.flatMap(p=>p.back===undefined?[]:[{v:(p.y-cap.top)/span,...projected({x:p.back,y:p.y},"backHair")}]);
    if(side.length<6)return;
    const crown=edge.flatMap(p=>p.crown===undefined?[]:[{v:(p.y-cap.top)/span,...front({x:p.crown,y:p.y})}]);
    if(!far&&crown.length<6)return;
    const points=side.concat(crown);
    const hull:Point[]=[];
    for(const p of points.sort((a,b)=>a.y-b.y)){
      const x=sign*p.x,y=p.y;
      while(hull.length>1){
        const a=hull[hull.length-2],b=hull[hull.length-1];
        if((b.x-a.x)*(y-b.y)>(x-b.x)*(b.y-a.y))break;
        hull.pop();
      }
      hull.push({x,y});
    }
    const at=(path:Point[],y:number)=>{
      const j=path.findIndex(b=>b.y>=y);
      if(j<0||!path.length||path[0].y>y)return;
      if(!j)return path[0].x;
      const a=path[j-1],b=path[j];
      return a.x+(b.x-a.x)*clamp((y-a.y)/max(1e-6,b.y-a.y));
    };
    // Share the correction where the two outlines cross. Pulling the
    // hidden strand all the way to the hull would kink its painted edge.
    type Path=typeof side;
    function offsets(path:Path,other:Path){
      const peer=other.map(p=>({x:sign*p.x,y:p.y})).sort((a,b)=>a.y-b.y);
      return path.map(p=>{
        const x=sign*p.x,gap=max(0,(at(peer,p.y)??x)-x);
        const amount=(at(hull,p.y)??x)-x-gap*gap/(gap+.046*cap.radius);
        // The near crown already overlaps the back hair. A small
        // correction keeps the feathered margins inside that overlap.
        const limit=far ? .12 : .035,gain=far ? 1.13 : .48;
        return {v:p.v,offset:min(limit*cap.radius,gain*max(0,amount))};
      });
    }
    const locks=offsets(side,crown),capEdge=offsets(crown,side);
    return (v:number,isCrown:boolean)=>{
      let offset=0,weight=0;
      for(const s of isCrown?capEdge:locks){
        const d=abs(v-s.v)/.093;
        if(d>=1)continue;
        const w=(1-d*d)**3;
        offset+=w*s.offset;weight+=w;
      }
      return offset/max(1,weight);
    };
  }
  const curves=new Map<number,ReturnType<typeof templeCurve>>();
  return (p:Point,kind:HairKind,half=0):Point3=>{
    if(kind==="backHair")return projected(p,kind);
    if(kind==="frontHair")return front(p);
    const crown=kind==="crownHair";
    if(!turn||fit.smoothLocks===false)return crown?front(p):sidePoint(p,half);
    const q=crown?front(p):strand(p,half);
    const sign=Math.sign(p.x-cap.x);
    if(!crown&&sign*turn<0)return q;
    const v=(p.y-cap.top)/span,u=sign*(p.x-cap.x)/cap.radius;
    if(u<=.45||v<=.30||v>=1)return q;
    if(!curves.has(sign))curves.set(sign,templeCurve(sign));
    const curve=curves.get(sign);
    if(curve)q.x+=sign*curve(v,crown)*smooth((u-.45)/.33)*smooth(abs(turn))*smooth((v-.30)/.17)*smooth((1-v)/.17);
    return q;
  };
}
