/**
 * @typedef {{ read: () => number, play: () => void, pause: () => void }} TimeSource
 * @typedef {Object} Clock
 * @property {() => number} now
 * @property {() => void} freeze
 * @property {() => void} resume
 * @property {(source: TimeSource | null) => void} attach
 * @property {(seconds: number) => void} seek
 * @property {(seconds: number) => void} setAudioOffset
 * @property {boolean} frozen
 */

/** @param {{ audioOffset?: number }} [options] @returns {Clock} */
export function createClock({ audioOffset = 0 } = {}) {
  /** @type {TimeSource} */
  const perf = {
    read: () => performance.now() / 1000,
    play() {},
    pause() {},
  };
  /** @type {TimeSource} */
  let source = perf;
  let start = source.read();
  let frozenAt = -1;
  const reference = () => frozenAt >= 0 ? frozenAt : source.read();
  let shift = audioOffset;

  return {
    get frozen() {
      return frozenAt >= 0;
    },
    now() {
      return reference() - start + shift;
    },
    freeze() {
      if (frozenAt < 0) {
        frozenAt = source.read();
        source.pause();
      }
    },
    resume() {
      if (frozenAt >= 0) {
        start += source.read() - frozenAt;
        frozenAt = -1;
        source.play();
      }
    },
    seek(seconds) {
      const target = Number.isFinite(seconds) ? seconds : 0;
      start = reference() + shift - target;
    },
    setAudioOffset(seconds) {
      shift = Number.isFinite(seconds) ? seconds : 0;
    },
    attach(next) {
      source = next ?? perf;
      start = source.read();
      if (frozenAt >= 0) frozenAt = start;
    },
  };
}
