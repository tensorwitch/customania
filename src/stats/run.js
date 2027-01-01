import { chartMs, findPendingEndpoint, indexEndpoints } from '../hitwindows.js';
import { contribution, medianSorted, populationStdev } from './scales.js';

const PENDING = 0;
const HIT = 1;
const MISS = 2;

/**
 * @typedef {import('../beatmaps/osu.js').Note} Note
 * @typedef {import('../hitwindows.js').HitWindows} HitWindows
 * @typedef {import('../hitwindows.js').EndpointIndex} EndpointIndex
 * @typedef {{ windows: HitWindows, sliderWeight: number, lookbacks: [number, number, number] }} StatsConfig
 * @typedef {Object} Measures
 * @property {number | null} accuracy
 * @property {number | null} accuracyLate
 * @property {number | null} accuracyEarly
 * @property {number | null} sliderPressed
 * @property {number | null} score
 * @property {number} combo
 * @property {number} maxLossCombo
 * @property {number | null} offset
 * @property {number | null} delta
 * @typedef {Measures & {t: number}} HistoryEntry
 * @typedef {Measures & {time: number, stdevAccuracy: number | null, stdevSliderPressed: number | null, stdevScore: number | null}} StatsSnapshot
 * @typedef {Object} StatsRun
 * @property {(notes: Note[], windows: HitWindows, heads?: EndpointIndex, tails?: EndpointIndex) => void} reset
 * @property {(config: Partial<StatsConfig>) => void} setConfig
 * @property {(ms: number) => void} setAudioOffset
 * @property {(line: number, tSec: number) => void} press
 * @property {(line: number, tSec: number) => void} release
 * @property {(tSec: number) => void} advance
 * @property {(tSec: number) => void} seek
 * @property {(tSec: number) => void} closeOccupancy
 * @property {() => StatsSnapshot} snapshot
 * @property {() => HistoryEntry[]} history
 * @property {(scale: string, lookback: number) => (number | null)[]} stdevSeries
 */

/** @param {EndpointIndex} index @param {number} size */
function trackEndpoints(index, size) {
  return { ...index, cursor: 0, state: new Uint8Array(size) };
}

/** @typedef {ReturnType<typeof trackEndpoints>} Tracker */

/** @param {StatsConfig} config @returns {StatsRun} */
export function createStatsRun(config) {
  /** @type {HitWindows} */
  let windows = [...config.windows];
  let sliderWeight = config.sliderWeight;
  /** @type {StatsConfig['lookbacks']} */
  let lookbacks = [...config.lookbacks];
  let audioOffsetMs = 0;
  /** @type {Note[]} */
  let notes = [];
  let heads = trackEndpoints(indexEndpoints([], 'time'), 0);
  let tails = trackEndpoints(indexEndpoints([], 'end'), 0);
  let headDelta = new Float64Array(0), holdOffset = new Float64Array(0);
  /** @type {Set<number>} */
  const heldLines = new Set();
  /** @type {Note[]} */
  const activeHolds = [];
  let holdCursor = 0, lastTimeSec = 0;
  let elapsedSliderMs = 0, heldIntersectionMs = 0;
  let endpointCount = 0, endpointSum = 0;
  let lateCount = 0, lateSum = 0, earlyCount = 0, earlySum = 0;
  let combo = 0, lossCombo = 0, maxLossCombo = 0;
  /** @type {number[]} */
  const offsetSamples = [];
  /** @type {number | null} */
  let lastDeltaMs = null;
  /** @type {HistoryEntry[]} */
  let history = [];

  /** @type {StatsRun['reset']} */
  function reset(nextNotes, nextWindows, headIndex = indexEndpoints(nextNotes, 'time'), tailIndex = indexEndpoints(nextNotes, 'end')) {
    notes = nextNotes;
    windows = [...nextWindows];
    heads = trackEndpoints(headIndex, notes.length);
    tails = trackEndpoints(tailIndex, notes.length);
    headDelta = new Float64Array(notes.length);
    holdOffset = new Float64Array(notes.length);
    heldLines.clear();
    activeHolds.length = holdCursor = lastTimeSec = 0;
    elapsedSliderMs = heldIntersectionMs = 0;
    endpointCount = endpointSum = lateCount = lateSum = earlyCount = earlySum = 0;
    combo = lossCombo = maxLossCombo = 0;
    offsetSamples.length = 0;
    lastDeltaMs = null;
    history = [];
  }

  /** @param {Partial<StatsConfig>} next */
  function setConfig(next) {
    if (next.windows !== undefined) windows = [...next.windows];
    if (next.sliderWeight !== undefined) sliderWeight = next.sliderWeight;
    if (next.lookbacks !== undefined) lookbacks = [...next.lookbacks];
  }

  /** @param {number} ms */
  function setAudioOffset(ms) {
    audioOffsetMs = Number.isFinite(ms) ? ms : 0;
  }

  /** @param {number} deltaMs */
  function addEndpoint(deltaMs) {
    const value = contribution(deltaMs, windows[2]);
    endpointSum += value;
    if (deltaMs >= 0) {
      lateCount++;
      lateSum += value;
    }
    if (deltaMs <= 0) {
      earlyCount++;
      earlySum += value;
    }
  }

  /** @param {number} value */
  function addOffsetSample(value) {
    let lo = 0;
    let hi = offsetSamples.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offsetSamples[mid] < value) lo = mid + 1;
      else hi = mid;
    }
    offsetSamples.splice(lo, 0, value);
  }

  /** @param {Tracker} tracker @param {number} index @param {number | null} delta */
  function resolveEndpoint(tracker, index, delta) {
    if (tracker.state[index] !== PENDING) return;
    endpointCount++;
    tracker.state[index] = delta === null ? MISS : HIT;
    if (delta !== null) {
      if (notes[index].end !== undefined) holdOffset[index] = delta + audioOffsetMs;
      if (tracker === heads) headDelta[index] = delta;
      addEndpoint(delta);
    }
    const head = heads.state[index];
    const tail = notes[index].end === undefined ? HIT : tails.state[index];
    if (head === PENDING || tail === PENDING) return;
    lastDeltaMs = head === HIT ? headDelta[index] : null;
    if (head === HIT && tail === HIT) {
      combo++;
      lossCombo = 0;
    } else {
      if (notes[index].end !== undefined && (head === HIT || tail === HIT)) addOffsetSample(holdOffset[index]);
      maxLossCombo = Math.max(maxLossCombo, ++lossCombo);
      combo = 0;
    }
    history.push(captureHistory());
  }

  /** @returns {HistoryEntry} */
  function captureHistory() {
    const accuracy = endpointCount ? endpointSum / endpointCount : null;
    const sliderPressed = elapsedSliderMs > 0 ? Math.max(0, Math.min(1, heldIntersectionMs / elapsedSliderMs)) : null;
    return {
      t: lastTimeSec,
      accuracy,
      accuracyLate: lateCount ? lateSum / lateCount : null,
      accuracyEarly: earlyCount ? earlySum / earlyCount : null,
      sliderPressed,
      score: accuracy === null ? null : 100000 * ((accuracy + (sliderPressed ?? accuracy) * sliderWeight) / (1 + sliderWeight)),
      combo,
      maxLossCombo,
      offset: medianSorted(offsetSamples),
      delta: lastDeltaMs,
    };
  }

  /** @param {number} to */
  function activateHoldsThrough(to) {
    const queue = heads.ordered;
    while (holdCursor < queue.length && queue[holdCursor].time <= to) {
      const index = queue[holdCursor++].index;
      if (notes[index].end !== undefined) activeHolds.push(notes[index]);
    }
  }

  /** @param {number} tSec */
  function accrueTime(tSec) {
    if (tSec <= lastTimeSec) return;
    const from = chartMs(lastTimeSec), to = chartMs(tSec);
    activateHoldsThrough(to);
    let live = 0;
    for (const hold of activeHolds) {
      const end = /** @type {number} */ (hold.end);
      const overlap = Math.max(0, Math.min(end, to) - Math.max(hold.time, from));
      elapsedSliderMs += overlap;
      if (heldLines.has(hold.line)) heldIntersectionMs += overlap;
      if (end > to) activeHolds[live++] = hold;
    }
    activeHolds.length = live;
    lastTimeSec = tSec;
  }

  /** @param {Tracker} tracker @param {number} line @param {number} tSec */
  function observeFirstPending(tracker, line, tSec) {
    const edge = findPendingEndpoint(tracker.byLine.get(line), tSec, windows[2], index => tracker.state[index] === PENDING, 'earliest');
    if (edge) resolveEndpoint(tracker, edge.index, chartMs(tSec, edge.time));
  }

  /** @param {number} line @param {number} tSec */
  function press(line, tSec) {
    accrueTime(tSec);
    if (heldLines.has(line)) return;
    heldLines.add(line);
    observeFirstPending(heads, line, tSec);
  }

  /** @param {number} line @param {number} tSec */
  function release(line, tSec) {
    accrueTime(tSec);
    if (heldLines.delete(line)) observeFirstPending(tails, line, tSec);
  }

  /** @param {number} tSec @param {number} reach */
  function expireBefore(tSec, reach) {
    for (const tracker of [heads, tails]) {
      const queue = tracker.ordered;
      while (tracker.cursor < queue.length && chartMs(tSec, queue[tracker.cursor].time) > reach) {
        resolveEndpoint(tracker, queue[tracker.cursor++].index, null);
      }
    }
  }

  /** @param {number} tSec */
  function advance(tSec) {
    accrueTime(tSec);
    expireBefore(tSec, windows[2]);
  }

  /** @param {number} tSec */
  function seek(tSec) {
    heldLines.clear();
    lastTimeSec = tSec;
    activeHolds.length = holdCursor = 0;
    expireBefore(tSec, 0);
  }

  /** @param {number} tSec */
  function closeOccupancy(tSec) {
    accrueTime(tSec);
    heldLines.clear();
  }

  /** @param {string} scale @param {number} lookback @returns {number | null} */
  function stdevOf(scale, lookback) {
    /** @type {number[]} */
    const values = [];
    for (let i = history.length - 1; i >= 0 && values.length < lookback; i--) {
      const value = history[i][/** @type {keyof HistoryEntry} */ (scale)];
      if (typeof value === 'number' && Number.isFinite(value)) values.push(value);
    }
    return populationStdev(values);
  }

  /** @param {string} scale @param {number} lookback @returns {(number | null)[]} */
  function stdevSeries(scale, lookback) {
    /** @type {(number | null)[]} */
    const out = [];
    /** @type {number[]} */
    const window = [];
    for (const entry of history) {
      const value = entry[/** @type {keyof HistoryEntry} */ (scale)];
      if (typeof value === 'number' && Number.isFinite(value)) {
        window.push(value);
        if (window.length > lookback) window.shift();
      }
      out.push(populationStdev(window));
    }
    return out;
  }

  /** @returns {StatsSnapshot} */
  function snapshot() {
    const { t, ...measures } = captureHistory();
    return {
      time: t,
      ...measures,
      stdevAccuracy: stdevOf('accuracy', lookbacks[0]),
      stdevSliderPressed: stdevOf('sliderPressed', lookbacks[1]),
      stdevScore: stdevOf('score', lookbacks[2]),
    };
  }

  return { reset, setConfig, setAudioOffset, press, release, advance, seek, closeOccupancy, snapshot, history: () => history, stdevSeries };
}
