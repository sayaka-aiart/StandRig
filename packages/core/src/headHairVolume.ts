// SPDX-License-Identifier: Apache-2.0
import type { Point } from "./illustrationHead.js";

// These gains transfer between drawings. The centre, radius and height of
// the cap are measured afresh and must never be part of a portable preset.
export const DEFAULT_HAIR_VOLUME = {
  capRoundness: 1, fringeTrim: 1, upperWrap: 1, crownPull: 1, rearVolume: 1
};
export type HairVolume = typeof DEFAULT_HAIR_VOLUME;
export const hairVolumeKeys = Object.keys(DEFAULT_HAIR_VOLUME) as (keyof HairVolume)[];

export function hairVolume(values: Partial<HairVolume>, legacy = false): HairVolume {
  const out = { ...DEFAULT_HAIR_VOLUME };
  for (const key of hairVolumeKeys) {
    const value = values[key];
    if (value !== undefined) out[key] = value;
    else if (legacy) out[key] = 0;
  }
  return out;
}

const { abs, max, min, hypot, exp, sqrt, sign, sin, PI } = Math;
const clamp = (v: number) => max(0, min(1, v));
const smooth = (a: number, b: number, t: number) => {
  const k = clamp((t - a) / (b - a));
  return k * k * (3 - 2 * k);
};
const bell = (x: number) => exp(-x * x);
const mix = (x: number, y: number, t: number) => x + (y - x) * t;

// Work in a local chart. One horizontal unit is the cap radius, one
// vertical unit is the distance from the cap to the line of the eyes.
// Keep both the original material point and its current projected point:
// they separate the motion of the parting from the motion of the tips.
export function capShape(gains: HairVolume, yaw: number, pitch: number) {
  const r = yaw / 40, t = pitch / 30, s = sign(r), a = abs(r);
  const up = max(0, t), down = max(0, -t), sweep = a * a + t * t - a * a * t * t;
  const trim = gains.fringeTrim * up ** 1.42;
  const wrap = gains.upperWrap * (a * up) ** 1.08;
  const pull = gains.crownPull * a ** 1.1 * up ** 1.23;
  const rear = gains.rearVolume * a ** 1.1 * down ** 1.18;

  // Integrate motion over an elliptical cap. Angular travel slows down
  // near the visible rim, so painted streaks turn around the silhouette.
  function flow(u: number, v: number) {
    let i = u / 1.035, j = (v - .74) / .712;
    const dx = r * .465 * (1 + .15 * bell((v - .54) / .245) - .13 * smooth(.67, .96, v));
    const dy = -t * (t > 0 ? .31 : .365);
    for (let n = 0; n < 18; n++) {
      const h = 1 - i * i - j * j;
      const step = (h + sqrt(h * h + .026)) / 36;
      i += dx * step;
      j += dy * step;
    }
    const rim = smooth(.5, 1.02, hypot(u / 1.035, (v - .74) / .712));
    const root = smooth(.045, 1.03, v);
    const near = smooth(.38, .93, -r * u);
    const travel = (.073 - .053 * rim) * r - (.209 - .12 * root - .111 * rim) * r * t;
    const rise = mix(.105 * up * up - .01 * down * down - .021 * a * a, .02 * up + .01 * down, root);
    return {
      x: i * 1.035 + travel + .055 * u * sweep - r * (.075 + .06 * down) * near * (1 - smooth(.52, 1.11, v)),
      y: .74 + j * .712 + rise + (.071 * t + .007) * r * u * (1 - .71 * rim)
    };
  }

  function dome(u: number, v: number, q: Point) {
    const f = flow(u, v);
    const far = smooth(.31, .92, r * u);
    const k = .89 * (1 - .85 * smooth(.86, 1.28, v)) * (1 - (.47 + .21 * up) * far * smooth(.52, 1.06, v));
    // Bring the outermost strand back to the fitted ellipse. The painted
    // centre travels freely, while the whole upper outline stays convex.
    const side = sign(u);
    const radius = sqrt(1 - clamp((.665 - max(.05, v)) / .628) ** 2);
    const edge = flow(side * radius, v);
    const top = .036 + .08 * up * up - .007 * down * down - .021 * a * a;
    const y = clamp((mix(v, edge.y, k) - top) / (.642 - .045 * up + .056 * down));
    const width = (1 + .045 * sweep + .017 * up + .013 * down) * sqrt(y * (2 - y));
    const centre = (.041 * r - .107 * r * t) * (1 + .15 * (1 - y));
    const rim = smooth(.24, 1, abs(u) / radius) * smooth(.045, .2, v) * (1 - smooth(.925, 1.27, v));
    const offset = centre + side * width - mix(side * radius, edge.x, k);
    const ridge = bell((v - .565) / .295) * bell((u + .15 * r) / .715);
    const bulge = up * clamp(-side * r) * smooth(.51, .9, v) * (1 - smooth(.9, 1.27, v)) * smooth(.57, 1, abs(u) / radius);
    const blend = gains.capRoundness * (1 - smooth(1.12, 1.34, v));
    return {
      x: mix(q.x, mix(q.x, f.x, k) + .9 * rim * offset + .054 * side * bulge + .117 * r * ridge
        - (.097 + .067 * up) * r * smooth(.48, .91, -s * u) * bell((v - .64) / .31), blend),
      y: mix(q.y, mix(q.y, f.y, k) - (.05 * t + .014 * sweep) * ridge + .009 * a * u * u * (1 - smooth(.81, 1.2, v))
        - .026 * down * (1 - smooth(.09, .345, v)), blend)
    };
  }

  function upward(u: number, v: number, p: Point) {
    let { x, y } = p;
    const centre = 1 - smooth(.05, 1.1, abs(u));
    const base = 1 - smooth(.48, 1.07, abs(u));
    const ridge = bell((v - .537) / .31) * smooth(.02, .39, v) * (1 - smooth(.69, 1.05, v));
    const tip = smooth(.58, .925, v) * (1 - smooth(.95, 1.2, v));
    const taper = (.46 + .54 * smooth(.03, .39, v)) * (1 - smooth(.44, .925, v));
    x -= trim * (.07 * r * ridge * (.47 * base + .53 * centre) + .045 * taper * u * (1 - .1 * r * u));
    y += trim * (.06 * ridge * (.68 * centre + .32 * base) - .025 * tip * (.26 * base + .74 * centre)
      + .025 * (1 - smooth(.17, .79, v)));

    if (wrap) {
      const side = s * u, near = smooth(.05, .9, -side), far = smooth(-.09, 1.04, side);
      const travel = .262 * (.4 + .6 * bell((v - .5) / .37)) * (1 - .64 * smooth(.55, 1.09, v));
      const turn = .162 * smooth(.19, .73, v) * (1 - .66 * smooth(.9, 1.28, v));
      const cx = .051 * r - .102 * r * t, cy = .688, height = .654 - .098 * t * t;
      const rho = (X: number, Y: number) => hypot(X - cx, (Y - cy) / height);
      const before = rho(x, y), hold = smooth(.75, .986, before) * (1 - smooth(.37, .68, y));
      x += s * wrap * (travel * (1 - near - far) - turn * far - .009 * near);
      y += wrap * (.037 * sin(PI * side) * (1 - smooth(.28, .73, v)) * smooth(.035, .25, v)
        - .014 * smooth(.54, .86, v) * (1 - smooth(.92, 1.18, v)) * smooth(-.04, .54, side));
      const k = hold * (before / max(.2, rho(x, y)) - 1);
      x += (x - cx) * k;
      y += (y - cy) * k;
    }
    if (pull) {
      const h = mix(v, y, .34), wing = smooth(.24, .825, s * x);
      const k = pull * smooth(-.91, .045, s * x) * (1 - smooth(.705, .88, v));
      x -= s * k * (.312 * (.78 + .22 * smooth(.06, .3, h)) * (1 - smooth(.155, .8, h))
        + .104 * wing * smooth(.14, .43, h) * (1 - smooth(.46, .87, h)));
      y -= .069 * k * smooth(.08, .345, h) * (1 - smooth(.35, .77, h)) * (1 - .26 * wing);
    }
    return { x, y };
  }

  // The rear silhouette moves away from the nose as the head tips down.
  // Let the change fall off above the brows, even on a full-canvas layer.
  function downward(v: number, p: Point) {
    const u = -s * p.x, h = p.y, k = rear * (1 - smooth(.61, .88, v));
    const bulge = smooth(-.215, .5, u) * bell((h - .39) / .284);
    const depth = .382 * smooth(-1.12, .31, u) * (1 - smooth(.31, 1.1, h))
      + .104 * smooth(-1.02, .105, u) * (1 - smooth(.12, .635, h))
      + .053 * smooth(.12, .69, u) * bell((h - .65) / .34)
      + .088 * bulge + .045 * smooth(-.83, -.14, u) * (1 - smooth(.045, .385, h));
    const lift = .179 * smooth(-1.15, .04, u) * (1 - smooth(.23, .925, h))
      + .019 * smooth(-.075, .55, u) * bell((h - .485) / .3) + .023 * bulge;
    // A broad crown can already fill this arc in the input drawing.
    // Attenuate only the added travel outside the supporting ellipse.
    const nx = u + k * depth, ny = p.y - k * lift;
    const radius = hypot((nx - .035) / 1.12, (ny - .716) / .75);
    const excess = radius - 1;
    const shrink = .45 * (excess + sqrt(excess * excess + .004)) / max(.4, radius);
    const limit = k * shrink * smooth(-.32, .52, nx);
    return { x: -s * (nx - (nx - .035) * limit), y: ny - (ny - .716) * limit };
  }

  return (u: number, v: number, projected: Point): Point => {
    if (!sweep || v >= 1.34) return projected;
    const p = gains.capRoundness ? dome(u, v, projected) : projected;
    return up ? upward(u, v, p) : rear ? downward(v, p) : p;
  };
}
