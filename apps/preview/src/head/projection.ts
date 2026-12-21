// SPDX-License-Identifier: Apache-2.0
import { hairSurface } from "@standrig/core/headHair";
import { contourTransfer,createIllustrationHead, type HeadFit, type Point, type Point3 } from "@standrig/core/illustrationHead";
import { headAxes } from "@standrig/core/headPlacement";
import { neckLight } from "./neck";
import { jawNeckSurface } from "@standrig/core/headNeck";
import { frameAt,projector } from "@standrig/core/depthProjection";
import { anglesFor } from "@standrig/core/headTransfer";
import { defaultParameterValues } from "@standrig/core/parameters";
import type { RigDocument } from "@standrig/core/types";
import type { Drawing } from "./capture";

const {min,max,round,ceil,floor}=Math;
export const markers=["leftEye","rightEye","nose","mouth"] as const;
export type Marker=typeof markers[number];
// The projected triangles share normals, including at the jaw and scalp.
// Recompute in camera space and interpolate the light across each face.
function lighting(world:Point3[],indices:number[]){
  const normal=new Float32Array(world.length*3),light=new Float32Array(world.length);
  for(let k=0;k<indices.length;k+=3){
    const a=world[indices[k]],b=world[indices[k+1]],c=world[indices[k+2]];
    const x=b.x-a.x,y=b.y-a.y,z=b.z-a.z,u=c.x-a.x,v=c.y-a.y,w=c.z-a.z;
    const nx=y*w-z*v,ny=z*u-x*w,nz=x*v-y*u;
    for(let j=k;j<k+3;j++){
      const i=indices[j]*3;normal[i]+=nx;normal[i+1]+=ny;normal[i+2]+=nz;
    }
  }
  for(let k=0;k<world.length;k++){
    const x=normal[3*k],y=normal[3*k+1],z=normal[3*k+2];
    light[k]=.80+.20*max(0,(-.43*x-.61*y+.67*z)/(Math.hypot(x,y,z)||1));
  }
  return light;
}
// Sample the two central meridians of the same closed mesh as the 3D view.
// Keep the scale fixed while adjusting the pivots.
export function renderProfile(svg:SVGSVGElement,fit:HeadFit){
  const rows=64,{points}=createIllustrationHead(fit).mesh(4,rows);
  const {y,z}=headAxes(fit),top=fit.box.y,h=fit.box.height;
  const front=[points[0]],rear:Point3[]=[];
  for(let i=0;i<rows-1;i++){
    front.push(points[1+4*i]);
    rear.push(points[3+4*i]);
  }
  const edge=[...front,points[points.length-1],...rear.reverse()];
  const pad=h*.07,bottom=top+h*1.34;
  const left=Math.min(-.3*fit.box.width,...edge.map(p=>p.z))-pad;
  const right=Math.max(.3*fit.box.width,...edge.map(p=>p.z))+pad;
  svg.setAttribute("viewBox",[left,top-pad,right-left,bottom-top+2*pad].join(" "));
  svg.querySelector("path:not(#profileNeck)")!.setAttribute("d","M"+edge.map(p=>p.z+","+p.y).join("L")+"Z");
  const neck=jawNeckSurface(fit,0,0);
  const paths=[neck.points.slice(0,neck.neckStart),neck.points.slice(neck.neckStart)].map(points=>{
    const near=points.filter((_,i)=>i%neck.sides===0);
    const far=points.filter((_,i)=>i%neck.sides===neck.sides/2);
    return "M"+near.concat(far.reverse()).map(p=>p.z+","+p.y).join("L")+"Z";
  });
  svg.querySelector("#profileNeck")!.setAttribute("d",paths.join(""));
  const line=svg.querySelector("line")!,dot=svg.querySelector("circle")!;
  line.setAttribute("x1",String(z));line.setAttribute("x2",String(z));
  line.setAttribute("y1",String(top));line.setAttribute("y2",String(bottom));
  dot.setAttribute("cx","0");dot.setAttribute("cy",String(y));
  dot.setAttribute("r",String(Math.max(h,right-left)*.052));
}

function prepareHead(d:Drawing){
  const head=createIllustrationHead(d.fit),shell=head.mesh();
  return {head,shell,contour:contourTransfer(shell)};
}
const heads=new WeakMap<Drawing,{key:string;model:ReturnType<typeof prepareHead>}>();
function headForDrawing(d:Drawing){
  const f=d.fit,key=[f.depth,f.faceDepth,f.yawPivotZ,f.pitchPivotY,f.jaw,f.noseDepth,...markers.flatMap(k=>[f[k].x,f[k].y])].join("/");
  let entry=heads.get(d);
  if(!entry||entry.key!==key){
    entry={key,model:prepareHead(d)};
    heads.set(d,entry);
  }
  return entry.model;
}

export function renderProjection(canvas:HTMLCanvasElement,d:Drawing,yaw:number,pitch:number,wire:boolean,edit:boolean,shade:boolean,hair:boolean,sides:boolean,neck:boolean){
  const size=canvas.width=canvas.height=Math.min(864,Math.max(320,round(canvas.clientWidth*Math.max(1.25,devicePixelRatio))));
  const ctx=canvas.getContext("2d")!,image=ctx.createImageData(size,size);
  const z=new Float32Array(size*size).fill(-Infinity),pixels=image.data;

  const {head:model,shell,contour}=headForDrawing(d),camera=model.camera(yaw,pitch);
  const {rows,box}=d.fit;
  const edge=Array.from({length:d.tex.height},(_,i)=>{
    const y=d.stage.y+(i+.5)/d.tex.height*d.stage.height,t=(y-box.y)/box.height;
    const [l,r]=rows[min(rows.length-1,max(floor(t*rows.length),0))];
    return {mid:((l+r)/2-d.stage.x)/d.stage.width*d.tex.width,r:max(1,(r-l)*.5/d.stage.width*d.tex.width),
      fade:min(1,max(0,(min(t,1-t)-.015)*26))};
  });
  // Feather in both directions. At the pointed chin a horizontal span
  // alone overestimates the distance to the silhouette.
  const top=new Int32Array(d.tex.width).fill(d.tex.height),bottom=new Int32Array(d.tex.width).fill(-1);
  edge.forEach(({mid,r,fade},y)=>{
    if(!fade)return;
    for(let x=max(0,ceil(mid-r));x<=min(d.tex.width-1,mid+r);x++){
      top[x]=min(top[x],y);bottom[x]=y;
    }
  });
  const scale=size/d.stage.width,screen=(p:Point3)=>({x:(p.x-d.stage.x)*scale,y:(p.y-d.stage.y)*scale,z:p.z*scale});
  const rotated=shell.points.map(camera),world=rotated.map(screen),uv=shell.points.map(screen);
  const lights=shade?lighting(world,shell.indices):undefined;
  function triangle(A:Point3,B:Point3,C:Point3,a:Point,b:Point,c:Point,texture?:ImageData,ear=false,la=1,lb=1,lc=1){
    const X=B.x-A.x,Y=B.y-A.y,U=C.x-A.x,V=C.y-A.y,det=X*V-Y*U;
    if(det<1e-7)return;
    const x0=max(0,ceil(min(A.x,B.x,C.x)-.5)),x1=min(size-1,floor(max(A.x,B.x,C.x)-.5));
    const y0=max(0,ceil(min(A.y,B.y,C.y)-.5)),y1=min(size-1,floor(max(A.y,B.y,C.y)-.5));
    const m=texture?texture.width/size:0;
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
      const dx=x+.5-A.x,dy=y+.5-A.y;
      const u=(dx*V-dy*U)/det,v=(dy*X-dx*Y)/det,w=1-u-v;
      if(min(u,v,w)<-1e-6)continue;
      const k=y*size+x,Z=A.z*w+B.z*u+C.z*v;
      if(Z<=z[k])continue;
      const tx=floor((a.x*w+b.x*u+c.x*v)*m),ty=floor((a.y*w+b.y*u+c.y*v)*m);
      const i=texture?4*(tx+ty*texture.width):0;
      let alpha=texture?(texture.data[i+3]||0)/255:0;
      if(texture&&!ear&&edge[ty]){
        // The illustrated outline belongs at the silhouette, not the UV seam.
        const row=edge[ty],side=Math.abs(tx-row.mid)/row.r;
        const vertical=min(ty-top[tx],bottom[tx]-ty)/d.tex.height;
        const f=min(1,max(0,min((.953-side)/.075,(vertical-.011)/.026)));
        alpha*=f*f*(3-2*f)*row.fade;
      }
      if(ear&&alpha<.02)continue;
      const light=shade||!texture&&!ear?(ear?.93:la*w+lb*u+lc*v):1;
      z[k]=Z;
      for(let j=0;j<3;j++){
        const base=ear?pixels[k*4+j]:d.color[j];
        pixels[k*4+j]=light*(texture?base+(texture.data[i+j]-base)*alpha:base);
      }
      pixels[k*4+3]=ear?max(pixels[k*4+3],255*alpha):255;
    }
  }
  const bridge=neck?jawNeckSurface(d.fit,yaw,pitch):undefined;
  const neckWorld=bridge?.points.map(screen);
  if(bridge&&neckWorld){
    for(let k=0;k<bridge.indices.length;k+=3){
      const a=bridge.indices[k],b=bridge.indices[k+1],c=bridge.indices[k+2];
      const A=neckWorld[a],B=neckWorld[b],C=neckWorld[c];
      triangle(A,B,C,A,B,C,undefined,false,neckLight(a,bridge.sides),neckLight(b,bridge.sides),neckLight(c,bridge.sides));
    }
  }
  for(let k=0;k<shell.indices.length;k+=3){
    const i=shell.indices[k],j=shell.indices[k+1],l=shell.indices[k+2];
    triangle(world[i],world[j],world[l],uv[i],uv[j],uv[l],shell.front[k/3]?d.tex:undefined,false,lights?.[i],lights?.[j],lights?.[l]);
  }
  if(d.rim){
    const width=max(1,size*.0031);
    for(let i=0;i<z.length;i++){
      if(z[i]===-Infinity)continue;
      for(let distance=1;distance<=width+1;distance++){
        const dy=distance*size;
        if(z[i-distance]!==-Infinity&&z[i+distance]!==-Infinity&&z[i-dy]!==-Infinity&&z[i+dy]!==-Infinity)continue;
        const opacity=.83*min(1,width+1-distance);
        for(let j=0;j<3;j++)pixels[4*i+j]+=(d.rim[j]-pixels[4*i+j])*opacity;
        break;
      }
    }
  }
  if(d.ears)for(const box of d.earBoxes){
    const far=(box.x+box.width/2>d.fit.box.x+d.fit.box.width/2?1:-1)*yaw;
    if(far>=36)continue;
    const e=[0,1,2,3].map(i=>model.bind({x:box.x+(i%2)*box.width,y:box.y+floor(i/2)*box.height},"ear"));
    const pts=e.map(p=>screen(camera(p))),tx=e.map(screen);
    for(const [i,j,k] of [[0,1,3],[0,3,2]])triangle(pts[i],pts[j],pts[k],tx[i],tx[j],tx[k],d.ears,true);
  }
  // Sample the independently curved hair surfaces in the same fixed
  // camera as the face. The far shell sits behind the head and ears, the
  // outer shell above the scalp. Never sample the native 2D keyforms here.
  const lines:Point[][]=[];
  if(hair&&d.surfaces.length){
    const outline=contour(model.outlinePoints(rotated,yaw,pitch)),surface=hairSurface(d.fit,camera,outline,yaw,pitch);
    for(const {kind,area,texture,mount} of d.surfaces){
      if(kind==="sideHair"&&!sides)continue;
      const back=kind==="backHair"||kind==="tiedHair",n=kind==="sideHair"?(d.fit.smoothLocks===false?44:68):36,step=n+1;
      const vertices=Array.from({length:step*step},(_,i)=>{
        const u=(i%step)/n,v=floor(i/step)/n;
        const src={x:area.x+area.width*u,y:area.y+area.height*v};
        return {...screen(surface(src,kind,0,mount)),u:u*texture.width,v:v*texture.height};
      });
      const depth=new Float32Array(size*size).fill(-Infinity);
      const draw=(i:number,j:number,k:number)=>{
        const a=vertices[i],b=vertices[j],c=vertices[k],X=b.x-a.x,Y=b.y-a.y,U=c.x-a.x,V=c.y-a.y,det=X*V-Y*U;
        if(det<1e-7)return;
        const x0=max(0,ceil(min(a.x,b.x,c.x)-.5)),x1=min(size-1,floor(max(a.x,b.x,c.x)-.5));
        const y0=max(0,ceil(min(a.y,b.y,c.y)-.5)),y1=min(size-1,floor(max(a.y,b.y,c.y)-.5));
        for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
          const dx=x+.5-a.x,dy=y+.5-a.y,u=(dx*V-dy*U)/det,v=(dy*X-dx*Y)/det,w=1-u-v;
          if(min(u,v,w)<-1e-6)continue;
          const index=y*size+x,di=index*4,old=pixels[di+3]/255;
          if(back&&old>=1)continue;
          const Z=a.z*w+b.z*u+c.z*v;
          if(Z<=depth[index]+1e-5)continue;
          const xTex=a.u*w+b.u*u+c.u*v-.5,yTex=a.v*w+b.v*u+c.v*v-.5;
          const sx=floor(xTex),sy=floor(yTex);
          if(sx<0||sy<0||sx>=texture.width-1||sy>=texture.height-1)continue;
          const fx=xTex-sx,fy=yTex-sy,t=texture.data;
          const s=4*(sx+texture.width*sy),r=s+4*texture.width;
          const aa=(1-fx)*(1-fy)*t[s+3],ab=fx*(1-fy)*t[s+7],ac=(1-fx)*fy*t[r+3],ad=fx*fy*t[r+7];
          const weight=aa+ab+ac+ad,alpha=weight/255;
          if(weight<.5)continue;
          depth[index]=Z;
          const srcWeight=back?(1-old)*alpha:alpha,dstWeight=back?old:(1-alpha)*old,total=srcWeight+dstWeight;
          const light=shade?(back?.89:1-.11*max(0,(x/size-.46)*1.25+(y/size-.3))):1;
          for(let channel=0;channel<3;channel++){
            const sample=(t[s+channel]*aa+t[s+4+channel]*ab+t[r+channel]*ac+t[r+4+channel]*ad)/weight;
            pixels[di+channel]=(sample*light*srcWeight+pixels[di+channel]*dstWeight)/total;
          }
          pixels[di+3]=total*255;
          if(!back&&alpha>.5)z[index]=Infinity;
        }
      };
      for(let row=0;row<n;row++)for(let col=0;col<n;col++){
        const i=row*step+col;
        draw(i,i+1,i+step+1);draw(i,i+step+1,i+step);
      }
      if(wire)for(let i=0;i<vertices.length;i++){
        const v=vertices[i],k=floor(v.y)*size+floor(v.x);
        if(!Number.isFinite(depth[k])||back&&Number.isFinite(z[k]))continue;
        if(i%step<n&&floor(i/step)%2===0)lines.push([v,vertices[i+1]]);
        if(floor(i/step)<n&&i%step%2===0)lines.push([v,vertices[i+step]]);
      }
    }
  }
  ctx.putImageData(image,0,0);
  if(wire){
    ctx.lineWidth=size/850;ctx.strokeStyle="#1d657e87";ctx.beginPath();
    if(bridge&&neckWorld)for(let i=0;i<neckWorld.length;i++){
      const p=neckWorld[i],k=floor(p.y)*size+floor(p.x);
      if(p.z+3<z[k])continue;
      const q=neckWorld[i%bridge.sides===bridge.sides-1?i+1-bridge.sides:i+1];
      ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);
      const next=i<bridge.neckStart && i+bridge.sides>=bridge.neckStart ? undefined : neckWorld[i+bridge.sides];
      if(next&&i%4===0){ctx.moveTo(p.x,p.y);ctx.lineTo(next.x,next.y);}
    }
    for(let i=0;i<world.length-97;i++){
      const p=world[i],k=floor(p.y)*size+floor(p.x);
      if(p.z+3<z[k]||i===0)continue;
      if((i-1)%4===0){ctx.moveTo(p.x,p.y);ctx.lineTo(world[i+96].x,world[i+96].y);}
      if(floor((i-1)/96)%4===0&&(i-1)%96!==95){ctx.moveTo(p.x,p.y);ctx.lineTo(world[i+1].x,world[i+1].y);}
    }
    ctx.stroke();
    ctx.beginPath();ctx.strokeStyle="#247779ba";
    for(const [a,b] of lines){ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);}
    ctx.stroke();
  }
  if(edit)for(const key of markers){
    const p=screen(model.bind(d.fit[key]));
    ctx.beginPath();ctx.arc(p.x,p.y,size/58,0,Math.PI*2);
    ctx.fillStyle="#14b8a699";ctx.fill();ctx.strokeStyle="#063e48";ctx.lineWidth=size/280;ctx.stroke();
    ctx.beginPath();ctx.arc(p.x,p.y,size/210,0,Math.PI*2);ctx.fillStyle="#fff";ctx.fill();
  }
}
export function renderGrid(canvas:HTMLCanvasElement,rig:RigDocument,d:Drawing,yaw:number,pitch:number){
  const ctx=canvas.getContext("2d")!,s=Math.min(canvas.width,canvas.height)/d.stage.width;
  const frame=frameAt(rig,{...defaultParameterValues(rig),...anglesFor(rig,yaw,pitch)});
  ctx.save();ctx.setTransform(s,0,0,s,canvas.width/2-(d.stage.x+d.stage.width/2)*s,canvas.height/2-(d.stage.y+d.stage.height/2)*s);
  ctx.lineWidth=.7/s;ctx.strokeStyle="#15557599";ctx.beginPath();
  for(const l of d.layers){
    const p=rig.parts.find(p=>p.id===l.id)!;
    if(!p.artMesh?.enabled||!frame.parts.get(p.id)?.visible)continue;
    const a=projector(rig,p,frame),pts=a.vertices.map(a.project),ii=p.artMesh.triangles;
    for(let i=0;i<ii.length;i+=3){
      const A=pts[ii[i]],B=pts[ii[i+1]],C=pts[ii[i+2]];
      ctx.moveTo(A.x,A.y);ctx.lineTo(B.x,B.y);ctx.lineTo(C.x,C.y);ctx.closePath();
    }
  }
  ctx.stroke();ctx.restore();
}
