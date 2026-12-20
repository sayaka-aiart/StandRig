import { contributionPixels, visualAudit, type VisualChecks, type VisualEvidence } from "./visualAudit.js";
import { createHash } from "node:crypto";
import { auditRgbaImage, diffRgbaImages, type RgbaImageAudit } from "./imageAudit.js";
import { isDetailRegionId, type DetailRegionId } from "./detailRegions.js";
import { modelingPoseValuesForRig } from "./modeling.js";
import { loadRenderAssets, renderRigPixels, type RenderAssets, type ScreenshotOptions } from "./serverRenderer.js";
import { geometryBackend } from "./nodeGeometry.js";
import { EvaluationCache, withEvaluationCache } from "./evaluationCache.js";
import { previewParameterValuesForRig } from "./parameters.js";
import { auditRigArtMeshDistortion, type ArtMeshDistortionAudit } from "./artMeshDistortion.js";
import { auditHeadXY, type HeadXYAudit, type HeadXYRequest } from "./headXYQa.js";
import { auditMotionSweep, type MotionSweepAudit, type MotionSweepRequest } from "./motionSweep.js";
import { resolvePartAffine } from "./partAffine.js";
import type { ParameterValues, RigDocument } from "./types.js";
import type { QaFailureImageRequest } from "./qaFailureImage.js";

export interface QaCheckPoseSample { poseId: string; values: ParameterValues; }
export interface QaCheckRequest { visual?: VisualChecks; poses?: string[]; poseSamples?: QaCheckPoseSample[]; regions?: string[]; width?: number; height?: number; physics?: boolean; physicsTime?: number; physicsSteps?: number; minCoverage?: number; failOnEdgeContact?: boolean; expectedHashes?: Record<string, string>; checkTriangleDistortion?: boolean; maxTriangleStretchRatio?: number; maxTriangleCompressionRatio?: number; maxTriangleAnisotropy?: number; motionSweep?: boolean | MotionSweepRequest; headXY?: boolean | HeadXYRequest; supersample?: number; }
export interface QaCheckEntry { visual?: VisualEvidence; poseId: string; region: DetailRegionId; pass: boolean; issues: string[]; audit: RgbaImageAudit; coverage: number; motionDiffPixelRatio: number | null; baselineHash: string; expectedHash?: string; baselineMatch?: boolean; artMeshDistortion?: ArtMeshDistortionAudit; }
export interface QaFailureRegion { poseId: string; region: DetailRegionId; issues: string[]; imageRequest: QaFailureImageRequest; }
export interface QaCheckResult { ok: boolean; entries: QaCheckEntry[]; failed: QaCheckEntry[]; failureRegions: QaFailureRegion[]; renderedCount: number; imagePolicy: "numeric-only"; cache: "hit" | "miss"; motionSweep?: MotionSweepAudit; headXY?: HeadXYAudit; issues?: string[]; }
const QA_CACHE = new Map<string, QaCheckResult>();

export async function runQaCheck(rig: RigDocument, publicDir: string, request: QaCheckRequest = {}): Promise<QaCheckResult> {
  const assets = await loadRenderAssets(rig, publicDir);
  const cacheKey = createHash("sha256").update(JSON.stringify({rig,request,publicDir}))
    .update(JSON.stringify([...assets].map(([id, entry])=>[id,entry.externalDigest]))).digest("hex");
  const cached = QA_CACHE.get(cacheKey);
  if (cached) return { ...structuredClone(cached), cache: "hit" };
  const poses = unique(request.poses?.length ? request.poses : ["neutral"]);
  const poseSamples = Array.isArray(request.poseSamples) && request.poseSamples.length
    ? request.poseSamples.filter((sample): sample is QaCheckPoseSample => Boolean(sample) && typeof sample.poseId === "string" && sample.poseId.trim().length > 0 && Boolean(sample.values) && typeof sample.values === "object" && !Array.isArray(sample.values)).map((sample) => ({ poseId: sample.poseId.trim(), values: { ...previewParameterValuesForRig(rig), ...sample.values } }))
    : poses.map((poseId) => ({ poseId, values: modelingPoseValuesForRig(rig, poseId, previewParameterValuesForRig(rig)) })).filter((sample): sample is { poseId: string; values: ParameterValues } => Boolean(sample.values));
  if (!poseSamples.length) throw new Error("at least one valid QA pose or poseSamples entry is required");
  if (new Set(poseSamples.map(sample => sample.poseId)).size !== poseSamples.length) throw new Error('QA pose IDs must be unique');
  if (request.poseSamples?.length && poseSamples.length !== request.poseSamples.length) throw new Error('Invalid QA poseSamples entry');
  if (!request.poseSamples?.length && poseSamples.length !== poses.length) throw new Error('Unknown QA pose');
  if (poseSamples.some(sample => Object.values(sample.values).some(value => typeof value !== 'number' || !Number.isFinite(value)))) throw new Error('QA values must be finite numbers');
  const regions = unique(request.regions?.length ? request.regions : ["full"]).filter(isDetailRegionId) as DetailRegionId[];
  if (request.regions?.some(region => !isDetailRegionId(region))) throw new Error('Unknown QA region');
  const required = request.visual?.requiredPartIds;
  const drawIds = required ? rig.parts.filter(p=>p.kind==="image" && p.assetId).map(p=>p.id) : [];
  if (required !== undefined && (!Array.isArray(required) || !required.length || required.length > 8 ||
      new Set(required).size !== required.length || required.some(id=>!drawIds.includes(id)) ||
      regions.length !== 1 || required.length * (poseSamples.length + Number(!poseSamples.some(p=>p.poseId==="neutral"))) > 64))
    throw Error("Invalid visual QA required parts, camera or comparison budget");
  const width = clamp(request.width ?? 240, 64, 480); const height = clamp(request.height ?? 240, 64, 480);
  const physics = request.physics === true; const physicsTime = finite(request.physicsTime, 0); const physicsSteps = clamp(request.physicsSteps ?? 18, 0, 240);
  const minCoverage = Math.max(0, Math.min(1, finite(request.minCoverage, 0.001))); const failOnEdgeContact = request.failOnEdgeContact === true;
  const motionSweep = request.motionSweep ? auditMotionSweep(rig, typeof request.motionSweep === "object" ? request.motionSweep : {}) : undefined;
  const headXY = request.headXY === undefined || request.headXY === false ? undefined :
    auditHeadXY(rig, request.headXY === true ? {} : request.headXY, {
      maxStretchRatio:request.maxTriangleStretchRatio, maxCompressionRatio:request.maxTriangleCompressionRatio,
      maxAnisotropy:request.maxTriangleAnisotropy
    });
  const entries: QaCheckEntry[] = [];
  let extraRenders=0;
  const artMeshDistortionByPose = new Map<string, ArtMeshDistortionAudit>();
  const poseCache = new EvaluationCache();
  for (const region of regions.length ? regions : ["full" as DetailRegionId]) {
    const neutralSample = poseSamples.find((sample) => sample.poseId === "neutral") ?? { poseId: "neutral", values: previewParameterValuesForRig(rig) };
    const neutral = await renderImage(rig, publicDir, assets, neutralSample.poseId, region, width, height, physics, physicsTime, physicsSteps, clamp(request.supersample ?? 1, 1, 2), neutralSample.values);
    const start = entries.length;
    const visual = request.visual && visualAudit(request.visual, poseSamples.some(p=>p.poseId==="neutral")?poseSamples:[neutralSample,...poseSamples], neutral);
    for (const sample of poseSamples) {
      const poseId = sample.poseId;
      const image = poseId === neutralSample.poseId ? neutral : await renderImage(rig, publicDir, assets, poseId, region, width, height, physics, physicsTime, physicsSteps, clamp(request.supersample ?? 1, 1, 2), sample.values);
      const poseValues = sample.values;
      let artMeshDistortion = artMeshDistortionByPose.get(poseId);
      if (request.checkTriangleDistortion !== false && !artMeshDistortion) {
        artMeshDistortion = withEvaluationCache(poseCache, () => auditRigArtMeshDistortion(rig, poseValues, {
          maxStretchRatio: request.maxTriangleStretchRatio,
          maxCompressionRatio: request.maxTriangleCompressionRatio,
          maxAnisotropy: request.maxTriangleAnisotropy
        }, geometryBackend.measure));
        artMeshDistortionByPose.set(poseId, artMeshDistortion);
      }
      const audit = auditRgbaImage(image);
      const issues: string[] = [];
      for (const part of rig.parts) if (part.affineBindings?.length) {
        const matrix = resolvePartAffine(part, poseValues), determinant = matrix.a * matrix.d - matrix.b * matrix.c;
        if (!Object.values(matrix).every(Number.isFinite) || Math.abs(determinant) <= 1e-8) issues.push("part-affine-degenerate");
        else if (determinant < 0) issues.push("part-affine-inverted");
      }
      const coverage = audit.totalPixelCount ? audit.nonTransparentPixelCount / audit.totalPixelCount : 0;
      const baselineHash = hashImage(image); const expectedHash = request.expectedHashes?.[`${poseId}:${region}`]; const baselineMatch = expectedHash ? expectedHash === baselineHash : undefined;
      if (!audit.nonTransparentPixelCount) issues.push("empty-image");
      if (coverage < minCoverage) issues.push("low-coverage");
      if (failOnEdgeContact && audit.edgeContact.any) issues.push("edge-contact");
      if (baselineMatch === false) issues.push("baseline-mismatch");
      if (artMeshDistortion?.invertedTriangleCount) issues.push("triangle-inverted");
      if (artMeshDistortion?.degenerateTriangleCount) issues.push("triangle-degenerate");
      if (artMeshDistortion && artMeshDistortion.maxStretchRatio > artMeshDistortion.thresholds.maxStretchRatio) issues.push("triangle-stretch");
      if (artMeshDistortion && artMeshDistortion.maxCompressionRatio > artMeshDistortion.thresholds.maxCompressionRatio) issues.push("triangle-compression");
      if (artMeshDistortion && artMeshDistortion.maxAnisotropy > artMeshDistortion.thresholds.maxAnisotropy) issues.push("triangle-anisotropy");
      const motion = poseId === neutralSample.poseId ? null : diffRgbaImages(neutral, image).diffPixelRatio;
      entries.push({ poseId, region, pass: issues.length === 0, issues, audit, coverage, motionDiffPixelRatio: motion, baselineHash, expectedHash, baselineMatch, artMeshDistortion });
      const entry=entries.at(-1)!;
      visual?.observe(entry, image);
      if (visual && entry.visual && (required || (region !== "full" && entry.visual.newHole))) {
        const frame = (ids?:string[]) => renderImage(rig,publicDir,assets,poseId,region,width,height,physics,physicsTime,physicsSteps,clamp(request.supersample??1,1,2),sample.values,false,ids);
        const composite = region === "full" ? image : await frame();
        if (region !== "full") {
          extraRenders++;
          if (entry.visual.newHole) visual.verifyComposite(entry,image,composite);
        }
        if (required) {
          entry.visual.contributions = [];
          for (const partId of required) {
            const ids = drawIds.filter(id=>id !== partId);
            const without = ids.length ? await frame(ids) : {width:composite.width,height:composite.height,data:new Uint8ClampedArray(composite.data.length)};
            if (ids.length) extraRenders++;
            entry.visual.contributions.push({partId,pixels:contributionPixels(composite,without)});
          }
          if (entry.visual.contributions.some(c=>!c.pixels)) {
            entry.issues.push("visual-no-contribution");
            entry.pass=false;
          }
        }
      }
    }
    visual?.finish(entries.slice(start));
  }
  const failed = entries.filter((entry) => !entry.pass);
  const failures: string[] = [];
  if (motionSweep && !motionSweep.pass) failures.push("motion-sweep");
  if (headXY?.jumpCount) failures.push("head-xy-jump");
  if (headXY?.distortionCount) failures.push("head-xy-distortion");
  const issues = failures.length ? failures : undefined;
  const failureRegions: QaFailureRegion[] = failed.map((entry) => ({ poseId: entry.poseId, region: entry.region, issues: entry.issues, imageRequest: { poseId: entry.poseId, region: entry.region, beforePoseId: "neutral", values: poseSamples.find(sample => sample.poseId === entry.poseId)!.values, beforeValues: poseSamples.find(sample => sample.poseId === "neutral")?.values ?? previewParameterValuesForRig(rig), width, height, physics, physicsTime, physicsSteps, supersample: clamp(request.supersample ?? 1, 1, 2) } }));
  const result: QaCheckResult = { ok: failed.length === 0 && !issues?.length, entries, failed, failureRegions, renderedCount: entries.length + extraRenders + regions.filter(() => !poseSamples.some((sample) => sample.poseId === "neutral")).length, imagePolicy: "numeric-only", cache: "miss", motionSweep, headXY, issues };
  QA_CACHE.set(cacheKey, structuredClone(result)); if (QA_CACHE.size > 24) QA_CACHE.delete(QA_CACHE.keys().next().value!);
  return result;
}

async function renderImage(rig: RigDocument, publicDir: string, assets: RenderAssets, poseId: string, detail: DetailRegionId, width: number, height: number, physics: boolean, physicsTime: number, physicsSteps: number, supersample: number, sampleValues?: ParameterValues, focusParts=detail!=="full", partIds: string[] = []) {
  const values = sampleValues ?? modelingPoseValuesForRig(rig, poseId, previewParameterValuesForRig(rig));
  if (!values) throw new Error(`Unknown modeling pose: ${poseId}`);
  const options: ScreenshotOptions = { width, height, fitPadding: 12, transparent: true, set: "single", detail, focusParts, partIds, forceParts: false, values, physics, physicsTime, physicsSteps, supersample };
  return (await renderRigPixels(rig, publicDir, options, assets)).image;
}
function unique(values: string[]) { return [...new Set(values.filter((value) => typeof value === "string" && value.trim()))]; }
function clamp(value: number, min: number, max: number) { const numeric = Number(value); return Number.isFinite(numeric) ? Math.max(min, Math.min(max, Math.round(numeric))) : min; }
function finite(value: unknown, fallback: number) { const numeric = Number(value); return Number.isFinite(numeric) ? numeric : fallback; }
function hashImage(image: { data: ArrayLike<number> }) { let hash = 0x811c9dc5; for (let index = 0; index < image.data.length; index += 1) { hash ^= image.data[index] ?? 0; hash = Math.imul(hash, 0x01000193); } return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}`; }
