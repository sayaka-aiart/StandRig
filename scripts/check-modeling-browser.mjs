// SPDX-License-Identifier: Apache-2.0
// Compare pre-split and reloaded meshes on both browser rendering paths.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { rolldown } from 'rolldown';
import { gridFixture } from '../tests/modeling-grid-fixture.mjs';
import { renderRigToImage, loadRenderAssets } from '@standrig/core/serverRenderer';
import { defaultParameterValues } from '@standrig/core/parameters';
const browser = process.argv[2] ?? process.env.CHROME_BIN;
if (!browser) throw Error('Pass a Chromium executable');
// Opt both fixtures into WebGL before generating the split and packing the candidate.
const pattern = process.argv.includes('--pattern');
const { original, reload } = gridFixture('alpha-contour', pattern);
assert.equal(original.parts[0].artMesh.generator.topology, reload.parts[0].artMesh.generator.topology);
// Record the CPU reference at exactly the same camera and expression as the browser.
// Geometry preservation is checked separately from backend-specific rasterization.
const assets = await loadRenderAssets(original, '.');
const frames = [];
const poses = [];
for (let x = -40; x <= 40; x += 10)
  for (let y = -30; y <= 30; y += 7.5) {
    const values = {
      ...defaultParameterValues(original),
      ParamAngleX: x,
      ParamAngleY: y,
      ParamEyeLOpen: 0.5,
      ParamEyeLSmile: 1,
    };
    poses.push(values);
    const options = {
      width: 128,
      height: 128,
      fitPadding: 0,
      transparent: true,
      stageRect: { x: 0, y: 0, width: 128, height: 128 },
      set: 'single',
      partIds: [],
      focusParts: false,
      forceParts: false,
      physics: false,
      physicsTime: 0,
      physicsSteps: 0,
      values,
    };
    const render = (r) => Buffer.from(renderRigToImage(r, assets, values, options).data);
    const frame = render(original);
    assert.deepEqual(render(reload), frame);
    frames.push(frame);
  }
const reference = Buffer.concat(frames);
const bundle = await rolldown({ input: 'packages/runtime/dist/renderer.js', platform: 'browser' });
const build = await bundle.generate({ format: 'iife', name: 'api' });
await bundle.close();
const html = `<!doctype html><script>
${build.output[0].code}
(async()=>{
  const report=data=>fetch("/result",{method:"POST",body:JSON.stringify(data)});
  try{
    const variants=[${JSON.stringify(original)},${JSON.stringify(reload)}],samples=${JSON.stringify(poses)};
    const cpu=new Uint8Array(await (await fetch('/cpu')).arrayBuffer());
    const canvasFrames=[];
    const metric=()=>({differentPixels:0,maxChannelDelta:0,absoluteSum:0,channels:0});
    function compare(reference,actual,stats) {
     if(reference.length!==actual.length)throw Error('Invalid reference dimensions');
     for(let i=0;i<actual.length;i+=4){
       let changed=false;
       for(let c=0;c<4;c++){
        const delta=Math.abs(reference[i+c]-actual[i+c]);
        stats.maxChannelDelta=Math.max(stats.maxChannelDelta,delta);
        stats.absoluteSum+=delta;
        if(delta)changed=true;
       }
       if(changed)stats.differentPixels++;
     }
     stats.channels+=actual.length;
    }
    const summary=({differentPixels,maxChannelDelta,absoluteSum,channels})=>({differentPixels,maxChannelDelta,meanChannelDelta:absoluteSum/channels,channels});
    const gl=WebGL2RenderingContext.prototype,draw=gl.drawElements;
    let draws=0;
    gl.drawElements=function(...args){draws++;return draw.apply(this,args);};
    const contexts=[];
    for(const rig of variants){
     const runtime=new api.RigRuntime(rig,{cacheEvaluation:true});
     await runtime.setRig(rig);
     const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
     canvas.style.width=canvas.style.height='128px';document.body.appendChild(canvas);
     const ctx=canvas.getContext('2d',{willReadFrequently:true});
     contexts.push({runtime,canvas,ctx});
    }
    const stats=[];
    for(const webglMesh of [false,true]){
     const start=draws;
     let changed=0,empty=0,poses=0;
     const cpuDiff=metric(),canvasDiff=metric();
     for(const values of samples){
       const [a,b]=contexts.map(({runtime,canvas,ctx})=>{
        runtime.render(canvas,values,{webglMesh,transparent:true,fitPadding:0});
        return ctx.getImageData(0,0,128,128).data;
       });
       compare(cpu.subarray(poses*a.length,(poses+1)*a.length),a,cpuDiff);
       if(webglMesh)compare(canvasFrames[poses],a,canvasDiff);
       else canvasFrames.push(a);
       let visible=0;
       for(let i=0;i<a.length;i+=4){
         if(a[i+3]&&b[i+3])visible++;
         if(a[i]!==b[i]||a[i+1]!==b[i+1]||a[i+2]!==b[i+2]||a[i+3]!==b[i+3])changed++;
       }
       if(!visible)empty++;poses++;
     }
     stats.push({webglMesh,changed,empty,poses,vsCpu:summary(cpuDiff),vsCanvas:webglMesh?summary(canvasDiff):undefined,draws:draws-start,status:contexts.map(x=>x.runtime.getWebGLMeshStatus())});
    }
    contexts.forEach(({runtime})=>runtime.dispose());
    await report({stats});
  }catch(e){await report({error:String(e)});}
})();
</script>`;
const dir = await mkdtemp(join(tmpdir(), 'standrig-model-'));
let timer, child, receive;
const posted = new Promise((resolve) => (receive = resolve));
const server = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/result') {
    let text = '';
    req.on('data', (part) => {
      if (text.length < 4096) text += part;
    });
    req.on('end', () => {
      res.end('ok');
      receive(text);
    });
  } else if (req.url === '/cpu') {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.end(reference);
  } else if (req.url === '/') {
    res.setHeader('Content-Type', 'text/html');
    res.end(html);
  } else {
    res.statusCode = 404;
    res.end();
  }
});
try {
  await new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', ok);
  });
  child = spawn(
    browser,
    [
      '--headless',
      // Edge can relaunch under another PID, leaving its temporary profile locked.
      ...(/msedge(?:\.exe)?$/i.test(browser) ? ['--edge-skip-compat-layer-relaunch'] : []),
      '--no-first-run',
      '--disable-background-networking',
      '--no-default-browser-check',
      '--user-data-dir=' + dir,
      'http://127.0.0.1:' + server.address().port + '/',
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  const result = JSON.parse(
    await Promise.race([
      posted,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Modeling browser test timeout')), 45000);
        child.once('error', reject);
      }),
    ]),
  );
  console.log(JSON.stringify({ pattern, ...result }));
  assert.ok(result.stats?.length === 2 && result.stats.every((s) => s.poses === 81 && !s.changed && !s.empty));
  for (const measurement of [result.stats[0].vsCpu, result.stats[1].vsCpu, result.stats[1].vsCanvas]) {
    assert.equal(measurement.channels, 81 * 128 * 128 * 4);
    assert.ok(Number.isFinite(measurement.meanChannelDelta));
  }
  assert.ok(result.stats[1].draws >= 162 && result.stats[1].status.every((s) => s.supported));
} finally {
  clearTimeout(timer);
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    await new Promise((done) => {
      child.once('exit', done);
      if (!child.kill()) done();
    });
  }
  server.closeAllConnections();
  server.close();
  if (dirname(resolve(dir)) === resolve(tmpdir()))
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 180 });
}
