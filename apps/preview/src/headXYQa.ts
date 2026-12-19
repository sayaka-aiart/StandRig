// SPDX-License-Identifier: Apache-2.0
import { defaultHeadXYJumpPx, projectHeadXYMeshes, headXYExpressions, MAX_HEAD_EXPRESSIONS, type HeadXYAudit, type HeadXYIssue, type HeadXYRequest } from "@standrig/core/headXYQa";
import { defaultParameterValues, parameterDefinitionsForRig } from "@standrig/core/parameters";
import type { ParameterValues, RigDocument } from "@standrig/core/types";
import { RigRuntime } from "@standrig/runtime/renderer";
import "./headXYQa.css";

const names: Record<string,string> = {
  neutral:"標準", blink:"閉眼", "blink-open":"閉眼＋開口", "wink-left":"左目を閉じる", "wink-right":"右目を閉じる",
  "mouth-open":"口を開く", smile:"笑顔"
};
function label(id:string, rig:RigDocument):string {
  if (id.startsWith("half:")) return label(id.slice(5),rig) + " 50%";
  if (id.startsWith("arkit-")) return "ARKit " + names[id.slice(6)];
  if (id.startsWith("viseme:")) return "口形 " + id.slice(7);
  if (id.startsWith("expression:")) return rig.facialPresets?.expressions.find(e=>e.id===id.slice(11))?.name ?? id;
  return names[id] ?? id;
}
const format = (x:number) => String(+x.toFixed(3));
const reasons = {inverted:"反転", degenerate:"つぶれ", compression:"圧縮", stretch:"伸び", anisotropy:"縦横の歪み"};

export function openHeadXYQa(source:RigDocument, options:{current?:ParameterValues; generatedIds?:string[]} = {}) {
  const dialog = document.createElement("dialog");
  dialog.className = "xy-qa";
  dialog.innerHTML = `
    <div class="xy-title"><h2>頭部XY・表情の検査</h2><button type="button" data-close>閉じる</button></div>
    <p class="xy-description"></p>
    <div class="xy-fields">
      <label>対象<select data-parts></select></label>
      <label>標準と比べる表情<select data-pose></select></label>
      <label>検査の細かさ<select data-grid><option value="9">9 × 9</option><option value="17" selected>17 × 17</option><option value="33">33 × 33</option></select></label>
      <label>急変の下限（px）<input data-limit type="number" min="0.01" step="any" required></label>
    </div>
    <label class="xy-half"><input type="checkbox" data-half> 表情の途中（50%）も検査する</label>
    <div class="xy-run"><button type="button" data-start>検査を開始</button><progress hidden></progress></div>
    <p data-result role="status" aria-live="polite"></p>
    <div data-view hidden>
      <label>検出箇所（パーツを1つ指定すると角度別に表示）<select data-issue></select></label>
      <p data-detail></p>
      <div class="xy-frames"></div>
      <div class="xy-marker">
        <label><input type="checkbox" checked data-marker>検出箇所</label>
        <label><input type="checkbox" checked data-gridlines>メッシュ</label>
        <label>拡大<input type="range" min="1" max="8" step=".5" value="3" data-zoom></label>
      </div>
    </div>
    <p class="xy-hint">急変は、一定の角度刻みで頂点の移動量や向きが大きく変わる箇所です。検査は物理を止めて行い、モデルや再生中の姿勢は変更しません。</p>`;
  const find = <T extends HTMLElement = HTMLElement>(s:string) => dialog.querySelector<T>(s)!;
  const parts = find<HTMLSelectElement>("[data-parts]"), pose = find<HTMLSelectElement>("[data-pose]");
  const grid = find<HTMLSelectElement>("[data-grid]"), limit = find<HTMLInputElement>("[data-limit]");
  const half = find<HTMLInputElement>("[data-half]");
  const start = find<HTMLButtonElement>("[data-start]"), progress = find<HTMLProgressElement>("progress");
  const result = find("[data-result]"), view = find("[data-view]"), issues = find<HTMLSelectElement>("[data-issue]");
  const frames = find(".xy-frames"), marker = find<HTMLInputElement>("[data-marker]");
  const wire = find<HTMLInputElement>("[data-gridlines]"), zoom = find<HTMLInputElement>("[data-zoom]");
  // The head tool only bakes this range. The main editor also supports wider existing keys.
  const parameters = parameterDefinitionsForRig(source).map(p=>{
    if (options.generatedIds && (p.id==="ParamAngleX" || p.id==="ParamAngleY")) {
      const bound = p.id==="ParamAngleX" ? 40 : 30;
      return {...p,min:-bound,max:bound};
    }
    return p;
  });
  const rig = {...source, parameters, physics:{...source.physics,enabled:false}};
  const meshes = rig.parts.filter(p=>p.kind==="image" && p.artMesh?.enabled &&
    (!options.generatedIds || options.generatedIds.includes(p.id)));
  const defaults = defaultParameterValues(rig);
  limit.valueAsNumber = defaultHeadXYJumpPx(rig);
  const poses = headXYExpressions(rig);
  const desc = ["ParamAngleX","ParamAngleY"].map(id=>{
    const p = parameters.find(p=>p.id===id)!;
    return id.slice(-1)+" "+format(p.min)+"° 〜 "+format(p.max)+"°";
  });
  find(".xy-description").textContent = rig.name + "　" + desc.join("　") + "　水平・垂直・斜めの両方向を検査します。";
  parts.add(new Option((options.generatedIds ? "生成対象" : "全メッシュ") + "（"+meshes.length+"）",""));
  for (const p of meshes) parts.add(new Option(p.name+"  ["+p.id+"]",p.id));
  const automatic = Math.min(poses.length,MAX_HEAD_EXPRESSIONS);
  if (automatic) pose.add(new Option("自動（"+automatic+"種類"+(poses.length>automatic?"／全"+poses.length+"種類":"")+"）","auto"));
  pose.add(new Option("標準のみ","base"));
  const current = options.current;
  const values: ParameterValues = {};
  if (current) for (const p of parameters) {
    const v = current[p.id];
    if (!["ParamAngleX","ParamAngleY"].includes(p.id) && Number.isFinite(v) && v!==p.default)
      values[p.id] = Math.min(p.max,Math.max(p.min,v));
  }
  if (Object.keys(values).length) pose.add(new Option("現在のパラメータ（XY以外）","current"));
  poses.forEach((p,i)=>pose.add(new Option(label(p.id,rig),String(i))));
  const updateHalf = () => { half.parentElement!.hidden = pose.value==="base"; };
  updateHalf();
  pose.onchange=updateHalf;
  if (!meshes.length) {
    result.textContent="検査できるアートメッシュがありません。";
    start.disabled=true;
  } else if (!automatic) result.textContent="自動選択できる表情がないため、標準の姿勢で検査できます。";

  let worker:Worker|undefined, runtime:RigRuntime|undefined, report:HeadXYAudit|undefined;
  let loaded:Promise<void>|undefined;
  function stop() {
    worker?.terminate(); worker=undefined;
    progress.hidden=true;
    start.textContent="検査を開始";
    for(const c of [parts,pose,grid,limit,half]) c.disabled=false;
  }
  function reset() {
    report=undefined; view.hidden=true;
    frames.replaceChildren(); issues.replaceChildren(); result.textContent="";
  }
  for(const c of [parts,pose,grid,limit,half]) c.oninput=reset;
  function comparisonFrames(issue:HeadXYIssue) {
    const sequence = issue.points.map((p,i)=>({
      p, base:false, caption:issue.kind==="jump" ? ["直前","検出","直後"][i] : label(issue.expressionId,rig)
    }));
    if (issue.kind==="distortion" && issue.expressionId!=="neutral")
      sequence.unshift({p:issue.points[0],base:true,caption:"標準"});
    return sequence;
  }
  function draw() {
    if (!runtime || !report || !dialog.open || view.hidden) return;
    const issue = report.findings[issues.selectedIndex];
    const params = report.expressions.find(e=>e.id===issue.expressionId)!.values;
    const mid = issue.points[Math.floor(issue.points.length/2)];
    const span = Math.max(Math.max(rig.stage.width,rig.stage.height)/zoom.valueAsNumber,
      ...issue.points.map(p=>3*Math.hypot(p.stageX-mid.stageX,p.stageY-mid.stageY)));
    const stageRect = {x:mid.stageX-span/2,y:mid.stageY-span/2,width:span,height:span};
    const part=rig.parts.find(t=>t.id===issue.partId)!;
    const sequence=comparisonFrames(issue);
    for(const [i,canvas] of Array.from(frames.querySelectorAll("canvas")).entries()) {
      const {p,base}=sequence[i];
      const sample={...defaults,...(base?{}:params),ParamAngleX:p.x,ParamAngleY:p.y};
      runtime.render(canvas,sample,{stageRect,fitPadding:0,transparent:true});
      const ctx=canvas.getContext("2d")!;
      const k = Math.min(canvas.width,canvas.height)/span;
      if (wire.checked || (marker.checked && issue.kind==="distortion")) {
        const coords=projectHeadXYMeshes(rig,[part],sample).mesh.get(part.id);
        if (!coords) continue;
        const indices=part.artMesh!.triangles;
        const triangle = (j:number) => {
          const a=2*indices[j], b=2*indices[j+1], c=2*indices[j+2];
          ctx.moveTo(coords[a],coords[a+1]);
          ctx.lineTo(coords[b],coords[b+1]);
          ctx.lineTo(coords[c],coords[c+1]);
          ctx.closePath();
        };
        ctx.save();
        ctx.setTransform(k,0,0,k,canvas.width/2-mid.stageX*k,canvas.height/2-mid.stageY*k);
        if (wire.checked) {
          ctx.strokeStyle="rgba(85,222,244,.72)";
          ctx.lineWidth=canvas.width*.003/k;
          ctx.beginPath();
          for(let j=0;j<indices.length;j+=3) triangle(j);
          ctx.stroke();
        }
        if (marker.checked && issue.kind==="distortion") {
          ctx.beginPath();
          triangle(3*issue.triangleIndex!);
          ctx.fillStyle="#ffcd6b80";ctx.fill();
          ctx.lineWidth=canvas.width*.015/k;ctx.strokeStyle="#191326";ctx.stroke();
          ctx.lineWidth=canvas.width*.008/k;ctx.strokeStyle="#ffcd6b";ctx.stroke();
        }
        ctx.restore();
      }
      if(marker.checked && issue.kind==="jump") {
        ctx.save(); ctx.resetTransform();
        ctx.beginPath();
        ctx.arc(canvas.width/2+(p.stageX-mid.stageX)*k,canvas.height/2+(p.stageY-mid.stageY)*k,canvas.width*.038,0,Math.PI*2);
        ctx.lineWidth=canvas.width*.013;ctx.strokeStyle="#191326";ctx.stroke();
        ctx.lineWidth=canvas.width*.007;ctx.strokeStyle="#ffcd6b";ctx.stroke();ctx.restore();
      }
    }
  }

  function showFinding() {
    const issue = report!.findings[issues.selectedIndex];
    const caption = issue.kind==="jump"
      ? "前後の移動の差 " + issue.changePx!.toFixed(2)+" px"
      : "三角形 "+issue.triangleIndex+" の"+reasons[issue.reason!];
    find("[data-detail]").textContent=caption+"　"+issue.partName+" ["+issue.partId+"]　頂点 "+issue.vertexId;
    frames.replaceChildren();
    for (const {p,caption} of comparisonFrames(issue)) {
      const figure=document.createElement("figure"), text=document.createElement("figcaption");
      text.textContent=caption+"　X "+format(p.x)+"°　Y "+format(p.y)+"°";
      figure.append(document.createElement("canvas"),text);
      frames.append(figure);
    }
    if (!runtime) {
      // RigRuntime prepares key order in place. Keep the editor's keys untouched.
      runtime=new RigRuntime({...structuredClone({...rig,assets:[]}),assets:rig.assets},{cacheEvaluation:true});
      loaded=runtime.loadAssets();
    }
    loaded!.then(draw).catch(error=>{find("[data-detail]").textContent="表示できませんでした。"+String(error);});
  }
  function display(a:HeadXYAudit) {
    report=a;
    const omitted=(a.omittedExpressions?"　自動選択外 "+a.omittedExpressions+"種類は個別に検査できます。":"")+
      (a.omittedFindings?"　上位"+a.findings.length+"件を表示（ほか"+a.omittedFindings+"件）。":"");
    result.textContent=(a.pass?"検出なし":"要確認")+"　"+a.poseCount+"姿勢・"+a.checkedParts+"/"+a.partCount+
      "パーツ　急変候補 "+a.jumpPartCount+"パーツ／歪み "+a.distortionCount+"姿勢"+omitted;
    if(!a.findings.length) return;
    for(const f of a.findings) {
      const p=f.points[Math.floor(f.points.length/2)];
      issues.add(new Option([f.kind==="jump"?"急変 "+f.changePx!.toFixed(1)+" px":"歪み",f.partName,label(f.expressionId,rig),
        "X "+format(p.x)+"°　Y "+format(p.y)+"°"].join("　")));
    }
    view.hidden=false;
    showFinding();
  }
  issues.onchange=showFinding;
  marker.onchange=wire.onchange=zoom.oninput=draw;
  const resize=new ResizeObserver(()=>{ if (runtime) loaded?.then(draw).catch(()=>{}); });
  resize.observe(frames);
  start.onclick=()=>{
    if (worker) { stop(); result.textContent="検査を中止しました。"; return; }
    if (!limit.reportValidity()) return;
    reset();
    const request:HeadXYRequest = {samples:Number(grid.value) as 9|17|33,minJumpPx:limit.valueAsNumber,
      includeHalf:half.checked && pose.value!=="base",
      partIds:parts.value?[parts.value]:options.generatedIds?meshes.map(p=>p.id):undefined,
      expressions:pose.value==="base"?[]:pose.value==="auto"?undefined:pose.value==="current"?[{id:"現在のパラメータ",values}]:[poses[Number(pose.value)]]};
    for(const c of [parts,pose,grid,limit,half]) c.disabled=true;
    start.textContent="検査を中止";
    result.textContent="メッシュを検査中…";
    progress.hidden=false; progress.value=0;
    try {
      const job = new Worker(new URL("./headXYWorker.ts",import.meta.url),{type:"module"});
      worker=job;
      job.onmessage=({data})=>{
        if (worker!==job) return;
        if (data.total) {
          progress.max=data.total;progress.value=data.done;
          result.textContent="検査中　"+data.done+" / "+data.total+" 姿勢";
          return;
        }
        stop();
        if (data.error) result.textContent=data.error;
        else display(data.audit);
      };
      job.onerror=(ev)=>{if (worker===job) {stop();result.textContent="検査に失敗しました。"+ev.message;}};
      job.postMessage({rig:{...rig,assets:rig.assets.map(a=>({...a,src:""}))},request});
    } catch(error) {stop();result.textContent=String(error);}
  };
  find("[data-close]").onclick=()=>dialog.close();
  dialog.onclose=()=>{stop();resize.disconnect();runtime?.dispose();dialog.remove();};
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
