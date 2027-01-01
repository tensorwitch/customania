/** @typedef {import('./playfield/geometry.js').PlayfieldGeom} PlayfieldGeom */

/**
 * @typedef {Object} HitMarkerConfig
 * @property {string} mode
 * @property {number} level
 * @property {number} globalThickness
 * @property {number} perLineLength
 * @typedef {Object} HitMarkerSpec
 * @property {'none'|'global'|'perLine'|'circular'} mode
 * @property {number} level
 * @property {number} globalThickness
 * @property {number} perLineLength
 * @property {number} radius
 * @property {number | null} pressedRadius
 * @property {number} outline
 * @typedef {{ x0: number, y0: number, x1: number, y1: number, thickness: number }} Marker
 * @typedef {{ x: number, y: number, r: number, outline: number }} MarkerCircle
 * @typedef {{ rects: Marker[], circles: MarkerCircle[] }} MarkerSet
 */

export const HIT_MARKER_MODE_HINT = `none → no marker; hit at lane end
global → one bar across all lanes
perLine → one tick per lane

circular:20 → 20 px radius
circular:20:15 → 15 px while held
Add :outline=2 to either for a 2 px ring.
All sizes must be positive.`;

/** @param {string} text @returns {number | null} */
function parsePositivePx(text) {
  const trimmed = text.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** @param {string} text @returns {Pick<HitMarkerSpec, 'mode' | 'radius' | 'pressedRadius' | 'outline'> | null} */
function parseMarkerMode(text) {
  const trimmed = text.trim();
  if (trimmed === 'none' || trimmed === 'global' || trimmed === 'perLine') {
    return { mode: trimmed, radius: 0, pressedRadius: null, outline: 0 };
  }
  const match = /^circular:([^:]+)(?::([^:=]+))?(?::outline=([^:]+))?$/.exec(trimmed);
  if (match === null) return null;
  const radius = parsePositivePx(match[1]);
  const pressedRadius = match[2] === undefined ? null : parsePositivePx(match[2]);
  const outline = match[3] === undefined ? 0 : parsePositivePx(match[3]);
  if (radius === null || (match[2] !== undefined && pressedRadius === null) || outline === null) return null;
  return { mode: 'circular', radius, pressedRadius, outline };
}

/** @param {string} text @returns {string | null} */
export function parseHitMarkerMode(text) {
  const spec = parseMarkerMode(text);
  if (spec === null) return null;
  if (spec.mode !== 'circular') return spec.mode;
  const pressed = spec.pressedRadius === null ? '' : `:${spec.pressedRadius}`;
  const outline = spec.outline === 0 ? '' : `:outline=${spec.outline}`;
  return `circular:${spec.radius}${pressed}${outline}`;
}

/** @param {HitMarkerConfig} config @returns {HitMarkerSpec} */
export function resolveHitMarkerSpec(config) {
  const spec = parseMarkerMode(String(config.mode)) ?? { mode: 'none', radius: 0, pressedRadius: null, outline: 0 };
  const { level, globalThickness, perLineLength } = config;
  return { ...spec, level, globalThickness, perLineLength };
}

/**
 * @param {HitMarkerSpec} spec
 * @param {PlayfieldGeom} geom
 * @param {number} [scale]
 * @param {Pick<ReadonlySet<number>, 'has'>} [heldLines]
 * @returns {MarkerSet}
 */
export function computeMarkers(spec, geom, scale = 1, heldLines) {
  /** @type {Marker[]} */
  const rects = [];
  /** @type {MarkerCircle[]} */
  const circles = [];
  if (spec.mode === 'none') return { rects, circles };
  const t = Math.min(1, Math.max(0, spec.level));
  const v = geom.v0 + (geom.v1 - geom.v0) * t;
  if (spec.mode === 'global') {
    const a = geom.toXY(geom.u0, v);
    const b = geom.toXY(geom.u1, v);
    rects.push({ x0: a.x, y0: a.y, x1: b.x, y1: b.y, thickness: spec.globalThickness });
    return { rects, circles };
  }
  const f = (v - geom.v0) / (geom.v1 - geom.v0);
  if (spec.mode === 'circular') {
    const radius = spec.radius * scale;
    const pressedRadius = (spec.pressedRadius ?? spec.radius) * scale;
    const outline = spec.outline * scale;
    for (let i = 0; i < geom.lines.length; i++) {
      const line = geom.lines[i];
      const u = line.uStart + (line.uEnd - line.uStart) * f;
      const c = geom.toXY(u, v);
      const r = heldLines?.has(i + 1) ? pressedRadius : radius;
      circles.push({ x: c.x, y: c.y, r, outline });
    }
    return { rects, circles };
  }
  const half = spec.perLineLength / 2;
  for (let i = 0; i < geom.lines.length; i++) {
    const line = geom.lines[i];
    const u = line.uStart + (line.uEnd - line.uStart) * f;
    const a = geom.toXY(Math.max(geom.u0, u - half), v);
    const b = geom.toXY(Math.min(geom.u1, u + half), v);
    rects.push({ x0: a.x, y0: a.y, x1: b.x, y1: b.y, thickness: spec.globalThickness });
  }
  return { rects, circles };
}

/** @param {HitMarkerSpec} spec @returns {number} */
export function hitLevelOf(spec) {
  return spec.mode === 'none' ? 1 : Math.min(1, Math.max(0, spec.level));
}
