import { fixture, op } from './modeling-fixture.mjs';
import { encodePng } from '@standrig/core/png';
import { executeModelingOperation } from '@standrig/core/modelingOps';
import { topologyHash } from '@standrig/core/meshObservation';
import { packRigDocument } from '@standrig/core/packedRig';
import { migrateRigDocument } from '@standrig/core/migration';
export function gridFixture(topology, pattern = false) {
  const original = fixture(),
    p = original.parts[0],
    m = p.artMesh;
  if (topology) m.generator.topology = topology;
  // Separate color gradients expose UV drift that an opaque flat texture can hide.
  if (pattern) {
    const data = new Uint8ClampedArray(100 * 100 * 4);
    for (let y = 0; y < 100; y++)
      for (let x = 0; x < 100; x++) {
        const checker = ((x >> 3) ^ (y >> 3)) & 1;
        data.set([24 + 2 * x, 32 + 2 * y, checker ? 220 : 60, checker ? 255 : 128], 4 * (y * 100 + x));
      }
    original.assets[0].src =
      'data:image/png;base64,' + Buffer.from(encodePng({ width: 100, height: 100, data })).toString('base64');
  }
  Object.assign(
    original.parameters.find((d) => d.id === 'ParamAngleX'),
    { min: -40, max: 40 },
  );
  const specs = [
    ['ParamEyeLOpen', 0, 0, 8],
    ['ParamMouthForm', 1, 1, 0],
    ['ParamEyeLSmile', 1, 0, -2],
    ['ParamEyeBallX', 1, 2, 0],
    ['ParamEyeBallY', 1, 0, 2],
  ];
  const offsets = (dx, dy) =>
    m.vertices.map((v) => ({ vertexId: v.id, x: dx * (v.u - 0.5), y: dy * (v.v - 0.5) }));
  m.bindings = specs.map(([parameter, input, x, y]) => ({
    parameter,
    additive: true,
    keys: [
      { input, offsets: offsets(x, y) },
      { input: input ? 0 : 1, offsets: [] },
    ],
  }));
  m.multiBindings = [
    {
      layerId: 'authored',
      parameters: ['ParamAngleX', 'ParamAngleY'],
      keyforms: [-40, -20, 0, 20, 40].flatMap((x) =>
        [-30, -15, 0, 15, 30].map((y) => ({
          inputs: { ParamAngleX: x, ParamAngleY: y },
          offsets: offsets(x * 0.1, y * 0.2),
        })),
      ),
    },
  ];
  p.bindings = [
    {
      parameter: 'ParamEyeBallX',
      property: 'x',
      additive: true,
      keys: [
        { input: -1, value: -1 },
        { input: 1, value: 1 },
      ],
    },
    {
      parameter: 'ParamEyeBallY',
      property: 'y',
      additive: true,
      keys: [
        { input: -1, value: -1 },
        { input: 1, value: 1 },
      ],
    },
  ];
  const candidate = structuredClone(original);
  const trial = executeModelingOperation(
    candidate,
    op({ type: 'artmesh-split-edge', edge: [0, 3], t: 0.25, expectedTopologyHash: topologyHash(m) }),
  );
  const reload = migrateRigDocument(JSON.parse(JSON.stringify(packRigDocument(candidate, 'lossless', 1))));
  return { original, reload, trial };
}
