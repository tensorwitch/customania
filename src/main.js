import { createClock } from './core/clock.js';
import { createScreens } from './core/screens.js';
import { computePlayfield } from './playfield/geometry.js';
import { compileLaneCurves, buildTimeLut, positionAt } from './curves/velocity.js';
import { compileRadiusCurves } from './curves/radius.js';
import { BASELINE_SCROLL, createGss, pushNoteArrivals } from './scroll/gss.js';
import { computeMarkers, hitLevelOf, resolveHitMarkerSpec } from './hitmarkers.js';
import { computeWindowBoxes, createScoring, findPendingEndpoint, indexEndpoints, parseHitWindows } from './hitwindows.js';
import { DrawList } from './render/drawlist.js';
import { createPixiRenderer } from './render/pixiRenderer.js';
import { createCanvas2dRenderer } from './render/canvas2d.js';
import { mulberry32, resolvePlayfieldEffect, seedFor } from './render/dotfx.js';
import { matchPressEvent, matchShortcutEvent, parseKeybinds } from './input/keybinds.js';
import { SEARCH_HINT } from './input/searchQuery.js';
import { createCollectionUI } from './beatmaps/collectionUI.js';
import { createPlaybackQueue } from './beatmaps/playbackQueue.js';
import { BEATMAP_DIR, loadLibrary, beatmapPath } from './beatmaps/library.js';
import { loadSession, saveSession, loadPlayCounts, savePlayCounts } from './beatmaps/session.js';
import { openManifest, starredArchiveNames } from './beatmaps/manifest.js';
import { createAudio } from './beatmaps/audio.js';
import { outlineHitPx, outlinePx, scdOutlinePx } from './settings/schema.js';
import { loadSettings, saveSettings } from './settings/store.js';
import { createManifestControls, createSettingsUI } from './settings/ui.js';
import { createStatsRun } from './stats/run.js';
import { createStatsUI } from './stats/ui.js';

/**
 * @typedef {import('./settings/schema.js').Settings} Settings
 * @typedef {import('./render/drawlist.js').DrawListSnapshot} DrawListSnapshot
 * @typedef {import('./render/drawlist.js').Renderer} Renderer
 * @typedef {{ effect: import('./render/dotfx.js').Effect, durationSec: number }} ResolvedEffect
 * @typedef {import('./playfield/geometry.js').PlayfieldGeom} PlayfieldGeom
 * @typedef {import('./curves/velocity.js').TimeLut} TimeLut
 * @typedef {import('./input/keybinds.js').Bindings} Bindings
 * @typedef {import('./beatmaps/osu.js').Level} Level
 * @typedef {import('./beatmaps/library.js').BeatmapEntry} BeatmapEntry
 */

const RESTART_AFTER_SEC = 2;
const SEEK_RUNWAY_SEC = 0.75;
const EFFECT_BUDGET = 1024;
const SCD_BUDGET = 4096;

async function boot() {
  const statusEl = requireEl('boot-status');
  let statusSeq = 0;

  /** @param {string} text */
  function setStatus(text) {
    statusSeq++;
    statusEl.textContent = text;
  }

  function statusReady() {
    const seq = ++statusSeq;
    statusEl.textContent = 'ready';
    setTimeout(() => {
      if (statusSeq === seq) statusEl.textContent = '';
    }, 400);
  }

  const manifest = await openManifest();
  const library = await loadLibrary({
    manifest,
    onStatus(status) {
      if (status.phase === 'loading') setStatus(`loading ${status.archive}`);
      else setStatus(`catalog ${status.done}/${status.total}`);
    },
  });
  const registry = library.entries;
  if (registry.length === 0) {
    requireEl('open-collection').hidden = true;
    requireEl('open-settings').replaceWith(createManifestControls(manifest, () => {}, setStatus));
    setStatus('no playable beatmaps · manifest available');
    return;
  }
  let starred = starredArchiveNames(library.archives);

  const session = loadSession();
  let levelIndex = Math.max(0, registry.findIndex(entry => entry.archiveName === session.archiveName && entry.name === session.name));
  /** @type {symbol | null} */
  let loading = null;
  const playCounts = loadPlayCounts();
  const queue = createPlaybackQueue(registry, playCounts);
  /** @typedef {import('./beatmaps/playbackQueue.js').Navigation | 'left' | 'repeat' | number} Request */
  /** @type {Request[]} */
  let requests = [];
  /** @type {Level | null} */
  let level = null;
  /** @type {import('./beatmaps/osu.js').Note[]} */
  let notes = [];
  let maxNotes = 0, maxLines = 0;
  for (const entry of registry) {
    maxNotes = Math.max(maxNotes, entry.noteCount);
    maxLines = Math.max(maxLines, entry.lines);
  }
  const currentLevel = {
    get lines() {
      return level === null ? 0 : level.lines;
    },
  };

  const { settings: loaded, reverted } = loadSettings();
  for (const message of reverted) console.warn('[customania] settings:', message.path, message.message);
  /** @type {Settings} */
  let settings = loaded;

  const playfieldHost = requireEl('playfield');
  const settingsHost = requireEl('settings-root');
  const statsHost = requireEl('stats-root');
  const collectionHost = requireEl('collection-root');
  const screens = createScreens({ playfield: playfieldHost, settings: settingsHost, stats: statsHost, collection: collectionHost });
  const audioOffsetSec = () => settings.timing.audioOffset / 1000;
  const clock = createClock({ audioOffset: -audioOffsetSec() });
  const audio = createAudio();

  const maxInstances = maxNotes * 2 + maxLines * 15 + 64 + EFFECT_BUDGET + SCD_BUDGET;
  const canvas = document.createElement('canvas');
  canvas.className = 'cm-playfield-canvas';
  playfieldHost.append(canvas);
  /** @type {Renderer} */
  let renderer;
  try {
    renderer = await createPixiRenderer(canvas, maxInstances);
  } catch (err) {
    console.error('[customania] pixi init failed, falling back to canvas2d:', err);
    const fallbackCanvas = document.createElement('canvas');
    fallbackCanvas.className = 'cm-playfield-canvas';
    canvas.replaceWith(fallbackCanvas);
    renderer = createCanvas2dRenderer(fallbackCanvas);
  }

  const drawList = new DrawList(maxNotes * 2 + 64 + EFFECT_BUDGET + SCD_BUDGET, maxLines * 14 + 64 + EFFECT_BUDGET);
  /** @type {PlayfieldGeom | null} */
  let geom = null;
  /** @type {TimeLut[]} */
  let luts = [];
  let scroll = BASELINE_SCROLL;
  let headTravel = new Float64Array(0);
  let tailIndex = indexEndpoints([], 'end');
  let outline = 0, outlineHit = 0;
  /** @type {{ radiusAt: (s: number) => number }[]} */
  let radiusCurves = [];
  /** @type {Bindings} */
  let bindings = new Map();
  /** @type {Map<number, string>} */
  const heldLines = new Map();
  let flipState = new Uint8Array(0);
  let headFreezeS = new Float32Array(0);
  let headDieAt = new Float64Array(0);
  let headFxAt = new Float64Array(0);
  let headFxS = new Float32Array(0);
  let tailFxAt = new Float64Array(0);
  let tailFxS = new Float32Array(0);
  /** @type {{ start: number, end: number }[][]} */
  let lineSpans = [];
  /** @type {ResolvedEffect | null} */
  let singleFx = null;
  /** @type {ResolvedEffect | null} */
  let scdFx = null;
  /** @type {ResolvedEffect | null} */
  let borderFx = null;
  let scdOutline = 0;
  let maxTravel = 0;
  let maxEarlyHitSec = 0;
  let firstFrameNoteIndex = 0;
  let effectUsed = 0;
  let scdUsed = 0;
  let hitLevel = 1;
  /** @type {import('./hitmarkers.js').HitMarkerSpec} */
  let markerSpec = resolveHitMarkerSpec({ mode: 'none', level: 1, globalThickness: 3, perLineLength: 48 });

  /** @type {import('./render/dotfx.js').Out} */
  const effectOut = {
    dot(x, y, r, o) {
      if (effectUsed++ < EFFECT_BUDGET) drawList.pushDot(x, y, r, o);
    },
    line(x0, y0, x1, y1, thickness, alpha, o) {
      if (effectUsed++ < EFFECT_BUDGET) drawList.pushLine(x0, y0, x1, y1, thickness, alpha, o);
    },
    marker(x0, y0, x1, y1, thickness, alpha) {
      if (effectUsed++ < EFFECT_BUDGET) drawList.pushMarker(x0, y0, x1, y1, thickness, alpha);
    },
  };

  let lastWarnMs = -Infinity;

  /** @param {string} text */
  function warnDock(text) {
    const nowMs = performance.now();
    if (nowMs - lastWarnMs < 2000) return;
    lastWarnMs = nowMs;
    setStatus(text);
    console.warn('[customania] ' + text);
  }

  function statsConfig() {
    const parsed = parseHitWindows(settings.hitWindows);
    if (!parsed.ok) throw new Error(`statsConfig: bad hit windows: ${parsed.errors[0].message}`);
    const { sliderWeight, lookbacks } = settings.stats;
    return { windows: parsed.windows, sliderWeight, lookbacks };
  }
  const initialConfig = statsConfig();
  const scoring = createScoring(initialConfig.windows);
  const stats = createStatsRun(initialConfig);
  stats.setAudioOffset(settings.timing.audioOffset);

  const dockDetails = requireEl('level-details');
  const dockName = requireEl('level-name');
  const starButton = /** @type {HTMLButtonElement} */ (requireEl('star-level'));
  const copyPathButton = /** @type {HTMLButtonElement} */ (requireEl('copy-path'));
  const searchInput = /** @type {HTMLInputElement} */ (requireEl('level-search'));
  const rangeInput = /** @type {HTMLInputElement} */ (requireEl('level-range'));
  searchInput.title = SEARCH_HINT;
  rangeInput.title = 'mm:ss-mm:ss → e.g. 0:30-1:15\nEnter → apply range\nClear → play full track';
  /** @param {BeatmapEntry} entry */
  const rangeKey = (entry) => `customania.range.v1:${JSON.stringify([entry.archiveName, entry.osuName])}`;
  let rangeText = '', trackDurationSec = 0, rangeStart = 0, rangeEnd = Infinity, autoEnd = Infinity;
  const rangeCutoff = () => rangeEnd - audioOffsetSec();
  rangeInput.addEventListener('change', () => {
    const text = rangeInput.value.trim();
    rangeInput.value = rangeText;
    if (level === null || text === rangeText || (text && !parseTrackRange(text, trackDurationSec))) return;
    localStorage.setItem(rangeKey(registry[levelIndex]), text);
    cancelNavigation();
    void applyLevel(levelIndex, { countPlay: false });
  });
  const fpsReadout = requireEl('fps-readout');
  const latencyReadout = requireEl('latency-readout');
  const popularityReadout = requireEl('popularity-readout');
  const timeReadout = requireEl('time-readout');
  let playbackStartSec = 0, playbackCentiseconds = 0, shownCentiseconds = -1;
  let totalTimeText = '';
  /** @param {number} t */
  function paintPlaybackTime(t) {
    const elapsed = Math.min(playbackCentiseconds, toCentiseconds(t + audioOffsetSec() - playbackStartSec));
    if (elapsed === shownCentiseconds) return;
    shownCentiseconds = elapsed;
    timeReadout.textContent = `${formatCentiseconds(elapsed)}/${totalTimeText}`;
  }
  searchInput.value = session.search;
  let fpsValue = 0;
  let lastFrameMs = 0;
  let fpsPaintMs = 0;
  let keyStampMs = 0;

  function persistSession() {
    const entry = registry[levelIndex];
    saveSession({ archiveName: entry.archiveName, name: entry.name, search: searchInput.value });
  }
  searchInput.addEventListener('input', () => {
    cancelNavigation();
    persistSession();
  });

  function paintStar() {
    const entry = registry[levelIndex];
    const on = starred.has(entry.archiveName);
    starButton.classList.toggle('cm-starred', on);
    starButton.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  function paintPopularity() {
    const entry = registry[levelIndex];
    let top = 0;
    for (const count of playCounts.values()) if (count > top) top = count;
    const count = playCounts.get(entry.archiveName) ?? 0;
    popularityReadout.textContent = top === 0 ? '0%' : `${Math.round((count / top) * 100)}%`;
  }

  let copyFlashTimer = 0;
  copyPathButton.addEventListener('click', async () => {
    const entry = registry[levelIndex];
    try {
      await navigator.clipboard.writeText(beatmapPath(entry.archiveName));
    } catch (err) {
      console.error('[customania] copy path failed:', err);
      setStatus('copy failed');
      return;
    }
    copyPathButton.classList.add('cm-copied');
    clearTimeout(copyFlashTimer);
    copyFlashTimer = window.setTimeout(() => copyPathButton.classList.remove('cm-copied'), 600);
  });

  starButton.addEventListener('click', () => toggleStar(registry[levelIndex]));
  /** @param {BeatmapEntry} entry */
  async function toggleStar(entry) {
    if (starButton.disabled) return;
    starButton.disabled = true;
    try {
      starred = starredArchiveNames(await manifest.setStarred(entry.archiveName, !starred.has(entry.archiveName)));
      paintStar();
      collectionUI.refresh(false);
      if (screens.current !== 'collection' && entry === registry[levelIndex]) void navigate('refilter');
    } catch (err) {
      console.error(`[customania] beatmap manifest: could not update star for ${entry.archiveName}:`, err);
      setStatus('could not save beatmap star');
    } finally {
      starButton.disabled = false;
    }
  }

  function resumePlayback() {
    if (!loading && level && screens.current === 'playfield' && document.hasFocus()) clock.resume();
  }

  function cancelNavigation() {
    if (!requests.length) return;
    requests = [];
    loading = null;
    setStatus('');
    resumePlayback();
  }

  /** @param {Request} action */
  async function navigate(action) {
    const batch = requests;
    if (batch.push(action) > 1) return;
    while (batch === requests && batch.length) {
      const next = batch[0];
      if (next === 'repeat' || (next === 'left' && clock.now() - rangeStart > RESTART_AFTER_SEC)) {
        await applyLevel(levelIndex);
      } else {
        const move = typeof next === 'number' ? { index: next, search: searchInput.value }
          : queue.plan(next === 'left' ? 'previous' : next, searchInput.value, starred, collectionUI.mode());
        if (move === null) setStatus('no matching beatmaps');
        else if (move !== undefined) {
          if (level !== null && move.index === levelIndex) {
            queue.commit(move);
            searchInput.value = move.search;
            collectionUI.refresh();
            persistSession();
            statusReady();
          } else await applyLevel(move.index, { move });
        }
      }
      batch.shift();
    }
  }

  function seekToNotes() {
    if (!notes.length || rangeText || clock.frozen) return;
    const target = Math.max(0, notes[0].time / 1000 - SEEK_RUNWAY_SEC);
    const gameTarget = target - audioOffsetSec();
    const now = clock.now();
    if (gameTarget <= now) return;
    closeHeldInputs(now);
    scoring.sweep(gameTarget + scoring.windows[2] / 1000);
    stats.seek(gameTarget);
    audio.seek(target);
    clock.seek(gameTarget);
  }

  requireEl('prev-level').addEventListener('click', () => navigate('previous'));
  requireEl('next-level').addEventListener('click', () => navigate('next'));

  let lastW = -1;
  let lastH = -1;
  function rebuild(force = false) {
    if (level === null) return;
    if (force) geom = null;
    const pf = settings.playfield;
    const viewport = { width: playfieldHost.clientWidth, height: playfieldHost.clientHeight };
    if (viewport.width <= 0 || viewport.height <= 0) return;
    if (geom !== null && viewport.width === lastW && viewport.height === lastH) return;
    const layoutOnly = geom !== null;
    lastW = viewport.width;
    lastH = viewport.height;
    renderer.resize(viewport.width, viewport.height);
    geom = computePlayfield({ ...pf, lines: level.lines }, viewport);
    if (layoutOnly) return;
    firstFrameNoteIndex = 0;
    const gss = createGss(settings.scroll);
    const curves = compileLaneCurves(settings.velocity, level.lines);
    luts = curves.map((curve) => buildTimeLut(curve, gss.value));
    radiusCurves = compileRadiusCurves(settings.radius, level.lines);
    const parsedBinds = parseKeybinds(settings.keybinds);
    if (!parsedBinds.ok) throw new Error(`rebuild: bad keybinds: ${parsedBinds.errors[0].message}`);
    bindings = parsedBinds.bindings;
    markerSpec = resolveHitMarkerSpec(settings.hitMarkers);
    hitLevel = hitLevelOf(markerSpec);
    const config = statsConfig();
    scoring.setWindows(config.windows);
    stats.setConfig(config);
    if (force) {
      console.info(
        `[customania] outline: ${pf.dotOutline}, hit switch ${pf.outlineHitSwitch ? 1 : 0}, scd ${pf.sliderTickMs}ms x${pf.scdScale}, fx ${pf.effectSingleDot}/${pf.effectScd}/${pf.effectSliderBorders}, holdHeadOnly ${pf.holdHeadOnly ? 1 : 0}, freeze ${pf.freezeOnHit ? `${pf.freezeTime}ms` : 'off'}`,
      );
    }
    pushNoteArrivals(gss, notes, pf.holdHeadOnly);
    scroll = gss.compileTimeline();
    headTravel = new Float64Array(notes.length);
    for (let i = 0; i < notes.length; i++) headTravel[i] = scroll.travelAt(notes[i].time / 1000);
    singleFx = resolvePlayfieldEffect(pf, 'effectSingleDot');
    scdFx = resolvePlayfieldEffect(pf, 'effectScd');
    borderFx = resolvePlayfieldEffect(pf, 'effectSliderBorders');
    outline = outlinePx(pf.dotOutline);
    outlineHit = outlineHitPx(pf.dotOutline);
    scdOutline = scdOutlinePx(pf.dotOutline, pf.scdOutlineInvert);
    maxTravel = 0;
    for (const lut of luts) maxTravel = Math.max(maxTravel, lut.duration);
    const gssStats = gss.stats();
    if (gssStats !== null) {
      console.info(
        `[customania] gss ${settings.scroll.gss}: mean interval ${gssStats.mean.toFixed(3)}s, stdev ${gssStats.stdev.toFixed(3)}s, ${gss.speedLabel(scroll)}`,
      );
    }
  }

  /** @param {number} target @param {{ countPlay?: boolean, move?: import('./beatmaps/playbackQueue.js').Landing }} [options] */
  async function applyLevel(target, { countPlay = true, move } = {}) {
    const request = loading = Symbol();
    const entry = registry[target];
    clock.freeze();
    setStatus(`loading ${entry.archiveName}`);
    let loaded;
    try {
      loaded = await library.loadLevel(entry);
    } catch (err) {
      if (request !== loading) return;
      console.error('[customania] level load failed:', err);
      setStatus(`could not load ${entry.name}`);
      loading = null;
      resumePlayback();
      return;
    }
    if (request !== loading) return;
    const padMs = Math.max(0, settings.timing.leadIn * 1000 - loaded.level.notes[0].time);
    let decoded = null;
    setStatus('audio');
    try {
      const bytes = await loaded.loadAudioBytes();
      if (request !== loading) return;
      if (bytes === null) console.warn(`[customania] ${entry.name}: no playable audio — silent clock fallback`);
      else decoded = await audio.decode(bytes, padMs / 1000);
    } catch (err) {
      if (request !== loading) return;
      console.error('[customania] audio load failed, silent clock fallback:', err);
    }
    if (request !== loading) return;
    loading = null;
    if (move) {
      queue.commit(move);
      searchInput.value = move.search;
    } else if (level === null) queue.commit({ index: target, search: searchInput.value });
    levelIndex = target;
    level = loaded.level;
    if (countPlay) {
      playCounts.set(entry.archiveName, (playCounts.get(entry.archiveName) ?? 0) + 1);
      savePlayCounts(playCounts);
    }
    paintStar();
    paintPopularity();
    collectionUI.refresh();
    const savedRange = localStorage.getItem(rangeKey(entry)) ?? '';
    trackDurationSec = decoded === null ? level.notes.reduce((end, note) => Math.max(end, note.end ?? note.time), 0) / 1000 : decoded.duration - padMs / 1000;
    const range = parseTrackRange(savedRange, trackDurationSec);
    rangeInput.value = rangeText = range === null ? '' : savedRange;
    rangeStart = range === null ? 0 : range[0] + padMs / 1000;
    rangeEnd = range === null ? Infinity : Math.min(range[1] + padMs / 1000, decoded?.duration ?? Infinity);
    autoEnd = Math.min(rangeEnd, decoded?.duration ?? trackDurationSec + padMs / 1000);
    notes = range === null ? level.notes : level.notes.filter(note => note.time >= range[0] * 1000 && note.time < range[1] * 1000);
    if (padMs > 0 || range !== null) notes = notes.map((note) => note.end === undefined
      ? { ...note, time: note.time + padMs }
      : { ...note, time: note.time + padMs, end: Math.min(note.end + padMs, rangeEnd * 1000) });
    maxEarlyHitSec = 0;
    heldLines.clear();
    flipState = new Uint8Array(notes.length);
    headFreezeS = new Float32Array(notes.length).fill(NaN);
    headDieAt = new Float64Array(notes.length).fill(-Infinity);
    headFxAt = new Float64Array(notes.length).fill(-Infinity);
    headFxS = new Float32Array(notes.length);
    tailFxAt = new Float64Array(notes.length).fill(-Infinity);
    tailFxS = new Float32Array(notes.length);
    lineSpans = Array.from({ length: level.lines }, () => []);
    const headIndex = indexEndpoints(notes, 'time');
    tailIndex = indexEndpoints(notes, 'end');
    scoring.reset(notes, headIndex);
    stats.reset(notes, scoring.windows, headIndex, tailIndex);
    const rating = entry.difficulty === null ? '' : `${entry.difficulty.toFixed(2)}★ · `;
    dockDetails.textContent = `${rating}${entry.keys}K · ${notes.length}N`;
    dockName.textContent = entry.name;
    dockName.title = entry.name;
    copyPathButton.title = beatmapPath(entry.archiveName);
    rebuild(true);
    persistSession();
    audio.install(decoded, rangeEnd);
    if (range !== null) audio.seek(rangeStart);
    clock.attach(decoded === null ? null : { read: audio.position, play: audio.play, pause: audio.pause });
    if (range !== null) clock.seek(rangeStart - audioOffsetSec());
    playbackStartSec = range === null ? padMs / 1000 : rangeStart;
    playbackCentiseconds = toCentiseconds(range === null ? trackDurationSec : rangeEnd - rangeStart);
    totalTimeText = formatCentiseconds(playbackCentiseconds).slice(0, -3);
    shownCentiseconds = -1;
    paintPlaybackTime(clock.now());
    statusReady();
    resumePlayback();
    if (screens.current === 'playfield' && clock.frozen) renderer.render(buildFrame(clock.now()));
  }

  /** @param {number} line @param {number} tSec @returns {boolean} */
  function lineHeldAt(line, tSec) {
    const spans = lineSpans[line - 1];
    if (spans === undefined) return false;
    let lo = 0, hi = spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (spans[mid].start <= tSec) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && spans[lo - 1].end >= tSec;
  }

  /** @param {number} line @param {number} tSec */
  function closeSpan(line, tSec) {
    const span = lineSpans[line - 1].at(-1);
    if (span?.end === Infinity) span.end = tSec;
  }

  /** @param {number} tSec */
  function pruneSpans(tSec) {
    const cutoff = scroll.secondsAt(scroll.travelAt(tSec - (scdFx?.durationSec ?? 0) - 1) - maxTravel);
    for (const spans of lineSpans) {
      let drop = 0;
      while (drop < spans.length && spans[drop].end < cutoff) drop++;
      if (drop > 0) spans.splice(0, drop);
    }
  }

  /** @param {TimeLut} lut @param {number} noteSec @param {number} t @returns {number} */
  function freezeProgress(lut, noteSec, t) {
    return lut.sAtTime(lut.timeAt(hitLevel) + (scroll.travelAt(t) - scroll.travelAt(noteSec)));
  }

  /** @param {number} line @param {number} tSec */
  function releaseLine(line, tSec) {
    if (settings.playfield.holdHeadOnly) return;
    const edge = findPendingEndpoint(tailIndex.byLine.get(line), tSec, scoring.windows[2], index => !(flipState[index] & 2), 'nearestTail');
    if (!edge) return;
    const holdSec = edge.time / 1000;
    flipState[edge.index] |= 2;
    maxEarlyHitSec = Math.max(maxEarlyHitSec, holdSec - tSec);
    tailFxAt[edge.index] = tSec;
    tailFxS[edge.index] = freezeProgress(luts[line - 1], holdSec, tSec);
  }

  /** @param {number} t @returns {DrawListSnapshot} */
  function buildFrame(t) {
    drawList.begin();
    if (geom === null) rebuild();
    if (geom === null) return drawList.end();
    const g = geom;
    const pf = settings.playfield;
    effectUsed = 0;
    scdUsed = 0;
    /**
     * @param {ResolvedEffect | null} fx
     * @param {number} line
     * @param {number} s
     * @param {number} bornAt
     * @param {number} seed
     * @param {number} [scale]
     */
    function emit(fx, line, s, bornAt, seed, scale = 1) {
      if (fx === null) return;
      const age = t - bornAt;
      if (age < 0 || age >= fx.durationSec) return;
      const p = g.linePointAt(line - 1, s);
      fx.effect.instances(
        { x: p.x, y: p.y, r: radiusCurves[line - 1].radiusAt(s) * scale, o: 0 },
        age,
        mulberry32(seedFor(fx.effect.id, seed)),
        effectOut,
      );
    }
    const travelNow = scroll.travelAt(t);
    const earlyHitLimit = t + maxEarlyHitSec;
    const scanUntil = Math.max(t + settings.scroll.lookaheadSec, earlyHitLimit, scroll.secondsAt(travelNow + maxTravel));
    const tickSec = pf.sliderTickMs / 1000;
    const scdScale = pf.scdScale;
    const scdFxSec = scdFx?.durationSec ?? 0;
    const maxFxSec = Math.max(singleFx?.durationSec ?? 0, borderFx?.durationSec ?? 0, scdFxSec);
    const oldestEffect = t - maxFxSec;
    const retireBefore = Math.min(oldestEffect - scoring.windows[2] / 1000, scroll.secondsAt(scroll.travelAt(oldestEffect) - maxTravel));
    const oldestTickTravel = scroll.travelAt(t - scdFxSec);
    for (let ni = firstFrameNoteIndex; ni < notes.length; ni++) {
      const note = notes[ni];
      const headSec = note.time / 1000;
      if (headSec > scanUntil) break;
      if (headSec > earlyHitLimit && headTravel[ni] - travelNow > maxTravel && !flipState[ni]) continue;
      const hold = note.end !== undefined && !pf.holdHeadOnly ? note.end / 1000 : null;
      if ((hold ?? headSec) < retireBefore && Math.max(headFxAt[ni], tailFxAt[ni]) < oldestEffect && t > headDieAt[ni]) {
        if (ni === firstFrameNoteIndex) firstFrameNoteIndex++;
        continue;
      }
      const lut = luts[note.line - 1];
      const headFrozen = Number.isFinite(headFreezeS[ni]);
      if (hold === null) {
        if (Number.isFinite(headFxAt[ni])) emit(singleFx, note.line, headFxS[ni], headFxAt[ni], ni);
        let s;
        if (headFrozen) {
          if (t >= headDieAt[ni]) continue;
          s = headFreezeS[ni];
        } else {
          s = positionAt(lut, headTravel[ni], travelNow, hitLevel);
          if (s === null) continue;
        }
        const p = g.linePointAt(note.line - 1, s);
        const radius = radiusCurves[note.line - 1];
        drawList.pushDot(p.x, p.y, radius.radiusAt(s), pf.outlineHitSwitch && (flipState[ni] & 1) !== 0 ? outlineHit : outline);
        continue;
      }
      const radius = radiusCurves[note.line - 1];
      const spawnLead = lut.timeAt(hitLevel);
      const tailLead = lut.duration - spawnLead;
      for (let bit = 1; bit <= 2; bit++) {
        const head = bit === 1;
        if (flipState[ni] & bit) {
          emit(borderFx, note.line, head ? headFxS[ni] : tailFxS[ni], head ? headFxAt[ni] : tailFxAt[ni], ni);
          continue;
        }
        const travel = head ? headTravel[ni] : scroll.travelAt(hold);
        const s = positionAt(lut, travel, travelNow, hitLevel);
        if (s !== null) {
          const p = g.linePointAt(note.line - 1, s);
          drawList.pushDot(p.x, p.y, radius.radiusAt(s), outline);
        } else if (borderFx && t > (head ? headSec : hold)) {
          emit(borderFx, note.line, 1, scroll.secondsAt(travel + tailLead), ni);
        }
      }
      const kMin = Math.max(1, Math.ceil((scroll.secondsAt(oldestTickTravel - tailLead) - headSec) / tickSec - 1e-9));
      const kEnd = Math.ceil((hold - headSec) / tickSec - 1e-9) - 1;
      const kMax = Math.min(Math.floor((scroll.secondsAt(travelNow + spawnLead) - headSec) / tickSec + 1e-9), kEnd);
      for (let k = kMin; k <= kMax; k++) {
        const tick = headSec + k * tickSec;
        if (t >= tick && lineHeldAt(note.line, tick)) {
          emit(scdFx, note.line, hitLevel, tick, ni * 4096 + k, scdScale);
          continue;
        }
        const tickTravel = scroll.travelAt(tick);
        const s = positionAt(lut, tickTravel, travelNow, hitLevel);
        if (s !== null) {
          if (scdUsed++ >= SCD_BUDGET) continue;
          const p = g.linePointAt(note.line - 1, s);
          drawList.pushDot(p.x, p.y, radius.radiusAt(s) * scdScale, scdOutline);
        } else if (scdFx && t > tick) {
          emit(scdFx, note.line, 1, scroll.secondsAt(tickTravel + tailLead), ni * 4096 + k, scdScale);
        }
      }
    }
    if (effectUsed > EFFECT_BUDGET || scdUsed > SCD_BUDGET) {
      const over = [];
      if (effectUsed > EFFECT_BUDGET) over.push(`effects ${EFFECT_BUDGET}`);
      if (scdUsed > SCD_BUDGET) over.push(`scd ${SCD_BUDGET}`);
      warnDock(`hit budget exceeded: ${over.join(' / ')}`);
    }
    for (let i = 0; i < g.lines.length; i++) {
      const seg = g.lineSegment(i);
      const held = heldLines.has(i + 1);
      drawList.pushLine(seg.x0, seg.y0, seg.x1, seg.y1, held ? pf.lineThicknessPressed : pf.lineThickness, 1);
    }
    const markerSet = computeMarkers(markerSpec, g, 1, heldLines);
    for (const marker of markerSet.rects) {
      drawList.pushMarker(marker.x0, marker.y0, marker.x1, marker.y1, marker.thickness, 1);
    }
    for (const circle of markerSet.circles) {
      drawList.pushMarkerCircle(circle.x, circle.y, circle.r, circle.outline);
    }
    if (settings.hitWindowDisplay === 'boxes') {
      const boxes = computeWindowBoxes(
        { windows: scoring.windows, level: hitLevel, thickness: settings.hitMarkers.globalThickness },
        g,
        luts,
        offset => travelNow - scroll.travelAt(t - offset),
      );
      for (const seg of boxes) {
        drawList.pushMarker(seg.x0, seg.y0, seg.x1, seg.y1, seg.thickness, seg.alpha);
      }
    }
    return drawList.end();
  }

  /** @param {number} stampMs */
  const frame = (stampMs) => {
    requestAnimationFrame(frame);
    if (document.hidden) return;
    if (screens.current === 'settings') return settingsUI.animate(stampMs);
    if (clock.frozen) return;
    const cutoff = rangeCutoff();
    if (clock.now() >= cutoff - 1e-6) {
      clock.freeze();
      clock.seek(cutoff);
      closeHeldInputs(cutoff);
    }
    const t = clock.now();
    paintPlaybackTime(t);
    stats.advance(t);
    for (const miss of scoring.sweep(t)) {
      console.debug(`[customania] miss: line ${miss.line}, dot at ${miss.time} ms`);
    }
    const stamp = performance.now();
    if (lastFrameMs > 0) {
      const dt = stamp - lastFrameMs;
      if (dt > 0 && dt < 1000) fpsValue += (1000 / dt - fpsValue) * 0.1;
    }
    lastFrameMs = stamp;
    renderer.render(buildFrame(t));
    if (t + audioOffsetSec() >= autoEnd - 1e-6 && !requests.length) {
      const action = collectionUI.endAction();
      if (action === 'next' || action === 'repeat') {
        autoEnd = Infinity;
        void navigate(action);
      }
    }
    if (keyStampMs > 0) {
      latencyReadout.textContent = `${Math.round(performance.now() - keyStampMs)} ms`;
      keyStampMs = 0;
    }
    if (fpsValue > 0 && stamp - fpsPaintMs >= 500) {
      fpsPaintMs = stamp;
      fpsReadout.textContent = `${Math.round(fpsValue)} fps`;
    }
  };
  requestAnimationFrame(frame);

  const observer = new ResizeObserver(() => rebuild());
  observer.observe(playfieldHost);

  function closeHeldInputs(tSec = clock.now()) {
    for (const line of heldLines.keys()) closeSpan(line, tSec);
    heldLines.clear();
    stats.closeOccupancy(tSec);
  }

  window.addEventListener('keydown', (event) => {
    if (event.key === 'F9' || (screens.current === 'collection' && event.key === 'Escape')) {
      event.preventDefault();
      if (!event.repeat) toggleCollection();
      return;
    }
    if (screens.current === 'collection' && event.target === searchInput && event.key === 'Enter' && !event.isComposing) {
      playFromCollection('apply');
      return;
    }
    if (screens.current !== 'playfield') return;
    if (event.target === searchInput) {
      if (event.key === 'Enter' && !event.isComposing) {
        void navigate('apply');
        searchInput.blur();
      }
      return;
    }
    if (event.target === rangeInput && event.key === 'Enter' && !event.isComposing) rangeInput.blur();
    if (event.target instanceof HTMLInputElement) return;
    const line = matchPressEvent(event, bindings);
    if (line !== null && level !== null && line <= level.lines) {
      event.preventDefault();
      const tSec = clock.now();
      if (clock.frozen || event.repeat || heldLines.has(line) || tSec >= rangeCutoff() - 1e-6) return;
      keyStampMs = performance.now();
      pruneSpans(tSec);
      lineSpans[line - 1].push({ start: tSec, end: Infinity });
      heldLines.set(line, event.code || event.key);
      stats.press(line, tSec);
      const judged = scoring.press(line, tSec);
      if (judged !== null) {
        flipState[judged.index] |= 1;
        const note = notes[judged.index];
        const headSec = note.time / 1000;
        maxEarlyHitSec = Math.max(maxEarlyHitSec, headSec - tSec);
        const s = freezeProgress(luts[line - 1], headSec, tSec);
        headFxAt[judged.index] = tSec;
        headFxS[judged.index] = s;
        const isHold = note.end !== undefined && !settings.playfield.holdHeadOnly;
        if (settings.playfield.freezeOnHit && !isHold) {
          headFreezeS[judged.index] = s;
          headDieAt[judged.index] = tSec + settings.playfield.freezeTime / 1000;
        }
      }
      console.debug(
        judged === null
          ? `[customania] press line ${line}: no dot inside the hit windows`
          : `[customania] hit line ${line}: ${judged.deltaMs >= 0 ? '+' : ''}${judged.deltaMs.toFixed(1)} ms, window ${judged.window + 1}`,
      );
      return;
    }
    if (event.key === 'Enter' && !event.repeat) {
      event.preventDefault();
      openOverlay('stats');
      return;
    }
    const shortcut = matchShortcutEvent(event, bindings);
    if (shortcut !== null) {
      event.preventDefault();
      if (shortcut.kind === 'settings') {
        openOverlay('settings');
      } else if (shortcut.kind === 'song') {
        void navigate(shortcut.delta > 0 ? 'next' : 'left');
      } else if (shortcut.kind === 'track') {
        void navigate(shortcut.delta > 0 ? 'nextTrack' : 'previousTrack');
      } else if (shortcut.kind === 'seek') {
        seekToNotes();
      } else {
        void navigate(shortcut.delta > 0 ? 'harder' : 'easier');
      }
    }
  });
  window.addEventListener('keyup', (event) => {
    if (screens.current !== 'playfield') return;
    for (const [line, code] of heldLines) {
      if (code !== (event.code || event.key)) continue;
      const tSec = clock.now();
      heldLines.delete(line);
      closeSpan(line, tSec);
      releaseLine(line, tSec);
      stats.release(line, tSec);
      return;
    }
  });

  const statsUI = createStatsUI({
    root: statsHost,
    run: stats,
    getSettings: () => settings,
    onWidgetsChange(widgets) {
      settings = { ...settings, stats: { ...settings.stats, widgets } };
      saveSettings(settings);
      settingsUI.adoptStatsWidgets(widgets);
    },
    onClose: closeOverlay,
  });

  const settingsUI = createSettingsUI({
    root: settingsHost,
    level: currentLevel,
    settings,
    viewport: () => (lastW > 0 && lastH > 0 ? { width: lastW, height: lastH } : null),
    manifestControls: (report) => createManifestControls(manifest, (archives) => {
      starred = starredArchiveNames(archives);
      paintStar();
    }, report),
    onCommit(next) {
      settings = next;
      clock.setAudioOffset(-audioOffsetSec());
      stats.setAudioOffset(settings.timing.audioOffset);
      overlays.length = 0;
      showScreen('playfield', true);
      statsUI.syncFromSettings();
    },
  });

  const collectionUI = createCollectionUI({
    root: collectionHost, search: searchInput, entries: registry, queue, stars: () => starred,
    toggleStar, play: playFromCollection, close: closeOverlay, cancel: cancelNavigation,
  });
  /** @param {number | 'next' | 'apply'} target */
  function playFromCollection(target) {
    cancelNavigation();
    closeOverlay();
    void navigate(target);
  }

  /** @typedef {import('./core/screens.js').ScreenName} Screen */
  /** @type {Screen[]} */
  const overlays = [];
  /** @param {Exclude<Screen, 'playfield'>} name */
  function openOverlay(name) {
    if (screens.current === name) return;
    closeHeldInputs();
    clock.freeze();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (screens.current === 'stats') statsUI.close();
    const prior = overlays.indexOf(name);
    if (prior >= 0) overlays.length = prior;
    else if (name === 'settings') overlays.length = 0;
    else overlays.push(screens.current);
    showScreen(name);
  }
  function closeOverlay() {
    if (screens.current === 'stats') statsUI.close();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    showScreen(overlays.pop() ?? 'playfield');
  }
  /** @param {Screen} name */
  function showScreen(name, force = false) {
    screens.show(name);
    if (name === 'stats') statsUI.open();
    if (name === 'settings' && !settingsUI.isOpen) settingsUI.open();
    if (name === 'collection') {
      collectionUI.refresh();
      collectionHost.focus();
    }
    if (name === 'playfield') {
      rebuild(force);
      resumePlayback();
    }
  }
  function toggleCollection() {
    if (screens.current === 'collection') closeOverlay();
    else openOverlay('collection');
  }
  requireEl('open-collection').addEventListener('click', toggleCollection);
  requireEl('open-stats').addEventListener('click', () => openOverlay('stats'));
  requireEl('open-settings').addEventListener('click', () => openOverlay('settings'));

  window.addEventListener('blur', () => {
    closeHeldInputs();
    clock.freeze();
  });
  window.addEventListener('focus', resumePlayback);

  await applyLevel(levelIndex, { countPlay: false });
  console.info(
    `[customania] booted: ${registry.length} diffs from ./${BEATMAP_DIR}/, ` +
      `${currentLevel.lines} lines, ${notes.length} notes, renderer ${renderer.kind}`,
  );
}

/** @param {number} seconds */
function toCentiseconds(seconds) {
  return Math.max(0, Math.floor(seconds * 100 + 1e-8));
}

/** @param {number} ticks */
function formatCentiseconds(ticks) {
  return [Math.floor(ticks / 6000), Math.floor(ticks / 100) % 60, ticks % 100].map(part => String(part).padStart(2, '0')).join(':');
}

/** @param {string} text @param {number} duration */
function parseTrackRange(text, duration) {
  const match = /^(\d+):([0-5]\d)\s*-\s*(\d+):([0-5]\d)$/.exec(text);
  if (match === null) return null;
  const start = Number(match[1]) * 60 + Number(match[2]), end = Number(match[3]) * 60 + Number(match[4]);
  return start < end && end <= duration + 1e-4 ? [start, end] : null;
}

/** @param {string} id @returns {HTMLElement} */
function requireEl(id) {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`boot: missing #${id} in index.html`);
  return node;
}

boot().catch((err) => {
  console.error('[customania] fatal:', err);
  const status = document.getElementById('boot-status');
  if (status !== null) status.textContent = err instanceof Error ? err.message : 'boot failed';
});
