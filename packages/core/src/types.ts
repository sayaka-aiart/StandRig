import type { PartBlendShape, DeformerBlendShape, ArtPathBlendShape, GlueBlendShape } from './deformTypes.js';
import type { FacialPresets } from './facialTypes.js';
export const RIG_SCHEMA_VERSION = "0.1.0";

export const PARAMETER_IDS = [
  "ParamAngleX",
  "ParamAngleY",
  "ParamAngleZ",
  "ParamEyeBallX",
  "ParamEyeBallY",
  "ParamBodyAngleX",
  "ParamBodyAngleY",
  "ParamMouthOpen",
  "ParamMouthForm",
  "ParamMouthSmile",
  "ParamEyeLOpen",
  "ParamEyeROpen"
] as const;

export type KnownParameterId = (typeof PARAMETER_IDS)[number];

/**
 * Reserved vocabulary shared with the modeling side (see PARAMETERS.md).
 * These parameters exist as definitions/sliders and tracking targets even
 * before the model implements keyforms for them. They are intentionally NOT
 * part of PARAMETER_IDS so `missing-standard-parameter` validation does not
 * flag current rigs.
 */
export const RESERVED_PARAMETER_IDS = [
  "ParamBodyAngleZ",
  "ParamBreath",
  "ParamCheek",
  "ParamEyeLSmile",
  "ParamEyeRSmile",
  "ParamBrowLY",
  "ParamBrowRY",
  "ParamBrowLX",
  "ParamBrowRX",
  "ParamBrowLAngle",
  "ParamBrowRAngle",
  "ParamBrowLForm",
  "ParamBrowRForm",
  "ParamHairFront",
  "ParamHairSide",
  "ParamHairBack"
] as const;

export type ReservedParameterId = (typeof RESERVED_PARAMETER_IDS)[number];
export type ParameterValues = Record<string, number>;

export type PartKind = "group" | "image";
export type DeformerKind = "group" | "rotate" | "warp";
export type RigBlendMode = "normal" | "multiply" | "screen" | "additive" | "color-dodge" | "overlay" | "soft-light";
export type RigTintMode = "multiply" | "screen";
export interface RigPartTint { mode: RigTintMode; color: string; opacity: number; }
export const TRANSFORM_PROPERTIES = ["x", "y", "rotation", "scaleX", "scaleY", "opacity"] as const;
export const WARP_BINDING_PROPERTIES = ["warp.bendX", "warp.bendY", "warp.taperX", "warp.taperY"] as const;
export const WARP_PIN_BINDING_PROPERTIES = ["offsetX", "offsetY"] as const;
export const PARAMETER_INTERPOLATIONS = ["linear", "smoothstep", "hold", "arc", "curve"] as const;

export type TransformProperty = (typeof TRANSFORM_PROPERTIES)[number];
export type WarpBindingProperty = (typeof WARP_BINDING_PROPERTIES)[number];
export type WarpPinBindingProperty = (typeof WARP_PIN_BINDING_PROPERTIES)[number];
export type BindingProperty = TransformProperty | WarpBindingProperty;
export type ParameterInterpolation = (typeof PARAMETER_INTERPOLATIONS)[number];

export interface StageDefinition {
  width: number;
  height: number;
  background?: "transparent" | "checker" | "solid";
  solidColor?: string;
}

export interface AssetDefinition {
  id: string;
  name: string;
  type: "image";
  src: string;
  sha256?: string;
  width?: number;
  height?: number;
}

export interface Transform2D {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  pivotX: number;
  pivotY: number;
  opacity: number;
}

export interface ParameterDefinition {
  id: string;
  label: string;
  min: number;
  max: number;
  default: number;
  step?: number;
  group?: string;
}

export interface ParameterKeyframe {
  input: number;
  value: number;
}

/** Normalized easing curve used by interpolation="curve". Endpoints should be t=0/1. */
export interface ParameterCurveControlPoint {
  t: number;
  value: number;
}

export interface ParameterCurve {
  controlPoints: ParameterCurveControlPoint[];
}

export interface ParameterBinding {
  parameter: string;
  property: BindingProperty;
  keys: ParameterKeyframe[];
  additive?: boolean;
  /** Explicit composition for scale/opacity. Omit for legacy additive behavior. */
  composition?: "legacy-additive" | "multiply";
  interpolation?: ParameterInterpolation;
  curve?: ParameterCurve;
}

export interface MultiParameterKeyform {
  inputs: Record<string, number>;
  value: number;
}

/** Two or more distinct parameters (up to MAX_GRID_PARAMETERS) spanning a rectangular keyform grid. */
export type MultiBindingParameters = [string, string, ...string[]];

export interface MultiParameterBinding {
  parameters: MultiBindingParameters;
  composition?: "legacy-additive" | "multiply";
  property: BindingProperty | WarpBindingProperty | WarpPinBindingProperty;
  keyforms: MultiParameterKeyform[];
  additive?: boolean;
  interpolation?: ParameterInterpolation;
  curve?: ParameterCurve;
}

export interface DeformerOrigin {
  x: number;
  y: number;
}

/** Standardized authoring metadata for a Rotation Deformer. The evaluator ignores this descriptive contract so existing matrix output is unchanged. */
export interface RigRotationDeformerMetadata {
  version: 1;
  angleRange: { min: number; max: number };
  angleUnit: "deg";
  pivot: { x: number; y: number };
  pivotSpace: "stage" | "normalized";
  shapePreservation: "rigid" | "rigid-plus-warp" | "none";
  parentComposition: "parent-first" | "child-first";
}

export interface RigWarpPinBinding {
  parameter: string;
  property: WarpPinBindingProperty;
  keys: ParameterKeyframe[];
  additive?: boolean;
  interpolation?: ParameterInterpolation;
  curve?: ParameterCurve;
}

export interface RigWarpPinMultiBinding {
  parameters: MultiBindingParameters;
  property: WarpPinBindingProperty;
  keyforms: MultiParameterKeyform[];
  additive?: boolean;
  interpolation?: ParameterInterpolation;
  curve?: ParameterCurve;
}

export interface RigWarpPin {
  id: string;
  name: string;
  enabled: boolean;
  u: number;
  v: number;
  offsetX: number;
  offsetY: number;
  radius: number;
  strength: number;
  linkedMirrorId?: string;
  bindings?: RigWarpPinBinding[];
  multiBindings?: RigWarpPinMultiBinding[];
}

export interface RigWarpDeformer {
  enabled: boolean;
  pinBlendMode?: "legacy" | "normalized";
  bendX: number;
  bendY: number;
  taperX: number;
  taperY: number;
  grid: {
    columns: number;
    rows: number;
  };
  pins?: RigWarpPin[];
}

export type RigArtMeshPreset = "eyelid" | "eye" | "mouth" | "outline" | "hair-root" | "face-feature";
export type RigArtMeshTopology = "rect-grid" | "alpha-contour";

export interface RigArtMeshVertex {
  id: string;
  x: number;
  y: number;
  u: number;
  v: number;
}

export interface RigArtMeshVertexOffset {
  vertexId: string;
  x: number;
  y: number;
}

export interface RigArtMeshSkinningInfluence {
  deformerId: string;
  weight: number;
}

/** Optional multi-deformer skinning contract for an ArtMesh. */
export interface RigArtMeshSkinning {
  version: 1;
  joints: Array<{ deformerId: string; role: "root" | "middle" | "tip" }>;
  vertexWeights: Record<string, RigArtMeshSkinningInfluence[]>;
}
export interface RigArtMeshBinding {
  layerId?: string;
  parameter: string;
  /** A rooted secondary deformation applied after multi-parameter surfaces. */
  composition?: "surface";
  additive?: boolean;
  interpolation?: ParameterInterpolation;
  curve?: ParameterCurve;
  keys: Array<{
    input: number;
    offsets: RigArtMeshVertexOffset[];
  }>;
}

export interface RigArtMeshMultiBinding {
  /** Separate additive corrections from the original authored grid on the same axes. */
  layerId?: string;
  parameters: MultiBindingParameters;
  /** Apply this rest-mesh surface to the already resolved expression/physics
   * position. Omitted retains legacy per-vertex offset addition. Surface stages
   * run after legacy bindings/blend shapes, in their authored array order. */
  composition?: "surface";
  additive?: boolean;
  interpolation?: ParameterInterpolation;
  curve?: ParameterCurve;
  keyforms: Array<{
    inputs: Record<string, number>;
    offsets: RigArtMeshVertexOffset[];
  }>;
}

export interface RigArtMeshBlendShape {
  id: string;
  parameter: string;
  neutralInput: number;
  targetInput: number;
  interpolation?: ParameterInterpolation;
  curve?: ParameterCurve;
  additive?: boolean;
  offsets: RigArtMeshVertexOffset[];
}
export interface RigArtMeshQuality {
  minTriangleArea?: number;
  maxTriangleAspectRatio?: number;
  boundaryVertexIds?: string[];
  lockedVertexIds?: string[];
  pinnedVertexIds?: string[];
}

export type RigArtPathProperty = "u" | "v" | "width" | "opacity" | "offsetX" | "offsetY";

export interface RigArtPathPointBinding {
  parameter: string;
  property: "u" | "v";
  keys: ParameterKeyframe[];
  interpolation?: ParameterInterpolation;
  curve?: ParameterCurve;
}

export interface RigArtPathPoint {
  id: string;
  u: number;
  v: number;
  bindings?: RigArtPathPointBinding[];
}

export interface RigArtPathBinding {
  parameter: string;
  property: Exclude<RigArtPathProperty, "u" | "v">;
  keys: ParameterKeyframe[];
  interpolation?: ParameterInterpolation;
  curve?: ParameterCurve;
}

export interface RigArtPath {
  blendShapes?: ArtPathBlendShape[];
  version: 1;
  id: string;
  name: string;
  enabled: boolean;
  closed?: boolean;
  curve?: "polyline" | "smooth";
  strokeColor: string;
  strokeWidth: number;
  opacity: number;
  points: RigArtPathPoint[];
  bindings?: RigArtPathBinding[];
}

export interface RigArtMesh {
  refinements?: import('./refinementCoverage.js').EdgeRefinement[];
  constraints?: import('./blendRules.js').BlendRule[];
  linkedBlend?: import('./blendRules.js').LinkedBlend;
  version: 1;
  enabled: boolean;
  generator: {
    preset: RigArtMeshPreset;
    /** Omitted meshes were generated by the original rectangular-grid generator. */
    topology?: RigArtMeshTopology;
    columns: number;
    rows: number;
    alphaThreshold: number;
    alphaBounds: { left: number; top: number; width: number; height: number };
    quality?: RigArtMeshQuality;
  };
  vertices: RigArtMeshVertex[];
  triangles: number[];
  bindings?: RigArtMeshBinding[];
  multiBindings?: RigArtMeshMultiBinding[];
  blendShapes?: RigArtMeshBlendShape[];
  skinning?: RigArtMeshSkinning;
}

/** A stage-coordinate field shared by every descendant of a deformer. */
export interface RigSharedWarpBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface RigSharedWarpControlPoint {
  bindings?: RigWarpPinBinding[];
  multiBindings?: RigSharedWarpMultiBinding[];
  id: string;
  column: number;
  row: number;
  offsetX: number;
  offsetY: number;
  enabled?: boolean;
}

export interface RigSharedWarpField {
  version: 1;
  enabled: boolean;
  bounds: RigSharedWarpBounds;
  grid: { columns: number; rows: number };
  controlPoints: RigSharedWarpControlPoint[];
}

export interface RigDeformer {
  blendShapes?: DeformerBlendShape[];
  id: string;
  name: string;
  kind: DeformerKind;
  parentId: string | null;
  visible: boolean;
  locked?: boolean;
  origin: DeformerOrigin;
  transform: Transform2D;
  warp?: RigWarpDeformer;
  bindings?: ParameterBinding[];
  sharedWarp?: RigSharedWarpField;
  targetPartIds?: string[];
  multiBindings?: MultiParameterBinding[];
  tags?: string[];
  rotationMetadata?: RigRotationDeformerMetadata;
}

export interface RigClip {
  mode: "alpha";
  /** v1 single-source shorthand retained for existing eye masks. */
  maskPartId?: string;
  /** Alpha-union sources for a shared clipped group. */
  maskPartIds?: string[];
  /** Ignore source visibility/opacity while retaining evaluated geometry. */
  maskOpacity?: "rendered" | "ignore";
  /** Show the content only where the masks do not cover it (an inverted clipping mask). */
  invert?: boolean;
}

export type RigPartRole =
  | "unknown"
  | "face"
  | "eye-left"
  | "eye-right"
  | "brow-left"
  | "brow-right"
  | "face-feature"
  | "mouth"
  | "hair-front"
  | "hair-back"
  | "hair-side"
  | "hair-tail-left"
  | "hair-tail-right"
  | "neck"
  | "torso"
  | "upper-arm"
  | "forearm"
  | "hand"
  | "soft-tissue"
  | "clothing"
  | "accessory";

export type RigPartRoleStatus = "suggested" | "confirmed";
export interface RigContourShade {
  color: string;
  /** Gaussian band width as a fraction of the source image width. */
  width: number;
  strength: number;
  axisStrength: number;
  yawParameter: string;
  pitchParameter: string;
  maxYaw: number;
  maxPitch: number;
  /** Optional cheek-shaped side plane; omitted retains the original edge band. */
  profile?: "cheek" | "neck";
  /** Fade the far cheek's ink toward adjacent skin, without changing coverage. */
  farContourFade?: number;
  /** Soften the near cheek ink into its shaded side plane, retaining the chin tip. */
  nearContourFade?: number;
  /** Fade the lower jaw on negative (upward) pitch. */
  upContourFade?: number;
  /** Underside shadow on negative (upward) pitch. */
  upShadowStrength?: number;
  /** Width of the ink repair region, relative to source width. */
  lineWidth?: number;
}

export interface RigAlphaReveal {
  /** 0 closes toward the upper edge; 1 toward the lower edge. */
  anchor?: number;
  parameter: string;
  closed: number;
  open: number;
  exponent: number;
}

export interface RigPart {
  /** Photoshop persistent layer ID, supplemental evidence only. */
  psdLayerId?: number;
  /** Pivot-relative local affine stages, evaluated after ArtMesh material
   * deformation, inside the ordinary part/parent transforms, in array order. */
  affineBindings?: RigPartAffineBinding[];
  blendShapes?: PartBlendShape[];
  alphaReveal?: RigAlphaReveal;
  contourShade?: RigContourShade;
  id: string;
  name: string;
  kind: PartKind;
  assetId?: string;
  parentId: string | null;
  deformerId?: string | null;
  blendMode?: RigBlendMode;
  /** PSD isolated group versus pass-through group. Omitted preserves legacy rendering. */
  compositing?: "isolate" | "pass-through";
  /** Same-parent base of a PSD clipping stack, composited before base opacity. */
  clippingBaseId?: string;
  /** Hidden, independently deformed grayscale-to-alpha PSD mask source. */
  rasterMaskPartId?: string;
  tint?: RigPartTint;
  clip?: RigClip;
  artMesh?: RigArtMesh;
  artPaths?: RigArtPath[];
  role?: RigPartRole;
  roleStatus?: RigPartRoleStatus;
  roleConfidence?: number;
  visible: boolean;
  locked?: boolean;
  drawOrder: number;
  /** Parameter-driven draw order; its sample replaces `drawOrder` while sorting. */
  drawOrderBinding?: RigDrawOrderBinding;
  /** Group parts only: a draw order group. Image descendants sort among themselves and the group
   * takes one slot, by its own draw order, among its siblings. Omitted keeps the flat global sort. */
  drawOrderGroup?: boolean;
  /** Multiply and screen colors, static or parameter-driven, applied to the texture before `tint`. */
  blendColors?: RigPartBlendColors;
  transform: Transform2D;
  warp?: RigWarpDeformer;
  bindings?: ParameterBinding[];
  tags?: string[];
  multiBindings?: MultiParameterBinding[];
}

/** Keyforms over one to MAX_GRID_PARAMETERS parameters whose values are draw orders. Interpolation is linear. */
export interface RigDrawOrderBinding {
  parameters: [string] | MultiBindingParameters;
  keyforms: MultiParameterKeyform[];
  /** "truncate" truncates (value + 0.001) to an integer before sorting, so
   * blends that land next to an integer tie and keep their part order. Omitted means "none". */
  rounding?: "none" | "truncate";
}

/** Linear RGB channels in 0..1. */
export type RigRgb = [number, number, number];

export interface RigBlendColorKeyform {
  /** 32 x 32 signed UV lighting samples, hex bytes biased by 128. */
  toneMap?:string;
  inputs: Record<string, number>;
  multiply?: RigRgb;
  screen?: RigRgb;
}

/** Multiply and screen colors: rgb = rgb * multiply, then rgb = rgb + screen - rgb * screen. */
export interface RigPartBlendColors {
  /** Static multiply color, and the fallback for keyforms that omit it. Default white. */
  multiply?: RigRgb;
  /** Static screen color, and the fallback for keyforms that omit it. Default black. */
  screen?: RigRgb;
  /** With keyforms: the parameters (one to MAX_GRID_PARAMETERS) the colors are keyed on. */
  parameters?: [string] | MultiBindingParameters;
  keyforms?: RigBlendColorKeyform[];
}

export interface RigAffineMatrix { a: number; b: number; c: number; d: number; e: number; f: number; }
export interface RigPartAffineBinding {
  parameters: [string, string] | [string, string, string];
  keyforms: Array<{ inputs: Record<string, number>; matrix: RigAffineMatrix }>;
}

export interface RigSharedWarpMultiBinding {
  parameters: [string, string] | [string, string, string];
  property: "offsetX" | "offsetY";
  additive?: boolean;
  interpolation?: ParameterInterpolation;
  curve?: ParameterCurve;
  keyforms: Array<{ inputs: Record<string, number>; value: number }>;
}

export interface PhysicsInput {
  parameter: string;
  scale: number;
}

export interface PhysicsOutput {
  property: TransformProperty;
  scale: number;
}

export interface PhysicsParameterOutput {
  parameter: string;
  scale: number;
  min?: number;
  max?: number;
}

export interface PhysicsSegment {
  id: string;
  length: number;
  delay: number;
  damping: number;
}
/** Shoulder capsules are in local units (rest length = 1, tip down).
 * A parameter may move a capsule in this frame with the upper body. */
export interface StrandCapsule {
  a: RigVector2;
  b: RigVector2;
  radius: number;
  motion?: {parameter:string; dx:number; dy:number};
}
export interface StrandPoint3 { x:number; y:number; z:number }
export interface DistanceBox {
  center:StrandPoint3;
  half:StrandPoint3;
  round:number;
}
export interface StrandSample {
  parameter:string;
  at:number;
  component:"bend"|"depth"|"twist";
}
export interface SpatialStrand {
  outputs?:StrandSample[];
  bend?:number;
  twist?:number;
  inertia?:number;
  boxes?:DistanceBox[];
  selfCollision?:boolean;
  contactGroup?:{id:string;origin:StrandPoint3};
  depthTravel:number;
  /** Optional second input, in normalized drive per parameter unit. */
  depthInput?:{parameter:string;scale:number};
  viewYaw?:number;
  cameraDistance?:number;
  colliders?:{
    a:StrandPoint3; b:StrandPoint3; radius:number;
    attachment?:{parameter:string;pivot:StrandPoint3;degreesPerUnit:StrandPoint3};
  }[];
}
export interface StrandConstraints {
  spatial?:SpatialStrand;
  segments: number;
  travel: number;
  compliance: number;
  shapeCompliance: number;
  tipMass: number;
  radius: number;
  obstacles?: StrandCapsule[];
  coupling?: {group:string; strength:number};
}
export interface PhysicsChain {
  id: string;
  name: string;
  enabled: boolean;
  targetPartIds: string[];
  sourceParameters: PhysicsInput[];
  stiffness: number;
  damping: number;
  mass: number;
  gravity: number;
  wind: number;
  output: PhysicsOutput;
  /** Prefer deformer targets when the output must rotate around an authored origin. */
  targetDeformerIds?: string[];
  parameterOutput?: PhysicsParameterOutput;
  segments?: PhysicsSegment[];
  xpbd?: StrandConstraints;
}

export interface RigPhysics {
  enabled: boolean;
  chains: PhysicsChain[];
  /** Pendulum physics (strands of particles driven by parameter inputs), run after `chains`. */
  pendulum?: RigPendulumPhysics;
}

export interface RigVector2 {
  x: number;
  y: number;
}

export type RigPendulumValueType = "x" | "y" | "angle";

export interface RigPendulumInput {
  parameter: string;
  type: RigPendulumValueType;
  /** 0..100, the share of the normalized input added to the setting's translation or angle. */
  weight: number;
  reflect?: boolean;
}

export interface RigPendulumOutput {
  parameter: string;
  /** Particle whose segment (from the previous particle) is measured; 1 is the first segment. */
  vertexIndex: number;
  type: RigPendulumValueType;
  /** Angle outputs are radians times scale; x/y outputs are the segment's offset times scale. */
  scale: number;
  /** 0..100. 100 overwrites the parameter; less blends with its incoming value. */
  weight: number;
  reflect?: boolean;
}

export interface RigPendulumParticle {
  /** 0..1, the share of the particle's velocity kept from step to step. */
  mobility: number;
  /** How far the particle moves per step (larger reacts faster). */
  delay: number;
  /** Scales the gravity force on the particle. */
  acceleration: number;
  /** Distance from the previous particle. */
  radius: number;
}

export interface RigPendulumRange {
  minimum: number;
  default: number;
  maximum: number;
}

export interface RigPendulumSetting {
  id: string;
  name?: string;
  enabled?: boolean;
  inputs: RigPendulumInput[];
  outputs: RigPendulumOutput[];
  /** The strand; particle 0 is the root that follows the inputs' translation. */
  particles: RigPendulumParticle[];
  /** Inputs map their parameter range onto these ranges (position for x/y, angle in degrees). */
  normalization: { position: RigPendulumRange; angle: RigPendulumRange };
}

export interface RigPendulumPhysics {
  /** Fixed simulation rate (frames are interpolated between steps). Omitted or 0 steps once per frame. */
  fps?: number;
  /** Reference "down" for the first segment's angle output. Default { x: 0, y: -1 }. */
  gravity?: RigVector2;
  /** Constant force added to every particle. Default { x: 0, y: 0 }. */
  wind?: RigVector2;
  /** Evaluated in order; a setting reads the outputs of the settings before it in the same step. */
  settings: RigPendulumSetting[];
}

export type RigGlueCandidateKind = "overlap" | "near-gap" | "manual";
export type RigGlueCandidateStatus = "candidate" | "accepted" | "rejected";

export interface RigGlueCandidateBBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface RigGlueCandidateEvidence {
  source: "boundary-diagnostics" | "manual";
  runDir?: string;
  summaryPath?: string;
  imagePath?: string;
  region?: string;
  poseId?: string;
  overlapPixels?: number;
  overlapRatio?: number;
  gapPixels?: number;
  unionBBox?: RigGlueCandidateBBox;
}

export interface RigGlueCandidate {
  id: string;
  name: string;
  enabled: boolean;
  status: RigGlueCandidateStatus;
  kind: RigGlueCandidateKind;
  partAId: string;
  partBId: string;
  region?: string;
  weightA: number;
  weightB: number;
  priority: number;
  tags?: string[];
  notes?: string;
  evidence: RigGlueCandidateEvidence;
}
/**
 * `soft-seam` nudges both parts toward each other with generated warp pins and can only ever close
 * a fraction of a gap. `stitch` is the vertex-level bind: paired ArtMesh vertices are moved onto a
 * single shared position after every deformer, warp and skinning step, so the seam cannot open.
 */
export type RigGlueMode = "seam-debug" | "soft-seam" | "stitch";
export type RigGlueStatus = "draft" | "active" | "disabled";

/**
 * One stitched vertex pair. `weight` is the share of the correction taken by the A side, so 0 pins
 * A and drags B onto it.
 *
 * `restDx`/`restDy` are the neutral-pose offset from A to B. Parts here overlap by design (the neck
 * is drawn under the jaw), so their paired boundary vertices do not coincide at neutral. Holding
 * that recorded offset keeps the neutral pose pixel-identical while still locking the seam under
 * motion. Omit both to collapse the pair onto a single point, which is the classic glue behaviour
 * and is correct when the vertices were authored to coincide.
 */
export interface RigGlueVertexPair {
  /** Per-stitch multiplier on the animated strength. */
  influence?:number;
  pin?:"a"|"b";
  a: string;
  b: string;
  weight?: number;
  restDx?: number;
  restDy?: number;
}

export interface RigGlueSeamUv {
  u: number;
  v: number;
}

export interface RigGlueSeamPoint {
  a: RigGlueSeamUv;
  b: RigGlueSeamUv;
  weightA?: number;
  weightB?: number;
  radius?: number;
  strength?: number;
}
export interface RigGlue {
  blendShapes?: GlueBlendShape[];
  id: string;
  name: string;
  enabled: boolean;
  status: RigGlueStatus;
  mode: RigGlueMode;
  sourceCandidateId?: string;
  partAId: string;
  partBId: string;
  region?: string;
  weightA: number;
  weightB: number;
  strength: number;
  priority: number;
  debugVisible?: boolean;
  seamPoints?: RigGlueSeamPoint[];
  vertexPairs?: RigGlueVertexPair[];
  tags?: string[];
  notes?: string;
  evidence?: RigGlueCandidateEvidence;
}
export type TrackingProvider = "manual" | "mediapipe-face-landmarker";
export type TrackingInputValues = Record<string, number>;
export type TrackingFilter = "ema" | "one-euro";
/** Shape applied to a normalized tracking input before scale/offset. */
export type TrackingResponseCurve = "linear" | "smoothstep" | "gamma";

export interface OneEuroFilterOptions {
  minCutoff?: number;
  beta?: number;
  derivativeCutoff?: number;
}

export interface TrackingMapping {
  id: string;
  enabled: boolean;
  source: string;
  parameter: string;
  scale: number;
  offset: number;
  min?: number;
  max?: number;
  smoothing: number;
  invert?: boolean;
  /** Normalized dead zone (0..0.95) applied around the calibrated neutral. */
  deadZone?: number;
  /** Input filter used before scale/offset are applied. */
  filter?: TrackingFilter;
  oneEuro?: OneEuroFilterOptions;
  /** Response shaping applied after input filtering (defaults to linear). */
  responseCurve?: TrackingResponseCurve;
  /** Exponent used by the gamma response curve (clamped to 0.25..4). */
  responseGamma?: number;
}

export interface TrackingEyeSync {
  enabled: boolean;
  /** Difference between eye openings below which both eyes are averaged. */
  winkThreshold: number;
  /** Hard keeps the legacy cutoff; smoothstep fades the sync weight at the threshold. */
  winkCurve?: "hard" | "smoothstep";
  /** Per-eye opening gain applied around the closed state (no offset). */
  leftGain?: number;
  rightGain?: number;
}

export interface RigTracking {
  enabled: boolean;
  provider: TrackingProvider;
  inputSmoothing: number;
  mappings: TrackingMapping[];
  /** Neutral-pose offsets per input source, captured by calibration. */
  calibration?: Record<string, number>;
  eyeSync?: TrackingEyeSync;
}

export interface ImportLayerBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ImportLayerReport {
  path: string;
  name: string;
  kind: "group" | "image" | "skipped";
  hidden: boolean;
  rawOpacity?: number;
  opacity: number;
  blendMode?: string;
  parentId: string;
  partId?: string;
  assetId?: string;
  hasCanvas: boolean;
  hasPixels: boolean;
  sampledPixels: number;
  nonTransparentSamples: number;
  transparentRatio: number;
  bounds: ImportLayerBounds;
  warnings: string[];
}

export interface RigImportReport {
  kind: "psd" | "images";
  fileName: string;
  importedAt: string;
  document: {
    width: number;
    height: number;
  };
  totals: {
    groups: number;
    imageLayers: number;
    skippedLayers: number;
    hiddenLayers: number;
    transparentLayers: number;
    lowOpacityLayers: number;
    warnings: number;
  };
  warnings: string[];
  layers: ImportLayerReport[];
}

export interface RigPhonemeReferenceTarget {
  id: string;
  label: string;
  partId: string;
  assetId?: string;
  sourcePath: string;
  aliases?: string[];
  compare?: {
    poseId?: string;
    parameterValues?: Partial<ParameterValues>;
  };
}

export interface RigPhonemeReferences {
  version: number;
  sourceGroupPartId?: string;
  sourceTags: string[];
  runtimePolicy: "hidden-runtime";
  targets: RigPhonemeReferenceTarget[];
}

export interface RigMetadata {
  /** Omitted for rigs authored with the original StandRig parameter conventions. */
  parameterConvention?: "cubism";
  source?: string;
  importedAt?: string;
  format?: string;
  notes?: string;
  importReport?: RigImportReport;
  previewParams?: Partial<ParameterValues>;
  deformationPaths?: import('./deformPath.js').DeformationPath[];
  phonemeReferences?: RigPhonemeReferences;
  [key: string]: unknown;
}

export type RigSymmetryLinkKind = "part" | "deformer" | "warp-pin" | "physics";
export interface RigSymmetryLink {
  kind: RigSymmetryLinkKind;
  sourceId: string;
  targetId: string;
  axis: "x";
  invertX?: boolean;
  preserveY?: boolean;
}
export interface RigSymmetryContract {
  version: 1;
  axis: "vertical";
  axisU: number;
  tolerance: number;
  confidence: number;
  protectedPartIds: string[];
  protectedDeformerIds: string[];
  protectedVertexIds: Record<string, string[]>;
  links: RigSymmetryLink[];
}
export interface RigDocument {
  schemaVersion: string;
  name: string;
  stage: StageDefinition;
  metadata?: RigMetadata;
  assets: AssetDefinition[];
  parameters: ParameterDefinition[];
  parts: RigPart[];
  deformers?: RigDeformer[];
  glueCandidates?: RigGlueCandidate[];
  glue?: RigGlue[];
  physics: RigPhysics;
  tracking?: RigTracking;
  symmetry?: RigSymmetryContract;
  facialPresets?: FacialPresets;
}

export const DEFAULT_TRANSFORM: Transform2D = {
  x: 0,
  y: 0,
  rotation: 0,
  scaleX: 1,
  scaleY: 1,
  pivotX: 0.5,
  pivotY: 0.5,
  opacity: 1
};

export function cloneRig(rig: RigDocument): RigDocument {
  return structuredClone(rig);
}
