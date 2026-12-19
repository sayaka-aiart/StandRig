// SPDX-License-Identifier: Apache-2.0
import { CUBISM_PARAMETERS } from "@standrig/core/parameters";
import { RIG_SCHEMA_VERSION, DEFAULT_TRANSFORM, type RigDocument } from "@standrig/core/types";

// Small, locally drawn parts. This is also a useful example of a mesh-free
// import with asymmetric eyes, separate irises and a non-square head.
export function sampleHead(wide=false):RigDocument{
  const rig:RigDocument={schemaVersion:RIG_SCHEMA_VERSION,name:wide?"サンプル・丸顔":"サンプル・面長",
    stage:{width:800,height:850,background:"transparent"},assets:[],parameters:structuredClone(CUBISM_PARAMETERS),
    metadata:{parameterConvention:"cubism"},physics:{enabled:false,chains:[]},parts:[]};
  const skin=wide?"#e2a788":"#ffe5d8",shadow=wide?"#bd715e":"#efb7a6",ink=wide?"#53303a":"#492941";
  type C=CanvasRenderingContext2D;
  function add(id:string,name:string,x:number,y:number,w:number,h:number,draw:(c:C)=>void){
    const canvas=document.createElement("canvas");canvas.width=w;canvas.height=h;
    const c=canvas.getContext("2d")!;c.lineJoin=c.lineCap="round";draw(c);
    rig.assets.push({id,name,width:w,height:h,type:"image",src:canvas.toDataURL()});
    rig.parts.push({id,name,assetId:id,kind:"image",parentId:null,visible:true,drawOrder:rig.parts.length,
      transform:{...DEFAULT_TRANSFORM,pivotX:0,pivotY:0,x,y}});
  }
  const brow=wide?409:407,eye=wide?477:492,mouth=wide?587:626,d=wide?123:111;
  const W=wide?267:235;
  const plum=wide?"#472338":"#27243e",base=wide?"#98444a":"#45416f",shine=wide?"#dc7e61":"#8b84be";
  function hair(id:string,name:string,draw:(c:C)=>void){
    add(id,name,48,21,704,726,c=>{
      c.translate(352,64);c.scale(W/235,wide?.91:1);if(wide)c.scale(-1,1);
      const g=c.createLinearGradient(0,-30,0,430);
      g.addColorStop(0,base);g.addColorStop(.38,shine);g.addColorStop(.53,base);g.addColorStop(1,plum);
      c.fillStyle=g;c.strokeStyle=plum;c.lineWidth=3;draw(c);
    });
  }
  hair("back-hair","後ろ髪・襟足",c=>{
    const p=new Path2D("M-266 284 C-259 74 -166 -19 0 -16 C204 -19 277 133 265 321 Q262 497 282 546 L245 516 Q247 571 214 605 L210 556 Q165 631 96 648 L112 599 Q-9 650 -145 603 L-138 634 Q-189 612 -233 562 L-232 586 Q-278 542 -269 450Z");
    c.fillStyle=plum;c.fill(p);c.stroke(p);
    c.fillStyle=base;
    for(const side of [-1,1]){
      c.save();c.scale(side,1);
      c.fill(new Path2D("M216 201 Q295 339 258 505 Q244 393 216 201 M211 507 Q216 549 179 595 Q195 568 211 507"));
      c.restore();
    }
  });
  for(const s of [-1,1]){
    add("ear-"+(s<0?"a":"b"),s<0?"右耳":"左耳",400+s*(W-23)-46,eye-36,92,132,c=>{
      c.translate(46,65);c.scale(s,1);c.rotate(.29);
      c.fillStyle=skin;c.strokeStyle=shadow;c.lineWidth=4;c.beginPath();c.ellipse(0,0,37,58,0,0,Math.PI*2);c.fill();c.stroke();
      c.fillStyle=shadow;c.beginPath();c.ellipse(0,-6,23,38,0,0,Math.PI*2);c.fill();
      c.strokeStyle=skin;c.lineWidth=9;c.beginPath();c.moveTo(16,17);c.quadraticCurveTo(10,0,-3,3);c.stroke();
    });
  }
  add("face","顔ベース",100,85,600,665,c=>{
    c.translate(300,0);c.scale(W/235,wide?.91:1);
    const path=new Path2D("M0 18 C-163 18 -238 144 -232 316 C-227 456 -193 539 -125 590 Q-43 635 0 646 Q43 635 125 590 C193 539 227 456 232 316 C238 144 163 18 0 18Z");
    const grad=c.createRadialGradient(-45,342,45,5,340,334);
    grad.addColorStop(0,wide?"#ffccb0":"#fff1e6");grad.addColorStop(.77,skin);grad.addColorStop(1,shadow);
    c.fillStyle=grad;c.fill(path);c.lineWidth=3.4;c.strokeStyle=wide?"#8a4d47":"#bd7a71";c.stroke(path);
  });
  for(const s of [-1,1]){
    const tag=s<0?"右":"左",suffix=s<0?"r":"l",mid=400+s*d;
    add("cheek-"+suffix,tag+"頬",mid-71,eye+26,142,90,c=>{
      c.scale(1,.62);const g=c.createRadialGradient(71,71,1,71,71,68);
      g.addColorStop(0,"#ec68667a");g.addColorStop(1,"#ff999900");c.fillStyle=g;c.fillRect(0,0,142,142);
    });
    add("brow-"+suffix,tag+"眉",mid-74,brow-20,148,44,c=>{
      c.translate(74,22);c.scale(s,1);
      c.fillStyle=wide?"#653641":"#985a61";
      c.fill(new Path2D("M-61 10 Q11 -24 64 6 Q22 -10 -61 14Z"));
    });
    add("eye-"+suffix,tag+"白目",mid-80,eye-62,160,124,c=>{
      c.translate(80,62);c.scale(s,1);c.fillStyle="#fffdf9";
      c.fill(new Path2D("M-61 11 C-55 -47 30 -76 64 -18 Q64 43 10 47 Q-44 55 -61 11Z"));
    });
    add("iris-"+suffix,tag+"瞳",mid-40,eye-50,80,104,c=>{
      c.translate(40,50);c.scale(.82,1);
      const g=c.createLinearGradient(0,-46,0,46);g.addColorStop(0,ink);g.addColorStop(.54,wide?"#8d4242":"#206077");g.addColorStop(1,wide?"#ffd268":"#80e6db");
      c.fillStyle=g;c.strokeStyle=ink;c.lineWidth=3.6;
      c.beginPath();c.ellipse(0,0,43,46,0,0,2*Math.PI);c.fill();c.stroke();
      c.fillStyle="#281e36";c.beginPath();c.ellipse(0,-4,18,28,0,0,2*Math.PI);c.fill();
      c.fillStyle="#fff";for(const [x,y,r] of [[-13,-18,10],[13,23,4],[-25,-7,3]]){
        c.beginPath();c.arc(x,y,r,0,2*Math.PI);c.fill();
      }
    });
    add("lash-"+suffix,tag+"まつ毛",mid-96,eye-75,192,145,c=>{
      c.translate(96,75);c.scale(s,1);c.fillStyle=ink;
      c.fill(new Path2D("M-63 12 C-56 -47 -8 -60 29 -54 L32 -66 L38 -51 L60 -58 L54 -44 Q72 -32 90 -43 L70 -17 L80 -15 L62 -6 C47 -58 -41 -57 -63 12Z"));
      c.lineWidth=3;c.strokeStyle=ink;c.stroke(new Path2D("M61 7 Q52 39 25 44 M45 35 L55 38 M-39 -44 Q-13 -65 12 -62"));
    });
  }
  add("nose","鼻",385,eye+47,30,39,c=>{
    c.fillStyle="#ffffffbb";c.beginPath();c.ellipse(14,9,6,5,0,0,Math.PI*2);c.fill();
    c.strokeStyle="#ad655b";c.lineWidth=3;c.stroke(new Path2D("M11 21 L15 26"));
  });
  add("mouth","口",342,mouth-32,116,64,c=>{
    c.fillStyle="#8b374a";c.fill(new Path2D("M5 15 Q57 25 111 15 Q96 54 58 54 Q20 54 5 15Z"));
    c.fillStyle="#f28886";c.fill(new Path2D("M24 39 Q56 21 89 39 Q58 64 24 39Z"));
    c.fillStyle="#fff5e9";c.fill(new Path2D("M15 18 Q57 25 98 18 L92 24 Q57 27 22 24Z"));
  });
  hair("crown","頭頂部・分け目",c=>{
    // Paint the return of the cap behind the parting, including the
    // overlap that comes into view above the near ear on a downward turn.
    c.save();c.fillStyle=plum;
    c.fill(new Path2D("M-233 395 C-286 325 -321 104 -216 15 Q-150 -47 0 -57 Q150 -47 216 15 C321 104 286 325 233 395 Q215 204 0 170 Q-215 204 -233 395"));
    c.restore();
    const p=new Path2D("M-248 363 C-293 194 -231 -19 -30 -25 Q29 -34 68 -14 C242 0 297 214 235 375 Q223 286 184 242 Q95 153 -69 189 Q-209 202 -248 363Z");
    c.fill(p);c.stroke(p);
    c.fillStyle=plum;c.fill(new Path2D("M-256 309 Q-255 65 -69 30 Q-215 93 -256 309 M245 293 Q252 75 79 43 Q224 107 245 293"));
  });
  for(const sign of [-1,1]){
    const right=(wide?-sign:sign)<0;
    hair(right?"side-hair-r":"side-hair-l",right?"横髪・右":"横髪・左",c=>{
      c.scale(sign,1);
      const p=new Path2D("M74 51 C218 60 274 204 251 383 C242 473 246 534 155 615 Q200 550 198 499 Q187 526 168 539 C214 439 170 317 186 243 Q178 131 74 51Z");
      c.fill(p);c.stroke(p);
      c.fillStyle=base;c.fill(new Path2D("M219 319 Q242 409 204 527 Q226 494 235 449 Q226 544 184 581 C243 530 259 337 219 319"));
      c.fillStyle=shine;c.fill(new Path2D("M221 233 Q257 313 228 388 Q238 335 221 233 M229 475 Q225 519 193 554 Q219 516 229 475"));
      c.fillStyle=wide?"#ffc69099":"#d1cdff99";
      c.fill(new Path2D("M220 218 Q245 246 241 300 L234 284 L233 304 Q229 246 220 218"));
    });
  }
  hair("fringe","前髪・中央",c=>{
    const p=new Path2D("M-241 240 C-222 82 -120 24 -41 25 C91 -4 237 95 236 283 Q241 358 207 395 Q199 296 125 233 Q151 270 149 314 Q44 264 -15 167 Q-1 258 69 300 Q-9 280 -52 206 Q-47 290 -4 349 Q-101 316 -111 238 Q-123 298 -188 349 L-176 310 Q-205 343 -215 411 Q-259 363 -241 240Z");
    c.fill(p);c.stroke(p);
    c.fillStyle=base;
    c.fill(new Path2D("M-106 96 Q-204 227 -208 310 Q-205 191 -106 96 M-73 64 Q-120 156 -91 252 Q-142 146 -73 64 M-36 87 Q9 131 62 216 Q-8 153 -36 87 M64 71 Q194 133 204 244 Q166 127 64 71"));
    c.fillStyle=wide?"#ffce9a99":"#cbc7fa99";
    c.fill(new Path2D("M-204 143 Q-172 113 -110 103 L-145 126 L-126 123 Q-158 141 -204 143 M-92 103 L-67 97 L-77 111 L-100 117Z M-16 98 Q72 83 134 125 Q90 111 82 118 L86 124 Q18 105 -16 98"));
  });
  return rig;
}
