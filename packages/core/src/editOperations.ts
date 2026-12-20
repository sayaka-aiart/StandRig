import { repairLocal } from './repairLocal.js';
import { artworkPlan, remapArtwork, type Layer } from './artworkRemap.js';
import { structure } from './structureEdit.js';
import { checkRules, constrainedWeights, sharedRule, validateLinks } from './blendRules.js';
import { defaultParameterValues } from './parameters.js';
import { deformPath } from './deformPath.js';
import { forms } from './formEdit.js';
import { partition } from './topologyEdit.js';
import type { ModelingOperation, ModelingOperationResult } from './modelingOps.js';
import type { RigDocument, ParameterValues } from './types.js';
import { topologyEdit, isTopology } from './topologyEdit.js';
import { matchesPartTarget } from './modelingTarget.js';

const editNames = [
  'artmesh-split',
  'artmesh-merge',
  'form-copy',
  'form-mirror',
  'form-blend',
  'form-average',
  'form-subtract',
  'form-scale',
  'form-reset',
  'deform-path-create',
  'deform-path-bind',
  'deform-path-update',
  'deform-path-bake',
  'deform-path-unbind',
  'blend-constraint-set',
  'blend-constraint-remove',
  'blend-constraint-inspect',
  'parameter-edit',
  'parameter-key-edit',
  'deformer-subtree',
  'glue-edit',
  'arc-bake',
  'artwork-diff',
  'artwork-remap',
  'repair-local',
] as const;
type EditAction = Extract<
  ModelingOperation['action'],
  { type: (typeof editNames)[number] } | { expectedTopologyHash: string }
>;
const edits: ReadonlySet<string> = new Set(editNames);
export function isEdit(a: ModelingOperation['action']): a is EditAction {
  return edits.has(a.type) || isTopology(a);
}
export function edit(
  rig: RigDocument,
  op: ModelingOperation,
  dryRun: boolean,
  poses?: ParameterValues[],
  images?: { old: Layer[]; incoming: Layer[]; diffHash: string },
  score?: import('./repairLocal.js').RepairScorer,
): ModelingOperationResult {
  const a = op.action;
  const result: ModelingOperationResult = {
    operationId: op.id,
    dryRun,
    matchedPartIds: [],
    changes: [],
    skipped: [],
  };
  const doc = structuredClone(rig);
  function target(id?: string) {
    const p = doc.parts.find((x) => x.id === id);
    if (!p || !matchesPartTarget(p, op.target).matched || op.target.deformerIds?.length)
      throw Error('AMBIGUOUS_MAPPING target ' + id);
    if (p.locked || doc.symmetry?.protectedPartIds.includes(p.id)) throw Error('LOCKED_TARGET ' + id);
    result.matchedPartIds.push(p.id);
    return p;
  }
  if ('destination' in a) {
    target(a.destination.partId);
    if (a.type === 'form-average') target(a.otherDestination.partId);
    result.details = forms(doc, a);
    if (!result.details.unchanged)
      for (const destination of a.type === 'form-average' ? [a.destination, a.otherDestination] : [a.destination])
        result.changes.push({
          partId: destination.partId,
          path: destination.channel === 'rotation' ? 'blendShapes.rotation' : 'artMesh.forms',
          before: null,
          after: destination,
        });
  } else if (a.type === 'artmesh-split' || a.type === 'artmesh-merge') {
    const p = target(op.target.partIds?.[0]);
    const other = a.type === 'artmesh-merge' ? target(a.otherPartId) : undefined;
    result.details = partition(doc, p, a, other, poses);
    result.changes.push({ partId: p.id, path: 'parts', before: a.sourceHash, after: result.details });
  } else if ('pathId' in a && a.type !== 'repair-local') {
    if (op.target.partIds?.length !== 1) throw Error('Choose one path owner');
    const p = target(op.target.partIds[0]);
    result.details = deformPath(doc, p.id, a);
    result.changes.push({
      partId: p.id,
      path: 'deformationPaths.' + a.pathId,
      before: null,
      after: result.details,
    });
  } else if (
    a.type === 'blend-constraint-set' ||
    a.type === 'blend-constraint-remove' ||
    a.type === 'blend-constraint-inspect'
  ) {
    if ((op.target.partIds?.length ?? 0) > 1) {
      const owners = op.target.partIds!.map((id) => target(id));
      if (a.type === 'blend-constraint-inspect') {
        result.details = {
          owners: owners.map((p) => ({
            partId: p.id,
            weights: constrainedWeights(p.artMesh!, { ...defaultParameterValues(doc), ...a.values }),
          })),
        };
        return result;
      }
      const rule = a.type === 'blend-constraint-set' ? a.rule : undefined;
      const id = a.type === 'blend-constraint-set' ? a.rule.id : a.ruleId;
      const before = sharedRule(owners, id, rule, new Set(doc.parameters.map((d) => d.id)));
      for (const p of owners)
        result.changes.push({ partId: p.id, path: 'artMesh.linkedBlend.' + id, before, after: rule });
      if (!dryRun) Object.assign(rig, doc);
      return result;
    }
    if (op.target.partIds?.length !== 1) throw Error('Choose one mesh owner');
    const p = target(op.target.partIds[0]),
      m = p.artMesh;
    if (!m) throw Error('Missing mesh');
    if (a.type === 'blend-constraint-inspect') {
      result.details = { weights: constrainedWeights(m, { ...defaultParameterValues(doc), ...a.values }) };
      return result;
    }
    const id = a.type === 'blend-constraint-set' ? a.rule.id : a.ruleId;
    const before = m.constraints?.find((r) => r.id === id);
    if (a.type === 'blend-constraint-remove' && !before) throw Error('Unknown constraint');
    m.constraints = (m.constraints ?? []).filter((r) => r.id !== id);
    if (a.type === 'blend-constraint-set') m.constraints.push(structuredClone(a.rule));
    checkRules(m, new Set(doc.parameters.map((d) => d.id)));
    result.changes.push({
      partId: p.id,
      path: 'artMesh.constraints.' + id,
      before,
      after: m.constraints.find((r) => r.id === id),
    });
  } else if (
    a.type === 'parameter-edit' ||
    a.type === 'parameter-key-edit' ||
    a.type === 'deformer-subtree' ||
    a.type === 'arc-bake' ||
    a.type === 'glue-edit'
  ) {
    result.details = structure(doc, a, op.target, poses);
    result.matchedPartIds.push(...(op.target.partIds ?? []), ...(op.target.deformerIds ?? []));
    if (!result.matchedPartIds.length) result.matchedPartIds.push('rig');
    result.changes.push({ partId: result.matchedPartIds[0], path: a.type, before: null, after: result.details });
  } else if (a.type === 'artwork-diff' || a.type === 'artwork-remap') {
    if (!images) throw Error('Source snapshot required');
    const { old, incoming, diffHash } = images;
    if (a.type === 'artwork-diff') {
      result.details = { diffHash, ...artworkPlan(doc, old, incoming) };
      result.matchedPartIds.push('rig');
      return result;
    }
    if (a.diffHash !== diffHash) throw Error('STALE_REVISION artwork');
    for (const row of a.assignments) if (row.partId) target(row.partId);
    const changed = remapArtwork(doc, old, incoming, a, op.target.partIds ?? []);
    result.matchedPartIds.push(...changed.filter((id) => !result.matchedPartIds.includes(id)));
    result.details = { diffHash, changed };
    for (const partId of changed)
      result.changes.push({
        partId,
        path: 'assetId',
        before: rig.parts.find((p) => p.id === partId)?.assetId,
        after: doc.parts.find((p) => p.id === partId)?.assetId,
      });
  } else if (a.type === 'repair-local') {
    if (
      !op.target.partIds?.length ||
      op.target.partIds.length > 32 ||
      (op.target.partIds.length !== 1 && a.issueType !== 'auto')
    )
      throw Error('Choose a bounded repair scope');
    const scope = op.target.partIds.map((id) => target(id));
    result.details = repairLocal(doc, scope, a, poses, score);
    const p = scope.find((x) => x.id === result.details!.partId) ?? scope[0];
    if (!result.details.accepted) {
      result.skipped.push({ partId: p.id, reason: String(result.details.reason) });
      return result;
    }
    result.changes.push({
      partId: p.id,
      path: 'artMesh.repair',
      before: result.details.before,
      after: result.details.after,
    });
  } else if (isTopology(a)) {
    if (op.target.partIds?.length !== 1) throw Error('Choose one part');
    const p = target(op.target.partIds[0]);
    result.details = topologyEdit(doc, p, a, poses);
    result.changes.push({
      partId: p.id,
      path: 'artMesh.topology',
      before: a.expectedTopologyHash,
      after: result.details.topologyHash,
    });
  } else throw Error('Unknown modeling edit');
  validateLinks(doc.parts, new Set(doc.parameters.map((d) => d.id)));
  if (!dryRun) Object.assign(rig, doc);
  return result;
}
