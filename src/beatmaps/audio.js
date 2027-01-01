/**
 * @typedef {Object} ArchiveAudio
 * @property {(bytes: Uint8Array, padSec?: number) => Promise<AudioBuffer>} decode
 * @property {(next: AudioBuffer | null, endSec?: number) => void} install
 * @property {() => number} position
 * @property {(seconds: number) => void} seek
 * @property {() => void} play
 * @property {() => void} pause
 */

/** @returns {ArchiveAudio} */
export function createAudio() {
  const ctx = new AudioContext();
  /** @type {AudioBuffer | null} */
  let buffer = null;
  /** @type {AudioBufferSourceNode | null} */
  let source = null;
  let offset = 0;
  let end = 0;
  let startedAt = 0;
  let wantPlay = false;

  /** @returns {number} */
  function position() {
    if (source === null || buffer === null) return offset;
    return Math.min(offset + (ctx.currentTime - startedAt), end);
  }

  function start() {
    if (source !== null || buffer === null || !wantPlay || offset >= end) return;
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(ctx.destination);
    node.start(0, offset, end - offset);
    node.onended = () => {
      if (source !== node) return;
      source = null;
      offset = end;
    };
    startedAt = ctx.currentTime;
    source = node;
  }

  function resumeOnGesture() {
    window.removeEventListener('pointerdown', resumeOnGesture);
    window.removeEventListener('keydown', resumeOnGesture);
    if (wantPlay) void ctx.resume().then(start);
  }

  function stopSource() {
    if (source === null) return;
    source.stop();
    source.disconnect();
    source = null;
  }

  return {
    async decode(bytes, padSec = 0) {
      const decoded = await ctx.decodeAudioData(bytes.slice().buffer);
      const padFrames = padSec > 0 ? Math.round(padSec * decoded.sampleRate) : 0;
      if (padFrames === 0) return decoded;
      const padded = ctx.createBuffer(decoded.numberOfChannels, decoded.length + padFrames, decoded.sampleRate);
      for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
        padded.getChannelData(channel).set(decoded.getChannelData(channel), padFrames);
      }
      return padded;
    },
    install(next, endSec = Infinity) {
      wantPlay = false;
      stopSource();
      buffer = next;
      end = Math.min(next?.duration ?? 0, endSec);
      offset = 0;
    },
    position,
    play() {
      if (buffer === null || wantPlay) return;
      wantPlay = true;
      if (ctx.state === 'running') {
        start();
        return;
      }
      console.info('[customania] audio is browser-blocked — starts on first input');
      window.addEventListener('pointerdown', resumeOnGesture);
      window.addEventListener('keydown', resumeOnGesture);
      void ctx.resume().then(start);
    },
    seek(seconds) {
      if (buffer === null) return;
      if (!Number.isFinite(seconds) || seconds < 0) {
        throw new Error(`audio.seek: media seconds must be >= 0, got ${seconds}`);
      }
      offset = Math.min(seconds, end);
      stopSource();
      start();
    },
    pause() {
      wantPlay = false;
      offset = position();
      stopSource();
    },
  };
}
