import { compileLaneCurves } from './velocity.js';

export const RADIUS_HINT = `14 → constant radius in px
0:8 0.5:14 1:22 → grow from 8 to 22 px
8,14,14,8 → one radius per lane`;

export const DEFAULT_RADIUS = '0:8 0.5:14 1:22';

/** @param {import('./grammar.js').CurveGroup} radius @param {number} lineCount @param {number} [scale] */
export function compileRadiusCurves(radius, lineCount, scale = 1) {
  return compileLaneCurves(radius, lineCount).map(curve => ({ radiusAt: (/** @type {number} */ s) => curve.valueAt(s) * scale }));
}
