/** @typedef {import('./playfield/geometry.js').PlayfieldGeom} PlayfieldGeom */
/** @typedef {import('./curves/velocity.js').TimeLut} TimeLut */
/** @typedef {import('./beatmaps/osu.js').Note} Note */
/** @typedef {[number, number, number]} HitWindows */
/** @typedef {{ index: number, line: number, time: number, deltaMs: number, window: 0|1|2 }} Judgement */
/** @typedef {{ index: number, line: number, time: number }} Endpoint */
/** @typedef {{ ordered: Endpoint[], byLine: Map<number, Endpoint[]> }} EndpointIndex */
/** @typedef {{ x0: number, y0: number, x1: number, y1: number, thickness: number, alpha: number }} WindowSegment */

/**
 * @typedef {Object} Scoring
 * @property {HitWindows} windows
 * @property {(windows: HitWindows) => void} setWindows
 * @property {(notes: Note[], heads?: EndpointIndex) => void} reset
 * @property {(line: number, tSec: number) => Judgement | null} press
 * @property {(tSec: number) => Endpoint[]} sweep
 * @property {() => { hits: Judgement[], misses: Endpoint[] }} results
 */

export const HIT_WINDOWS_HINT = `20 50 90 → ±20, ±50 and ±90 ms
Use 3 positive values, smallest first.
Beyond the widest window → miss.`;

const WINDOW_RE = /^\d+(\.\d+)?$/;

const PENDING = 0;
const HIT = 1;
const MISS = 2;

/** @param {HitWindows} windows @returns {void} */
function assertWindows(windows) {
  const ok =
    Array.isArray(windows) && windows.length === 3 &&
    windows[0] > 0 && windows[0] < windows[1] && windows[1] < windows[2] && windows.every(Number.isFinite);
  if (!ok) throw new Error(`assertWindows: expected three increasing widths > 0, got ${JSON.stringify(windows)}`);
}

/** @param {string} text @returns {{ ok: true, windows: HitWindows } | { ok: false, errors: { offset: number, token: string, message: string }[] }} */
export function parseHitWindows(text) {
  /** @type {{ offset: number, token: string, message: string }[]} */
  const errors = [];
  /** @type {number[]} */
  const values = [];
  let tokens = 0;
  for (const match of text.matchAll(/\S+/g)) {
    const [token] = match;
    const start = match.index;
    const width = Number(token);
    tokens++;
    if (!WINDOW_RE.test(token) || !Number.isFinite(width)) {
      errors.push({ offset: start, token, message: `\`${token}\`: expected milliseconds above 0` });
    } else if (width <= 0) {
      errors.push({ offset: start, token, message: `\`${token}\`: hit window must be above 0 ms` });
    } else {
      values.push(width);
    }
  }
  if (tokens !== 3) {
    errors.push({ offset: 0, token: text.trim(), message: `expected exactly three hit windows, got ${tokens}` });
  } else if (errors.length === 0 && !(values[0] < values[1] && values[1] < values[2])) {
    errors.push({ offset: 0, token: text.trim(), message: 'hit windows must be strictly increasing, smallest first' });
  }
  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, windows: [values[0], values[1], values[2]] };
}

/**
 * @param {number} deltaMs
 * @param {HitWindows} windows
 * @returns {0 | 1 | 2 | null}
 */
export function classifyDelta(deltaMs, windows) {
  const d = Math.abs(deltaMs);
  for (let k = 0; k < 3; k++) if (d <= windows[k]) return /** @type {0|1|2} */ (k);
  return null;
}

/** @param {Note[]} notes @param {'time'|'end'} key @returns {EndpointIndex} */
export function indexEndpoints(notes, key) {
  /** @type {Endpoint[]} */
  const ordered = [];
  let sorted = true;
  let last = -Infinity;
  for (let index = 0; index < notes.length; index++) {
    const time = notes[index][key];
    if (time === undefined) continue;
    if (time < last) sorted = false;
    last = time;
    ordered.push({ index, line: notes[index].line, time });
  }
  if (!sorted) ordered.sort((a, b) => a.time - b.time);
  /** @type {EndpointIndex['byLine']} */
  const byLine = new Map();
  for (const edge of ordered) {
    const lane = byLine.get(edge.line);
    if (lane) lane.push(edge);
    else byLine.set(edge.line, [edge]);
  }
  return { ordered, byLine };
}

/** @param {number} seconds @param {number} [originMs] */
export function chartMs(seconds, originMs = 0) {
  const ms = seconds * 1000;
  const delta = ms - originMs;
  if (!Number.isFinite(delta)) return delta;
  const tolerance = Number.EPSILON * Math.max(Math.abs(ms), Math.abs(originMs));
  if (Math.abs(delta) <= tolerance) return 0;
  const rounded = Math.round(delta * 1e6) / 1e6;
  return Math.abs(rounded - delta) <= tolerance ? rounded : delta;
}

/**
 * @param {Endpoint[] | undefined} lane
 * @param {number} tSec
 * @param {number} reach
 * @param {(index: number) => boolean} pending
 * @param {'earliest' | 'nearestHead' | 'nearestTail'} policy
 */
export function findPendingEndpoint(lane, tSec, reach, pending, policy) {
  if (!lane || !Number.isFinite(tSec)) return null;
  let lo = 0, hi = lane.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (chartMs(tSec, lane[mid].time) > reach) lo = mid + 1;
    else hi = mid;
  }
  let best = null, distance = reach;
  for (let i = lo; i < lane.length; i++) {
    const edge = lane[i];
    const delta = chartMs(tSec, edge.time);
    if (delta < -distance) break;
    if (!pending(edge.index)) continue;
    if (policy === 'earliest') return edge;
    const gap = Math.abs(delta);
    if (!best || gap < distance || (gap === distance && (policy === 'nearestHead' ? edge.time > best.time : edge.index < best.index))) {
      best = edge;
      distance = gap;
    }
  }
  return best;
}

/** @param {HitWindows} windows @returns {Scoring} */
export function createScoring(windows) {
  assertWindows(windows);
  /** @type {HitWindows} */
  let wins = [...windows];
  /** @type {Judgement[]} */
  const hits = [];
  /** @type {Endpoint[]} */
  const misses = [];
  let heads = indexEndpoints([], 'time');
  let state = new Uint8Array(0);
  let cursor = 0;

  return {
    get windows() { return wins; },
    setWindows(next) {
      assertWindows(next);
      wins = [...next];
    },
    reset(notes, index = indexEndpoints(notes, 'time')) {
      heads = index;
      state = new Uint8Array(notes.length);
      cursor = hits.length = misses.length = 0;
    },
    press(line, tSec) {
      const best = findPendingEndpoint(heads.byLine.get(line), tSec, wins[2], index => state[index] === PENDING, 'nearestHead');
      if (!best) return null;
      const deltaMs = chartMs(tSec, best.time);
      const window = classifyDelta(deltaMs, wins);
      if (window === null) return null;
      state[best.index] = HIT;
      const judgement = { index: best.index, line, time: best.time, deltaMs, window };
      hits.push(judgement);
      return judgement;
    },
    sweep(tSec) {
      const expired = [];
      const queue = heads.ordered;
      while (cursor < queue.length && chartMs(tSec, queue[cursor].time) > wins[2]) {
        const edge = queue[cursor++];
        if (state[edge.index] !== PENDING) continue;
        state[edge.index] = MISS;
        const miss = { ...edge };
        misses.push(miss);
        expired.push(miss);
      }
      return expired;
    },
    results: () => ({ hits, misses }),
  };
}

/**
 * @param {{ windows: HitWindows, level: number, thickness: number }} config
 * @param {PlayfieldGeom} geom
 * @param {TimeLut[]} luts
 * @param {(offset: number) => number} [travelDelta]
 * @returns {WindowSegment[]}
 */
export function computeWindowBoxes(config, geom, luts, travelDelta = offset => offset) {
  assertWindows(config.windows);
  if (luts.length === 0) throw new Error('computeWindowBoxes: no lane time LUTs');
  const level = Math.min(1, Math.max(0, config.level));
  const half = geom.laneWidth / 2;
  const earlyOffsets = config.windows.map(ms => travelDelta(-ms / 1000));
  const lateOffsets = config.windows.map(ms => travelDelta(ms / 1000));
  /** @type {WindowSegment[]} */
  const segments = [];
  for (let i = 0; i < geom.lines.length; i++) {
    const lut = luts[Math.min(i, luts.length - 1)];
    const t0 = lut.timeAt(level);
    for (let k = 0; k < 3; k++) {
      const early = geom.lineUvAt(i, lut.sAtTime(t0 + earlyOffsets[k]));
      const late = geom.lineUvAt(i, lut.sAtTime(t0 + lateOffsets[k]));
      const a0 = geom.toXY(early.u - half, early.v);
      const a1 = geom.toXY(early.u + half, early.v);
      const b0 = geom.toXY(late.u - half, late.v);
      const b1 = geom.toXY(late.u + half, late.v);
      const thickness = config.thickness;
      const alpha = 1 - k * 0.3;
      segments.push({ x0: a0.x, y0: a0.y, x1: a1.x, y1: a1.y, thickness, alpha });
      segments.push({ x0: b0.x, y0: b0.y, x1: b1.x, y1: b1.y, thickness, alpha });
      segments.push({ x0: a0.x, y0: a0.y, x1: b0.x, y1: b0.y, thickness, alpha });
      segments.push({ x0: a1.x, y0: a1.y, x1: b1.x, y1: b1.y, thickness, alpha });
    }
  }
  return segments;
}
