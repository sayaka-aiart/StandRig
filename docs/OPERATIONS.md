# Modeling operation actions

Generated from `packages/core/src/operationRegistry.ts`. Read `packages/core/src/types.ts` for referenced Rig*, Binding*, Parameter* and Transform* types.

TypeScript action types and Zod schemas are derived from the same registry. HTTP and MCP share a `type`-discriminated union in `packages/contracts`; unknown keys in typed objects are rejected. Run `npm run schemas` after changing types.

Each operation requires `id`, `name`, `target`, `action`; `enabled` is optional. Target is `{partIds?: string[], roles?: RigPartRole[], deformerIds?: string[]}`. Confirm IDs from this model. Some actions require matching target and action IDs. `facial-presets-set` is rig-wide and requires `target:{}`; see docs/FACIAL.md for the catalog type.

## strand-constraints

```ts
{ type: "strand-constraints"; chainId: string; constraints: StrandConstraints | null }
```

## artwork-extend

```ts
{ type: "artwork-extend"; sourceAssetId: string; pixelHash: string; edge: "top" | "bottom" | "left" | "right"; start: number; lengths: number[] }
```

## facial-presets-set

```ts
{ type: "facial-presets-set"; presets: FacialPresets | null }
```

## blend-shape-set

```ts
{ type: "blend-shape-set"; shape: ExtendedBlendShape }
```

## deform-brush

```ts
{ type: "deform-brush"; brush: DeformBrush }
```

## transform

```ts
{ type: "transform"; property: TransformProperty; operator: "add" | "set" | "multiply"; value: number }
```

## part-visibility

```ts
{ type: "part-visibility"; visible: boolean }
```

## part-blend-colors

```ts
{ type: "part-blend-colors"; colors: RigPartBlendColors | null }
```

## part-draw-order

```ts
{ type: "part-draw-order"; drawOrder: number; binding?: RigDrawOrderBinding | null }
```

## part-blend-mode

```ts
{ type: "part-blend-mode"; mode: RigBlendMode }
```

## part-tint

```ts
{ type: "part-tint"; tint: RigPartTint | null }
```

## part-contour-shade

```ts
{ type: "part-contour-shade"; shade: RigContourShade | null }
```

## part-alpha-reveal

```ts
{ type: "part-alpha-reveal"; reveal: RigAlphaReveal | null }
```

## part-clip

```ts
{ type: "part-clip"; clip: RigClip | null }
```

## role-confirm

```ts
{ type: "role-confirm"; role: RigPartRole }
```

## role-reclassify

```ts
{ type: "role-reclassify"; expectedRole: RigPartRole; role: RigPartRole; reason: string }
```

## parameter-add

```ts
{ type: "parameter-add"; parameter: ParameterDefinition }
```

## deformer-create

```ts
{ type: "deformer-create"; deformer: RigDeformer }
```

## deformer-kind-set

```ts
{ type: "deformer-kind-set"; deformerId: string; kind: "group" | "rotate" | "warp"; warp?: RigDeformer["warp"] }
```

## deformer-targets-set

```ts
{ type: "deformer-targets-set"; deformerId: string; targetPartIds: string[]; mode?: "replace" | "merge" }
```

## deformer-parent-set

```ts
{ type: "deformer-parent-set"; deformerId: string; parentId: string | null }
```

## deformer-origin

```ts
{ type: "deformer-origin"; deformerId: string; x: number; y: number }
```

## deformer-transform

```ts
{ type: "deformer-transform"; deformerId: string; property: TransformProperty; operator: "set" | "add" | "multiply"; value: number }
```

## artmesh-offset

```ts
{ type: "artmesh-offset"; x: number; y: number; uv?: { minU: number; maxU: number; minV: number; maxV: number } }
```

## artmesh-binding-key

```ts
{ type: "artmesh-binding-key"; parameter: string; input: number; offsets: RigArtMeshVertexOffset[]; additive?: boolean; interpolation?: ParameterInterpolation; curve?: ParameterCurve }
```

## artmesh-multi-key

```ts
{ type: "artmesh-multi-key"; parameters: [string, string] | [string, string, string]; layerId?: string; inputs: Record<string, number>; offsets: RigArtMeshVertexOffset[]; additive?: boolean; interpolation?: ParameterInterpolation; curve?: ParameterCurve }
```

## artmesh-blend-shape

```ts
{ type: "artmesh-blend-shape"; id: string; parameter: string; neutralInput: number; targetInput: number; offsets: RigArtMeshVertexOffset[]; additive?: boolean; interpolation?: ParameterInterpolation; curve?: ParameterCurve }
```

## artmesh-mirror-key

```ts
{ type: "artmesh-mirror-key"; parameter: string; sourceInput: number; targetInput: number; axisU?: number; tolerance?: number; protectVertexIds?: string[]; additive?: boolean; interpolation?: ParameterInterpolation; curve?: ParameterCurve }
```

## artmesh-generate

```ts
{ type: "artmesh-generate"; preset: RigArtMeshPreset; topology?: RigArtMeshTopology; columns: number; rows: number; alphaThreshold?: number; quality?: RigArtMeshQuality }
```

## artmesh-rebuild

```ts
{ type: "artmesh-rebuild"; preset: RigArtMeshPreset; topology?: RigArtMeshTopology; columns: number; rows: number; alphaThreshold?: number; quality?: RigArtMeshQuality; preserveBindings?: boolean }
```

## artmesh-quality

```ts
{ type: "artmesh-quality"; quality: RigArtMeshQuality; merge?: boolean }
```

## binding-key

```ts
{ type: "binding-key"; parameter: string; property: TransformProperty; input: number; value: number; additive?: boolean; interpolation?: ParameterInterpolation; curve?: ParameterCurve }
```

## warp-pin-binding-key

```ts
{ type: "warp-pin-binding-key"; deformerId: string; pinId: string; parameter: string; property: WarpPinBindingProperty; input: number; value: number; additive?: boolean; interpolation?: ParameterInterpolation; curve?: ParameterCurve }
```

## deformer-binding-key

```ts
{ type: "deformer-binding-key"; deformerId: string; parameter: string; property: BindingProperty; input: number; value: number; additive?: boolean; interpolation?: ParameterInterpolation; curve?: ParameterCurve }
```

## deformer-binding-remove

```ts
{ type: "deformer-binding-remove"; deformerId: string; parameter: string; property: BindingProperty }
```

## deformer-split

```ts
{ type: "deformer-split"; sourceDeformerId: string; parentDeformerId: string; moveParameterIds: string[]; parentName?: string; expectedParentId?: string; parentTags?: string[]; sourceTags?: string[] }
```

## deformer-rotation-metadata

```ts
{ type: "deformer-rotation-metadata"; deformerId: string; metadata: RigRotationDeformerMetadata }
```

## symmetry-contract

```ts
{ type: "symmetry-contract"; contract: RigSymmetryContract }
```

## symmetry-artmesh-bindings

```ts
{ type: "symmetry-artmesh-bindings"; links: RigSymmetryLink[]; overwrite?: boolean }
```

## artmesh-split

```ts
{ type: "artmesh-split"; sourceHash: string; faces: number[]; newPartId: string }
```

## artmesh-merge

```ts
{ type: "artmesh-merge"; sourceHash: string; otherHash: string; otherPartId: string; allowGlueIds?:string[]; allowPathIds?:string[] }
```

## artmesh-split-edge

```ts
{ type: "artmesh-split-edge"; expectedTopologyHash: string; edge: [number,number];
    /** @exclusiveMinimum 0
     * @exclusiveMaximum 1 */
    t: number }
```

## artmesh-insert-vertex

```ts
{ type: "artmesh-insert-vertex"; expectedTopologyHash: string; face: number; barycentric: [number,number,number] }
```

## artmesh-subdivide

```ts
{ type: "artmesh-subdivide"; expectedTopologyHash: string; faces: number[] }
```

## artmesh-flip-edge

```ts
{ type: "artmesh-flip-edge"; expectedTopologyHash: string; edge: [number,number] }
```

## artmesh-connect

```ts
{ type: "artmesh-connect"; expectedTopologyHash: string; edge: [number,number]; faces: [number,number] }
```

## artmesh-dissolve

```ts
{ type: "artmesh-dissolve"; expectedTopologyHash: string; edge: [number,number] }
```

## artmesh-retriangulate

```ts
{ type: "artmesh-retriangulate"; expectedTopologyHash: string; faces: number[]; triangles: [number,number,number][]; requiredEdges: [number,number][] }
```

## artmesh-collapse-edge

```ts
{ type: "artmesh-collapse-edge"; expectedTopologyHash: string; vertex: number; keep: number; faces: number[] }
```

## artmesh-remove-vertex

```ts
{ type: "artmesh-remove-vertex"; expectedTopologyHash: string; vertex: number; keep: number; faces: number[] }
```

## form-copy

```ts
{ type: "form-copy"; destination: FormRef; space: "local"; overwrite?: boolean; source: FormRef }
```

## form-mirror

```ts
{ type: "form-mirror"; destination: FormRef; space: "local"; overwrite?: boolean; source: FormRef; axisU?: number; angleSign?: -1 | 1; pairs?: Record<string,string> }
```

## form-blend

```ts
{ type: "form-blend"; destination: FormRef; space: "local"; overwrite?: boolean; source: FormRef; other: FormRef; amount: number }
```

## form-average

```ts
{ type: "form-average"; destination: FormRef; space: "local"; overwrite?: boolean; source: FormRef; other: FormRef; amount: number; axisU?: number; angleSign?: -1 | 1; pairs?: Record<string,string>; otherDestination: FormRef }
```

## form-subtract

```ts
{ type: "form-subtract"; destination: FormRef; space: "local"; overwrite?: boolean; source: FormRef; other: FormRef }
```

## form-scale

```ts
{ type: "form-scale"; destination: FormRef; space: "local"; overwrite?: boolean; source: FormRef; amount: number }
```

## form-reset

```ts
{ type: "form-reset"; destination: FormRef; space: "local"; overwrite?: boolean }
```

## deform-path-create

```ts
{ type: "deform-path-create"; pathId: string; rest: Bezier; segments?: Bezier[]; order?: number }
```

## deform-path-bind

```ts
{ type: "deform-path-bind"; pathId: string; vertexIds: string[]; radius: number; falloff?: number; fixEnds?: boolean; mask?: Record<string,number> }
```

## deform-path-update

```ts
{ type: "deform-path-update"; pathId: string; poseId: string; inputs: Record<string,number>; curve: Bezier; segments?: Bezier[] }
```

## deform-path-bake

```ts
{ type: "deform-path-bake"; pathId: string; poseId: string }
```

## deform-path-unbind

```ts
{ type: "deform-path-unbind"; pathId: string; keepGenerated: boolean }
```

## blend-constraint-set

```ts
{ type: "blend-constraint-set"; rule: BlendRule }
```

## blend-constraint-remove

```ts
{ type: "blend-constraint-remove"; ruleId: string }
```

## blend-constraint-inspect

```ts
{ type: "blend-constraint-inspect"; values: Record<string,number> }
```

## parameter-edit

```ts
{ type: "parameter-edit"; parameterId:string; newId?:string; label?:string; group?:string; range?:[number,number,number]; allowPartIds:string[]; allowDeformerIds:string[] }
```

## parameter-key-edit

```ts
{ type: "parameter-key-edit"; ownerId:string; ownerKind?:"part"|"deformer"; parameterId:string; property:TransformProperty; input:number; value:number|null; rebind?:string }
```

## deformer-subtree

```ts
{ type: "deformer-subtree"; deformerId:string; mode:"clone"|"reparent"|"merge"|"delete"; prefix?:string; parentId?:string|null; external:"preserve"|"reject"|"duplicate"; compensatorId?:string; correctionLayer?:string; pose?:Record<string,number> }
```

## glue-edit

```ts
{ type: "glue-edit"; glueId:string; pairs:{a:string;b:string;weight?:number;restDx?:number;restDy?:number;influence?:number;pin?:"a"|"b"|"release"}[]; remove?:[string,string][]; strength?:number; smoothing?:number; falloff?:number }
```

## arc-bake

```ts
{ type: "arc-bake"; ownerId:string; parameterId:string; center:[number,number]; radius:number; angles:[number,number]; direction:"cw"|"ccw"; midpoint?:number; periodic?:boolean; speedTolerance?:number; tolerance:number }
```

## artwork-diff

```ts
{ type: "artwork-diff"; source: ArtworkInput }
```

## artwork-remap

```ts
{ type: "artwork-remap"; source: ArtworkInput; diffHash:string; assignments:{incomingId:string; partId?:string; newPartId?:string; skip?:boolean; acceptContour?:boolean; fitAlpha?:boolean; preservePlacement?:boolean; surface?:{from:[number,number][];to:[number,number][];triangles:number[]}}[] }
```

## repair-local

```ts
{ type: "repair-local"; maskPolicy?:"verify-dependents"; issueType:"auto"|"inversion"|"interference"|"curve"|"coverage"|"jump"|"connection"; connection?:{peerPartId:string; vertexId:string; peerVertexId:string; maxDriftPx:number}; pose:Record<string,number>; parameter?:string; shapeId?:string; pathId?:string; poseId?:string; referencePng?:string; region?:{x:number;y:number;width:number;height:number}; candidates?:number; rounds?:number; timeMs?:number; memoryMiB?:number; autoCommit?:boolean }
```
