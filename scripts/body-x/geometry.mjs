// SPDX-License-Identifier: Apache-2.0
export function geometry(part, segments = 48) {
  const r = part.rows,
    xyz = [],
    nrm = [],
    uv = [],
    indices = [];
  for (let i = 0; i < r.length; i++) {
    const [y, x, z, a, b] = r[i],
      lo = r[Math.max(i - 1, 0)],
      hi = r[Math.min(i + 1, r.length - 1)];
    for (let j = 0; j < segments; j++) {
      const t = (j * Math.PI * 2) / segments,
        s = Math.sin(t),
        c = Math.cos(t);
      xyz.push(x + a * s, 2008 - y, z + b * c);
      const dx = hi[1] - lo[1] + s * (hi[3] - lo[3]),
        dz = hi[2] - lo[2] + c * (hi[4] - lo[4]);
      const nx = b * s,
        nz = a * c,
        ny = (nx * dx + nz * dz) / (hi[0] - lo[0]),
        len = Math.hypot(nx, ny, nz);
      nrm.push(nx / len, ny / len, nz / len);
      uv.push(s, c);
      if (i) {
        const k = i * segments + j,
          l = i * segments + ((j + 1) % segments);
        indices.push(k, l, l - segments, k, l - segments, k - segments);
      }
    }
  }
  for (const side of [0, 1]) {
    const i = side ? r.length - 1 : 0,
      o = xyz.length / 3;
    const [y, x, z] = r[i];
    xyz.push(x, 2008 - y, z);
    nrm.push(0, side ? -1 : 1, 0);
    uv.push(0, 0);
    for (let j = 0; j < segments; j++) {
      const k = (i * segments + j) * 3;
      xyz.push(xyz[k], xyz[k + 1], xyz[k + 2]);
      nrm.push(0, side ? -1 : 1, 0);
      uv.push(0, 0);
      const m = o + 1 + j,
        n = o + 1 + ((j + 1) % segments);
      indices.push(o, side ? n : m, side ? m : n);
    }
  }
  return {
    part,
    xyz: new Float32Array(xyz),
    nrm: new Float32Array(nrm),
    uv: new Float32Array(uv),
    tri: new Uint16Array(indices)
  };
}
export function buildGLB(sections) {
  const bin = [],
    accessors = [],
    bufferViews = [],
    nodes = [],
    geos = [],
    mat = [
      {
        pbrMetallicRoughness: { baseColorFactor: [0.17, 0.48, 0.45, 1], metallicFactor: 0, roughnessFactor: 0.76 }
      }
    ];
  let offset = 0;
  const push = (array, arity, type, componentType, target, range) => {
    let index = accessors.length;
    const view = { buffer: 0, byteOffset: offset, byteLength: array.byteLength, target };
    const rec = { componentType, bufferView: bufferViews.length, count: array.length / arity, type };
    if (range) {
      const lo = Array(arity).fill(Infinity),
        hi = Array(arity).fill(-Infinity);
      for (let i = 0; i < array.length; i++) {
        const j = i % arity;
        lo[j] = Math.min(lo[j], array[i]);
        hi[j] = Math.max(hi[j], array[i]);
      }
      rec.min = lo;
      rec.max = hi;
    }
    accessors.push(rec);
    bufferViews.push(view);
    bin.push([offset, new Uint8Array(array.buffer, array.byteOffset, array.byteLength)]);
    offset += array.byteLength;
    offset = (offset + 3) & ~3;
    return index;
  };
  const roots = [];
  for (const part of sections) {
    const m = geometry(part),
      name = part.id;
    const POSITION = push(
      m.xyz.map((x) => x * 0.001),
      3,
      'VEC3',
      5126,
      34962,
      true
    );
    const NORMAL = push(m.nrm, 3, 'VEC3', 5126, 34962, false);
    const indices = push(m.tri, 1, 'SCALAR', 5123, 34963, false);
    roots.push(nodes.length);
    nodes.push({ mesh: geos.length, name });
    geos.push({ primitives: [{ attributes: { POSITION, NORMAL }, indices, material: 0 }], name });
  }
  const json = {
    asset: { version: '2.0', generator: 'Body sections 1' },
    scene: 0,
    scenes: [{ nodes: roots }],
    nodes,
    meshes: geos,
    materials: mat,
    accessors,
    bufferViews,
    buffers: [{ byteLength: offset }]
  };
  const desc = new TextEncoder().encode(JSON.stringify(json)),
    dsize = (desc.length + 3) & ~3,
    total = 28 + dsize + offset;
  const ret = new Uint8Array(total),
    d = new DataView(ret.buffer);
  function u32(i, v) {
    d.setUint32(i, v, true);
  }
  u32(0, 0x46546c67);
  u32(4, 2);
  u32(8, total);
  u32(12, dsize);
  u32(16, 0x4e4f534a);
  ret.fill(32, 20, 20 + dsize);
  ret.set(desc, 20);
  u32(20 + dsize, offset);
  u32(24 + dsize, 0x004e4942);
  for (let [start, bytes] of bin) ret.set(bytes, 28 + dsize + start);
  return ret;
}
