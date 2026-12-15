import * as z from "zod";
const id=z.string().min(1).max(512);
const num=z.number().finite();
const ids=z.array(id).min(1).max(16);
const join={region:z.enum(["jaw-neck","neck-collar","hair-root","back-hair","shoulder","arm","sleeve","wrist","garment","waist","thigh","knee"]),
      partId:id,referencePartId:id,parameter:id,edge:z.enum(["top","bottom","left","right"]).optional(),
      additionalParameters:z.array(id).min(1).max(2).optional(),
      center:num.min(0).max(1).optional(),span:num.positive().max(1).optional(),
      minOverlap:num.positive().optional()};
const projection={
  surface:z.strictObject({
    shapes:z.record(id,z.enum(["face","eye","lid","nose","mouth","ear","neck","torso","chest","limb","skirt","garment","fringe","hair","back-hair","detail"])).optional(),
    occlusion:z.boolean().optional(),compose:z.boolean().optional()
  }).optional(),
  appearance:z.strictObject({
    shadePartIds:ids.optional(),
    reveals:z.array(z.strictObject({partId:id,parameter:id,closed:num,open:num,
      exponent:num.positive().max(4),anchor:num.min(0).max(1).optional()})).min(1).max(16).optional()
  }).optional(),
  partIds:ids, referencePartId:id.optional(), axes:z.tuple([id,id]).optional(),
  bounds:z.strictObject({left:num,top:num,width:num.positive(),height:num.positive()}).optional(),
  yawDegrees:num.min(-75).max(75).optional(),pitchDegrees:num.min(-75).max(75).optional(),
  depth:num.min(0).max(2).optional(),cameraDistance:num.positive().optional(),
  combinedPartIds:z.array(id).max(16).optional(),depthOffsets:z.record(id,num.min(-2).max(2)).optional()
};
const point=z.strictObject({x:num.min(-4).max(4),y:num.min(-4).max(4)});
const constraints=z.strictObject({
  segments:num.int().min(2).max(16),travel:num.min(.01).max(.55),
  compliance:num.min(0).max(.001),shapeCompliance:num.min(.001).max(.25),
  tipMass:num.min(.1).max(8),radius:num.min(0).max(.3),
  coupling:z.strictObject({group:id.max(128),strength:num.min(0).max(1)}),
  obstacles:z.array(z.strictObject({a:point,b:point,radius:num.min(.0001).max(2),
    motion:z.strictObject({parameter:id,dx:num.min(-2).max(2),dy:num.min(-2).max(2)}).optional()})).max(8)
}).partial();
const referenceImage=z.union([
  z.strictObject({file:id,sha256:z.string().regex(/^[0-9a-f]{64}$/)}),
  z.strictObject({png:z.string().startsWith("data:image/png;base64,").max(5800000)})
]);
export const geometryRequestSchema=z.strictObject({
  expectedRevision:id.optional(),candidateId:id.optional(),
  proposal:z.discriminatedUnion("mode",[
    z.strictObject({mode:z.literal("reference"),partIds:ids.max(8),axes:z.tuple([id,id]),
      stageRect:z.strictObject({x:num,y:num,width:num.positive(),height:num.positive()}),
      samples:z.array(z.strictObject({inputs:z.tuple([num,num]),image:referenceImage,
        layers:z.record(id,referenceImage).optional()})).min(1).max(8),
      contacts:z.array(z.strictObject({a:id,b:id,minPixels:num.int().min(1)})).max(4).optional(),
      renderPartIds:ids.optional(),maxShift:num.int().min(1).max(48).optional(),preview:z.boolean().optional()}),
    z.strictObject({mode:z.literal("dynamics"),strands:z.array(z.strictObject({partId:id,chainId:id,
      constraints:constraints.optional(),rootEdge:z.enum(["top","bottom","left","right"]).optional(),
      anchorFraction:num.min(0).lt(1).optional()})).min(1).max(8)}),
    z.strictObject({mode:z.literal("handles"),partId:id,parameter:id,input:num,maxOffset:num.positive().optional(),
      handles:z.array(z.strictObject({vertexId:id,x:num,y:num})).min(1).max(20000)}),
    z.strictObject({mode:z.literal("head"),...projection}),
    z.strictObject({mode:z.literal("body"),...projection}),
    z.strictObject({mode:z.literal("join"),...join,maxCorrection:num.positive().optional()}),
    z.strictObject({mode:z.literal("extension"),...join,maxPixels:num.int().min(1).max(2048).optional(),preview:z.boolean().optional()}),
    z.strictObject({mode:z.literal("sway"),partId:id,chainId:id,tipOffset:z.strictObject({x:num,y:num}),
      rootEdge:z.enum(["top","bottom","left","right"]).optional(),anchorFraction:num.min(0).lt(1).optional()}),
    z.strictObject({mode:z.literal("occlusion"),partId:id,referencePartId:id,parameter:id,
      frontAt:z.enum(["min","max"]),switchAt:num.optional(),maskPartId:id.optional()})
  ])
});
