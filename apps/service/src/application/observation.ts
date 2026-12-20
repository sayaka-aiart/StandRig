import { actionSchemas, observationSchema, type Comparison } from '@standrig/contracts';
import { constrainedWeights } from '@standrig/core/blendRules';
import { meshEdges, observeMesh } from '@standrig/core/meshObservation';
import { projectHeadXYMeshes } from '@standrig/core/headXYQa';
import { defaultParameterValues } from '@standrig/core/parameters';
import { renderRigPixels } from '@standrig/core/serverRenderer';
import { encodePng, type RgbaImage } from '@standrig/core/png';
import type { RigDocument } from '@standrig/core/types';
import { fullRigRevision } from './modelingSupport.js';

export function observe(rig: RigDocument, raw: unknown) {
  const { partId, values, start, limit, action } = observationSchema.parse(raw);
  const revision = fullRigRevision(rig);
  if (partId) {
    const info = observeMesh(rig, partId, values, start, limit);
    const m = rig.parts.find((p) => p.id === partId)!.artMesh!;
    return {
      ok: true,
      revision,
      ...info,
      weights: constrainedWeights(m, info.pose).slice(start ?? 0, (start ?? 0) + (limit ?? 64)),
    };
  }
  const actions = Object.keys(actionSchemas)
    .filter((id) => !action || id === action)
    .map((type) => {
      const target =
        ['parameter-add', 'parameter-edit', 'deformer-create'].includes(type) ||
        /^(strand-|facial-|symmetry-)/.test(type)
          ? 'rig'
          : /^(deformer-|warp-pin)/.test(type)
            ? 'deformer'
            : /^(deform-brush|blend-shape-set|parameter-key-edit)/.test(type)
              ? 'owner'
              : 'part';
      const readOnly = ['artwork-diff', 'blend-constraint-inspect'].includes(
        type,
      );
      const limits: Record<string, unknown> = {
        'artmesh-split-edge': {
          t: { exclusiveMin: 0, exclusiveMax: 1 },
          edge: 'two distinct adjacent indices',
        },
        'artmesh-insert-vertex': { barycentric: 'nonnegative, sum=1' },
        'form-average': { amount: [0, 1], angleSign: [-1, 1] },
        'form-blend': { amount: [0, 1] },
        'repair-local': {
          candidates: [1, 8],
          rounds: [1, 3],
          owners: [1, 32],
          maxReferenceSide: 240,
          maxTimeMs: 60000,
          maxMemoryMiB: 512,
        },
        'deform-path-create': { cubics: [1, 32] },
        'deform-path-update': { cubics: [1, 32], axes: [1, 3] },
        'blend-constraint-set': { owners: [1, 32], maxRules: 2048, maxSharedShapes: 1024 },
        'deformer-subtree': { maxWorldErrorPx: 0.001 },
        'glue-edit': { influence: [0, 1] },
        'arc-bake': { maxKeys: 2049, tolerance: 'positive px' },
        'artwork-remap': { maxSurfaceVertices: 20000, maxSurfaceIndices: 120000 },
        'deform-path-bind': { radius: 'positive px' },
        'artmesh-generate': { columns: [1, 16], rows: [1, 16] },
        'artmesh-rebuild': { columns: [1, 16], rows: [1, 16] },
      };
      return {
        type,
        target,
        status: 'supported',
        readOnly,
        limits: limits[type],
        destructive:
          !readOnly &&
          /remove|rebuild|generate|split|replace|reset|collapse|merge|delete|remap|subtree|unbind|parameter-edit|retriangulate/.test(
            type,
          ),
        requires: [
          'expectedRevision',
          'qa',
          ...(type === 'artmesh-merge' ? ['sourceHash', 'otherHash', 'both owners'] : []),
          ...(type === 'artmesh-split' ? ['sourceHash'] : []),
          ...(type === 'artwork-remap' ? ['artwork-diff', 'diffHash', 'explicit assignments'] : []),
          ...(type === 'repair-local'
            ? ['isolated operation', 'autoCommit and expectedCandidateHash on save']
            : []),
          ...(type.startsWith('form-') ? ['artMesh for offsets, named part layer for rotation'] : []),
          ...(/^(artmesh-|deform-path-|blend-constraint-|repair-local)/.test(type) &&
          !/generate|rebuild/.test(type)
            ? ['artMesh']
            : []),
          ...(/^artmesh-(insert|split-edge|flip|remove|collapse|connect|dissolve|retriangulate|subdivide)/.test(
            type,
          )
            ? ['expectedTopologyHash']
            : []),
        ],
        input: action ? actionSchemas[action].toJSONSchema() : undefined,
      };
    });
  return { ok: true, revision, actions };
}

const png = (image: RgbaImage) => Buffer.from(encodePng(image)).toString('base64');
export async function compareMeshes(a: RigDocument, b: RigDocument, dir: string, input: Comparison) {
  const values = { ...defaultParameterValues(a), ...input.values };
  const rect = input.rect ?? {
    x: 0,
    y: 0,
    width: a.stage.width,
    height: a.stage.height,
  };
  const size = 240,
    scale = Math.min(size / rect.width, size / rect.height);
  async function render(rig: RigDocument) {
    const p = rig.parts.find((x) => x.id === input.partId);
    if (!p) throw Error('Unknown comparison part');
    const { image } = await renderRigPixels(rig, dir, {
      values,
      width: size,
      height: size,
      fitPadding: 0,
      stageRect: rect,
      transparent: true,
      set: 'single',
      focusParts: false,
      forceParts: false,
      partIds: input.solo ? [p.id] : [],
      physics: false,
      physicsTime: 0,
      physicsSteps: 0,
    });
    const overlay = () => {
      if (!input.overlay || !p.artMesh?.enabled) return;
      const xy = projectHeadXYMeshes(rig, [p], values).mesh.get(p.id);
      if (!xy) return;
      const x = (i: number) => (xy[2 * i] - rect.x - rect.width / 2) * scale + size / 2;
      const y = (i: number) => (xy[2 * i + 1] - rect.y - rect.height / 2) * scale + size / 2;
      for (const {
        edge: [u, v],
      } of meshEdges(p.artMesh).values()) {
        const n = Math.min(960, Math.ceil(Math.hypot(x(v) - x(u), y(v) - y(u))));
        for (let i = 0; i <= n; i++) {
          const t = i / (n || 1),
            col = Math.round(x(u) * (1 - t) + x(v) * t),
            row = Math.round(y(u) * (1 - t) + y(v) * t);
          if (col >= 0 && row >= 0 && col < size && row < size)
            image.data.set([0, 220, 255, 255], 4 * (row * size + col));
        }
      }
    };
    return { image, overlay };
  }
  const before = await render(a),
    after = await render(b);
  const diff = structuredClone(before.image),
    alpha = structuredClone(diff);
  let changedPixels = 0;
  for (let i = 0; i < diff.data.length; i += 4) {
    const d = [0, 1, 2, 3].map((c) => Math.abs(before.image.data[i + c] - after.image.data[i + c]));
    if (d.some(Boolean)) changedPixels++;
    diff.data.set([d[0], d[1], d[2], 255], i);
    alpha.data.set([d[3], d[3], d[3], 255], i);
  }
  before.overlay();
  after.overlay();
  return {
    rect,
    values,
    changedPixels,
    encoding: 'png/base64',
    before: png(before.image),
    after: png(after.image),
    diff: png(diff),
    alpha: png(alpha),
  };
}
