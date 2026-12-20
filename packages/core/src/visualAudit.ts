// SPDX-License-Identifier: Apache-2.0
import type { RgbaImage } from './png.js';
import type { ParameterValues } from './types.js';

interface Transition {
  before: string;
  mid: string;
  after: string;
  maxCentroidErrorPx: number;
  maxExcursionRatio: number;
}
export interface VisualChecks {
  minHolePixels: number;
  minIslandPixels: number;
  alphaThreshold?: number;
  transitions?: Transition[];
  /** Preserve isolated/chord findings as failures for auditing the raw measurements. */
  rawFindings?: boolean;
  /** Require each of these images to contribute pixels in the selected camera. */
  requiredPartIds?: string[];
}
interface Component {
  pixels: number;
  uncoveredPixels?: number;
  minCompositeAlpha?: number;
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface VisualEvidence {
  holes: number;
  components: number;
  newHole?: Component;
  newIsland?: Component;
  /** Count of focused-region hole pixels still transparent in the full composite. */
  compositeUncoveredPixels?: number;
  checkedHoles?: number;
  minCompositeAlpha?: number;
  verifiedCoverage?: boolean;
  contributions?: { partId: string; pixels: number }[];
  transitions: {
    before: string;
    after: string;
    centroidErrorPx: number | null;
    rollArcErrorPx?: number;
    rotation?: { observedDegrees: number; axisErrorPx: number; measuredArcErrorPx: number };
    verifiedRoll?: boolean;
    excursionRatio: number;
  }[];
}
type Sample = { poseId: string; values: ParameterValues };
type Result = { poseId: string; visual?: VisualEvidence; issues: string[]; pass: boolean };

function validate(options: VisualChecks, samples: Sample[]) {
  const transitions = options.transitions ?? [];
  if (
    ![options.minHolePixels, options.minIslandPixels, options.alphaThreshold ?? 128].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    ) ||
    (options.alphaThreshold ?? 128) > 255 ||
    (options.rawFindings !== undefined && typeof options.rawFindings !== 'boolean') ||
    !Array.isArray(transitions) ||
    transitions.length > 16
  )
    throw Error('Invalid visual QA limits');
  const byId = new Map(samples.map((s) => [s.poseId, s.values]));
  for (const t of transitions) {
    const ids = [t.before, t.mid, t.after],
      [a, b, c] = ids.map((id) => byId.get(id));
    if (
      !a ||
      !b ||
      !c ||
      new Set(ids).size !== 3 ||
      !Number.isFinite(t.maxCentroidErrorPx) ||
      t.maxCentroidErrorPx < 0 ||
      !Number.isFinite(t.maxExcursionRatio) ||
      t.maxExcursionRatio < 0 ||
      t.maxExcursionRatio > 1
    )
      throw Error('Invalid visual QA transition');
    const keys = new Set([...Object.keys(a), ...Object.keys(b), ...Object.keys(c)]);
    for (const k of keys)
      if (![a[k], b[k], c[k]].every(Number.isFinite) || Math.abs(b[k] - (a[k] + c[k]) / 2) > 1e-6)
        throw Error('Expected visual QA parameter midpoint ' + t.mid);
  }
  return transitions;
}

// Complementary connectivity: foreground diagonals can touch, but a hole
// must have no 4-connected path to any edge of the rendered region.
function components(image: RgbaImage, options: VisualChecks, composite?: RgbaImage) {
  const { width: w, height: h, data } = image,
    threshold = options.alphaThreshold ?? 128;
  const seen = new Uint8Array(w * h),
    queue = new Uint32Array(w * h);
  const solid = (i: number) => data[4 * i + 3] >= threshold;
  const fg: Component[] = [],
    holes: Component[] = [];
  for (let i = 0; i < seen.length; i++) {
    if (seen[i]) continue;
    const filled = solid(i);
    let left = w,
      right = -1,
      top = h,
      bottom = -1,
      end = 1;
    seen[i] = 1;
    queue[0] = i;
    for (let start = 0; start < end; start++) {
      const j = queue[start],
        x = j % w,
        y = (j - x) / w;
      left = Math.min(x, left);
      right = Math.max(x, right);
      top = Math.min(y, top);
      bottom = Math.max(y, bottom);
      for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++)
        for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
          if (!filled && x !== u && y !== v) continue;
          const k = v * w + u;
          if (!seen[k] && solid(k) === filled) {
            seen[k] = 1;
            queue[end++] = k;
          }
        }
    }
    if (
      filled
        ? end < options.minIslandPixels
        : end < options.minHolePixels || !left || !top || right === w - 1 || bottom === h - 1
    )
      continue;
    const part: Component = { left, top, width: right - left + 1, height: bottom - top + 1, pixels: end };
    if (!filled && composite) {
      let visible = 0,
        min = 255;
      for (let k = 0; k < end; k++) {
        const alpha = composite.data[queue[k] * 4 + 3];
        if (alpha < threshold) visible++;
        min = Math.min(min, alpha);
      }
      part.minCompositeAlpha = min;
      part.uncoveredPixels = visible;
    }
    (filled ? fg : holes).push(part);
  }
  const bySize = (a: Component, b: Component) => b.pixels - a.pixels;
  return { fg: fg.sort(bySize), holes: holes.sort(bySize) };
}

// A colour or silhouette that appears only in the middle can evade all
// triangle checks. Premultiply so fully transparent RGB never contributes.
function transition(a: RgbaImage, b: RgbaImage, c: RgbaImage, roll?: number) {
  const images = [a, b, c],
    sums = images.map(() => ({ x: 0, y: 0, mass: 0, xx: 0, xy: 0, yy: 0, clipped: false }));
  let excursion = 0,
    support = 0;
  for (let i = 0; i < b.data.length; i += 4) {
    const aa = a.data[i + 3] / 255,
      ab = b.data[i + 3] / 255,
      ac = c.data[i + 3] / 255;
    const opacity = Math.max(aa, ab, ac);
    if (!opacity) continue;
    support += opacity;
    const x = (i / 4) % b.width,
      y = Math.floor(i / 4 / b.width);
    for (let j = 0; j < 3; j++) {
      const w = images[j].data[i + 3];
      sums[j].mass += w;
      sums[j].x += x * w;
      sums[j].y += y * w;
      sums[j].xx += x * x * w;
      sums[j].xy += x * y * w;
      sums[j].yy += y * y * w;
      if (w && (x === 0 || y === 0 || x === b.width - 1 || y === b.height - 1)) sums[j].clipped = true;
    }
    for (let k = 0; k < 4; k++) {
      const p = a.data[i + k] * (k === 3 ? 1 : aa),
        q = b.data[i + k] * (k === 3 ? 1 : ab),
        r = c.data[i + k] * (k === 3 ? 1 : ac);
      excursion += Math.max(0, Math.min(p, r) - q, q - Math.max(p, r));
    }
  }
  const delta = (k: 'x' | 'y') =>
    sums[1][k] / sums[1].mass - 0.5 * (sums[0][k] / sums[0].mass + sums[2][k] / sums[2].mass);
  const visible = sums.every((t) => t.mass > 0);
  // Test the commanded circular path independently of the observed silhouette.
  const travel = (k: 'x' | 'y') => sums[2][k] / sums[2].mass - sums[0][k] / sums[0].mass;
  const sagitta = roll === undefined ? undefined : Math.tan((roll * Math.PI) / 720) / 2;
  const rollArcErrorPx =
    visible && sagitta !== undefined
      ? Math.hypot(delta('x') - sagitta * travel('y'), delta('y') + sagitta * travel('x'))
      : undefined;
  let rotation: VisualEvidence['transitions'][number]['rotation'];
  if (visible && roll !== undefined && Math.abs(roll) < 90 && !sums.some((s) => s.clipped)) {
    // Central moments give an independent principal axis (period pi). Use the
    // chord when the image is symmetric or clipped, or the sign is inconsistent.
    const moments = sums.map((s) => {
      const x = s.x / s.mass,
        y = s.y / s.mass;
      const xx = s.xx / s.mass - x * x,
        yy = s.yy / s.mass - y * y,
        xy = s.xy / s.mass - x * y;
      const d = Math.hypot(xx - yy, 2 * xy);
      return {
        axis: 0.5 * Math.atan2(2 * xy, xx - yy),
        major: Math.sqrt(Math.max(0, (xx + yy + d) / 2)),
        minor: Math.sqrt(Math.max(0, (xx + yy - d) / 2)),
        radius: Math.sqrt(Math.max(0, xx + yy)),
      };
    });
    const turn = (i: number) => {
      const rad = moments[i].axis - moments[0].axis;
      return 0.5 * Math.atan2(Math.sin(2 * rad), Math.cos(2 * rad));
    };
    const mid = turn(1),
      end = turn(2),
      expected = (roll * Math.PI) / 180;
    if (
      moments.every((m) => m.major - m.minor > 1) &&
      mid * expected > 0 &&
      end * expected > 0 &&
      Math.abs(mid) < Math.abs(end)
    ) {
      const radius = Math.max(...moments.map((m) => m.radius));
      const axisErrorPx = Math.max(
        radius * Math.abs(mid - expected / 2),
        radius * Math.abs(end - expected),
        radius * Math.abs(mid - end / 2),
        ...moments.map((m) => Math.hypot(m.major - moments[0].major, m.minor - moments[0].minor)),
      );
      const s = Math.tan(end / 4) / 2;
      rotation = {
        observedDegrees: (end * 180) / Math.PI,
        axisErrorPx,
        measuredArcErrorPx: Math.hypot(delta('x') - s * travel('y'), delta('y') + s * travel('x')),
      };
    }
  }
  return {
    rotation,
    rollArcErrorPx,
    centroidErrorPx: visible ? Math.hypot(delta('x'), delta('y')) : null,
    excursionRatio: support ? excursion / (4 * 255 * support) : 0,
  };
}

// Compare the actual composite with the same frame omitting one draw.
// Alpha-zero padding and fully covered image data cannot prove visibility.
export function contributionPixels(full: RgbaImage, without: RgbaImage) {
  if (full.width !== without.width || full.height !== without.height)
    throw Error('Visual QA camera dimensions differ');
  let changed = 0;
  const a = full.data,
    b = without.data;
  for (let i = 0; i < a.length; i += 4) {
    if (
      a[i + 3] !== b[i + 3] ||
      (a[i + 3] && (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]))
    )
      changed++;
  }
  return changed;
}

export function visualAudit(options: VisualChecks, samples: Sample[], neutral: RgbaImage) {
  const rules = validate(options, samples),
    base = components(neutral, options);
  const keep = new Set(rules.flatMap((t) => [t.before, t.mid, t.after]));
  const frames = new Map<string, RgbaImage>();
  if (keep.has('neutral')) frames.set('neutral', neutral);
  return {
    observe(entry: Result, image: RgbaImage) {
      if (image.width !== neutral.width || image.height !== neutral.height)
        throw Error('Visual QA camera dimensions differ');
      const now = image === neutral ? base : components(image, options);
      const data: VisualEvidence = { holes: now.holes.length, components: now.fg.length, transitions: [] };
      // Existing negative space and separate accessories are part of the baseline.
      const hole = now.holes.find((h, i) => h.pixels - (base.holes[i]?.pixels ?? 0) >= options.minHolePixels);
      if (hole) {
        data.newHole = hole;
        entry.issues.push('visual-hole');
      }
      if (now.fg.length > Math.max(1, base.fg.length)) {
        data.newIsland = now.fg[Math.max(1, base.fg.length)];
        entry.issues.push('visual-detachment');
      }
      if (!now.fg.length && base.fg.length) entry.issues.push('visual-disappearance');
      entry.visual = data;
      entry.pass = entry.issues.length === 0;
      if (keep.has(entry.poseId)) frames.set(entry.poseId, image);
    },
    verifyComposite(entry: Result, focused: RgbaImage, composite: RgbaImage) {
      if (!entry.visual?.newHole || composite.width !== focused.width || composite.height !== focused.height)
        throw Error('Invalid visual QA overlay');
      const holes = components(focused, options, composite).holes.filter(
        (h, i) => h.pixels - (base.holes[i]?.pixels ?? 0) >= options.minHolePixels,
      );
      if (!holes.length) throw Error('Inconsistent visual QA overlay');
      const v = entry.visual;
      v.checkedHoles = holes.length;
      v.compositeUncoveredPixels = holes.reduce((n, h) => n + h.uncoveredPixels!, 0);
      v.minCompositeAlpha = holes.reduce((n, h) => Math.min(n, h.minCompositeAlpha!), 255);
      // One partially covered pixel keeps the entire finding open.
      v.verifiedCoverage = v.verifiedCoverage !== false && v.minCompositeAlpha === 255;
    },
    finish(entries: Result[]) {
      if (!options.rawFindings)
        for (const e of entries)
          if (e.visual?.verifiedCoverage) {
            e.issues = e.issues.filter((x) => x !== 'visual-hole');
            e.pass = e.issues.length === 0;
          }
      for (const t of rules) {
        const mid = entries.find((e) => e.poseId === t.mid);
        if (!mid?.visual || !frames.has(t.before) || !frames.has(t.after))
          throw Error('Incomplete visual QA transition');
        const a = samples.find((s) => s.poseId === t.before)!.values,
          c = samples.find((s) => s.poseId === t.after)!.values;
        const axes = Object.keys(a).filter((k) => a[k] !== c[k]);
        const angle =
          axes.length === 1 && ['ParamAngleZ', 'ParamBodyAngleZ'].includes(axes[0])
            ? c[axes[0]] - a[axes[0]]
            : undefined;
        const q = transition(frames.get(t.before)!, frames.get(t.mid)!, frames.get(t.after)!, angle);
        const verifiedRoll =
          q.rotation !== undefined &&
          q.rollArcErrorPx !== undefined &&
          Math.max(q.rotation.axisErrorPx, q.rotation.measuredArcErrorPx, q.rollArcErrorPx) <=
            t.maxCentroidErrorPx;
        mid.visual.transitions.push({ before: t.before, after: t.after, ...q, verifiedRoll });
        if (
          (q.centroidErrorPx === null || q.centroidErrorPx > t.maxCentroidErrorPx) &&
          (options.rawFindings || !verifiedRoll)
        )
          mid.issues.push('visual-centroid-jump');
        if (q.excursionRatio > t.maxExcursionRatio) mid.issues.push('visual-midpoint-change');
        mid.issues = [...new Set(mid.issues)];
        mid.pass = mid.issues.length === 0;
      }
      frames.clear();
    },
  };
}
