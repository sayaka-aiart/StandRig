// SPDX-License-Identifier: Apache-2.0
import { PNG } from 'pngjs';
import { DEFAULT_TRANSFORM } from '@standrig/core/types';
import { BODY_X_PARAMETER, bodySurfaces, projectBodyMesh } from '@standrig/core/bodyProjection';
import { emptyRig } from '../init-empty.mjs';

function crop({ image, at }, snap = 1) {
  const { width: w, height: h, data } = image;
  let x0 = w,
    x1 = 0,
    y0 = h,
    y1 = 0;
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      if (!data[(j * w + i) * 4 + 3]) continue;
      x0 = Math.min(x0, i);
      y0 = Math.min(y0, j);
      x1 = Math.max(x1, i + 1);
      y1 = Math.max(y1, j + 1);
    }
  if (x1 <= x0 || y1 <= y0) throw Error('Empty body layer');
  const lo = (v) => Math.max(0, Math.floor((v - 4) / snap) * snap),
    hi = (v) => Math.ceil((v + 4) / snap) * snap;
  const l = lo(x0),
    t = lo(y0),
    width = Math.min(w, hi(x1)) - l,
    height = Math.min(h, hi(y1)) - t;
  const pixels = new PNG({ width, height });
  for (let j = 0; j < height; j++) {
    const start = ((t + j) * w + l) * 4;
    pixels.data.set(data.subarray(start, start + width * 4), j * width * 4);
  }
  return {
    pixels,
    origin: [at[0] + l, at[1] + t],
    alphaBounds: { left: x0 - l, top: y0 - t, width: x1 - x0, height: y1 - y0 }
  };
}

// Keep the regular grid in texture space. Drop transparent cells with a
// two-pixel margin so antialiased tips and narrow, disconnected islands survive.
function topology({ pixels: { data, width, height }, alphaBounds }, step) {
  const cols = Math.ceil(width / step),
    rows = Math.ceil(height / step);
  const dx = width / cols,
    dy = height / rows;
  const occupied = (i, j) => {
    const l = Math.max(0, Math.floor(i * dx) - 2),
      r = Math.min(width, Math.floor((i + 1) * dx) + 3);
    const y0 = Math.max(0, Math.floor(j * dy) - 2),
      y1 = Math.min(height, Math.floor((j + 1) * dy) + 3);
    for (let y = y0; y < y1; y++) for (let x = l; x < r; x++) if (data[(y * width + x) * 4 + 3]) return true;
    return false;
  };
  const ids = new Set(),
    faces = [];
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      if (!occupied(i, j)) continue;
      const a = j * (cols + 1) + i,
        b = a + cols + 1;
      ids
        .add(a)
        .add(a + 1)
        .add(b)
        .add(b + 1);
      faces.push(a, a + 1, b + 1, a, b + 1, b);
    }
  const index = new Map();
  const vertices = Array.from(ids)
    .sort((a, b) => a - b)
    .map((k, i) => {
      index.set(k, i);
      const x = +(dx * (k % (cols + 1))).toFixed(5),
        y = +(dy * Math.floor(k / (cols + 1))).toFixed(5);
      return { id: 'v' + i, x, y, u: x / width, v: y / height };
    });
  return {
    version: 1,
    enabled: true,
    generator: {
      preset: 'outline',
      topology: 'alpha-contour',
      columns: Math.min(16, cols),
      rows: Math.min(16, rows),
      alphaThreshold: 1,
      alphaBounds
    },
    vertices,
    triangles: faces.map((k) => index.get(k))
  };
}

export function buildBodyRig({ plan, fit, scale, layers }) {
  const surfaces = bodySurfaces(fit, plan),
    rig = emptyRig();
  rig.name = plan.label;
  rig.stage = { width: plan.canvas[0], height: plan.canvas[1], background: 'transparent' };
  Object.assign(
    rig.parameters.find((p) => p.id === BODY_X_PARAMETER),
    { min: -40, max: 40, default: 0, step: 0.25, label: '体の向き X (°)' }
  );
  const depth = {},
    geometry = {};
  for (const [id, t] of Object.entries(plan.layers)) {
    const surface = surfaces.get(t.bind);
    if (!surface) throw Error(id + ': unknown body surface ' + t.bind);
    const layer = crop(layers.get(id), t.snap);
    const { pixels, origin } = layer;
    const name = t.name ?? id,
      assetId = 'front-' + id;
    const mesh = topology(layer, t.step);
    let result;
    try {
      result = projectBodyMesh(mesh, origin, plan.neck, scale, surface, t.soleLock);
    } catch (e) {
      throw Error(id + ': ' + e.message, { cause: e });
    }
    mesh.bindings = [result.binding];
    rig.assets.push({
      id: assetId,
      name,
      type: 'image',
      width: pixels.width,
      height: pixels.height,
      src: 'data:image/png;base64,' + PNG.sync.write(pixels).toString('base64')
    });
    const part = {
      id,
      name,
      role: t.role,
      roleStatus: 'confirmed',
      kind: 'image',
      assetId,
      parentId: 'root',
      visible: true,
      drawOrder: t.order.find(([x]) => x === 0)[1],
      transform: {
        ...DEFAULT_TRANSFORM,
        pivotX: 0,
        pivotY: 0,
        x: origin[0],
        y: origin[1],
        opacity: t.opacity ?? 1
      },
      bindings: [],
      artMesh: mesh,
      blendMode: t.blend ?? 'normal'
    };
    if (t.order.length > 1)
      part.drawOrderBinding = {
        parameters: [BODY_X_PARAMETER],
        keyforms: t.order.map(([x, value]) => ({ inputs: { [BODY_X_PARAMETER]: x }, value }))
      };
    rig.parts.push(part);
    geometry[id] = {
      vertices: mesh.vertices.length,
      triangles: mesh.triangles.length / 3,
      minimumAreaRatioBound: result.minimum
    };
    depth[id] = {
      surface: t.bind,
      sourceXY: mesh.vertices.map((v) => [v.x + origin[0], v.y + origin[1]]),
      tri: mesh.triangles,
      z: result.depth.map((r) => r[0]),
      yawCompression: result.depth.map((r) => r[1]),
      yShear: result.depth.map((r) => r[2]),
      yEven: result.depth.map((r) => r[3])
    };
  }
  return { rig, geometry, depth };
}
