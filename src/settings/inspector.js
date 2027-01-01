import { outlinePx, scdOutlinePx } from './schema.js';
import { computePlayfield } from '../playfield/geometry.js';
import { DrawList } from '../render/drawlist.js';
import { createCanvas2dRenderer } from '../render/canvas2d.js';
import { EFFECT_DURATIONS, EFFECTS, mulberry32, resolvePlayfieldEffect, withRange } from '../render/dotfx.js';
import { computeMarkers, hitLevelOf, resolveHitMarkerSpec } from '../hitmarkers.js';
import { computeWindowBoxes, parseHitWindows } from '../hitwindows.js';
import { createGss } from '../scroll/gss.js';
import { compileLaneCurves, buildTimeLut } from '../curves/velocity.js';
import { compileRadiusCurves } from '../curves/radius.js';
import { matchPressEvent, parseKeybinds } from '../input/keybinds.js';

/** @typedef {import('./schema.js').Settings} Settings */

/** @param {HTMLElement} host @param {{lines: number}} level @param {() => {width: number, height: number} | null} viewport */
export function createInspector(host, level, viewport) {
  const field = document.createElement('canvas');
  const graph = document.createElement('canvas');
  field.width = graph.width = 360;
  graph.height = 144;
  const caption = document.createElement('div');
  const hint = document.createElement('p');
  hint.id = 'setting-hint';
  const tester = document.createElement('button');
  tester.className = 'cm-btn';
  host.append(field, graph, caption, tester, hint);
  const renderer = createCanvas2dRenderer(field);
  const sample = createCanvas2dRenderer(graph);
  const list = new DrawList(64 * 5 + 8, 64 * 14 + 8);
  /** @type {import('../input/keybinds.js').Bindings} */
  let bindings = new Map();
  /** @type {((stamp: number) => void) | null} */
  let animate = null;

  tester.addEventListener('keydown', event => {
    if (event.key === 'Tab' || event.key === 'Escape') return;
    event.preventDefault();
    const line = matchPressEvent(event, bindings);
    tester.textContent = `${event.key} → ${line === null ? 'unbound' : line > level.lines ? `lane ${line} inactive` : `lane ${line}`}`;
  });

  /** @param {Settings} draft */
  function drawField(draft) {
    const ref = viewport();
    const scale = ref ? field.width / ref.width : 1;
    const height = ref ? Math.max(1, Math.round(ref.height * scale)) : 260;
    if (height !== field.height) renderer.resize(field.width, height);
    const pf = draft.playfield;
    const geom = computePlayfield({ ...pf, lines: level.lines }, field);
    const radii = compileRadiusCurves(draft.radius, level.lines, scale);
    const outline = outlinePx(pf.dotOutline) * scale;
    const tickOutline = scdOutlinePx(pf.dotOutline, pf.scdOutlineInvert) * scale;
    list.begin();
    geom.lines.forEach((_, i) => {
      const seg = geom.lineSegment(i);
      list.pushLine(seg.x0, seg.y0, seg.x1, seg.y1, pf.lineThickness * scale, 1);
      for (const s of [0.15, 0.5, 0.85]) {
        const p = geom.linePointAt(i, s);
        list.pushDot(p.x, p.y, radii[i].radiusAt(s), outline);
      }
      if (!pf.holdHeadOnly) for (const s of [0.3, 0.7]) {
        const p = geom.linePointAt(i, s);
        list.pushDot(p.x, p.y, radii[i].radiusAt(s) * pf.scdScale, tickOutline);
      }
    });
    const marker = resolveHitMarkerSpec(draft.hitMarkers);
    marker.globalThickness *= scale;
    marker.perLineLength *= scale;
    const hit = hitLevelOf(marker);
    const markers = computeMarkers(marker, geom, scale);
    for (const m of markers.rects) list.pushMarker(m.x0, m.y0, m.x1, m.y1, m.thickness, 1);
    for (const m of markers.circles) list.pushMarkerCircle(m.x, m.y, m.r, m.outline);
    const wins = parseHitWindows(draft.hitWindows);
    if (draft.hitWindowDisplay === 'boxes' && wins.ok) {
      const gss = createGss(draft.scroll);
      const luts = compileLaneCurves(draft.velocity, level.lines).map(curve => buildTimeLut(curve, gss.value));
      const boxes = computeWindowBoxes({ windows: wins.windows, level: hit, thickness: marker.globalThickness }, geom, luts);
      for (const b of boxes) list.pushMarker(b.x0, b.y0, b.x1, b.y1, b.thickness, b.alpha);
    }
    renderer.render(list.end());

    return { hit, scale, radii, outline, tickOutline };
  }

  /** @param {CanvasRenderingContext2D} g @param {Settings} draft @param {'velocity'|'radius'} id @param {number} hit */
  function drawCurves(g, draft, id, hit) {
    const { width, height: h } = graph;
    const curves = new Set(compileLaneCurves(draft[id], level.lines));
    const paths = Array.from(curves, curve => Array.from({ length: width }, (_, x) => curve.valueAt(x / (width - 1))));
    const peak = Math.max(1, ...paths.map(path => Math.max(...path)));
    g.fillStyle = '#383838';
    for (let i = 0; i <= 10; i++) g.fillRect(Math.round(i * (width - 1) / 10), 4, 1, h - 8);
    for (let i = 0; i <= 4; i++) g.fillRect(0, 4 + i * (h - 8) / 4, width, 1);
    g.fillStyle = '#ffd54f';
    g.fillRect(Math.round(hit * (width - 1)), 0, 1, h);
    paths.forEach((path, i) => {
      g.strokeStyle = ['#fff', '#7f7', '#7bf', '#fc7', '#f7c', '#7ff'][i % 6];
      g.beginPath();
      path.forEach((y, x) => g.lineTo(x, h - 4 - y / peak * (h - 8)));
      g.stroke();
    });
    caption.textContent = `spawn → end · amber: hit · 0–${+peak.toFixed(3)} ${id === 'velocity' ? '× speed' : 'px'}`;
  }

  /** @param {CanvasRenderingContext2D} g @param {import('../hitwindows.js').HitWindows} windows */
  function drawBands(g, windows) {
    const { width } = graph;
    windows.forEach((ms, i) => {
      const half = ms / windows[2] * (width / 2 - 2);
      g.fillRect(width / 2 - half, 12 + i * 44, half * 2, 32);
      g.fillStyle = '#000';
      g.fillText(`±${ms} ms`, width / 2 - 16, 32 + i * 44);
      g.fillStyle = '#fff';
    });
    caption.textContent = `early ← hit → late · ±${windows.join(' ')} ms`;
  }

  /** @param {Settings} draft @param {string} id @param {ReturnType<typeof drawField>} view */
  function playEffect(draft, id, view) {
    const { width, height: h } = graph;
    const { hit, scale, radii, tickOutline, outline } = view;
    const pf = draft.playfield;
    const key = /** @type {keyof typeof EFFECT_DURATIONS} */ (id.split('.')[1]);
    if (!Object.hasOwn(EFFECT_DURATIONS, key)) {
      graph.hidden = true;
      return;
    }
    const r = radii[0].radiusAt(hit) / scale * (key === 'effectScd' ? pf.scdScale : 1);
    const dot = { x: width / 2, y: h / 2, r, o: 0 };
    const out = { dot: list.pushDot.bind(list), line: list.pushLine.bind(list), marker: list.pushMarker.bind(list) };
    const configured = resolvePlayfieldEffect(pf, key)?.effect;
    let index = EFFECTS.findIndex(effect => effect.id === (configured?.id ?? 'none'));
    const label = document.createElement('span');
    label.setAttribute('aria-live', 'polite');
    function preview() {
      const base = EFFECTS[index];
      const fx = configured?.id === base.id ? configured : withRange(base, 12);
      graph.hidden = fx.id === 'none';
      label.textContent = ` preview · ${fx.id}${graph.hidden ? '' : ` · ${Math.round(fx.duration * 1000)} ms`} `;
      let start = -1;
      animate = graph.hidden ? null : stamp => {
        if (start < 0) start = stamp;
        const age = ((stamp - start) / 1000) % (fx.duration + 0.5) - 0.5;
        list.begin();
        if (age < 0) list.pushDot(dot.x, dot.y, r, (key === 'effectScd' ? tickOutline : outline) / scale);
        else fx.instances(dot, age, mulberry32(1), out);
        sample.render(list.end());
      };
    }
    /** @param {number} step */
    function arrow(step) {
      const button = document.createElement('button');
      button.className = 'cm-btn';
      button.textContent = step < 0 ? '<' : '>';
      button.setAttribute('aria-label', step < 0 ? 'Preview previous effect' : 'Preview next effect');
      button.onclick = () => {
        index = (index + step + EFFECTS.length) % EFFECTS.length;
        preview();
      };
      return button;
    }
    caption.append(arrow(-1), label, arrow(1));
    preview();
  }

  /** @type {Settings | undefined} */
  let previous;
  /** @type {ReturnType<typeof drawField> | undefined} */
  let view;
  let active = '';
  /** @param {Settings} draft @param {import('./schema.js').FieldSpec} [spec] */
  function show(draft, spec) {
    const id = spec?.id ?? '';
    if (previous === draft && active === id) return;
    if (previous !== draft || !view) view = drawField(draft);
    previous = draft;
    active = id;
    hint.textContent = spec?.hint ?? 'Filter by name. Press Enter to jump or edit.\n\ngaps 5 15 → set margins\nreset gaps → restore defaults for gaps\nmodified → show changed settings\nEsc → apply and close';
    caption.textContent = '';
    graph.hidden = tester.hidden = true;
    animate = null;
    if (id === 'keybinds') {
      const parsed = parseKeybinds(draft.keybinds);
      if (parsed.ok) bindings = parsed.bindings;
      tester.hidden = false;
      tester.textContent = 'focus here and press keys to test';
      return;
    }
    const g = graph.getContext('2d');
    if (!g) throw new Error('settings inspector: 2d context unavailable');
    g.clearRect(0, 0, graph.width, graph.height);
    g.fillStyle = '#fff';
    graph.hidden = false;
    if (id === 'velocity' || id === 'radius') drawCurves(g, draft, id, view.hit);
    else if (id === 'hitWindows' || id === 'hitWindowDisplay') {
      const wins = parseHitWindows(draft.hitWindows);
      if (wins.ok) drawBands(g, wins.windows);
    } else playEffect(draft, id, view);
  }

  return { show, animate: (/** @type {number} */ stamp) => animate?.(stamp) };
}
