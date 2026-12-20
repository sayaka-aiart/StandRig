import { bridgeReadSchema, bridgePoseSchema } from '@standrig/contracts/bridge';
import { geometryRequestSchema } from '@standrig/contracts/geometry';
import { observationSchema, transactionSchema, qaSchema, motionRequestSchema, facialRequestSchema } from '@standrig/contracts';
import mcpPackage from '../package.json' with { type: 'json' };
import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { readFile } from 'node:fs/promises';

const repository = new URL('../../../', import.meta.url);
const documents = {
  contract: 'AGENTS.md', guide: 'AI_OPERATING_GUIDE.md', operations: 'docs/OPERATIONS.md', deform: 'docs/DEFORM.md', motion: 'docs/MOTION.md', facial: 'docs/FACIAL.md',
  architecture: 'docs/ARCHITECTURE.md', adapters: 'docs/ADAPTERS.md', api: 'docs/API.md', geometry: 'docs/GEOMETRY.md'
};
const values = z.record(z.string(), z.number().finite());
const qa = z.looseObject({
  visual: qaSchema.shape.visual.describe('Check rendered holes, detachments and named midpoint transitions. Inspect the underlying layers before approval.'),
  headXY: qaSchema.shape.headXY.describe('Check head XY with expressions for sudden vertex movement and mesh distortion.'),
  poses: z.array(z.string()).optional(),
  poseSamples: z.array(z.object({ poseId: z.string(), values })).optional(),
  regions: z.array(z.string()).default(['full']),
  width: z.number().int().min(64).max(480).default(240),
  height: z.number().int().min(64).max(480).default(240), physics: z.boolean().default(false)
});

export function createStandRigMcp(baseUrl = 'http://127.0.0.1:5180') {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('STANDRIG_URL must be a loopback HTTP origin');
  }
  const server = new McpServer({ name: 'standrig', version: mcpPackage.version });
  let qaEvidence;
  let sequence = Date.now();
  const source = `mcp_${process.pid}`;
  async function request(endpoint, method = 'GET', data) {
    // Full XY grids with expressions can exceed two minutes on production rigs.
    // Match the QA worker deadline for these requests only.
    const headScan = endpoint === '/api/qa/check' ? data?.headXY :
      endpoint === '/api/modeling/transaction' && data?.qa?.headXY;
    const response = await fetch(new URL(endpoint, url), {
      method, redirect: 'error', signal: AbortSignal.timeout(headScan ? 30 * 60 * 1000 : 120000),
      headers: data === undefined ? undefined : { 'content-type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data)
    });
    if (response.headers.get('content-type')?.startsWith('image/png')) {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return { content: [{ type: 'image', mimeType: 'image/png', data: Buffer.from(await response.arrayBuffer()).toString('base64') }] };
    }
    const result = await response.json();
    return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result,
      ...(!response.ok || result.ok === false ? { isError: true } : {}) };
  }
  function tool(name, description, inputSchema, readOnly, handler) {
    server.registerTool(name, { description, inputSchema, annotations: {
      readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: false
    } }, async input => {
      try { return await handler(input); }
      catch (error) { return { isError: true, content: [{ type: 'text', text: String(error) }] }; }
    });
  }
  for (const [name, relative] of Object.entries(documents)) {
    server.registerResource(name, `standrig://docs/${name}`, { mimeType: 'text/markdown' }, async uri => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: await readFile(new URL(relative, repository), 'utf8') }]
    }));
  }
  tool('standrig_observe', 'List operation capabilities or inspect paged ArtMesh adjacency, keys, pose and dependencies.', observationSchema, true, input=>request('/api/modeling/observe','POST',input));
  tool('standrig_context', 'Start here. Compact model revision, roles and capabilities; no embedded assets.', z.object({}), true, () => request('/api/context'));
  tool('standrig_geometry_candidates', 'Rank mesh, spatial 3D skeleton, skin projection, surface attachments, eye motion and RBF corrections, head/body depth, silhouette-fitted surfaces, occlusion, joins, artwork extensions, sway, reference PNG alignment or constrained dynamics without saving. Use spatial.calibrate with two or more registered transparent views to fit depth. For reference use registered crops in references/ with SHA-256 or explicit PNG data. Use surface.occlusion for depth effects. Image previews are opt-in. Request a candidateId with expectedRevision to fetch its operations for a separate transaction dry run.', geometryRequestSchema, true, input => request('/api/modeling/geometry-candidates', 'POST', input));
  tool('standrig_geometry_transaction', 'Recompute one passing geometry candidate at the specified revision and submit it through the ordinary QA transaction. Avoids echoing vertex arrays. Dry run by default. Follow the visual-reference contract before committing.', geometryRequestSchema.required().extend({
    qa: transactionSchema.shape.qa, commit: transactionSchema.shape.commit
  }), false, async ({qa,commit,...selection}) => {
    const generated=await request('/api/modeling/geometry-candidates','POST',selection);
    if (generated.isError) return generated;
    const operations=generated.structuredContent.operations;
    if (!operations?.length) throw Error('The selected candidate did not pass geometry checks');
    const input=transactionSchema.parse({operations,expectedRevision:selection.expectedRevision,qa,commit});
    const result=await request('/api/modeling/transaction','POST',input);
    if (input.commit) qaEvidence=undefined;
    return result;
  });
  tool('standrig_changes', 'Poll since the confirmed stored revision. Resync context only if requested.', z.object({ since: z.string().min(1) }), true, input => request(`/api/changes?since=${encodeURIComponent(input.since)}`));
  tool('standrig_inspect', 'Read compact model metadata or a confirmed part/deformer. Read standrig://docs/operations before editing.', z.object({
    kind: z.enum(['summary','parts','deformers','audit','parameters','validation','poses','techniques','roles','reference']), id: z.string().min(1).optional()
  }), true, ({ kind, id }) => {
    const routes = { summary: '/api/rig/summary', parts: '/api/parts', deformers: '/api/deformers', audit: '/api/modeling/audit', parameters: '/api/params', validation: '/api/rig/validate', poses: '/api/modeling', techniques: '/api/modeling/techniques', roles: '/api/modeling/role-suggestions', reference: '/api/reference' };
    if (id && !['parts','deformers'].includes(kind)) throw new Error('id is valid only for parts/deformers');
    return request(routes[kind] + (id ? '/' + encodeURIComponent(id) : ''));
  });
  tool('standrig_modeling_transaction', 'Dry-run by default. Commit requires current revision and numeric QA; the service creates a rollback checkpoint after validation. Follow the visual-reference contract in the guide; numerical success is not visual acceptance.', transactionSchema, false, async input => {
    const result = await request('/api/modeling/transaction', 'POST', input);
    if (input.commit) qaEvidence = undefined;
    return result;
  });
  tool('standrig_modeling_job_submit', 'Submit a long modeling transaction and return its job ID immediately. Poll standrig_job_status. Visual-reference and QA gates are identical to a synchronous transaction.', transactionSchema, false, async input => {
    const result=await request('/api/modeling/jobs','POST',input);if(input.commit)qaEvidence=undefined;return result;
  });
  tool('standrig_job_status', 'Read progress and the terminal transaction result. A missing job after restart has an unknown outcome; inspect the stored revision before resubmitting.', z.object({id:z.string().uuid()}), true, input=>request('/api/modeling/jobs/'+input.id));
  tool('standrig_job_cancel', 'Cancel queued work or interrupt QA. Cancellation is refused once atomic commit has started.', z.object({id:z.string().uuid()}), false, input=>request('/api/modeling/jobs/'+input.id,'DELETE'));
  tool('standrig_qa_check', 'Run numeric QA before requesting images; maximum-pose visual review is still required.', qa, true, async input => {
    const result = await request('/api/qa/check', 'POST', input);
    qaEvidence = { revision: result.structuredContent?.revision, failed: result.structuredContent?.failed ?? [], failureRegions: result.structuredContent?.failureRegions ?? [], ok: !result.isError };
    return result;
  });
  tool('standrig_render', 'After QA on the current revision, request one PNG. Failure images require a failed pose/region pair. Use 240px diagnostics.', z.object({
    kind: z.enum(['snapshot','failure','reference']), poseId: z.string().optional(), region: z.string().optional(), values: values.optional(), set: z.string().optional()
  }), true, async input => {
    const context = await request('/api/context');
    if (!qaEvidence || qaEvidence.revision !== context.structuredContent?.context?.revision) throw new Error('Run standrig_qa_check on the current stored revision first');
    if (input.kind === 'failure') {
      if (!qaEvidence.failed.some(f => f.poseId === input.poseId && f.region === input.region)) throw new Error('poseId/region must be in the last QA failed list');
      const failure = qaEvidence.failureRegions.find(f => f.poseId === input.poseId && f.region === input.region);
      if (!failure?.imageRequest) throw new Error('QA did not return a reproducible failure image request');
      return request('/api/qa/failure-image', 'POST', { ...failure.imageRequest, width: 240, height: 240 });
    }
    if (!qaEvidence.ok) throw new Error('QA failed; use kind=failure for a returned failed region');
    if (input.kind === 'reference') {
      if (!input.set) throw new Error('Read standrig_inspect kind=reference and supply an available sheet set');
      return request('/api/reference/sheet?' + new URLSearchParams({ set: input.set, physics: '0' }));
    }
    const query = new URLSearchParams({ width: '240', height: '240', physics: '0' });
    for (const [key, value] of Object.entries(input.values ?? {})) query.set(key, String(value));
    return request('/api/screenshot?' + query);
  });
  tool('standrig_checkpoint', 'Create or list persistent self-contained rollback checkpoints in the local data directory.', z.object({ action: z.enum(['create','list']) }), false,
    ({ action }) => request('/api/checkpoints', action === 'create' ? 'POST' : 'GET', action === 'create' ? {} : undefined));
  tool('standrig_restore', 'Restore a checkpoint against the expected current revision. Saves the current model as another checkpoint first.', z.object({ id: z.string().uuid(), expectedRevision: z.string().min(1) }), false,
    input => { qaEvidence = undefined; return request('/api/checkpoints/restore', 'POST', input); });
  tool('standrig_export', 'Write a self-contained StandRig bundle to the local exports directory and return its path.', z.object({}), false, () => request('/api/exports/bundle', 'POST', {}));
  tool('standrig_playback_state', 'Read transient playback state and connected outputs. An open output connection does not prove successful rendering or OBS capture.', z.object({}), true, () => request('/api/playback'));
  tool('standrig_playback_parameters', 'Set a pose/expression without modifying the model file. External trackers stream directly to the runtime/input API, outside MCP.', z.object({ values }), false,
    input => request('/api/playback/parameters', 'POST', { source, sequence: ++sequence, values: input.values }));
  tool('standrig_playback_control', 'Play, pause, reset or reload. demo-start runs Showcase Fast & Wide or Mouse + Expressions; demo-stop restores the starting pose. demo-pointer supplies normalized mouse x/y. Manual parameter input stops the demo. View in preview or /player.', z.object({ command: z.enum(['play','pause','reset','reload','demo-start','demo-stop','demo-pointer']), mode: z.enum(['showcase-active','mouse-expression']).optional(), x: z.number().min(-1).max(1).optional(), y: z.number().min(-1).max(1).optional() }), false,
    (input) => request(input.command === 'reload' ? '/api/playback/reload' : '/api/playback/control', 'POST', input));
  tool('standrig_motion', 'Load a standrig-motion v1 clip, play/pause/stop, seek in seconds, configure speed/loop, or clear. Transient only. See standrig://docs/motion.', motionRequestSchema, false, input=>request('/api/playback/motion','POST',input));
  tool('standrig_facial_catalog', 'Read registered expression and viseme IDs/poses. Author via facial-presets-set in a modeling transaction; see standrig://docs/facial.', z.strictObject({}), true,()=>request('/api/playback/facial'));
  tool('standrig_facial', 'Select a registered expression (stack: true layers it over the active ones; strength 0 with stack removes it), select/mix visemes, or clear a facial layer with fades. Transient only; combines with live motion/tracking before physics.', facialRequestSchema, false,input=>request('/api/playback/facial','POST',input));
  tool('standrig_bridge_status', 'Check the optional external Cubism Bridge. Credentials are configured only on the service.', z.strictObject({}), true, () => request('/api/bridge/status'));
  tool('standrig_bridge_read', 'Read Cubism Editor through the external Bridge. Requires an idle Bridge; ModelUID is a Cubism UID, not a StandRig part ID.', bridgeReadSchema, true, input => request('/api/bridge/read','POST',input));
  tool('standrig_bridge_pose', 'Set or clear transient Cubism parameter overrides. Does not save, convert or synchronize the StandRig model. No automatic retries.', bridgePoseSchema, false, input => request('/api/bridge/pose','POST',input));
  return server;
}
