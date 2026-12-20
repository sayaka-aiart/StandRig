import { parseTrackingProfile, type TrackingProfile } from "./trackingProfile.js";
import { cloneRig, type RigDocument } from "./types.js";
import { hydrateRigAssets, type RigAssetManifest } from "./assetManifest.js";
import { packRigDocument, unpackRigDocument, type PackedRig } from './packedRig.js';

/**
 * Self-contained model bundle: rig (with data-URL assets) plus the tracking
 * profile in one JSON document for StandRig and Connect.
 */
export const MODEL_BUNDLE_FORMAT = "standrig-bundle";
export const MODEL_BUNDLE_VERSION = 2;
export type ModelBundleVersion = 1 | typeof MODEL_BUNDLE_VERSION;
export function isModelBundleVersion(value: unknown): value is ModelBundleVersion {
  return value === 1 || value === MODEL_BUNDLE_VERSION;
}

// Older evaluators ignore these controls. Mark only affected models so that
// old readers reject them at the envelope, before they can change a pose.
export function modelBundleVersion(rig: RigDocument): ModelBundleVersion {
  const constrained = rig.parts.some(({ artMesh }) =>
    artMesh?.constraints?.some(rule => rule.enabled) ||
    artMesh?.linkedBlend?.rules.some(rule => rule.enabled));
  const stitched = rig.glue?.some(glue =>
    glue.vertexPairs?.some(pair => pair.pin !== undefined || pair.influence !== undefined));
  return constrained || stitched ? 2 : 1;
}

export interface ModelBundle {
  format: typeof MODEL_BUNDLE_FORMAT;
  version: ModelBundleVersion;
  name: string;
  exportedAt: string;
  rig: RigDocument;
  trackingProfile?: TrackingProfile;
}

/** Preserve the bundle metadata and tracking profile when compacting its rig. */
export function packModelBundle(bundle: ModelBundle): Omit<ModelBundle, 'rig'> & { rig: RigDocument | PackedRig } {
  return { ...bundle, rig: packRigDocument(bundle.rig) };
}

export function createModelBundle(rig: RigDocument, trackingProfile?: TrackingProfile): ModelBundle {
  return bundleFromOwnedRig(cloneRig(rig), trackingProfile);
}

function bundleFromOwnedRig(rig: RigDocument, trackingProfile?: TrackingProfile): ModelBundle {
  return {
    format: MODEL_BUNDLE_FORMAT,
    version: modelBundleVersion(rig),
    name: rig.name || "model",
    exportedAt: new Date().toISOString(),
    rig,
    trackingProfile
  };
}

export async function createSelfContainedModelBundle(
  rig: RigDocument,
  manifest: RigAssetManifest,
  read: (path: string) => Promise<Uint8Array>,
  trackingProfile?: TrackingProfile
): Promise<ModelBundle> {
  // hydrateRigAssets already returns an owned deep copy.
  return bundleFromOwnedRig(await hydrateRigAssets(rig, manifest, read), trackingProfile);
}
export function parseModelBundle(value: unknown): { rig: RigDocument; trackingProfile?: TrackingProfile } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Partial<ModelBundle>;
  if (record.format !== MODEL_BUNDLE_FORMAT || !isModelBundleVersion(record.version)) {
    return undefined;
  }
  const rig = unpackRigDocument(record.rig) as RigDocument | undefined;
  if (!rig || typeof rig !== "object" || typeof rig.schemaVersion !== "string" || !Array.isArray(rig.parts)) {
    return undefined;
  }
  const trackingProfile = record.trackingProfile ? parseTrackingProfile(record.trackingProfile, rig) : undefined;
  return { rig, trackingProfile };
}
