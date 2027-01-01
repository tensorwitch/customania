import { curveTexts, parseCurve } from './grammar.js';

/** @typedef {import('./grammar.js').CurvePoint} CurvePoint */

/**
 * @typedef {{ valueAt(s: number): number }} Curve
 * @typedef {Object} TimeLut
 * @property {(s: number) => number} timeAt
 * @property {(t: number) => number} sAtTime
 * @property {number} duration
 */

const SPEED_FLOOR = 1e-3;
const LUT_SAMPLES = 512;

/** @param {CurvePoint[]} points @returns {Curve} */
export function compileCurve(points) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const n = xs.length;
  const slopes = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    slopes[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]);
  }
  const m = new Float64Array(n);
  m[0] = slopes[0];
  m[n - 1] = slopes[n - 2];
  for (let i = 1; i < n - 1; i++) {
    m[i] = slopes[i - 1] * slopes[i] <= 0 ? 0 : (slopes[i - 1] + slopes[i]) / 2;
  }
  for (let i = 0; i < n - 1; i++) {
    if (slopes[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / slopes[i];
    const b = m[i + 1] / slopes[i];
    const norm = a * a + b * b;
    if (norm > 9) {
      const t = 3 / Math.sqrt(norm);
      m[i] = t * a * slopes[i];
      m[i + 1] = t * b * slopes[i];
    }
  }
  return {
    valueAt(s) {
      const t = Math.min(1, Math.max(0, s));
      let lo = 0;
      let hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (xs[mid] <= t) lo = mid;
        else hi = mid;
      }
      const h = xs[hi] - xs[lo];
      const d = t - xs[lo];
      const t1 = d / h;
      const t2 = t1 * t1;
      const t3 = t2 * t1;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t1;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      const value = h00 * ys[lo] + h10 * h * m[lo] + h01 * ys[hi] + h11 * h * m[hi];
      return Math.max(value, 0);
    },
  };
}

/** @param {import('./grammar.js').CurveGroup} group @param {number} count */
export function compileLaneCurves(group, count) {
  const curves = curveTexts(group).map(text => {
    const parsed = parseCurve(text);
    if (!parsed.ok) throw new Error(`bad lane curve: ${parsed.errors[0].message}`);
    return compileCurve(parsed.points);
  });
  return Array.from({ length: count }, (_, i) => curves[Math.min(i, curves.length - 1)]);
}

/** @type {WeakMap<Curve, Map<number, Float64Array>>} */
const BASE_CUM = new WeakMap();

/** @param {Curve} curve @param {number} samples @returns {Float64Array} */
function baseCum(curve, samples) {
  let bySamples = BASE_CUM.get(curve);
  if (bySamples === undefined) {
    bySamples = new Map();
    BASE_CUM.set(curve, bySamples);
  }
  let cum = bySamples.get(samples);
  if (cum === undefined) {
    cum = new Float64Array(samples + 1);
    const inv = 1 / samples;
    for (let k = 0; k < samples; k++) {
      const v = Math.max(curve.valueAt((k + 0.5) * inv), SPEED_FLOOR);
      cum[k + 1] = cum[k] + inv / v;
    }
    bySamples.set(samples, cum);
  }
  return cum;
}

/** @param {Curve} curve @param {number} gss @param {number} [samples] @returns {TimeLut} */
export function buildTimeLut(curve, gss, samples = LUT_SAMPLES) {
  if (!(gss > 0)) throw new Error(`buildTimeLut: gss must be > 0, got ${gss}`);
  const cum = baseCum(curve, samples);
  return {
    duration: cum[samples] / gss,
    timeAt(s) {
      const t = Math.min(1, Math.max(0, s));
      const pos = t * samples;
      const k = Math.min(samples - 1, Math.floor(pos));
      const f = pos - k;
      return (cum[k] + (cum[k + 1] - cum[k]) * f) / gss;
    },
    sAtTime(t) {
      const scaled = t * gss;
      if (scaled <= 0) return 0;
      if (scaled >= cum[samples]) return 1;
      let lo = 0;
      let hi = samples;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] <= scaled) lo = mid;
        else hi = mid;
      }
      const span = cum[hi] - cum[lo];
      return (lo + (span > 0 ? (scaled - cum[lo]) / span : 0)) / samples;
    },
  };
}

/**
 * @param {TimeLut} lut
 * @param {number} noteTime
 * @param {number} clockTime
 * @param {number} hitLevel
 * @returns {number | null}
 */
export function positionAt(lut, noteTime, clockTime, hitLevel) {
  const t = lut.timeAt(hitLevel) + (clockTime - noteTime);
  if (t < 0 || t > lut.duration) return null;
  return lut.sAtTime(t);
}
