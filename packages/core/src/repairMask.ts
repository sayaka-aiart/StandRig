import { masks } from './meshObservation.js';
import type { RigPart, RigDocument, ParameterValues } from './types.js';
import type { RepairScorer } from './repairLocal.js';

// Include inherited clips and nested masks. A clipped stack cannot be verified by
// rendering the overlay alone, since the base also supplies its destination.
export function maskConsumers(doc: RigDocument, root: RigPart) {
  const edges = new Map<string, Set<RigPart>>();
  const byId = new Map(doc.parts.map((p) => [p.id, p]));
  for (const part of doc.parts) {
    const parents = new Set(masks(part));
    if (part.parentId) parents.add(part.parentId);
    for (const id of parents) {
      if (!edges.has(id)) edges.set(id, new Set());
      edges.get(id)!.add(part);
    }
  }
  const active = new Set<string>(),
    seen = new Set<string>(),
    consumers: string[] = [];
  let reason: string | undefined;
  function visit(p: RigPart) {
    if (active.has(p.id)) reason = 'Mask dependency cycle';
    if (reason || seen.has(p.id)) return;
    if (seen.size >= 64) {
      reason = 'Mask dependency budget exceeded';
      return;
    }
    seen.add(p.id);
    active.add(p.id);
    if (p !== root) {
      if (
        p.locked ||
        doc.symmetry?.protectedPartIds.includes(p.id) ||
        p.clippingBaseId ||
        masks(p).some((id) => !byId.get(id)?.assetId)
      )
        reason = 'Protected or unresolved mask dependent ' + p.id;
      if (p.kind === 'image') {
        if (!p.assetId || consumers.length >= 32) reason = 'Unverifiable mask dependent ' + p.id;
        consumers.push(p.id);
      } else if (!edges.get(p.id)?.size) reason = 'Empty mask group ' + p.id;
    }
    for (const child of edges.get(p.id) ?? []) visit(child);
    active.delete(p.id);
  }
  visit(root);
  return { consumers, reason };
}

export function compareMaskConsumers(
  doc: RigDocument,
  candidate: RigDocument,
  consumers: string[],
  poses: ParameterValues[],
  score: RepairScorer,
  check: () => void,
) {
  const samples = [...new Map(poses.map((v) => [JSON.stringify(v), v])).values()];
  const visible = new Set<string>();
  let comparisons = 0;
  const result = (reason?: string, partId?: string, failedPose?: ParameterValues) => ({
    consumers,
    poses: samples.length,
    comparisons,
    visible: [...visible],
    reason,
    partId,
    failedPose,
  });
  for (const pose of samples)
    for (const id of consumers) {
      check();
      const before = score(doc, id, pose, consumers);
      check();
      const after = score(candidate, id, pose, consumers);
      comparisons++;
      check();
      if (
        !before.rgbaHash ||
        before.rgbaHash !== after.rgbaHash ||
        before.visiblePixels !== after.visiblePixels
      )
        return result('Mask dependent pixels changed or evidence unavailable', id, pose);
      if (before.visiblePixels > 0) visible.add(id);
    }
  const hidden = consumers.find((id) => !visible.has(id));
  return hidden ? result('Unobserved mask dependent', hidden) : result();
}
