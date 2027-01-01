/**
 * @typedef {Object} PlayfieldConfig
 * @property {'vertical'|'horizontal'} alignment
 * @property {number} lineThickness
 * @property {number} lineThicknessPressed
 * @property {number} gapVerticalTop
 * @property {number} gapVerticalBottom
 * @property {number} gapHorizontalLeft
 * @property {number} gapHorizontalRight
 * @property {number} lineTopIn
 * @property {boolean} dotTravelDirection
 */

/** @type {PlayfieldConfig} */
export const DEFAULT_PLAYFIELD = {
  alignment: 'vertical',
  lineThickness: 10,
  lineThicknessPressed: 14,
  gapVerticalTop: 5,
  gapVerticalBottom: 5,
  gapHorizontalLeft: 15,
  gapHorizontalRight: 15,
  lineTopIn: -25,
  dotTravelDirection: false,
};

/**
 * @typedef {{ width: number, height: number }} Viewport
 * @typedef {{ uStart: number, uEnd: number }} LineGeom
 * @typedef {Object} PlayfieldGeom
 * @property {number} u0
 * @property {number} u1
 * @property {number} v0
 * @property {number} v1
 * @property {LineGeom[]} lines
 * @property {number} laneWidth
 * @property {'vertical'|'horizontal'} alignment
 * @property {(u: number, v: number) => { x: number, y: number }} toXY
 * @property {(line: number, s: number) => { u: number, v: number }} lineUvAt
 * @property {(line: number, s: number) => { x: number, y: number }} linePointAt
 * @property {(line: number) => { x0: number, y0: number, x1: number, y1: number }} lineSegment
 */

/** @param {number} value @param {number} lo @param {number} hi @returns {number} */
const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));

/** @param {PlayfieldConfig & {lines: number}} config @param {Viewport} viewport @returns {PlayfieldGeom} */
export function computePlayfield(config, viewport) {
  const crossIsX = config.alignment === 'vertical';
  const uSize = crossIsX ? viewport.width : viewport.height;
  const vSize = crossIsX ? viewport.height : viewport.width;
  /** @type {(value: number, total: number) => number} */
  const pct = (value, total) => (value / 100) * total;

  const u0 = pct(crossIsX ? config.gapHorizontalLeft : config.gapVerticalTop, uSize);
  const u1 = uSize - pct(crossIsX ? config.gapHorizontalRight : config.gapVerticalBottom, uSize);
  const v0 = pct(crossIsX ? config.gapVerticalTop : config.gapHorizontalLeft, vSize);
  const v1 = vSize - pct(crossIsX ? config.gapVerticalBottom : config.gapHorizontalRight, vSize);
  if (!(u1 > u0) || !(v1 > v0)) {
    throw new Error(
      `computePlayfield: collapsed gap rect u[${u0},${u1}] v[${v0},${v1}] ` +
        '(gap sums must stay under 100%)',
    );
  }

  const n = config.lines;
  const span = u1 - u0;
  const center = (u0 + u1) / 2;
  const skew = clamp(-config.lineTopIn / 100, -1, 1);
  /** @type {LineGeom[]} */
  const lines = [];
  for (let i = 0; i < n; i++) {
    const uBase = u0 + ((i + 0.5) / n) * span;
    const uMirror = 2 * center - uBase;
    const uStart = clamp(uBase + (uMirror - uBase) * skew, u0, u1);
    lines.push({ uStart, uEnd: uBase });
  }

  const flip = config.dotTravelDirection;
  /** @type {(u: number, v: number) => { x: number, y: number }} */
  const toXY = (u, v) => (crossIsX ? { x: u, y: v } : { x: v, y: u });

  /** @type {(s: number) => number} */
  const frac = (s) => (flip ? 1 - s : s);

  /** @type {(line: number, s: number) => { u: number, v: number }} */
  const lineUvAt = (line, s) => {
    const t = frac(s);
    const geom = lines[line];
    return { u: geom.uStart + (geom.uEnd - geom.uStart) * t, v: v0 + (v1 - v0) * t };
  };

  return {
    u0,
    u1,
    v0,
    v1,
    lines,
    laneWidth: span / n,
    alignment: config.alignment,
    toXY,
    lineUvAt,
    /** @type {(line: number, s: number) => { x: number, y: number }} */
    linePointAt(line, s) {
      const p = lineUvAt(line, s);
      return toXY(p.u, p.v);
    },
    /** @type {(line: number) => { x0: number, y0: number, x1: number, y1: number }} */
    lineSegment(line) {
      const geom = lines[line];
      const a = toXY(geom.uStart, v0);
      const b = toXY(geom.uEnd, v1);
      return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
    },
  };
}
