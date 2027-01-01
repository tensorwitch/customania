import { DEFAULT_PLAYFIELD } from '../playfield/geometry.js';
import { parseCurve, CURVE_HINT, curveTexts } from '../curves/grammar.js';
import { RADIUS_HINT, DEFAULT_RADIUS } from '../curves/radius.js';
import { parseKeybinds, KEYBIND_HINT } from '../input/keybinds.js';
import { parseHitWindows, HIT_WINDOWS_HINT } from '../hitwindows.js';
import { parseHitMarkerMode, HIT_MARKER_MODE_HINT } from '../hitmarkers.js';
import { speedBounds } from '../scroll/gss.js';
import { EFFECT_DURATIONS, EFFECT_IDS, parseEffectToken } from '../render/dotfx.js';
import {
  canPlaceWidget,
  defaultWidgets,
  formatGrid,
  isWidget,
  parseGrid,
  sanitizeWidgets,
} from '../stats/scales.js';

/**
 * @typedef {import('../playfield/geometry.js').PlayfieldConfig} PlayfieldConfig
 * @typedef {import('../hitmarkers.js').HitMarkerConfig} HitMarkerConfig
 * @typedef {Object} Settings
 * @property {number} version
 * @property {PlayfieldConfig & { dotOutline: string, holdHeadOnly: boolean, outlineHitSwitch: boolean, sliderTickMs: number, scdScale: number, scdOutlineInvert: string, effectSingleDot: string, effectScd: string, effectSliderBorders: string, freezeOnHit: boolean, freezeTime: number }} playfield
 * @property {import('../curves/grammar.js').CurveGroup} velocity
 * @property {import('../curves/grammar.js').CurveGroup} radius
 * @property {{ gss: number | string, lookaheadSec: number, stdevWindow: number }} scroll
 * @property {HitMarkerConfig} hitMarkers
 * @property {string} hitWindows
 * @property {'none'|'boxes'} hitWindowDisplay
 * @property {string} keybinds
 * @property {{ audioOffset: number, leadIn: number }} timing
 * @property {{ grid: string, lookbacks: [number, number, number], sliderWeight: number, widgets: (import('../stats/scales.js').Widget | null)[] }} stats
 * @typedef {true | false | null} TriState
 */

export const SETTINGS_VERSION = 4;

/** @returns {Settings} */
export function defaultSettings() {
  return {
    version: SETTINGS_VERSION,
    playfield: { ...DEFAULT_PLAYFIELD, dotOutline: 'off', holdHeadOnly: false, outlineHitSwitch: false, freezeOnHit: false, freezeTime: 100, sliderTickMs: 100, scdScale: 1, scdOutlineInvert: 'false', effectSingleDot: 'none', effectScd: 'none', effectSliderBorders: 'none' },
    velocity: { mode: 'global', global: '0:1 1:1', lines: '' },
    radius: { mode: 'global', global: DEFAULT_RADIUS, lines: '' },
    scroll: { gss: 1, lookaheadSec: 10, stdevWindow: 32 },
    hitMarkers: { mode: 'perLine', level: 0.85, globalThickness: 3, perLineLength: 48 },
    hitWindows: '20 50 90',
    hitWindowDisplay: 'none',
    keybinds: '1a 2b 3- 4*',
    timing: { audioOffset: 0, leadIn: 3 },
    stats: {
      grid: '3x4',
      lookbacks: [32, 32, 32],
      sliderWeight: 1,
      widgets: defaultWidgets(3, 4),
    },
  };
}

/** @typedef {{ int?: boolean, min?: number, max?: number }} NumberRules */

/** @param {unknown} value @param {NumberRules} rules @returns {TriState} */
function validNumber(value, rules) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (rules.int && !Number.isInteger(value)) return false;
  if (rules.min !== undefined && value < rules.min) return false;
  return rules.max === undefined || value <= rules.max;
}

/** @param {string} text @param {NumberRules} [rules] */
function parseNumber(text, rules = {}) {
  const trimmed = text.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return validNumber(value, rules) ? value : null;
}

/** @param {string} text @returns {boolean | null} */
function parseBoolInt(text) {
  const trimmed = text.trim();
  if (trimmed === '1') return true;
  if (trimmed === '0') return false;
  return null;
}

/** @param {string} text @returns {string | null} */
function parseOutline(text) {
  const trimmed = text.trim();
  if (trimmed === 'off') return 'off';
  const mode = /^(offT|off|onT|on):(.*)$/.exec(trimmed);
  if (mode === null) return null;
  const px = parseNumber(mode[2], { min: 0.0001 });
  return px === null ? null : `${mode[1]}:${px}`;
}

/** @param {string} text @returns {string | null} */
function parseOutlineInvert(text) {
  const trimmed = text.trim();
  if (trimmed === 'false') return 'false';
  const match = /^true:(.*)$/.exec(trimmed);
  if (match === null) return null;
  const px = parseNumber(match[1], { min: 0.0001 });
  return px === null ? null : `true:${px}`;
}

/** @param {string} text @returns {string | null} */
function parseEffectField(text) {
  const trimmed = text.trim();
  const parsed = parseEffectToken(trimmed, 0);
  if (parsed === null) return null;
  if (parsed.effect === null) return 'none';
  const id = parsed.effect.id;
  if (parsed.rangePx !== null) {
    return `${id}:${parsed.durationMs}:${parsed.rangePx}`;
  }
  return trimmed.indexOf(':') === -1 ? id : `${id}:${parsed.durationMs}`;
}

/**
 * @typedef {Object} FieldSpec
 * @property {string} id
 * @property {string} label
 * @property {string} hint
 * @property {(text: string) => { ok: true, value: unknown } | { ok: false, error: string }} parse
 * @property {(value: unknown) => string} format
 * @property {(value: unknown) => TriState} valid
 * @property {(s: Settings) => unknown} get
 * @property {(s: Settings, value: unknown) => void} set
 */

/**
 * @param {string} id
 * @param {string} label
 * @param {string} hint
 * @param {(text: string) => unknown} rawParse
 * @param {(value: unknown) => TriState} valid
 * @param {(s: Settings) => unknown} get
 * @param {(s: Settings, value: unknown) => void} set
 * @param {(text: string) => string} [detail]
 * @returns {FieldSpec}
 */
function field(id, label, hint, rawParse, valid, get, set, detail) {
  return {
    id,
    label,
    hint,
    parse(text) {
      const value = rawParse(text);
      if (value !== null) return { ok: true, value };
      return { ok: false, error: detail === undefined ? `invalid: ${hint}` : detail(text) };
    },
    format(value) {
      if (typeof value === 'boolean') return value ? '1' : '0';
      if (Array.isArray(value)) return value.join(' ');
      return String(value);
    },
    valid,
    get,
    set,
  };
}

/**
 * @typedef {'keybinds'|'hitWindows'|'hitWindowDisplay'|`playfield.${keyof Settings['playfield']}`|`hitMarkers.${keyof Settings['hitMarkers']}`|`scroll.${keyof Settings['scroll']}`|`timing.${keyof Settings['timing']}`|`stats.${keyof Settings['stats']}`} FieldPath
 * @param {FieldPath} id
 * @param {string} label
 * @param {string} hint
 * @param {(text: string) => unknown} parse
 * @param {FieldSpec['valid']} valid
 * @param {(text: string) => string} [detail]
 */
function settingField(id, label, hint, parse, valid, detail) {
  const [root, child] = /** @type {[keyof Settings, string?]} */ (id.split('.'));
  const key = child ?? root;
  /** @param {Settings} settings */
  const group = settings => /** @type {Record<string, unknown>} */ (child ? settings[root] : settings);
  return field(id, label, hint, parse, valid,
    settings => group(settings)?.[key],
    (settings, value) => { group(settings)[key] = value; }, detail);
}

/** @param {FieldPath} id @param {string} label @param {string} hint @param {number} min @param {number} [max] @param {boolean} [int] */
function numberField(id, label, hint, min, max, int = false) {
  const rules = { min, max, int };
  return settingField(id, label, hint, text => parseNumber(text, rules), value => validNumber(value, rules));
}

/** @param {FieldPath} id @param {string} label @param {string} hint */
function toggleField(id, label, hint) {
  return settingField(id, label, hint, parseBoolInt, value => typeof value === 'boolean' ? true : null);
}

/** @param {FieldPath} id @param {string} label @param {string} hint @param {readonly string[]} choices */
function choiceField(id, label, hint, choices) {
  return settingField(id, label, hint, text => choices.includes(text.trim()) ? text.trim() : null,
    value => typeof value === 'string' ? choices.includes(value) : null);
}

/** @param {FieldPath} id @param {string} label @param {string} hint @param {(text: string) => string | null} parse @param {(text: string) => string} detail */
function textField(id, label, hint, parse, detail) {
  return settingField(id, label, hint, parse, value => typeof value === 'string' ? parse(value) !== null : null, detail);
}

/** @param {'velocity'|'radius'} id @param {string} hint @returns {FieldSpec} */
function curveField(id, hint) {
  const defaults = defaultSettings()[id];
  const spec = field(id, id === 'velocity' ? 'velocity ×' : 'radius px', `${hint}\n\nCurve: 2+ position:value pairs.\nPosition rises from 0 (spawn) to 1 (end).\nValues ≥ 0. Mix curves and constants by lane.`,
    (text) => {
      const parts = text.split(',').map(part => part.trim()).map(part => /^\d+(\.\d+)?$/.test(part) ? `0:${part} 1:${part}` : part);
      if (!parts.every(part => parseCurve(part).ok)) return null;
      return parts.length === 1 ? { ...defaults, global: parts[0] } : { ...defaults, mode: 'perLine', lines: parts.join(',') };
    },
    (value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const { mode, global, lines } = { ...defaults, ...value };
      if (typeof global !== 'string' || typeof lines !== 'string') return null;
      return (mode === 'global' || mode === 'perLine') && parseCurve(global).ok &&
        (lines.trim() === '' ? mode === 'global' : lines.split(',').every(part => parseCurve(part).ok));
    },
    s => s[id], (s, value) => { s[id] = { ...s[id], .../** @type {Settings['velocity']} */ (value) }; },
    () => 'expected a constant or x:y points, comma-separated by lane');
  spec.format = value => curveTexts(/** @type {Settings['velocity']} */ (value)).map(text => text.replace(/^0:(\d+(?:\.\d+)?)\s+1:\1$/, '$1')).join(',');
  return spec;
}

/** @param {string} id @param {string} label @param {string} hint @param {('gapVerticalTop'|'gapHorizontalRight'|'gapVerticalBottom'|'gapHorizontalLeft'|'lineThickness'|'lineThicknessPressed')[]} keys @returns {FieldSpec} */
function dimensions(id, label, hint, keys) {
  const rules = { min: 0, max: keys.length === 4 ? 100 : undefined };
  const spec = field(id, label, hint,
    text => {
      const parts = text.trim().split(/\s+/).map(part => parseNumber(part, rules));
      if (parts.includes(null) || keys.length % parts.length !== 0) return null;
      return keys.map((_, i) => parts[i % parts.length]);
    },
    value => Array.isArray(value) && value.every(part => validNumber(part, rules)),
    s => s.playfield == null ? undefined : keys.map(key => s.playfield[key] === undefined ? DEFAULT_PLAYFIELD[key] : s.playfield[key]),
    (s, value) => keys.forEach((key, i) => { s.playfield[key] = /** @type {number[]} */ (value)[i]; }));
  spec.format = value => {
    const parts = /** @type {number[]} */ (value);
    const length = parts.every(n => n === parts[0]) ? 1 : parts.every((n, i) => n === parts[i % 2]) ? 2 : parts.length;
    return parts.slice(0, length).join(' ');
  };
  return spec;
}

/** @param {keyof typeof EFFECT_DURATIONS} key @param {string} label @param {string} trigger */
function effectField(key, label, trigger) {
  const hint = `${trigger}
${[...EFFECT_IDS].join(' · ')}
shrd defaults to ${EFFECT_DURATIONS[key]} ms.
Override duration with :ms, e.g. imp:500.
ring and snap require :ms:px, e.g. ring:360:12.
All numbers must be positive.`;
  return textField(`playfield.${key}`, label, hint, parseEffectField,
    () => 'use a listed effect[:ms], ring:ms:px or snap:ms:px (positive numbers)');
}

const LOOKBACK_RULES = { int: true, min: 1, max: 4096 };

/** @type {FieldSpec[]} */
export const FIELDS = [
  choiceField('playfield.alignment', 'alignment', 'vertical → up and down\nhorizontal → left and right', ['vertical', 'horizontal']),
  dimensions('thickness', 'thickness px', '10 → 10 px at rest and while held\n10 14 → 10 px at rest, 14 px held\n0 → hide the line', ['lineThickness', 'lineThicknessPressed']),
  dimensions('gaps', 'gaps %', '5 → all sides\n5 15 → vertical, horizontal\n5 15 10 20 → top, right, bottom, left\n\nUse percentages. Opposite sides total < 100%.', ['gapVerticalTop', 'gapHorizontalRight', 'gapVerticalBottom', 'gapHorizontalLeft']),
  numberField('playfield.lineTopIn', 'skew %', 'Lane spacing at spawn: −100% to 100%\nNegative → pull inward\nPositive → push outward', -100, 100),
  toggleField('playfield.dotTravelDirection', 'reverse', '0 → down or right\n1 → up or left'),
  textField('playfield.dotOutline', 'outline', `off → always solid
on:2 → ring with black center
onT:2 → ring with clear center

With flip-outline = 1, taps change on hit:
on:2 and onT:2 → turn solid
off:2 → gain a ring with black center
offT:2 → gain a ring with clear center

2 = ring width in px. Use any number > 0.`,
    parseOutline,
    () => 'use off, off:N, offT:N, on:N or onT:N (N > 0 px)'),
  toggleField('playfield.outlineHitSwitch', 'flip-outline', '0 → keep the resting style\n1 → switch solid ↔ ring on a tap hit\n\nRequires an outline width.\nHold endpoints disappear instead.'),
  toggleField('playfield.holdHeadOnly', 'head-only', '0 → hold with start, ticks and end\n1 → just a tap at the start'),
  numberField('playfield.sliderTickMs', 'tick ms', 'Time between hold ticks: 10 ms or more.\nSmaller values draw more ticks.', 10),
  numberField('playfield.scdScale', 'tick-size ×', 'Hold ticks only. Minimum: 0.0001.\n1 → match the dot radius\n0.5 → half the radius', 0.0001),
  effectField('effectSingleDot', 'tap-fx', 'On a tap hit'),
  effectField('effectScd', 'tick-fx', 'When a hold tick vanishes or passes the end'),
  effectField('effectSliderBorders', 'border-fx', 'On hold press, release or missed endpoint'),
  textField('playfield.scdOutlineInvert', 'tick-outline', 'false → match the resting dot\ntrue:2 → give solid dots a 2 px ring\n\nExisting rings swap black ↔ clear centers.\nReplace 2 with any width in px > 0.',
    parseOutlineInvert,
    () => 'invalid: `false` or `true:N`, N pixels > 0'),
  toggleField('playfield.freezeOnHit', 'freeze', '0 → taps keep moving after a hit\n1 → stop taps where you hit them\n\nSet lifetime to control how long they stay.\nHolds never freeze.'),
  numberField('playfield.freezeTime', 'lifetime ms', '0–5000 ms before a frozen tap disappears.\nOnly applies when freeze is 1.', 0, 5000),
  curveField('velocity', CURVE_HINT),
  curveField('radius', RADIUS_HINT),
  settingField('scroll.gss', 'gss ×', '2 → fixed 2× speed\n1.5-2.5 → 1.5× to 2.5× by note density\n\nDenser passages scroll faster.\nHit times stay fixed.\nMinimum speed: 0.0001×.',
    (t) => {
      const speed = parseNumber(t) ?? t.trim();
      return speedBounds(speed) === null ? null : speed;
    },
    (value) => typeof value === 'number' || typeof value === 'string' ? speedBounds(value) !== null : null,
    () => 'enter a multiplier or min-max (e.g. 1.5-2.5), with 0.0001 ≤ min < max'),
  numberField('scroll.lookaheadSec', 'lookahead s', 'Seconds to scan ahead for notes (≥ 0).\nExtends for slow scroll or early hits.', 0),
  numberField('scroll.stdevWindow', 'density-window', '2–4096 arrivals to smooth scroll speed.\nLarger windows smooth more.\n\nTap or head-only hold → 1 arrival\nFull hold → 2 arrivals\nTicks → not counted', 2, 4096, true),
  textField('hitMarkers.mode', 'markers', HIT_MARKER_MODE_HINT,
    parseHitMarkerMode,
    () => 'use none, global, perLine or circular:R[:P][:outline=N]'),
  numberField('hitMarkers.level', 'hit-level', 'Position between the margins, from 0 to 1.\n0 → start edge\n1 → end edge\nNo marker → always at lane end', 0, 1),
  numberField('hitMarkers.globalThickness', 'stroke px', 'Line width for markers and timing boxes.\nMinimum: 0.0001 px.', 0.0001),
  numberField('hitMarkers.perLineLength', 'tick-length px', 'Length of each perLine marker.\nMinimum: 0.0001 px.', 0.0001),
  choiceField('hitWindowDisplay', 'bands', 'none → hide timing bands\nboxes → show all 3 windows on each lane', ['none', 'boxes']),
  textField('hitWindows', 'windows ms', HIT_WINDOWS_HINT,
    (t) => {
      const parsed = parseHitWindows(t);
      if (!parsed.ok) return null;
      const canonical = parsed.windows.join(' ');
      return canonical.includes('e') ? t.trim() : canonical;
    },
    (t) => {
      const parsed = parseHitWindows(t);
      return parsed.ok ? `invalid: ${HIT_WINDOWS_HINT}` : parsed.errors[0].message;
    }),
  textField('keybinds', 'keybinds', KEYBIND_HINT,
    (t) => (parseKeybinds(t).ok ? t.trim() : null),
    (t) => {
      const parsed = parseKeybinds(t);
      return parsed.ok ? `invalid: ${KEYBIND_HINT}` : parsed.errors[0].message;
    }),
  numberField('timing.audioOffset', 'offset ms',
    '−2000 to 2000 ms\nPositive → delay visuals for late audio\nNegative → show visuals earlier', -2000, 2000),
  numberField('timing.leadIn', 'lead-in s',
    '0 → off\nUp to 10 s → silence before instant starts\n\nShifts audio and notes together on load.', 0, 10),
  textField('stats.grid', 'grid', '3x4 → 3 rows, 4 columns\n1–8 of each, up to 64 cells.',
    (t) => {
      const grid = parseGrid(t);
      return grid === null ? null : formatGrid(grid.rows, grid.cols);
    },
    () => 'invalid: grid is `RxC`, rows and cols 1..8, at most 64 cells'),
  settingField('stats.lookbacks', 'lookbacks', 'Samples per standard deviation band:\n32 16 64 → accuracy, hold time, score\nUse 3 whole numbers, each 1–4096.',
    (t) => {
      const values = t.trim().split(/\s+/).map(part => parseNumber(part, LOOKBACK_RULES));
      return values.length === 3 && !values.includes(null) ? values : null;
    },
    value => Array.isArray(value) && value.length === 3 ? value.every(item => validNumber(item, LOOKBACK_RULES)) : null,
    () => 'invalid: three whole numbers 1..4096, separated by spaces'),
  numberField('stats.sliderWeight', 'slider-weight ×', 'Weight of hold time in the staz score (≥ 0).\n0 → accuracy only\n1 → equal weight for hold time and accuracy', 0),
];

const BY_ID = new Map(FIELDS.map((f) => [f.id, f]));

/** @param {Settings} settings @param {{ levelLines?: number }} [ctx] @returns {{ path: string, message: string }[]} */
export function crossCheck(settings, ctx = {}) {
  /** @type {{ path: string, message: string }[]} */
  const errors = [];
  const pf = settings.playfield;
  if (pf.gapVerticalTop + pf.gapVerticalBottom >= 100) {
    errors.push({ path: 'gaps', message: 'vertical gap sum must stay < 100%' });
  }
  if (pf.gapHorizontalLeft + pf.gapHorizontalRight >= 100) {
    errors.push({ path: 'gaps', message: 'horizontal gap sum must stay < 100%' });
  }
  for (const id of /** @type {const} */ (['velocity', 'radius'])) {
    const group = settings[id];
    const count = curveTexts(group).length;
    if (group.mode === 'perLine' && ctx.levelLines !== undefined && count !== ctx.levelLines) {
      errors.push({ path: id, message: `expected ${ctx.levelLines} comma-separated curves, got ${count}` });
    }
  }
  const binds = parseKeybinds(settings.keybinds);
  if (!binds.ok) {
    errors.push({ path: 'keybinds', message: binds.errors[0].message });
  }
  return errors;
}

/**
 * @param {Settings} draft
 * @param {Settings} committed
 * @param {{ levelLines?: number }} [ctx]
 * @returns {{ ok: boolean, reverted: { path: string, message: string }[] }}
 */
export function revertToLastGood(draft, committed, ctx = {}) {
  const reverted = crossCheck(draft, ctx);
  for (const { path } of reverted) {
    const spec = BY_ID.get(path);
    if (spec) spec.set(draft, spec.get(committed));
  }
  return { ok: !reverted.length || !crossCheck(draft, ctx).length, reverted };
}

/** @param {unknown} value @returns {number} */
export function outlinePx(value) {
  const token = typeof value === 'string' ? parseOutline(value) : null;
  if (token === null || token.startsWith('off')) return 0;
  const px = Number(token.slice(token.indexOf(':') + 1));
  return token.startsWith('onT:') ? -px : px;
}

/** @param {unknown} value @returns {number} */
export function outlineHitPx(value) {
  const token = typeof value === 'string' ? parseOutline(value) : null;
  if (token === null || token === 'off' || token.startsWith('on')) return 0;
  const px = Number(token.slice(token.indexOf(':') + 1));
  return token.startsWith('offT:') ? -px : px;
}

/** @param {unknown} dotOutline @param {unknown} invertToken @returns {number} */
export function scdOutlinePx(dotOutline, invertToken) {
  const resting = outlinePx(dotOutline);
  const token = typeof invertToken === 'string' ? parseOutlineInvert(invertToken) : null;
  if (token === null || token === 'false') return resting;
  const px = Number(token.slice(token.indexOf(':') + 1));
  return resting === 0 ? px : -resting;
}

/** @param {string} id @param {string} text @returns {{ ok: true, value: unknown } | { ok: false, error: string }} */
export function parseField(id, text) {
  const spec = BY_ID.get(id);
  if (spec === undefined) return { ok: false, error: `unknown field \`${id}\`` };
  return spec.parse(text);
}

/** @param {string} id @param {Settings} settings @returns {string} */
export function formatField(id, settings) {
  const spec = BY_ID.get(id);
  if (spec === undefined) throw new Error(`formatField: unknown field \`${id}\``);
  return spec.format(spec.get(settings));
}

/** @param {unknown} raw @param {import('../stats/scales.js').StatsGrid} grid @returns {boolean} */
function validWidgets(raw, grid) {
  if (!Array.isArray(raw) || raw.length !== grid.rows * grid.cols) return false;
  if (!raw.every((widget) => widget === null || isWidget(widget))) return false;
  return raw.every((widget, i) => widget === null || canPlaceWidget(raw, grid, i, widget.colSpan, widget.rowSpan));
}

/** @param {Settings} raw */
function rawWidgetsOf(raw) {
  const widgets = /** @type {unknown} */ (raw.stats?.widgets);
  if (!Array.isArray(widgets)) return widgets;
  return widgets.map(widget => {
    if (widget?.x !== 'maxCombo' && widget?.y !== 'maxCombo') return widget;
    return { ...widget, x: widget.x === 'maxCombo' ? 'combo' : widget.x, y: widget.y === 'maxCombo' ? 'combo' : widget.y };
  });
}

/** @param {Settings} raw @param {boolean} repair @param {{ levelLines?: number }} [ctx] */
function readFields(raw, repair, ctx) {
  const settings = defaultSettings();
  const errors = [];
  if (!repair && raw.version !== SETTINGS_VERSION) errors.push({ path: 'version', message: `expected ${SETTINGS_VERSION}` });
  for (const spec of FIELDS) {
    const value = spec.get(raw);
    if (value === undefined || (repair && value === null)) continue;
    const state = spec.valid(value);
    if (state === true) spec.set(settings, value);
    else errors.push({ path: spec.id, message: repair ? 'invalid; reverted to default' : `${state === false ? 'invalid value' : 'wrong type'}: ${spec.hint}` });
  }
  const grid = parseGrid(settings.stats.grid);
  if (!grid) throw new Error('readFields: invalid stats grid after field validation');
  const widgets = rawWidgetsOf(raw);
  if (widgets !== undefined && !validWidgets(widgets, grid)) {
    errors.push({ path: 'stats.widgets', message: repair ? 'invalid entries or spans repaired' : `expected ${grid.rows * grid.cols} slots with valid, non-overlapping widgets` });
  }
  settings.stats.widgets = sanitizeWidgets(widgets, grid);
  errors.push(...(repair ? revertToLastGood(settings, defaultSettings()).reverted : crossCheck(settings, ctx)));
  preserveUnknown(raw, /** @type {Record<string, unknown>} */ (settings));
  return { settings, errors };
}

/**
 * @param {unknown} raw
 * @param {{ levelLines?: number }} [ctx]
 * @returns {{ ok: true, settings: Settings } | { ok: false, errors: { path: string, message: string }[] }}
 */
export function validateSettings(raw, ctx = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: [{ path: '(root)', message: 'expected settings object' }] };
  }
  const { settings, errors } = readFields(/** @type {Settings} */ (raw), false, ctx);
  return errors.length ? { ok: false, errors } : { ok: true, settings };
}

/** @param {unknown} raw @returns {{ settings: Settings, reverted: { path: string, message: string }[] }} */
export function sanitizeSettings(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { settings: defaultSettings(), reverted: [{ path: '(root)', message: 'not an object; defaults restored' }] };
  }
  const { settings, errors } = readFields(/** @type {Settings} */ (raw), true);
  return { settings, reverted: errors };
}

/** @param {unknown} raw @param {Record<string, unknown>} target */
export function preserveUnknown(raw, target) {
  const src = /** @type {Record<string, unknown>} */ (raw);
  for (const [key, value] of Object.entries(src)) {
    if (!Object.hasOwn(target, key)) {
      Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
      continue;
    }
    const group = target[key];
    if (!value || typeof value !== 'object' || !group || typeof group !== 'object') continue;
    for (const [name, item] of Object.entries(value)) {
      if (!(name in group)) Reflect.set(group, name, item);
    }
  }
}

/** @param {unknown} raw @returns {{ ok: true, raw: Record<string, unknown> } | { ok: false, error: string }} */
export function migrate(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'not an object' };
  }
  const record = /** @type {Record<string, unknown>} */ (raw);
  const version = record.version === undefined ? 1 : record.version;
  if (version === 1) migrateV1toV2(record);
  if (version === 1 || version === 2 || version === 3) {
    migrateV3toV4(record);
    record.version = SETTINGS_VERSION;
  } else if (version !== SETTINGS_VERSION) {
    return { ok: false, error: `unsupported settings version ${String(version)}` };
  }
  if (typeof record.playfield === 'object' && record.playfield !== null) {
    const pf = /** @type {Record<string, unknown>} */ (record.playfield);
    delete pf.includeSliders;
    delete pf.lines;
    delete pf.lineOpacity;
  }
  if (typeof record.scroll === 'object' && record.scroll !== null) {
    const scroll = /** @type {Record<string, unknown>} */ (record.scroll);
    delete scroll.densityDriven;
    delete scroll.densityDeviation;
  }
  return { ok: true, raw: record };
}

/** @param {Record<string, unknown>} record */
function migrateV3toV4(record) {
  const raw = record.stats;
  const defaults = defaultSettings().stats;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    record.stats = defaults;
    return;
  }
  const stats = /** @type {Record<string, unknown>} */ (raw);
  if (stats.grid === undefined) stats.grid = defaults.grid;
  if (stats.lookbacks === undefined) stats.lookbacks = defaults.lookbacks;
  if (stats.sliderWeight === undefined) stats.sliderWeight = defaults.sliderWeight;
  if (stats.widgets === undefined) {
    const grid = parseGrid(String(stats.grid)) ?? { rows: 3, cols: 4 };
    stats.widgets = defaultWidgets(grid.rows, grid.cols);
  }
}

/** @param {Record<string, unknown>} record */
function migrateV1toV2(record) {
  const pf = record.playfield;
  if (typeof pf !== 'object' || pf === null) return;
  const p = /** @type {Record<string, unknown>} */ (pf);
  /** @param {unknown} value @param {number} fallback */
  const num = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
  if (record.radius === undefined &&
      (p.dotSizeStart !== undefined || p.dotSizeMid !== undefined || p.dotSizeEnd !== undefined)) {
    record.radius = {
      mode: 'global',
      global: `0:${num(p.dotSizeStart, 8)} 0.5:${num(p.dotSizeMid, 14)} 1:${num(p.dotSizeEnd, 22)}`,
      lines: '',
    };
  }
  delete p.dotSizeStart;
  delete p.dotSizeMid;
  delete p.dotSizeEnd;
}
