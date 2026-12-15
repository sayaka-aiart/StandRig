import * as z from "zod";
const id=z.string().min(1).max(512);
const num=z.number().finite();
const ids=z.array(id).min(1).max(16);
const join={region:z.enum(["jaw-neck","neck-collar","hair-root","back-hair","shoulder","arm","sleeve","wrist","garment","waist","thigh","knee"]),
      partId:id,referencePartId:id,parameter:id,edge:z.enum(["top","bottom","left","right"]).optional(),
      additionalParameters:z.array(id).min(1).max(2).optional(),
      center:num.min(0).max(1).optional(),span:num.positive().max(1).optional(),
      minOverlap:num.positive().optional()};
const shapes=z.record(id,z.enum(["face","eye","lid","nose","mouth","ear","neck","torso","chest","limb","skirt","garment","fringe","hair","back-hair","detail"]));
const projection={
  surface:z.strictObject({
    shapes:shapes.optional(),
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
const coord=num.min(-1e6).max(1e6),degree=num.min(-180).max(180);
const xyz=z.strictObject({x:coord,y:coord,z:coord});
const rotation=z.strictObject({x:degree,y:degree,z:degree});
const bone=z.strictObject({id,parent:id.optional(),from:xyz,to:xyz,horizontal:rotation.optional(),vertical:rotation.optional()});
const skin=z.strictObject({partId:id,bones:ids.max(64),radius:num.positive().optional(),
  weights:z.record(id,z.array(z.strictObject({bone:id,weight:num.min(0)})).min(1).max(4)).optional()});
const small3=z.strictObject({x:num.min(-4).max(4),y:num.min(-4).max(4),z:num.min(-4).max(4)});
const box=z.strictObject({center:small3,half:small3,round:num.min(0).max(2)});
const boxes=z.array(box).max(6).optional();
const colliders=z.array(z.strictObject({a:small3,b:small3,radius:num.positive().max(2),
      attachment:z.strictObject({parameter:id,pivot:small3,degreesPerUnit:rotation}).optional()})).max(8).optional();
const unit=num.min(0).max(1);
const face=z.strictObject({bind:ids.max(9).optional(),follow:unit.optional(),contour:unit.optional(),depthFit:unit.optional()});
const orbit=z.strictObject({iris:id,upper:id.optional(),lower:id.optional(),shine:id.optional(),gaze:projection.axes,
  blink:id.optional(),strength:unit.optional(),aperture:z.boolean().optional()});
const corrective=z.strictObject({partId:id,axes:z.union([z.tuple([id,id]),z.tuple([id,id,id])]),
  samples:z.array(z.strictObject({inputs:z.array(num).min(2).max(3),x:coord,y:coord})).min(1).max(12),
  centre:z.strictObject({x:coord,y:coord}).optional(),radius:num.positive().optional(),spread:num.min(.1).max(2).optional()});
const referenceImage=z.union([
  z.strictObject({file:id,sha256:z.string().regex(/^[0-9a-f]{64}$/)}),
  z.strictObject({png:z.string().startsWith("data:image/png;base64,").max(5800000)})
]);
const calibrate=z.strictObject({
  stageRect:z.strictObject({x:num,y:num,width:num.positive(),height:num.positive()}),
  views:z.array(z.strictObject({inputs:z.tuple([num,num]),image:referenceImage})).min(2).max(8),
  volume:unit.optional(),temporal:unit.optional(),previewSearch:z.boolean().optional(),searchOnly:z.boolean().optional(),preview:z.boolean().optional(),
  seed:z.tuple([num.min(-.45).max(.85),num.min(-.11).max(.11),num.min(-.11).max(.11),num.min(-.11).max(.11)]).optional()
});
const spatial=z.strictObject({mode:z.literal("spatial"),region:z.enum(["head","body"]),partIds:ids.max(10),face:face.optional(),calibrate:calibrate.optional(),
  eyes:z.array(orbit).min(1).max(2).optional(),correctives:z.array(corrective).min(1).max(6).optional(),
  referencePartId:id.optional(),axes:projection.axes,bones:z.array(bone).min(1).max(64).optional(),
  goals:z.array(z.strictObject({upper:id,lower:id,pole:xyz,horizontal:xyz.optional(),vertical:xyz.optional()})).max(8).optional(),
  skins:z.array(skin).max(10).optional(),depth:projection.depth,depthOffsets:projection.depthOffsets,shapes:shapes.optional(),
  light:z.strictObject({partIds:ids.max(10),direction:xyz,strength:num.min(0).max(1).optional(),
    ambientOcclusion:num.min(0).max(1).optional(),local:z.strictObject({
      casters:ids.max(10).optional(),shadow:unit.optional(),rim:unit.optional(),anisotropy:unit.optional(),bands:num.int().min(2).max(12).optional()
    }).optional()}).optional(),
  drapes:z.array(z.strictObject({partId:id,travel:num.min(.01).max(.55),depthTravel:num.min(0).max(.55),
    cloth:z.strictObject({columns:num.int().min(2).max(9).optional(),rows:num.int().min(2).max(9).optional(),
      shear:unit.optional(),bend:unit.optional(),boxes,selfCollision:z.boolean().optional()}).optional(),
    anchorFraction:num.min(0).lt(1).optional(),colliders})).max(4).optional(),
  occlusion:z.array(z.strictObject({partId:id,referencePartId:id,axis:z.enum(["horizontal","vertical"]).optional()})).max(4).optional(),
  previewBatch:z.boolean().optional(),cameraDistance:projection.cameraDistance,samples:z.union([z.literal(3),z.literal(5)]).optional(),compose:z.boolean().optional()});
const point=z.strictObject({x:num.min(-4).max(4),y:num.min(-4).max(4)});
const constraints=z.strictObject({
  spatial:z.strictObject({depthTravel:num.min(0).max(.55),
    bend:unit.optional(),twist:unit.optional(),inertia:unit.optional(),boxes,selfCollision:z.boolean().optional(),
    contactGroup:z.strictObject({id,origin:small3}).optional(),
    outputs:z.array(z.strictObject({parameter:id,component:z.enum(["bend","depth","twist"]),at:num.min(.15).max(.95)})).min(1).max(4).optional(),
    depthInput:z.strictObject({parameter:id,scale:num.min(-10).max(10)}).optional(),
    viewYaw:num.min(-85).max(85).optional(),cameraDistance:num.min(2).max(100).optional(),
    colliders}),
  segments:num.int().min(2).max(16),travel:num.min(.01).max(.55),
  compliance:num.min(0).max(.001),shapeCompliance:num.min(.001).max(.25),
  tipMass:num.min(.1).max(8),radius:num.min(0).max(.3),
  coupling:z.strictObject({group:id.max(128),strength:num.min(0).max(1)}),
  obstacles:z.array(z.strictObject({a:point,b:point,radius:num.min(.0001).max(2),
    motion:z.strictObject({parameter:id,dx:num.min(-2).max(2),dy:num.min(-2).max(2)}).optional()})).max(8)
}).partial();
export const geometryRequestSchema=z.strictObject({
  expectedRevision:id.optional(),candidateId:id.optional(),
  proposal:z.discriminatedUnion("mode",[
    spatial,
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
