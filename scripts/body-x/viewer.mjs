// SPDX-License-Identifier: Apache-2.0
import { RigRuntime } from '@standrig/runtime/renderer';
import { parseModelBundle } from '@standrig/core/bundle';
import { defaultParameterValues } from '@standrig/core/parameters';
import { geometry } from './geometry.mjs';
import { renderer } from './mannequin.mjs';

async function open() {
  const $ = (id) => document.getElementById(id);
  const src = atob($('payload').textContent),
    raw = new Uint8Array(src.length);
  for (let j = 0; j < src.length; j++) raw[j] = src.charCodeAt(j);
  const blob = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'));
  const { bundle, body, neck, scale } = await new Response(blob).json();
  const { rig } = parseModelBundle(bundle);
  const { width, height } = rig.stage;
  const cut = Math.max(
    0,
    Math.min(neck[1] - 100 / scale, ...rig.parts.filter((p) => p.artMesh).map((p) => p.transform.y))
  );
  const style = document.documentElement.style;
  style.setProperty('--fit-width', (100 * width) / (height - cut) + 'cqh');
  style.setProperty('--fit-ratio', width + '/' + (height - cut));
  style.setProperty('--stage-height', (100 * height) / (height - cut) + '%');
  $('model-name').textContent = rig.name;
  $('count').textContent = rig.assets.length + ' パーツ';
  const pixels = Math.min(1, 1920 / Math.max(width, height));
  for (const id of ['wire', 'form']) {
    $(id).width = Math.max(1, Math.round(width * pixels));
    $(id).height = Math.max(1, Math.round(height * pixels));
  }
  const runtime = new RigRuntime(rig, { cacheEvaluation: true });
  const values = defaultParameterValues(rig);
  await runtime.loadAssets();
  let machine;
  function prepare() {
    machine = renderer($('form'));
    machine.upload(body.sections.map((s) => geometry(s)));
  }

  prepare();
  $('form').addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    machine = null;
  });
  $('form').addEventListener('webglcontextrestored', () => {
    prepare();
    pose(angle);
  });
  let active = false,
    angle = 0,
    t = 0,
    last = 0,
    lines = false;
  const parts = rig.parts
    .filter((p) => p.artMesh)
    .map((p) => {
      const m = p.artMesh,
        keys = m.bindings[0].keys,
        V = m.vertices;
      const local = V.map((q) => [q.x + p.transform.x, q.y + p.transform.y]);
      const id = new Map(V.map((v, i) => [v.id, i]));
      const positions = keys.map((k) => {
        let a = new Float32Array(V.length * 2);
        for (let v of k.offsets) {
          let i = id.get(v.vertexId);
          a[2 * i] = local[i][0] + v.x;
          a[2 * i + 1] = local[i][1] + v.y;
        }
        return a;
      });
      return { tri: m.triangles, q: keys.map((k) => k.input), positions };
    });
  function grid(x) {
    const ctx = $('wire').getContext('2d');
    ctx.setTransform(ctx.canvas.width / width, 0, 0, ctx.canvas.height / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = width / 1200;
    ctx.strokeStyle = 'rgba(103,255,243,.48)';
    ctx.beginPath();
    for (const { tri, q, positions } of parts) {
      let j = 1;
      while (j < q.length - 1 && x > q[j]) j++;
      const f = (x - q[j - 1]) / (q[j] - q[j - 1]),
        a = positions[j - 1],
        b = positions[j];
      let v = new Float32Array(a.length);
      for (let k = 0; k < a.length; k++) v[k] = a[k] + f * (b[k] - a[k]);
      for (let k = 0; k < tri.length; k += 3) {
        let u = tri[k] * 2,
          w = tri[k + 1] * 2,
          z = tri[k + 2] * 2;
        ctx.moveTo(v[u], v[u + 1]);
        ctx.lineTo(v[w], v[w + 1]);
        ctx.lineTo(v[z], v[z + 1]);
        ctx.closePath();
      }
    }
    ctx.stroke();
  }
  function pose(x) {
    angle = x;
    values.ParamBodyAngleX = x;
    machine?.draw(
      x,
      {
        w: width * scale,
        h: height * scale,
        cx: (width / 2 - neck[0]) * scale,
        cy: body.space.neckY + (height / 2 - neck[1]) * scale
      },
      lines
    );
    runtime.render($('draw'), values, {
      transparent: true,
      fitPadding: 0,
      webglMesh: true,
      webglFrame: true,
      webglWarp: true
    });
    $('turn').value = x;
    $('angle').textContent = (x > 0.05 ? '+' : '') + Number(x.toFixed(1)) + '°';
    if (lines) grid(x);
  }
  function toggle(go) {
    active = go;
    $('play').textContent = active ? '一時停止' : '自動再生';
    if (go) last = performance.now();
  }
  function move(x) {
    toggle(false);
    t = Math.asin(x / 40);
    pose(x);
  }
  function loop(now) {
    if (active && now - last >= 20 && !document.hidden) {
      t += Math.min(0.1, (now - last) / 1000) * 0.62;
      last = now;
      pose(40 * Math.sin(t));
    }
    requestAnimationFrame(loop);
  }
  $('wire').style.display = 'none';
  $('play').onclick = () => toggle(!active);
  $('turn').oninput = (e) => move(+e.target.value);
  document.querySelectorAll('[data-x]').forEach((b) => (b.onclick = () => move(+b.dataset.x)));
  $('mesh').onclick = () => {
    lines = !lines;
    $('mesh').setAttribute('aria-pressed', lines);
    $('wire').style.display = lines ? 'block' : 'none';
    pose(angle);
  };
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && e.target.tagName !== 'BUTTON') {
      e.preventDefault();
      toggle(!active);
    }
  });
  new ResizeObserver(() => {
    if (!active) pose(angle);
  }).observe($('draw').parentElement);
  pose(0);
  $('status').textContent = '身体X　±40°';
  toggle(!matchMedia('(prefers-reduced-motion:reduce)').matches);
  requestAnimationFrame(loop);
}
open().catch((e) => {
  document.getElementById('warning').hidden = false;
  document.getElementById('warning').innerText = '表示エラー　' + e.message;
  console.error(e);
});
