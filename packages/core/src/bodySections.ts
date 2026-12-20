// SPDX-License-Identifier: Apache-2.0
/** Normalized illustration units. X right, Y down, Z toward the camera. */
export const neckY = 318,
  soleY = 2008;
export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (v: number) => {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
};

// Minimum, maximum and initial value for a front-facing standing figure.
export const bodyDimensions = {
  shoulder: [158, 246, 195],
  chest: [108, 184, 141],
  waist: [78, 150, 104],
  hip: [132, 214, 167],
  upperD: [66, 145, 100],
  lowerD: [65, 140, 100],
  waistY: [642, 777, 708],
  rise: [877, 1020, 935],
  arm: [70, 143, 98],
  reach: [315, 554, 401],
  wrist: [790, 1040, 864],
  armZ: [-144, 160, -32],
  leg: [74, 130, 100],
  knee: [1200, 1460, 1305],
  stance: [44, 226, 51],
  kneeZ: [-48, 109, 36],
  ankle: [1680, 1860, 1778]
} as const;
export type BodyMeasurements = Record<keyof typeof bodyDimensions, number>;
export type Section = [y: number, x: number, z: number, halfWidth: number, halfDepth: number];
export interface BodySection {
  id: string;
  rows: Section[];
}

export function bodyMeasurements(values: Partial<BodyMeasurements> = {}): BodyMeasurements {
  for (const key of Object.keys(values))
    if (!Object.hasOwn(bodyDimensions, key)) throw Error('Unknown body measurement: ' + key);
  const result = {} as BodyMeasurements;
  for (const key of Object.keys(bodyDimensions) as Array<keyof BodyMeasurements>) {
    const [lo, hi, value] = bodyDimensions[key],
      v = values[key] ?? value;
    if (!Number.isFinite(v) || v < lo || v > hi)
      throw Error(key + ' must be in ' + lo + '..' + hi + ', received ' + v);
    result[key] = v;
  }
  return result;
}

// Shape-preserving piecewise cubic interpolation. Clamp outside the supplied rows.
// Use a one-sided endpoint derivative for fitted profiles, a secant for the control cage.
export function interpolate(points: readonly number[][], secant = false) {
  if (
    points.length < 2 ||
    points.some(
      (r, i) => r.length !== points[0].length || !r.every(Number.isFinite) || (i && r[0] <= points[i - 1][0])
    )
  )
    throw Error('Rows need strictly increasing heights and finite values');
  const last = points.length - 1,
    h = points.slice(1).map((p, i) => p[0] - points[i][0]);
  const slopes = h.map((dx, i) => points[i].map((v, j) => (points[i + 1][j] - v) / dx));
  const tangent = points.map((p, i) =>
    p.map((_, j) => {
      if (i === 0 || i === last) {
        const k = i === 0 ? 0 : last - 1,
          l = i === 0 ? 1 : last - 2,
          a = slopes[k][j];
        if (secant || last === 1) return a;
        const b = slopes[l][j],
          d = ((2 * h[k] + h[l]) * a - h[k] * b) / (h[k] + h[l]);
        if (a * d <= 0) return 0;
        return a * b <= 0 && Math.abs(d) > 3 * Math.abs(a) ? 3 * a : d;
      }
      const a = slopes[i - 1][j],
        b = slopes[i][j];
      if (a * b <= 0) return 0;
      const w = 2 * h[i] + h[i - 1],
        v = h[i] + 2 * h[i - 1];
      return (w + v) / (w / a + v / b);
    })
  );
  return (y: number) => {
    let i = 0,
      hi = last;
    while (hi - i > 1) {
      const j = (i + hi) >> 1;
      if (y > points[j][0]) i = j;
      else hi = j;
    }
    const t = clamp((y - points[i][0]) / h[i], 0, 1),
      f = smooth(t),
      g = t * (1 - t) * h[i];
    return points[i].map(
      (v, j) => mix(v, points[i + 1][j], f) + g * ((1 - t) * tangent[i][j] - t * tangent[i + 1][j])
    );
  };
}
const sample = (a: number, b: number, n: number, f: (y: number) => number[]) =>
  Array.from({ length: n + 1 }, (_, i) => f(mix(a, b, i / n)));
const cage = (rows: number[][]) => interpolate(rows, true);

export function fitBody(values: Partial<BodyMeasurements> = {}) {
  const p = bodyMeasurements(values);
  const { shoulder: S, chest: T, waist: W, hip: H, waistY: Y, rise: P, knee: K, stance: A, ankle: F } = p;
  const u = p.upperD / 100,
    d = p.lowerD / 100,
    ar = p.arm / 100,
    lr = p.leg / 100,
    hx = H * 0.51;
  const ex = mix(S - 40, p.reach, 0.44),
    ey = mix(458, p.wrist, 0.51);
  const r0 = 43 * ar,
    elbowR = 38 * ar,
    wt = 24 * ar;
  const cx = S - 37 * ar;
  const hipY = mix(Y, P, 0.685),
    thighX = H * 0.505,
    thighR = Math.min(H * 0.51, 74 * lr);
  const legX = (y: number) =>
    mix(mix(thighX, 0.74 * A + 0.26 * thighX, smooth((y - P) / (K - P))), A, smooth((y - K) / (F - K)));
  const rows = [
    [318, 0, 0, 34, 34],
    [352, 0, 0, 35, 35],
    [386, 0, 0, 41, 43],
    [404, 0, 1, 66, 55 * u + 6],
    [431, 0, 4, S * 0.73, 87 * u],
    [456, 0, 6, S * 0.81, 98 * u],
    [496, 0, 16, T * 1.04, 105 * u],
    [550, 0, 36, T, 122 * u],
    [582, 0, 34, T * 0.98, 120 * u],
    [mix(585, Y, 0.56), 0, 28, mix(T, W, 0.64), 102 * mix(u, d, 0.55)],
    [Y, 0, 20, W, 86 * d],
    [mix(Y, hipY, 0.46), 0, 12, mix(W, H, 0.36), 94 * d],
    [hipY, 0, 0, H, 120 * d],
    [mix(hipY, P, 0.52), 0, -3, H * 0.965, 113 * d],
    [P - 5, 0, -2, H * 0.57, 70 * d],
    [P + 6, 0, -1, H * 0.24, 40 * d],
    [P + 9, 0, 0, 4, 4]
  ];
  const trunk = cage(rows);
  const arm = cage([
    [411, cx, 0, 3, 3],
    [420, cx, 0, 0.62 * r0, 0.63 * r0],
    [441, cx, -2, r0, r0],
    [470, cx + 6, -4, 1.12 * r0, 1.03 * r0],
    [mix(470, ey, 0.44), mix(cx, ex, 0.47), p.armZ * 0.47, 1.03 * r0, 0.98 * r0],
    [ey, ex, p.armZ * 0.8, elbowR, elbowR * 0.965],
    [mix(ey, p.wrist, 0.25), mix(ex, p.reach, 0.24), p.armZ * 0.91, 41 * ar, 37 * ar],
    [mix(ey, p.wrist, 0.8), mix(ex, p.reach, 0.81), p.armZ, 28 * ar, 25 * ar],
    [p.wrist, p.reach, p.armZ, wt, 20 * ar],
    [p.wrist + 10, p.reach + 8, p.armZ, 21 * ar, 17 * ar]
  ]);
  const leg = cage([
    [hipY - 18, hx, -1, 8, 8],
    [hipY + 12, hx, 0, 0.85 * thighR, 0.85 * thighR],
    [P, thighX, 2, thighR, thighR * 1.08 * d],
    [mix(P, K, 0.25), legX(mix(P, K, 0.25)), 18, thighR * 0.96, thighR * 1.03],
    [mix(P, K, 0.77), legX(mix(P, K, 0.77)), p.kneeZ * 0.95, 53 * lr, 56 * lr],
    [K, legX(K), p.kneeZ, 44 * lr, 46 * lr],
    [mix(K, F, 0.16), legX(mix(K, F, 0.16)), p.kneeZ * 0.5, 43 * lr, 46 * lr],
    [mix(K, F, 0.36), legX(mix(K, F, 0.36)), -3, 49 * lr, 52 * lr],
    [mix(K, F, 0.74), A, 0, 31 * lr, 33 * lr],
    [F, A, 0, 25 * lr, 28 * lr],
    [F + 30, A, 2, 25 * lr, 29 * lr]
  ]);
  const sections: BodySection[] = [];
  function add(id: string, arr: number[][], sign = 1) {
    const rows = arr.map((r) => r.map((v, i) => Math.round(v * (i === 1 ? sign : 1) * 1000) / 1000) as Section);
    sections.push({ id, rows });
  }
  function pair(id: string, rows: number[][]) {
    add(id + 'L', rows, -1);
    add(id + 'R', rows);
  }
  const trunkRows = sample(318, P + 9, 84, trunk);
  add('torso', trunkRows);
  pair('arm', sample(411, p.wrist + 10, 62, arm));
  pair('leg', sample(hipY - 18, F + 30, 96, leg));
  const hand = cage([
    [p.wrist - 11, p.reach - 7, p.armZ, 22 * ar, 17 * ar],
    [p.wrist + 16, p.reach + 14, p.armZ, 25 * ar, 17 * ar],
    [p.wrist + 45, p.reach + 40, p.armZ + 5, 30 * ar, 17 * ar],
    [p.wrist + 77, p.reach + 65, p.armZ + 8, 21 * ar, 13 * ar],
    [p.wrist + 114, p.reach + 94, p.armZ + 12, 10 * ar, 7 * ar],
    [p.wrist + 121, p.reach + 97, p.armZ + 13, 2, 2]
  ]);
  pair('palm', sample(p.wrist - 11, p.wrist + 121, 23, hand));
  const thumb = cage([
    [p.wrist + 24, p.reach + 16, p.armZ + 9, 6 * ar, 5 * ar],
    [p.wrist + 38, p.reach + 18, p.armZ + 12, 11 * ar, 9 * ar],
    [p.wrist + 69, p.reach + 23, p.armZ + 20, 6 * ar, 6 * ar],
    [p.wrist + 73, p.reach + 24, p.armZ + 21, 2, 2]
  ]);
  pair('thumb', sample(p.wrist + 24, p.wrist + 73, 12, thumb));
  const foot = cage([
    [F - 12, A, 0, 24 * lr, 27 * lr],
    [F + 32, A, 0, 27 * lr, 31 * lr],
    [mix(F, 2008, 0.53), A + 2, 17, 33 * lr, 50 * lr],
    [mix(F, 2008, 0.72), A + 5, 42, 39 * lr, 82 * lr],
    [1968, A + 8, 55, 42 * lr, 99 * lr],
    [1995, A + 10, 58, 42 * lr, 105 * lr],
    [2008, A + 10, 60, 37 * lr, 95 * lr]
  ]);
  pair('foot', sample(F - 12, 2008, 32, foot));
  return {
    format: 'body-fit',
    kind: 'body',
    version: 1,
    body: p,
    space: { neckY, soleY, row: ['y', 'x', 'z', 'rx', 'rz'] },
    landmarks: {
      neck: [0, 318, 0],
      shoulder: [cx, 451, -2],
      chest: [T, 550, 36],
      waist: [W, Y, 20],
      hip: [H, hipY, 0],
      elbow: [ex, ey, p.armZ * 0.8],
      wrist: [p.reach, p.wrist, p.armZ],
      knee: [legX(K), K, p.kneeZ],
      ankle: [A, F, 0],
      sole: [0, 2008, 60]
    },
    sections
  };
}
