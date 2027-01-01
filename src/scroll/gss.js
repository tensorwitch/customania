/**
 * @typedef {Object} GssStats
 * @property {number} mean
 * @property {number} stdev
 * @typedef {Object} Gss
 * @property {number} value
 * @property {number} windowSize
 * @property {(t: number) => void} pushArrival
 * @property {() => ReturnType<typeof compileTimeline>} compileTimeline
 * @property {(timeline: ReturnType<typeof compileTimeline>) => string} speedLabel
 * @property {() => GssStats | null} stats
 */

const INTERVAL_FLOOR = 1e-3;

/** @param {number | string} speed @returns {[number, number] | null} */
export function speedBounds(speed) {
  if (typeof speed === 'number') return Number.isFinite(speed) && speed >= 0.0001 ? [speed, speed] : null;
  if (typeof speed !== 'string') return null;
  const match = /^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/.exec(speed.trim());
  if (!match) return null;
  const min = Number(match[1]);
  const max = Number(match[2]);
  return min >= 0.0001 && min < max && Number.isFinite(max) ? [min, max] : null;
}

/**
 * @param {readonly number[]} arrivals
 * @param {number} windowSize
 * @param {number} min
 * @param {number} max
 * @param {number} midpoint
 */
function densityFactors(arrivals, windowSize, min, max, midpoint) {
  const factors = new Float64Array(arrivals.length).fill(1);
  const n = arrivals.length;
  if (n < 2) return factors;
  const globalMean = (arrivals[n - 1] - arrivals[0]) / (n - 1);
  if (!(globalMean > 0)) return factors;
  const half = Math.floor(windowSize / 2);
  for (let i = 0; i < n; i++) {
    const jLo = Math.max(0, i - half);
    const jHi = Math.min(n - 2, i + half);
    const localMean = Math.max((arrivals[jHi + 1] - arrivals[jLo]) / (jHi - jLo + 1), INTERVAL_FLOOR);
    const weight = (1 + Math.tanh(Math.log(globalMean / localMean))) / 2;
    const f = (min + (max - min) * weight) / midpoint;
    if (!Number.isFinite(f) || f <= 0) {
      throw new Error(`densityFactors: unusable factor ${f} at arrival ${i}`);
    }
    factors[i] = f;
  }
  return factors;
}

/** @param {{ gss: number | string, stdevWindow: number }} options @returns {Gss} */
export function createGss({ gss, stdevWindow: windowSize }) {
  const bounds = speedBounds(gss);
  if (!bounds) throw new Error(`createGss: invalid speed or range: ${gss}`);
  const [min, max] = bounds;
  const value = min + (max - min) / 2;
  if (!Number.isInteger(windowSize) || windowSize < 2) {
    throw new Error(`createGss: windowSize must be an integer >= 2, got ${windowSize}`);
  }
  /** @type {number[]} */
  const arrivals = [];
  return {
    value,
    windowSize,
    pushArrival(t) {
      arrivals.push(t);
    },
    compileTimeline() {
      return min === max ? BASELINE_SCROLL : compileTimeline(arrivals, densityFactors(arrivals, windowSize, min, max, value));
    },
    speedLabel({ minRate, maxRate }) {
      return min === max ? `fixed speed: ×${value}` : `density speed: ×${(minRate * value).toFixed(3)}..×${(maxRate * value).toFixed(3)}`;
    },
    stats() {
      const window = arrivals.slice(-windowSize);
      const n = window.length - 1;
      if (n < 1) return null;
      const mean = (window[n] - window[0]) / n;
      let sq = 0;
      for (let i = 1; i <= n; i++) {
        const d = window[i] - window[i - 1] - mean;
        sq += d * d;
      }
      return { mean, stdev: Math.sqrt(sq / n) };
    },
  };
}

/** @param {Gss} gss @param {readonly {time: number, end?: number}[]} notes @param {boolean} holdHeadOnly */
export function pushNoteArrivals(gss, notes, holdHeadOnly) {
  const arrivals = [];
  for (const { time, end } of notes) {
    arrivals.push(time);
    if (!holdHeadOnly && end !== undefined) arrivals.push(end);
  }
  arrivals.sort((a, b) => a - b);
  for (const time of arrivals) gss.pushArrival(time / 1000);
}

/** @param {number} t */
const identity = (t) => t;
export const BASELINE_SCROLL = { travelAt: identity, secondsAt: identity, minRate: 1, maxRate: 1 };

/** @param {number[]} knots @param {number} value */
function segmentAt(knots, value) {
  let lo = 0;
  let hi = knots.length;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (knots[mid] <= value) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** @param {number[]} arrivals @param {Float64Array} factors */
function compileTimeline(arrivals, factors) {
  if (factors.every(rate => rate === 1)) return BASELINE_SCROLL;
  /** @type {number[]} */
  const seconds = [];
  /** @type {number[]} */
  const travel = [];
  /** @type {number[]} */
  const rates = [];
  let minRate = Infinity;
  let maxRate = 0;
  for (let i = 0; i < arrivals.length;) {
    const start = i;
    const time = arrivals[i];
    let sum = factors[i++];
    while (arrivals[i] === time) sum += factors[i++];
    const rate = sum / (i - start);
    const prev = seconds.length - 1;
    if (prev >= 0 && time < seconds[prev]) throw new Error(`compileTimeline: out-of-order arrival at ${start}`);
    travel.push(prev < 0 ? time : travel[prev] + (time - seconds[prev]) * (rates[prev] + rate) / 2);
    seconds.push(time);
    rates.push(rate);
    minRate = Math.min(minRate, rate);
    maxRate = Math.max(maxRate, rate);
  }
  let recent = 0;
  /** @param {number} i */
  function slopeAt(i) {
    return i + 1 === rates.length ? 0 : (rates[i + 1] - rates[i]) / (seconds[i + 1] - seconds[i]);
  }
  return {
    minRate, maxRate,
    /** @param {number} t */
    travelAt(t) {
      if (t >= seconds[recent + 1]) recent++;
      if (t < seconds[recent] || t >= seconds[recent + 1]) recent = segmentAt(seconds, t);
      const i = recent;
      const dt = t - seconds[i];
      return travel[i] + dt * (rates[i] + Math.max(0, dt) * slopeAt(i) / 2);
    },
    /** @param {number} distance */
    secondsAt(distance) {
      const i = segmentAt(travel, distance);
      const delta = distance - travel[i];
      const rate = rates[i];
      const endRate = Math.sqrt(Math.max(0, rate * rate + 2 * slopeAt(i) * Math.max(0, delta)));
      return seconds[i] + 2 * delta / (rate + endRate);
    },
  };
}
