import { createRectArtMesh } from '@standrig/core/artMesh';
import { DEFAULT_PARAMETERS } from '@standrig/core/parameters';
import { DEFAULT_TRANSFORM, RIG_SCHEMA_VERSION } from '@standrig/core/types';
import { encodePng } from '@standrig/core/png';
export function fixture() {
  const src =
    'data:image/png;base64,' +
    Buffer.from(encodePng({ width: 100, height: 100, data: new Uint8ClampedArray(40000).fill(255) })).toString(
      'base64',
    );
  const artMesh = createRectArtMesh(100, 100, { preset: 'eye', columns: 1, rows: 1 });
  artMesh.bindings = [
    {
      parameter: 'ParamEyeLOpen',
      additive: true,
      keys: [
        { input: 0, offsets: [{ vertexId: 'v-1-1', x: 0, y: -110 }] },
        { input: 1, offsets: [] },
      ],
    },
  ];
  return {
    schemaVersion: RIG_SCHEMA_VERSION,
    name: 'Synthetic',
    stage: { width: 128, height: 128 },
    parameters: structuredClone(DEFAULT_PARAMETERS),
    metadata: {},
    assets: [{ id: 'a', type: 'image', name: 'Eye', width: 100, height: 100, src }],
    parts: [
      {
        id: 'eye',
        name: 'Eye',
        assetId: 'a',
        kind: 'image',
        parentId: null,
        drawOrder: 0,
        visible: true,
        transform: { ...DEFAULT_TRANSFORM, x: 14, y: 14, pivotX: 0, pivotY: 0 },
        artMesh,
      },
    ],
    physics: { enabled: false, chains: [] },
  };
}
export const qa = { poses: ['neutral'], regions: ['full'], width: 240, height: 240, physics: false };
export const op = (action, id = 'edit') => ({ action, id, name: id, target: { partIds: ['eye'] } });

export function pairedEyes() {
  const rig = fixture(),
    p = rig.parts[0];
  p.role = 'eye-left';
  p.roleStatus = 'confirmed';
  p.artMesh.bindings = [];
  rig.parts.push({ ...structuredClone(p), role: 'eye-right', id: 'peer', drawOrder: 1 });
  return rig;
}
