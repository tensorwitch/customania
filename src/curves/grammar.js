/**
 * @typedef {{ mode: 'global'|'perLine', global: string, lines: string }} CurveGroup
 * @typedef {{ x: number, y: number }} CurvePoint
 * @typedef {{ offset: number, code: 'syntax'|'range'|'order'|'count'|'negative', message: string }} CurveError
 * @typedef {{ ok: true, points: CurvePoint[] } | { ok: false, errors: CurveError[] }} CurveParseResult
 */

export const CURVE_HINT = `1 → constant speed multiplier
0:1 0.5:2 1:1 → twice as fast midway
1,2,2,1 → one multiplier per lane`;

/** @param {CurveGroup} group */
export function curveTexts(group) {
  return group.mode === 'perLine' ? group.lines.split(',').map(text => text.trim()) : [group.global.trim()];
}

const TOKEN_RE = /^(-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?)$/;

/** @type {Map<string, CurveParseResult>} */
const cache = new Map();
const CACHE_MAX = 256;

/** @param {string} text @returns {CurveParseResult} */
export function parseCurve(text) {
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  const result = parseCurveFresh(text);
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(text, result);
  return result;
}

/** @param {string} text @returns {CurveParseResult} */
function parseCurveFresh(text) {
  /** @type {CurveError[]} */
  const errors = [];
  /** @type {CurvePoint[]} */
  const points = [];
  const tokenRe = /\S+/g;
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    const raw = match[0];
    const offset = match.index;
    const parts = TOKEN_RE.exec(raw);
    if (parts === null) {
      errors.push({ offset, code: 'syntax', message: `\`${raw}\`: expected \`x:y\` point` });
      continue;
    }
    const x = Number(parts[1]);
    const y = Number(parts[2]);
    if (x < 0 || x > 1) {
      errors.push({ offset, code: 'range', message: `\`${raw}\`: x must be in [0,1]` });
      continue;
    }
    if (!Number.isFinite(y) || y < 0) {
      errors.push({ offset, code: 'negative', message: `\`${raw}\`: y must be >= 0` });
      continue;
    }
    const prev = points[points.length - 1];
    if (prev !== undefined && x <= prev.x) {
      errors.push({ offset, code: 'order', message: `\`${raw}\`: x must strictly increase` });
      continue;
    }
    points.push({ x, y });
  }
  if (points.length < 2) {
    errors.push({ offset: 0, code: 'count', message: 'need at least 2 points' });
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, points };
}
