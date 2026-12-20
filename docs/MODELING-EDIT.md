# Local modeling API

[実装・検証記録と適用範囲](MODELING-VERIFICATION.ja.md)

P0. POST /api/modeling/observe or standrig_observe with {} for capabilities, {"action":"artmesh-binding-key"} for strict inputs, or {"partId":"eye","values":{"ParamEyeLOpen":0},"start":0,"limit":64} for local/stage coordinates, adjacency and contributing key candidates. Pages use zero-based indices. Stage coordinates include skinning and stitches with physics disabled. Invisible parts return null stage coordinates.

For a dry run add "compare":{"partId":"eye","values":{},"solo":true,"overlay":true} to a transaction with explicit QA. Optional rect is x,y,width,height in stage pixels. Four 240px base64 PNGs show before, after, RGB and alpha deltas. Deltas exclude overlays. Supply expectedCandidateHash from the trial candidateHash on commit. Keep revision, QA and operations identical. Read the saved revision and repeat QA before accepting. No document migration required.

## P1

Use one target.partIds entry, read topologyHash again after every edit, and send it as expectedTopologyHash. For the synthetic quad use {"type":"artmesh-split-edge","edge":[0,3],"t":0.5,"expectedTopologyHash":"..."} with the envelope in API.md. See OPERATIONS.md for insertion, centroid subdivision, flip, connection across two adjacent faces, diagonal dissolution, region replacement, and removal by local collapse. Faces are zero-based triples. Supply the full incident fan for collapse. A single fixed endpoint stays fixed and the new point is free. Reprojection checks cover authored keys, neutral and explicit poses, with a 0.001 px ceiling. Unsupported attributes, missing references and invisible targets fail. Use GET /api/bundle for a self-contained copy. To roll back, call POST /api/checkpoints/restore with the checkpoint ID and saved revision. Existing mesh types are retained. Tests in topology.test.mjs and modeling-http.test.mjs.

artmesh-split retains vertex layouts and creates an independent part. artmesh-merge requires both target IDs, sourceHash and otherHash, compatible appearance, channels and explicit permission to update references. Different vertex layouts are supported. A warped projection outside tolerance fails with QA_REGRESSION and the worst pose. Both operations reproject the preserved vertices for authored and requested poses. Overlapping triangles in local or UV space and pinched boundaries fail validation.

### P1.2 references after a mesh merge

Merge supports different vertex layouts sharing the same texture, parent, draw order, masks and deformation channel definitions. Coincident rest position and UV require matching deltas and skin weights. The second owner's oldToNew and vertexIds report reindexing. Explicit allowGlueIds and allowPathIds allow the merge to update stitch and unbaked path references. Unsupported generated dependencies fail before saving. Vertex operations report preservedDependencies, including physics and seam owners. See tests/topology.test.mjs.

## P2

For form-copy, mirror, scale, subtract, average, blend and reset use space "local" and source/destination {partId,channel:"offsets",inputs:{ParamEyeLOpen:0},layerId:"correction"}. Omit layerId to read a manual binding. Write a fresh named additive layer or explicitly specify overwrite. One axis uses an existing ArtMesh blend shape, grids use multiBindings. Average requires both destination IDs in the target. Offset edits require matching mesh layouts. For a named single-axis PartBlendShape use channel "rotation" in degrees with space "local". On form-mirror and form-average set angleSign to -1 (default) or 1. Rotation reset leaves all other transform fields intact. See tests/form-edit.test.mjs.

## P3

Use deform-path-create with rest = four local pixel control points, bind vertexIds/radius, update poseId/inputs/curve, then bake the pose. Optional order controls additive layer order. The editor stores cubic arc-length coordinates in metadata.deformationPaths. Playback uses ordinary blend shapes. Specify keepGenerated on unbind. Append optional segments (up to 31 connected cubics after the first) in both create and update. Each anchor stores a fixed segment and local arc-length ratio. One to three input axes bake to an additive shape or grid. End locks apply to the whole chain. A tangent zero between arc samples also fails. Removing a layer referenced by a constraint requires removing the rule first. Edge and face insertions inherit weighted path deltas on later bakes. Deleting a referenced anchor requires unbinding first. See tests/deform-path.test.mjs.

## P4

Use blend-constraint-set with rule {id,enabled,shapeIds,parameter,curve:[{input,limit}]} or group/exclusive/total. One or more explicit ArtMesh owners may participate. Observe weights via standrig_observe or blend-constraint-inspect. Overlapping groups fail. Existing documents omit constraints. Enabled constraints, including shared rules, are preserved in portable bundle v2. Open these files in StandRig or Connect 0.3.2 or later. See tests/blend-rules.test.mjs.

### P4.1–3 channel constraints

A rule can select channel "x" or "y". Omission keeps the original whole-shape behavior. Opt in to signed reverse weights with signed:true. A cap curve accepts either a parameter or a driverShapeId. The latter consumes the driver's individually capped value before group selection and total limits, in dependency order. Cycles return DEPENDENCY_CYCLE. Inspect rawChannels and channels for each axis. Legacy raw and weight report the X channel. For a shared total or exclusion group, put all owners in target.partIds and use distinct shape IDs. Up to 32 owners may share a weight program. The rig records only peer weight definitions and rules, without mesh offsets. Inspection verifies that the snapshot still matches all owners. Use the same set of owners to remove the group before changing a peer driver or splitting parts. Ties use the stable shape ID.

## P5

parameter-edit takes parameterId, range [min,default,max], optional newId, group and label, and explicit allowPartIds/allowDeformerIds. parameter-key-edit adds, edits or removes a part transform key (value null). deformer-subtree clones detached nodes, compensates affine parents at pose, merges equivalent siblings or deletes unreferenced nodes. Include affected descendants and parts in target. arc-bake outputs ordinary additive XY keys with a chord error bound. glue-edit patches existing stitch pairs with per-pair movement shares, rest gaps, smoothing and strength. See tests/structure-edit.test.mjs.

### P5.1–4 structural controls

For deformer-subtree clone, external "duplicate" duplicates explicitly targeted parts and their child, mask, skinning, internal stitch and chain references with the prefix. Independent external inputs and image assets stay shared. Reject tied symmetry, generated owners, crossing stitches and shared output drivers. Cross-part blend links are cloned only when all owners are duplicated. Reparent reports per-pose worldErrors in pixels. Use ownerKind "deformer" on parameter-key-edit for deformer transform keys. Set speedTolerance on a periodic arc-bake to bound the measured endpoint velocity mismatch. For glue-edit, pin "a" or "b" holds that endpoint, pin "release" restores its share. Each pair's influence multiplies animated strength, unlike weight which divides the correction. Bundle v2 preserves the original pin, weight and influence of each vertex pair alongside animated strength. A multiplier of zero turns off correction for that pair.

A reparent may specify a fresh compensatorId to represent shear with two ordinary rotate/scale nodes. For an invertible warp supply correctionLayer to solve displacement through the actual posed projector and recheck every vertex. At rest the correction is constant. At a driven pose it is a new additive key. Declared QA poses return worldErrors separately. Singular fields, unrepresentable geometry and locked targets fail without a partial edit.

## P6

Use artwork-diff (dry run) with source {format:"psd",base64} or {format:"png",partId,base64,left?,top?}. Reuse source, expectedRevision and returned diffHash with artwork-remap. List every incomingId and exactly one of partId, newPartId or skip:true. Authorize all target IDs. Missing layers are retained, never deleted. Crops losing vertices fail. For a changed silhouette, acceptContour keeps the existing mesh, while fitAlpha explicitly maps the original alpha bounds to the new bounds and scales local deltas. Fit refuses fixed vertices, stitches and skinning. New assets use content-addressed PNGs and the normal checkpoint/atomic rig switch. See tests/artwork-remap.test.mjs.

### P6.3–4 contour registration and publication

For a nonuniform redraw supply one assignment.surface with from and to arrays of normalized UV landmarks plus a flat triangles index list. Both charts must have valid winding and cover the affected mesh and pivot. The local derivative remaps additive offsets. Protected or unsupported dependencies block publication. The service stages new content-addressed PNGs, verifies their bytes, then switches the Rig. On a failed switch it restores the previous manifest bytes and removes only newly created unreferenced objects. A conflicting external manifest edit stops cleanup. tests/artwork-remap.test.mjs injects a failure after publication and checks byte equality.

## P8

repair-local accepts an explicit single owner or issueType "auto" with up to 32 candidate partIds. Use pose {} for head XY and expression discovery, or constrain the pose. The parameter is inferred by testing active drivers against their neutral values unless supplied. Optional referencePng is a base64 PNG up to 240 × 240 of the target alone on the transparent, centered, aspect-fitted stage. It is scored in premultiplied RGBA using the same CPU renderer and textures on every trial. For the synthetic eye use {"type":"repair-local","issueType":"inversion","pose":{"ParamEyeLOpen":0},"parameter":"ParamEyeLOpen"}. Submit with commit:false and QA covering closed, open and intermediate values. Read operationResults[0].details and compare images. The service reports coverage.before and coverage.after for the selected correction at the issue pose. These count nontransparent pixels in a solo CPU render with masks at up to 1024 pixels on the longest side. The original and each otherwise passing candidate must also draw at rest, the midpoint and the requested QA poses. Zero visible pixels block saving. The accepted report includes checkedSoloPoses for these extra tests. Only commit an accepted result with autoCommit:true, commit:true and expectedCandidateHash. Candidates are additive corrections to a single driver or a uniquely matched two- or three-axis key, a conditional cap for an interfering shape, or an update and rebake of a generated path. To replay a curve candidate run after.prepare before after.replay. Missing reference alpha produces a stage-space region for artwork repair under issueType "coverage". Without a bound path, curve requests return the missing dependency. Attempts are ordered by remaining violations, distortion, image error and change size. At most eight trials run across up to three rounds, stopping after two consecutive rounds without improvement. The solver does not enable hidden parts or change ranges. See tests/repair-local.test.mjs.

## Extended regression checks

Run these commands after the workspace build. The browser test starts an isolated temporary profile and a loopback test server. It checks exact before/after equality per renderer and reports raw RGBA differences between renderers. The pattern run adds a gradient, partial alpha and a checkerboard to expose texture coordinate errors.

```sh
node scripts/check-modeling-grid.mjs
node scripts/check-modeling-motion.mjs
node scripts/check-modeling-browser.mjs "<Chromium executable>"
node scripts/check-modeling-browser.mjs "<Chromium executable>" --pattern
```

### Motion repair in repair-local

Use `{"type":"repair-local","issueType":"jump","pose":{}}` on one visible image mesh. The automatic mode also considers motion when the local distortion count is zero. The solver measures relative and absolute changes in projected coordinates at 9 and 17 samples per axis. It inverts the posed projection onto a separate additive layer, holding neutral and eight extremes fixed. Include combined head/body poses in the transaction QA to constrain compression near the limit. Reference regressions, locked vertices, shared blend owners, mask providers and hidden samples cannot be silently accepted. A previous repair layer is protected. Preview and review before explicitly committing with the candidate hash.

For a measured connection specify `"issueType":"connection","parameter":"ParamBodyAngleX","connection":{"peerPartId":"collar","vertexId":"v1","peerVertexId":"v4","maxDriftPx":0.5}`. Supply real vertex IDs and a project-specific limit in stage pixels. The peer stays fixed. The owner retains the neutral offset at the seam. Intermediate samples between fitted keys are checked separately. Missing artwork still requires coverage review. See `tests/repair-motion.test.mjs`.

### Matching a revised PSD

Set `source.fitStage:true` on both PSD actions only for a proportional reduction to the current stage. An enlarged or mismatched aspect ratio is rejected. Keep the same revision, source and options for the preview hash. The default retains the PSD pixel dimensions. Candidate evidence includes the Photoshop layer ID when available, group and name changes, and the difference of an 8×8 alpha coverage grid inside a comparable stage rectangle. ID alone is insufficient. Competing matches and conflicting IDs remain visible for review. The displayed suggestions never authorize changes.

For an explicitly matched redraw, `fitAlpha:true` with `preservePlacement:true` adjusts the pivot and compensates for the new texture scale in the existing parent frame. Multiplicative scale animation remains dimensionless. Absolute or additive scale channels, dependent children, physical targets, affine or surface warps and protected geometry need manual registration. The default behavior without this option retains the incoming placement. Keep missing layers and mark every unselected incoming layer with `skip:true`.

### Visual checks on rendered poses

Use `visual` in the QA request or a transaction's QA settings. The same fields are available on `standrig_qa_check`. Choose limits for the project and the requested pixel resolution before comparing revisions. This example uses a fixed 240-pixel view.

```json
{
  "regions": ["full", "face"],
  "width": 240,
  "height": 240,
  "physics": false,
  "poseSamples": [
    {"poseId": "neutral", "values": {}},
    {"poseId": "half", "values": {"ParamAngleX": 15}},
    {"poseId": "turn", "values": {"ParamAngleX": 30}}
  ],
  "visual": {
    "alphaThreshold": 128,
    "minHolePixels": 12,
    "minIslandPixels": 16,
    "transitions": [
      {"before":"neutral", "mid":"half", "after":"turn", "maxCentroidErrorPx":2, "maxExcursionRatio":0.1}
    ]
  }
}
```

Each entry compares connected alpha regions with neutral. A growing enclosed hole, extra foreground component or disappearance adds a visual issue to the normal QA result. The largest qualifying hole includes a bounding box. For a focused view, `compositeUncoveredPixels` counts the pixels below the alpha threshold across all qualifying holes when the other layers are drawn with the same camera. A zero count can identify a gap covered by another layer. Inspect the actual layers for incorrect overlap.

Supply up to 16 explicit transition triples. Each named midpoint must lie halfway between its endpoint parameter vectors. The alpha-weighted centroid error measures deviation from linear movement in rendered pixels. The excursion ratio measures how far premultiplied RGBA at the midpoint falls outside the endpoint range, normalized by visible support. For a pure head or body roll, `rollArcErrorPx` measures deviation in pixels from the path implied by the requested degrees. The linear error remains available even when the renderer verifies a rotation. Transitions run on one worker to preserve all three frames. Only measurements are returned. Any failing entry remains available through the normal failure-image endpoint. Keep the same limits between trials and retain visual review before acceptance.

### Verifying visual findings

The default visual audit measures every pixel of every qualifying hole in the same camera's full composite. Only complete opacity (255 throughout) verifies coverage. A single translucent pixel, an uncovered second hole or a full-frame defect still fails. For pure roll, verification requires a measurable, unclipped silhouette with a consistent principal axis, direction, shape and midpoint. The observed and commanded arcs must both meet the existing centroid limit. Neither test clears separate colour, island, geometry or reference failures. Set `visual.rawFindings: true` to replay the unfiltered findings with the measurements attached. Inspect `verifiedCoverage`, `verifiedRoll` and the raw measurements when reviewing a candidate.

### Verifying a repair on a mask source

Use `maskPolicy: "verify-dependents"` on an isolated `repair-local` preview. The default keeps mask sources protected. Supply QA poses that actually reveal each dependent, including toggled accessories. The service checks the full dependent graph, including inherited, union, inverted and nested masks, against the original solo renders. It compares every RGBA byte through digests at the normal solo resolution (up to 1024 on the long side) independently of any smaller reference. For jump repairs this includes anchors and the largest correction in each occupied angular sector. A changed image, an unseen part, an unresolved or protected dependency, a clipped stack requiring a backdrop, missing evidence or budget exhaustion blocks the proposal. Inspect `attempts[].maskEvidence` for the first difference and the number of comparisons. This is evidence for the sampled poses only. Recheck the full composite and combined edits separately. Preview and explicit hash-bound commit rules still apply.

### Checking whether a part reaches the final image

For one camera and up to eight image parts, use `visual.requiredPartIds` with poses where those parts should contribute. The budget is 64 part/pose combinations including the neutral reference. The check compares the full composite against a second render omitting just that draw. It records `visual.contributions` and reports `visual-no-contribution` for zero changed pixels. This also detects an opaque reference illustration covering a correctly rigged part. An intentionally closed eyelid or fully covered accessory can legitimately contribute zero pixels. Inspect the camera, visibility and layer stack before editing. The check never changes the model.

```json
{
  "poses": ["neutral"],
  "regions": ["face"],
  "width": 240,
  "height": 240,
  "supersample": 2,
  "visual": {
    "minHolePixels": 12,
    "minIslandPixels": 16,
    "requiredPartIds": ["leftBrow", "rightBrow"]
  }
}
```

Use actual destination IDs. Japanese knot and seam names are excluded from the eye lookup, cuff openings from the mouth lookup and ankle or wrist names from the neck lookup. If an older camera included those parts, compare the original and candidate with the same updated camera. Retain the previous baseline separately.
