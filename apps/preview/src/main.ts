import {spatialPreview} from "./spatialPreview";
import { faceBounds } from "./head/focus";
import { referenceComparison } from './referenceComparison';
import { PoseInput } from './poseInput';
import { createParameterControls } from './parameterControls';
import { missingARKitOperations } from './arkitParameters';
import { playbackEvents } from './playbackEvents.js';
import { jsonRequest } from '@standrig/core/httpTransport';
import { isModelBundleVersion, packModelBundle } from '@standrig/core/bundle';
import { activeVisemeBank } from '@standrig/core/motionSync';
import type { VisemeId } from '@standrig/core/facialTypes';
import { createFacialPanel } from './facialPanel';
import { parseModelFile } from './modelFile';
import './styles.css';
import { openHeadXYQa } from './headXYQa';
import { createRigFromPsdFile } from '@standrig/core/importers';
import { fetchRigDocument, downloadRigDocument } from '@standrig/core/io';
import { version } from '../package.json';
import { StandRigPlayer, type PlaybackSnapshot } from '@standrig/runtime';
import { facePitchUpSign, mouthOpenParameterForRig, parameterDefinitionsForRig, previewParameterValuesForRig } from '@standrig/core/parameters';
import type { ParameterValues, RigDocument } from '@standrig/core/types';

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
<header><div><span class="eyebrow">AI MODELING WORKSPACE · v${version}</span><h1>StandRig <span>Modeling & Playback</span></h1></div><a id="player-link" href="/player" target="_blank" class="badge">再生画面を開く ↗</a></header>
<main><section class="stage-panel"><div class="stage-heading"><h2 id="model-name">読み込み中…</h2><button id="reload">再読み込み</button></div><div class="motion-controls"><label>描画 <select id="renderer" aria-label="描画方式"><option value="canvas">標準</option><option value="webgl">GPU（試験版）</option></select></label><span id="renderer-status" role="status"></span><label>動作デモ <select id="demo-mode" aria-label="動作デモの種類"><option value="showcase-active">Showcase — Fast &amp; Wide</option><option value="mouse-expression">Mouse + Expressions</option></select></label><button id="demo" aria-pressed="false" disabled>デモを開始</button><p id="demo-status" role="status">モデルを読み込んでください。</p></div><div class="canvas-wrap"><canvas width="800" height="900" aria-label="モデルプレビュー"></canvas><div id="empty"><b>素材から、動くモデルへ。</b><p>パーツ分け済みPSDを読み込んで始めます。</p></div></div><p class="caption">動作デモはこの画面と「再生画面」に反映されます。パラメータ操作はモデルの保存内容を変更しません。</p></section>
<aside><section><h2>Cubism Bridge</h2><p>設定方法: docs/CUBISM-BRIDGE.md</p><button id="bridge-check">接続状態を確認</button><pre id="bridge-status" role="status">未確認</pre></section><section><h2>素材を読み込む</h2><p>対応素材：パーツ分け済みPSD。読み込み前のモデルは自動でチェックポイントに保存します。</p><label class="file-label">PSDを選択<input id="files" type="file" accept=".psd"></label><p id="selection">ファイル未選択</p><button id="import" class="primary" disabled>PSDを読み込む</button><button id="export">モデルJSONを書き出す</button><button id="export-portable">画像込みモデルを書き出す（.srig）</button><p>別アプリへの持ち出しには「画像込み」を使用します。保存済みのモデルとパーツ画像を1ファイルにまとめます。PSDは不要です。</p><button id="sample">サンプルを試す</button></section>
<section><h2>AIへ渡す入口</h2><code id="api-url"></code><p>MCP接続の設定は <b>docs/MCP.md</b>、操作手順は <b>AI_OPERATING_GUIDE.md</b> を参照してください。</p><button id="qa">数値QAを実行</button><button id="head-qa" disabled>頭部XY・表情を検査</button><pre id="status" role="status" aria-live="polite">起動中…</pre></section>
<section><div class="stage-heading"><h2>姿勢・再生</h2><button id="reset">初期値</button></div><button id="play">再生</button> <button id="pause">一時停止</button><div id="params"></div></section><section id="motion-panel"><h2>モーション</h2><p>StandRigモーションJSONを読み込みます。</p><label class="file-label">モーションJSONを選択<input id="motion-file" type="file" accept=".json"></label><p id="motion-status" role="status">未読込</p><button id="motion-play" disabled>モーション再生</button><button id="motion-pause" disabled>モーション一時停止</button><button id="motion-stop" disabled>モーション停止</button><label>再生位置 <input id="motion-time" aria-label="モーション再生位置" type="range" min="0" max="1" step="0.01" value="0" disabled></label><label>速度 <input id="motion-speed" aria-label="モーション速度" type="number" min="0.1" max="4" step="0.1" value="1" disabled></label><label><input id="motion-loop" type="checkbox" disabled>ループ</label><button id="motion-export" disabled>モーションJSONを書き出す</button></section></aside></main>`;
const canvas = document.querySelector('canvas')!;
const status = document.querySelector<HTMLPreElement>('#status')!;
const filesInput = document.querySelector<HTMLInputElement>('#files')!;
const importButton = document.querySelector<HTMLButtonElement>('#import')!;
const sampleButton = document.querySelector<HTMLButtonElement>('#sample')!;
const modelImport = document.createElement('div');
modelImport.innerHTML = `<label class="file-label">モデルを選択（.srig / .json）<input id="model-file" type="file" accept=".srig,.json,application/json"></label><p id="model-selection">ファイル未選択</p><button id="model-import" disabled>モデルを読み込む</button><p>画像込みモデル（.srig）・既存の画像込みJSON・rig.json・StandRig bundleに対応します。通常のrig.jsonは参照画像がこのStandRig環境に必要です。読み込み前のモデルは自動保存します。</p>`;
document.querySelector('#export')!.before(modelImport);
const modelFile = document.querySelector<HTMLInputElement>('#model-file')!;
const modelImportButton = document.querySelector<HTMLButtonElement>('#model-import')!;
const qaButton = document.querySelector<HTMLButtonElement>('#qa')!;
const headQaButton = document.querySelector<HTMLButtonElement>('#head-qa')!;
let headQaDialog: HTMLDialogElement | undefined;
headQaButton.onclick = () => { headQaDialog = openHeadXYQa(rig,{current:values}); };
let rig: RigDocument;
let runtime: StandRigPlayer;
const previewZoomControls = document.createElement('div');
const headTool = document.createElement('a');
headTool.href = '/head.html';
headTool.className = 'badge';
headTool.target = '_blank';
headTool.rel = 'noopener';
headTool.textContent = '汎用3Dヘッドで頭部XYを作る ↗';
document.querySelector('#player-link')!.before(headTool);
previewZoomControls.className = 'preview-zoom';
previewZoomControls.setAttribute('role', 'group');
previewZoomControls.setAttribute('aria-label', 'プレビューの表示倍率');
previewZoomControls.innerHTML = `
  <p id="preview-view-hint" hidden>ホイールでズーム<span id="preview-pan-hint" hidden> ・ ドラッグで移動</span></p>
  <div class="preview-zoom-buttons">
    <button type="button" id="preview-head" hidden>顔を拡大</button>
    <button type="button" id="preview-zoom-out" aria-label="プレビューを縮小" disabled>−</button>
    <button type="button" id="preview-zoom-reset" title="全体表示に戻す" disabled>100%</button>
    <button type="button" id="preview-zoom-in" aria-label="プレビューを拡大" disabled>+</button>
  </div>
`;
canvas.parentElement!.after(previewZoomControls);
const updateSpatialPreview=spatialPreview(previewZoomControls);
const resetComparison=referenceComparison(canvas,previewZoomControls);
const previewZoomOut = document.querySelector<HTMLButtonElement>('#preview-zoom-out')!;
const previewZoomReset = document.querySelector<HTMLButtonElement>('#preview-zoom-reset')!;
const previewHead = document.querySelector<HTMLButtonElement>('#preview-head')!;
let headBounds: ReturnType<typeof faceBounds>;
function focusHead() {
  if (!headBounds) return;
  const { width, height } = canvas.getBoundingClientRect();
  const scale = Math.min((width - 36) / rig.stage.width, (height - 36) / rig.stage.height);
  if (!(scale > 0)) return;
  const target = Math.min(width * .67 / headBounds.width, height * .72 / headBounds.height);
  const zoom = clampPreviewZoom(Math.max(100, Math.round(100 * target / scale)));
  previewPanX = (rig.stage.width / 2 - headBounds.x) * scale * zoom / 100;
  previewPanY = (rig.stage.height / 2 - headBounds.y) * scale * zoom / 100;
  setPreviewZoom(zoom);
}
previewHead.onclick = focusHead;
const previewZoomIn = document.querySelector<HTMLButtonElement>('#preview-zoom-in')!;
const previewViewHint = document.querySelector<HTMLElement>('#preview-view-hint')!;
const previewPanHint = document.querySelector<HTMLElement>('#preview-pan-hint')!;
const minPreviewZoom = 50;
const maxPreviewZoom = 500;
const previewZoomStep = 25;
const clampPreviewZoom = (percent: number) => Math.max(minPreviewZoom, Math.min(maxPreviewZoom, percent));
let previewZoom = 100;
let previewPanX = 0, previewPanY = 0;
let previewDrag: { pointerId: number; x: number; y: number } | undefined;
function applyPreviewView() {
  runtime.setView(previewZoom / 100, previewPanX, previewPanY);
}
function updatePreviewZoom() {
  const available = !!rig?.assets.length;
  previewZoomOut.disabled = !available || previewZoom === minPreviewZoom;
  previewZoomIn.disabled = !available || previewZoom === maxPreviewZoom;
  previewZoomReset.disabled = !available || (previewZoom === 100 && previewPanX === 0 && previewPanY === 0);
  previewZoomReset.textContent = `${previewZoom}%`;
  previewZoomReset.setAttribute('aria-label', `現在 ${previewZoom}%。全体表示に戻す`);
  previewViewHint.hidden = !available;
  previewPanHint.hidden = previewZoom <= 100;
  canvas.classList.toggle('can-pan', available && !previewPanHint.hidden);
}
function setPreviewZoom(percent: number) {
  previewZoom = clampPreviewZoom(percent);
  if (previewZoom <= 100) {
    endPreviewDrag();
    previewPanX = previewPanY = 0;
  }
  updatePreviewZoom();
  applyPreviewView();
}
previewZoomOut.onclick = () => setPreviewZoom(previewZoom - previewZoomStep);
previewZoomIn.onclick = () => setPreviewZoom(previewZoom + previewZoomStep);
previewZoomReset.onclick = () => setPreviewZoom(100);
canvas.addEventListener('wheel', event => {
  if (!rig?.assets.length || !event.deltaY || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  const next = clampPreviewZoom(previewZoom - Math.sign(event.deltaY) * previewZoomStep);
  if (previewDrag || next === previewZoom) return;
  const pan = runtime.zoomAt(next / 100, event.clientX, event.clientY);
  previewZoom = next;
  previewPanX = pan.panX;
  previewPanY = pan.panY;
  updatePreviewZoom();
}, { passive: false });

const rendererSelect = document.querySelector<HTMLSelectElement>('#renderer')!;
rendererSelect.value = new URLSearchParams(location.search).get('renderer') === 'webgl' ? 'webgl' : 'canvas';
function applyRenderer() {
  const mode = rendererSelect.value === 'webgl' ? 'webgl' : 'canvas';
  runtime?.setRenderer(mode);
  document.querySelector<HTMLAnchorElement>('#player-link')!.href = mode === 'webgl' ? '/player?renderer=webgl' : '/player';
}
rendererSelect.onchange = applyRenderer;
setInterval(() => {
  const state = runtime?.rendererStatus;
  const text = rendererSelect.value !== 'webgl' ? '' : state?.status === 'ready' ? 'GPU描画中（画質検証中）' : '標準描画で代替中';
  const label = document.querySelector('#renderer-status')!;
  if (label.textContent !== text) label.textContent = text;
}, 1000);

let values: ParameterValues;
let importing = false;
let modelVersion = -1;
let physicsEpoch: number | undefined;
let sessionId: string | undefined;
let latest: PlaybackSnapshot | undefined;
let reloadQueue = Promise.resolve();
let inputSequence = 0;
const inputSource = 'preview_' + crypto.randomUUID().replaceAll('-', '');
let visemeParameters = new Set<string>();
function acceptPlayback(reply: unknown) {
  const state = (reply as { playback: PlaybackSnapshot }).playback;
  if (state.sessionId === latest?.sessionId && state.modelVersion === latest?.modelVersion && state.revision >= latest.revision) latest = state;
  applyState();
}
const poseInput = new PoseInput(
  input => 'id' in input
    ? post('/api/playback/facial', { action: 'viseme', id: input.id })
    : post('/api/playback/parameters', { source: inputSource, sequence: ++inputSequence, ...input, expectedSessionId: sessionId, expectedModelVersion: modelVersion }),
  acceptPlayback,
  error => { report(error); applyState(); }
);
const demoButton = document.querySelector<HTMLButtonElement>('#demo')!;
const demoMode = document.querySelector<HTMLSelectElement>('#demo-mode')!;
demoButton.onclick = () => { void post('/api/playback/control', { command: latest?.demo?.active ? 'demo-stop' : 'demo-start', mode: demoMode.value }).catch(report); };
demoMode.onchange = () => { if (latest?.demo?.active) void post('/api/playback/control', { command: 'demo-start', mode: demoMode.value }).catch(report); };
let pointerPending: { x: number; y: number } | undefined;
let pointerSending = false;
function movePreviewDrag(event: PointerEvent) {
  if (previewDrag?.pointerId !== event.pointerId) return;
  const { width, height } = canvas.getBoundingClientRect();
  // Match the renderer's bounds so turning back at an edge moves immediately.
  previewPanX = Math.max(-2 * width, Math.min(2 * width, previewPanX + event.clientX - previewDrag.x));
  previewPanY = Math.max(-2 * height, Math.min(2 * height, previewPanY + event.clientY - previewDrag.y));
  previewDrag.x = event.clientX;
  previewDrag.y = event.clientY;
  applyPreviewView();
}
function endPreviewDrag(event?: PointerEvent) {
  const drag = previewDrag;
  if (!drag || (event && event.pointerId !== drag.pointerId)) return;
  previewDrag = undefined;
  canvas.classList.remove('is-panning');
  if (canvas.hasPointerCapture(drag.pointerId)) canvas.releasePointerCapture(drag.pointerId);
}
canvas.onpointerdown = event => {
  if (previewZoom <= 100 || !rig?.assets.length || previewDrag || !event.isPrimary || event.button !== 0) return;
  event.preventDefault();
  canvas.setPointerCapture(event.pointerId);
  previewDrag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  canvas.classList.add('is-panning');
  pointerPending = undefined;
};
canvas.onpointerup = event => {
  movePreviewDrag(event);
  endPreviewDrag(event);
};
canvas.onpointercancel = endPreviewDrag;
canvas.onlostpointercapture = endPreviewDrag;
canvas.onpointermove = event => {
  if (previewDrag) {
    movePreviewDrag(event);
    return;
  }
  if (!latest?.demo?.active || latest.demo.mode !== 'mouse-expression') return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  pointerPending = { x: Math.max(-1, Math.min(1, (event.clientX - rect.left) / rect.width * 2 - 1)), y: Math.max(-1, Math.min(1, (event.clientY - rect.top) / rect.height * 2 - 1)) };
};
canvas.onpointerleave = () => { if (!previewDrag) pointerPending = { x: 0, y: 0 }; };
const pointerTimer = setInterval(() => {
  if (pointerSending || !pointerPending) return;
  const pointer = pointerPending; pointerPending = undefined;
  if (!latest?.demo?.active || latest.demo.mode !== 'mouse-expression') return;
  pointerSending = true;
  void post('/api/playback/control', { command: 'demo-pointer', ...pointer }).catch(report).finally(() => { pointerSending = false; });
}, 50);
document.querySelector('#api-url')!.textContent = `${location.origin}/api/context`;
function report(error: unknown) { status.textContent = error instanceof Error ? error.message : String(error); }
let renderFrame: number | undefined;
function render() {
  if (renderFrame !== undefined) return;
  renderFrame = requestAnimationFrame(() => { renderFrame = undefined; if (runtime && values) runtime.setParameters(values); });
}
new ResizeObserver(render).observe(canvas.parentElement!);
async function post(url: string, body: unknown) {
  if (url === '/api/modeling/transaction') {
    const request = await jsonRequest(body);
    const response = await fetch('/api/modeling/jobs',{method:'POST',...request,headers:{...request.headers,'idempotency-key':crypto.randomUUID()}});
    const accepted = await response.json();
    if([404,405].includes(response.status)||response.status===403&&accepted.error==='legacy_write_api_disabled') {
      const legacy=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),result=await legacy.json();if(!legacy.ok||result.ok===false)throw Error(JSON.stringify(result));return result;
    }
    if (!response.ok || !accepted.ok) throw Error(JSON.stringify(accepted));
    const cancel=document.createElement('button');cancel.textContent='処理を中断';status.after(cancel);
    cancel.onclick=()=>{cancel.disabled=true;void fetch(`/api/modeling/jobs/${accepted.job.id}`,{method:'DELETE'}).then(async r=>{if(!r.ok)status.textContent=(await r.json()).error??'保存が始まっているため中断できません。';}).catch(report);};
    let delay=500;
    try { for (;;) {
      await new Promise(resolve=>setTimeout(resolve,delay));
      let reply:Response;
      try{reply=await fetch(`/api/modeling/jobs/${accepted.job.id}`,{cache:'no-store'});}catch{delay=Math.min(5000,delay*2);status.textContent='処理結果への接続を確認しています…';continue;}
      if(reply.status>=500){delay=Math.min(5000,delay*2);continue;}delay=500;
      const {job,error}=await reply.json();if(!reply.ok)throw Error(error??'処理の状態を確認できません。保存済みモデルを確認してください。');
      if(job.status==='completed') { if(job.result?.ok===false)throw Error(JSON.stringify(job.result));if(job.error?.playbackReload)throw Error('モデルは保存済みですが、再生サービスの更新に失敗しました。StandRigを再起動してください。');return job.result; }
      if(job.status==='cancelled')throw Error('処理を中断しました。');
      if(job.status==='failed')throw Error(JSON.stringify(job.error??job.status));
      cancel.disabled=job.progress.stage==='committing';
      status.textContent=job.progress.stage==='qa'?`モデルを検査しています… ${job.progress.completed??0}/${job.progress.total??0}`:'モデルを処理しています…';
    }}finally{cancel.remove();}
  }
  const response = await fetch(url, { method: 'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok || result.ok === false) throw new Error(JSON.stringify(result));
  return result;
}
function changePose(patch: ParameterValues, clearViseme = Object.keys(patch).some(id => visemeParameters.has(id))) {
  if (latest?.sessionId !== sessionId || latest?.modelVersion !== modelVersion) return;
  Object.assign(values, patch);
  render();
  poseInput.enqueue(patch, clearViseme);
}
function previewViseme(id: VisemeId) {
  if (latest?.sessionId === sessionId && latest?.modelVersion === modelVersion) poseInput.enqueueViseme(id);
}
function previewInitialViseme(patch: ParameterValues) {
  changePose(patch, true);
  parameterControls.update();
}
const facialPanel = createFacialPanel({rig:()=>rig,values:()=>values,state:()=>latest,post,reload,report,previewViseme});
const parameterControls = createParameterControls(document.querySelector<HTMLElement>('#params')!, {
  values: () => values ?? {},
  change: changePose,
  previewViseme,
  previewInitialViseme,
  editViseme: facialPanel.editViseme,
  canAddARKit: () => !!rig?.assets.length && missingARKitOperations(rig.parameters).length > 0,
  addARKit: async () => {
    const model = rig;
    const operations = missingARKitOperations(model.parameters);
    if (!operations.length) return;
    const response = await fetch('/api/context', { cache: 'no-store' });
    const { context } = await response.json();
    if (!response.ok || !context?.revision || rig !== model || modelVersion !== latest?.modelVersion || sessionId !== latest?.sessionId)
      throw Error('モデルの変更を検出しました。現在のモデルを確認してください。');
    const transaction = { expectedRevision: context.revision, operations,
      qa: { poses: ['neutral'], regions: ['full'], width: 240, height: 240, physics: false } };
    await post('/api/modeling/transaction', { ...transaction, commit: false });
    await post('/api/modeling/transaction', { ...transaction, commit: true });
    await reload();
  },
  report
});
function parameters() {
  const visemes = activeVisemeBank(rig.facialPresets, rig);
  visemeParameters = new Set(visemes?.presets.flatMap(preset => Object.keys(preset.values)));
  parameterControls.load(parameterDefinitionsForRig(rig), rig.name, facePitchUpSign(rig), rig.assets.length ? {
    axes: ['ParamMouthForm', mouthOpenParameterForRig(rig)],
    visemes,
    imported: !!rig.facialPresets?.motionSync?.selectedId
  } : undefined);
}
function applyState() {
  if (!latest || !rig || modelVersion !== latest.modelVersion || sessionId !== latest.sessionId) return;
  if (physicsEpoch !== latest.physicsEpoch) { runtime.resetPhysics(); physicsEpoch = latest.physicsEpoch; }
  updateMotion();
  values = { ...latest.values, ...poseInput.optimistic };
  facialPanel.update();
  parameterControls.update();
  if (latest.playing && !runtime.playing) runtime.play(); else if (!latest.playing && runtime.playing) runtime.pause();
  const demo = latest.demo;
  const active = !!demo?.active;
  demoButton.disabled = !demo?.parameterIds.length;
  demoButton.textContent = active ? 'デモを停止' : 'デモを開始';
  demoButton.setAttribute('aria-pressed', String(active));
  if (active) demoMode.value = demo!.mode;
  canvas.classList.toggle('pointer-demo', active && demo?.mode === 'mouse-expression');
  document.querySelector('#demo-status')!.textContent = !demo?.parameterIds.length
    ? '動きの設定がありません。サンプルを試すか、AIでモデリングしてください。'
    : active ? (demo.mode === 'mouse-expression' ? 'プレビュー上でマウスを動かすと追従します。瞬き・ウィンク・口の動きは自動です。' : 'Showcase再生中：顔・体・視線・表情を自動で動かします。')
    : '開始前の姿勢は停止時に復元します。動きが設定された部位で確認できます。';
  render();
}
function reload() {
  reloadQueue = reloadQueue.catch(() => {}).then(async () => {
    const version = latest?.modelVersion ?? -1;
    const session = latest?.sessionId;
    headQaDialog?.close();
    headQaButton.disabled = true;
    rig = await fetchRigDocument(); values = previewParameterValuesForRig(rig);
    headTool.href = rig.assets.length ? '/head.html?model=current' : '/head.html';
    endPreviewDrag();
    runtime?.dispose();
    resetComparison();
    updateSpatialPreview(rig);
    runtime = new StandRigPlayer(canvas, rig);
    applyPreviewView();
    applyRenderer();
    await runtime.load();
    try { headBounds = faceBounds(rig); } catch { headBounds = undefined; }
    previewHead.hidden = !headBounds;
    if (new URLSearchParams(location.search).get('focus') === 'head') focusHead();
    updatePreviewZoom();
    modelVersion = version;
    sessionId = session; physicsEpoch = undefined;
    document.querySelector('#model-name')!.textContent = rig.name;
    document.querySelector<HTMLElement>('#empty')!.hidden = rig.assets.length > 0;
    headQaButton.disabled = qaButton.disabled = rig.assets.length === 0;
    parameters(); facialPanel.refresh(); applyState(); render();
    status.textContent = rig.assets.length ? `${rig.parts.length} parts / ${rig.assets.length} assets\n読み込み完了` : 'パーツ分け済みPSDを読み込むか、サンプルを試してください。';
  });
  return reloadQueue;
}
async function importModel(document: RigDocument) {
  const response = await fetch('/api/context');
  const {context} = await response.json();
  if (!response.ok || !context?.revision) throw new Error('Could not read the current model revision');
  return post('/api/modeling/transaction', {kind:'import',rig:document,expectedRevision:context.revision,commit:true,qa:{poses:['neutral'],regions:['full'],width:240,height:240,physics:false}});
}
function busy(value: boolean) { importing = value; importButton.disabled = value || !filesInput.files?.length; sampleButton.disabled = value; modelImportButton.disabled = value || !modelFile.files?.length; modelFile.disabled = value; filesInput.disabled = value; }
modelFile.onchange = () => { document.querySelector('#model-selection')!.textContent = modelFile.files?.[0]?.name ?? 'ファイル未選択'; busy(importing); };
modelImportButton.onclick = async () => {
  const file = modelFile.files?.[0];
  if (importing || !file) return;
  busy(true); status.textContent = 'モデルJSONと画像を検証して読み込んでいます…';
  try {
    const imported = parseModelFile(await file.text());
    await importModel(imported); await reload();
  } catch (error) { report(error); } finally { busy(false); }
};
filesInput.onchange = () => { document.querySelector('#selection')!.textContent = filesInput.files?.[0]?.name ?? 'ファイル未選択'; busy(importing); };
importButton.onclick = async () => {
  const files = Array.from(filesInput.files ?? []);
  if (importing || !files.length) return;
  busy(true); status.textContent = 'PSDを読み込んでいます…';
  try {
    if (files.length !== 1 || !/\.psd$/i.test(files[0].name)) throw new Error('パーツ分け済みPSDを1ファイル選択してください。');
    const imported = await createRigFromPsdFile(files[0]);
    await importModel(imported); await reload();
  } catch (error) { report(error); } finally { busy(false); }
};
sampleButton.onclick = async () => {
  if (importing) return;
  busy(true);
  try { const sample = await fetch('/api/sample').then(r => r.json()); await importModel(sample); await reload(); }
  catch (error) { report(error); } finally { busy(false); }
};
for (const command of ['play','pause','reset']) document.querySelector<HTMLButtonElement>('#' + command)!.onclick = () => { void post('/api/playback/control', { command }).catch(report); };
document.querySelector<HTMLButtonElement>('#reload')!.onclick = () => { void reload().catch(report); };
document.querySelector<HTMLButtonElement>('#export')!.onclick = () => { if (rig) downloadRigDocument(rig); };
const portableExport = document.querySelector<HTMLButtonElement>('#export-portable')!;
portableExport.onclick = async () => {
  if (importing || portableExport.disabled) return;
  portableExport.disabled = true;
  status.textContent = 'パーツ画像を含めて書き出しています…';
  try {
    const response = await fetch('/api/bundle', { cache: 'no-store' }).catch(() => {
      throw new Error('StandRigサーバーに接続できません。StandRigを起動し直してから、もう一度書き出してください。');
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      throw new Error(`モデルの書き出しに失敗しました (${response.status})${typeof detail?.error === 'string' ? ': ' + detail.error : ''}`);
    }
    const bundle = await response.json();
    if (bundle.format !== 'standrig-bundle' || !isModelBundleVersion(bundle.version) || !Array.isArray(bundle.rig?.parts) || !Array.isArray(bundle.rig?.assets)
      || !bundle.rig.assets.every((asset: {src?: string}) => typeof asset.src === 'string' && asset.src.startsWith('data:image/png;base64,'))) {
      throw new Error('画像込みモデルを取得できませんでした。PNG素材とモデルを確認してください。');
    }
    // Pretty-printing dense keyform grids can exceed the browser string limit.
    const url = URL.createObjectURL(new Blob([JSON.stringify(packModelBundle(bundle))], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'model.srig'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = '画像込みモデル（.srig）のダウンロードを開始しました。保存先はブラウザのダウンロード設定に従います。';
  } catch (error) { report(error); }
  finally { portableExport.disabled = false; }
};
qaButton.onclick = async () => {
  qaButton.disabled = true; status.textContent = '数値QAを実行しています…';
  try {
    const response = await fetch('/api/qa/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ poseSamples: [{ poseId: 'preview', values }], regions: ['full'], width: 240, height: 240, physics: false }) });
    status.textContent = JSON.stringify(await response.json(), null, 2);
  } catch (error) { report(error); } finally { qaButton.disabled = false; }
};
const motionFile = document.querySelector<HTMLInputElement>('#motion-file')!;
const motionTime = document.querySelector<HTMLInputElement>('#motion-time')!;
const motionSpeed = document.querySelector<HTMLInputElement>('#motion-speed')!;
const motionLoop = document.querySelector<HTMLInputElement>('#motion-loop')!;
function updateMotion() {
  const m = latest?.motion;
  for (const id of ['play','pause','stop','time','speed','loop','export']) document.querySelector<HTMLInputElement>('#motion-'+id)!.disabled = !m?.loaded;
  document.querySelector('#motion-status')!.textContent = m?.loaded ? `${m.name} — ${m.time.toFixed(2)} / ${m.duration.toFixed(2)} 秒・${m.running ? '再生中' : m.ended ? '再生終了' : m.active ? '一時停止' : '停止'}` : '未読込';
  motionTime.max = String(m?.duration ?? 1);
  if (document.activeElement !== motionTime) motionTime.value = String(m?.time ?? 0);
  if (document.activeElement !== motionSpeed) motionSpeed.value = String(m?.speed ?? 1);
  motionLoop.checked = m?.loop ?? false;
}
motionFile.onchange = async () => {
  try {
    const file = motionFile.files?.[0]; if (!file) return;
    if (file.size > 16*1024*1024 - 1024) throw new Error('モーションJSONは16 MiB未満にしてください。');
    await post('/api/playback/motion', {action:'load',clip:JSON.parse(await file.text())});
    status.textContent = 'モーションを読み込みました。再生ボタンで開始します。';
  } catch (error) { report(error); } finally { motionFile.value = ''; }
};
for (const action of ['play','pause','stop']) document.querySelector<HTMLButtonElement>('#motion-'+action)!.onclick = () => { void post('/api/playback/motion',{action}).catch(report); };
motionTime.onchange = () => { void post('/api/playback/motion',{action:'seek',time:Number(motionTime.value)}).catch(report); };
motionSpeed.onchange = () => { void post('/api/playback/motion',{action:'configure',speed:Number(motionSpeed.value)}).catch(report); };
motionLoop.onchange = () => { void post('/api/playback/motion',{action:'configure',loop:motionLoop.checked}).catch(report); };
document.querySelector<HTMLButtonElement>('#motion-export')!.onclick = async () => {
  try {
    const response = await fetch('/api/playback/motion'), result = await response.json();
    if (!response.ok || !result.clip) throw new Error('モーションが読み込まれていません。');
    const url = URL.createObjectURL(new Blob([JSON.stringify(result.clip,null,2)+'\n'],{type:'application/json'}));
    const link = document.createElement('a'); link.href=url; link.download='motion.standrig-motion.json'; link.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  } catch (error) { report(error); }
};
const events = playbackEvents(incoming => {
  const previousVersion = latest?.modelVersion;
  const previousSession = latest?.sessionId;
  if (incoming.sessionId === latest?.sessionId && incoming.revision < latest.revision) return;
  if (incoming.sessionId !== latest?.sessionId || incoming.modelVersion !== latest?.modelVersion) poseInput.reset();
  latest = incoming;
  if (previousVersion !== latest?.modelVersion || previousSession !== latest?.sessionId) void reload().catch(report);
  else applyState();
}, () => { status.textContent = '再生サービスへ再接続しています…'; });
window.addEventListener('pagehide', () => { events.close(); poseInput.reset(); if (renderFrame !== undefined) cancelAnimationFrame(renderFrame); runtime?.dispose(); clearInterval(pointerTimer); });

document.querySelector<HTMLButtonElement>("#bridge-check")!.onclick = async () => {
 const output = document.querySelector("#bridge-status")!;
 try { const response = await fetch("/api/bridge/status"); const {result:s} = await response.json(); output.textContent = !s?.configured ? "未設定" : !s.connected ? "接続できません" : `API ${s.apiVersion} / ${s.state}${s.supported ? "" : "（未対応）"}`; } catch { output.textContent = "接続確認に失敗しました"; }
};
