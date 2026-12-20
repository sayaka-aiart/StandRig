// SPDX-License-Identifier: Apache-2.0
import { clamp, type fitBody, neckY, interpolate, mix, smooth, type Section } from './bodySections.js';
import type { RigArtMesh, RigArtMeshBinding } from './types.js';

export const BODY_X_ANGLES = [-40, -32, -22, -11, 0, 11, 22, 32, 40] as const;
export const BODY_X_PARAMETER = 'ParamBodyAngleX';
type Range = [number, number];
type Join = { start?: string; blend?: Range; across?: Range };
export type BodyProfile =
  | ({ type: 'sections'; rows: Section[]; relief?: number } & Join)
  | ({ type: 'graduated'; x?: number; rows: [number, number, number, number, number][] } & Join)
  | { type: 'plate'; depth: number; turn?: number; lean?: number; width?: number; edge?: number }
  | { type: 'join'; start: string; end: string; blend: Range }
  | { type: 'offset'; base: string; z?: number; plate?: [number, number, number, number, number, number] }
  | { type: 'level'; base: string; y: number; spread: number }
  | { type: 'trail'; base: string; stop: number; z: number }
  | { type: 'shoe-side' | 'shoe-rear'; base: 'legL' | 'legR' };

export interface BodyFoot {
  toe?: number;
  heel?: number;
  legRelief?: number;
  profile?: [y: number, z: number, relief: number, spread: number, tilt: number, lift: number][];
  halfWidth?: number;
  blend?: Range;
}
export interface BodyProjection {
  profiles?: Record<string, BodyProfile>;
  shoulderBlend?: Range;
  foot?: BodyFoot;
}
/** Coefficients in illustration space, independent of texture coordinates. */
export type BodyDepth = [z: number, yawCompression: number, yShear: number, yEven: number];
export type BodySurface = (x: number, y: number) => BodyDepth;
function blend(a: BodyDepth, b: BodyDepth, t: number): BodyDepth {
  return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t), mix(a[3], b[3], t)];
}
const ramp = (y: number, [lo, hi]: Range) => smooth((y - lo) / (hi - lo));
function curve(y: number[], v: number[]) {
  const f = interpolate(y.map((t, i) => [t, v[i]]));
  return (value: number) => f(value)[1];
}
// Optional painted side and heel extensions share the same ankle as the leg.
const heelDepth = curve([1800, 1840, 1870, 1910, 2001], [0.28, 0.41, 0.53, 0.705, 0.786]);
const archDepth = curve(
  [1800, 1825, 1857, 1888, 1924, 1959, 1990],
  [0, -0.005, 0.034, 0.164, 0.441, 0.722, 0.896]
);
const archWidth = curve([1800, 1840, 1888, 1925, 1960, 1990], [0, 0.26, 0.72, 0.89, 0.59, 0.12]);
const toeDepth = curve(
  [1652, 1714, 1752, 1798, 1827, 1866, 1912, 1956, 1984, 2017],
  [0, 0, 0.035, 0.09, 0.17, 0.329, 0.62, 0.888, 0.993, 1]
);
const rounding = curve([1690, 1738, 1772, 1810, 1870, 1934, 1981, 2010], [2, 20, 19, 15, 12, 13, 10, 2]);
const spread = curve(
  [1650, 1730, 1790, 1836, 1870, 1920, 1950, 1992, 2012],
  [0, -0.05, -0.2, 0.21, 0.45, 1.25, 1.24, 0.92, 0.44]
);
const sole = curve([1880, 1926, 1970, 1994, 2010], [0, 8, 12, 24, 29]);
const shear = curve(
  [1690, 1744, 1798, 1834, 1875, 1944, 1984, 2009],
  [0, 0.042, 0.047, 0.064, 0.135, 0.235, 0.149, 0]
);
const roll = curve([1900, 1935, 1960, 1987, 2010], [0, 13, 29, 48, 46]);
const fall = curve([1950, 1990, 2004, 2010], [0, 2, 3.5, 6]);
const bulge = (u: number) => 1 - Math.hypot(0.36, u) / Math.hypot(0.36, 1);

function envelope(x: number, y: number, row: number[], relief: number, torso: boolean): BodyDepth {
  const [, axis, z, w, d] = row,
    dx = x - axis,
    u = dx / w;
  // Limit lateral gradients so silhouette vertices don't fold over at large yaw.
  const r =
    1 -
    (Math.hypot(Math.min(Math.abs(u), 1), 0.31) - 0.31) / (Math.hypot(1, 0.31) - 0.31) -
    0.84 * Math.max(0, Math.abs(u) - 1);
  const result: BodyDepth = [
    z + Math.min(relief * d, w * 0.614) * r,
    -axis - dx * clamp(1 - (d / w) ** 2, 0.12, 0.39),
    0,
    0
  ];
  if (!torso) return result;
  result[0] += smooth((y - 414) / 125) * Math.min(42, 0.32 * w) * (0.76 + 0.24 * Math.exp(-0.8 * u * u));
  return blend([44 * smooth((y - 360) / 120), 0, 0, 0], result, smooth((y - 393) / 86));
}

/** Compile the fitted body and garment profiles once. All seams use the same
 * function of rest position, including on independent, overlapping layers. */
export function bodySurfaces(fit: ReturnType<typeof fitBody>, options: BodyProjection = {}) {
  const { profiles = {}, foot = {}, shoulderBlend = [482, 603] } = options;
  const params = fit.body,
    surfaces = new Map<string, BodySurface>();
  const shoe = foot.profile ? interpolate(foot.profile) : null;
  if (shoe && (!foot.halfWidth || foot.halfWidth <= 0 || !foot.blend || foot.blend[0] >= foot.blend[1]))
    throw Error('A shoe profile needs a positive halfWidth and increasing blend heights');
  const level = (y: number) => 1742 + ((y - params.ankle) * 266) / (2008 - params.ankle);
  const ankle = (key: string) => (key === 'legL' ? -params.stance : params.stance);
  const toe = foot.toe ?? 119;
  for (const { id, rows } of fit.sections) {
    const section = interpolate(rows);
    surfaces.set(id, (x, y) => {
      const row = section(y),
        [, axis, z, radius, depth] = row,
        dx = x - axis,
        u = dx / radius;
      if (id === 'torso') return envelope(x, y, row, 1, true);
      if (id === 'armL' || id === 'armR') {
        const arm: BodyDepth = [
          z + 0.33 * depth * Math.exp(-0.78 * u * u) - Math.sign(axis) * 0.052 * dx,
          -axis - 0.16 * dx,
          0,
          0
        ];
        const palm = surfaces.get('palm' + id.at(-1))!(x, y);
        return blend(
          surfaces.get('torso')!(x, y),
          blend(arm, palm, smooth((y - params.wrist + 66) / 80)),
          ramp(y, shoulderBlend)
        );
      }
      if (id !== 'legL' && id !== 'legR') return [z + 5, -axis - 0.62 * dx, 0, 0];
      const protrude =
        depth * (foot.legRelief ?? 0.12) * (Math.sqrt(1.08) - Math.sqrt(0.08 + Math.min(1.3, u * u)));
      const leg: BodyDepth = [z + protrude, -0.83 * axis - 0.11 * dx, 0, 0];
      const center = ankle(id),
        off = x - center;
      if (shoe) {
        const [, cz, rise, wide, tilt, lift] = shoe(y),
          t = clamp(off / foot.halfWidth!, -1.3, 1.3);
        return blend(
          leg,
          [cz + rise * bulge(t), -0.82 * center + wide * off, off * tilt, lift * Math.min(1, t * t)],
          ramp(y, foot.blend!)
        );
      }
      const h = level(y),
        v = clamp(off / 47, -1.6, 1.6);
      return blend(
        leg,
        [
          toe * toeDepth(h) + rounding(h) * bulge(v),
          -0.76 * center + off * spread(h) + sole(h) * Math.tanh(2.3 * v),
          off * shear(h),
          roll(h) * Math.min(1.05, v * v) - fall(h) * Math.min(1, Math.abs(v))
        ],
        smooth((h - 1624) / 91)
      );
    });
  }
  const stack = new Set<string>();
  function resolve(name: string): BodySurface {
    const existing = surfaces.get(name);
    if (existing) return existing;
    if (!Object.hasOwn(profiles, name)) throw Error('Unknown body surface: ' + name);
    if (stack.has(name)) throw Error('Cyclic body profile: ' + name);
    stack.add(name);
    const fn = compile(profiles[name]);
    stack.delete(name);
    surfaces.set(name, fn);
    return fn;
  }
  function compile(p: BodyProfile): BodySurface {
    switch (p.type) {
      case 'sections':
      case 'graduated': {
        if (p.type === 'sections' && p.rows.some((r) => r[3] <= 0 || r[4] <= 0))
          throw Error('Section radii must be positive');
        const sample = interpolate(p.rows),
          start = p.start ? resolve(p.start) : undefined;
        const range = p.across ?? p.blend;
        if (start && (!range || range[0] >= range[1]))
          throw Error('Expected increasing blend or across for ' + p.start);
        return (x, y) => {
          const row = sample(y);
          let v: BodyDepth;
          if (p.type === 'sections') v = envelope(x, y, row, p.relief ?? 1, false);
          else {
            const [, z, bend, slope, lean] = row,
              axis = p.x ?? 0;
            v = [z + slope * (x - axis), -axis - bend * (x - axis), lean * (x - axis), 0];
          }
          return start ? blend(start(x, y), v, ramp(p.across ? Math.abs(x) : y, range!)) : v;
        };
      }
      case 'join': {
        const start = resolve(p.start),
          end = resolve(p.end);
        return (x, y) => blend(start(x, y), end(x, y), ramp(y, p.blend));
      }
      case 'level': {
        const base = resolve(p.base);
        return (x, y) => base(x, p.y + (y - p.y) * p.spread);
      }
      case 'plate':
        return (x) => [
          p.width ? mix(p.depth, p.edge ?? p.depth, Math.min((x / p.width) ** 2, 1)) : p.depth,
          -(p.turn ?? 0.5) * x,
          (p.lean ?? 0) * x,
          0
        ];
      case 'trail': {
        const base = resolve(p.base);
        return (x, y) => {
          const v = base(x, Math.min(y, p.stop));
          v[0] += p.z * smooth((y - p.stop + 36) / 140);
          return v;
        };
      }
      case 'offset': {
        const base = resolve(p.base);
        return (x, y) => {
          const v = base(x, y);
          v[0] += p.z ?? 0;
          if (!p.plate) return v;
          const [px, py, z, span, across, height] = p.plate;
          const w =
            (1 - smooth((Math.abs(x - px) - span) / across)) * (1 - smooth((Math.abs(y - py) - 18) / height));
          return blend(v, [z + 0.1 * (y - py) + 0.18 * (x - px), -px - 0.44 * (x - px), 0, 0], 0.8 * w);
        };
      }
      case 'shoe-rear':
      case 'shoe-side': {
        const center = ankle(p.base);
        return (x, y) => {
          const dx = x - center,
            h = level(y);
          return p.type === 'shoe-rear'
            ? [(foot.heel ?? -58) * heelDepth(h), -0.76 * center - 0.36 * dx, 0, 8.45 * smooth((h - 1840) / 154)]
            : [toe * archDepth(h), -0.76 * center + 2.7 * dx * archWidth(h), 0, 0];
        };
      }
    }
  }
  for (const key of Object.keys(profiles)) {
    if (fit.sections.some((p) => p.id === key)) throw Error('Profile shadows a body section: ' + key);
    resolve(key);
  }
  return surfaces;
}

const round = (v: number) => Math.round(v * 1e4) / 1e4;
/** Use the same vertex IDs and UV topology at all angles. Input coordinates are
 * local image pixels on an untransformed layer, with a stage-space origin. */
export function projectBodyMesh(
  mesh: Pick<RigArtMesh, 'vertices' | 'triangles'>,
  origin: Range,
  neck: Range,
  scale: number,
  surface: BodySurface,
  soleLock = false
) {
  const { vertices, triangles } = mesh;
  if (!Number.isFinite(scale) || scale <= 0 || !vertices.length || !triangles.length || triangles.length % 3)
    throw Error('Invalid body scale or topology');
  const depth = vertices.map((v) => {
    const x = (v.x + origin[0] - neck[0]) * scale,
      y = (v.y + origin[1] - neck[1]) * scale + neckY;
    const row = surface(x, y).map((t) => t / scale);
    if (!row.every(Number.isFinite)) throw Error('Non-finite depth for ' + v.id);
    return row;
  });
  const binding: RigArtMeshBinding = {
    parameter: BODY_X_PARAMETER,
    additive: true,
    interpolation: 'linear',
    keys: BODY_X_ANGLES.map((input) => {
      const a = (input * Math.PI) / 180,
        s = Math.sin(a),
        k = 1 - Math.cos(a);
      return {
        input,
        offsets: vertices.map(({ id }, i) => {
          const [z, c, shear, drop] = depth[i];
          return {
            vertexId: id,
            x: round(s * z + k * c),
            y: round(s * shear + drop * (soleLock ? Math.min(1, Math.abs(s) / 0.195) : k))
          };
        })
      };
    })
  };
  // Triangle area is quadratic between consecutive linear keys. Its three
  // Bernstein coefficients give a conservative lower bound over the entire interval.
  let minimum = Infinity;
  for (let i = 0; i < triangles.length; i += 3) {
    const a = triangles[i],
      b = triangles[i + 1],
      c = triangles[i + 2];
    if (!vertices[a] || !vertices[b] || !vertices[c]) throw Error('Invalid vertex index in triangle ' + i / 3);
    const ux = vertices[b].x - vertices[a].x,
      uy = vertices[b].y - vertices[a].y;
    const vx = vertices[c].x - vertices[a].x,
      vy = vertices[c].y - vertices[a].y;
    const rest = ux * vy - uy * vx;
    if (!Number.isFinite(rest) || !rest) throw Error('Degenerate rest triangle ' + i / 3);
    let previous: number[] | undefined;
    for (const key of binding.keys) {
      const offsets = key.offsets,
        p = offsets[a],
        q = offsets[b],
        r = offsets[c];
      const u = ux + (q.x - p.x),
        v = uy + (q.y - p.y),
        w = vx + (r.x - p.x),
        t = vy + (r.y - p.y);
      minimum = Math.min(minimum, (u * t - v * w) / rest);
      if (previous) {
        const [u0, v0, w0, t0] = previous;
        minimum = Math.min(minimum, (u0 * t - v0 * w + u * t0 - v * w0) / (2 * rest));
      }
      if (!(minimum > 0)) throw Error('Cannot certify triangle ' + i / 3 + ' through Body X ' + key.input);
      previous = [u, v, w, t];
    }
  }
  return { binding, depth, minimum };
}
