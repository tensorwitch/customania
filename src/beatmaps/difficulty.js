import { Beatmap, Difficulty } from '../../vendor/rosu_pp_js.mjs';

/** @param {string} osuText @returns {number | null} */
export function difficultyOf(osuText) {
  let map, engine, attrs;
  try {
    map = new Beatmap(osuText);
    engine = new Difficulty({ lazer: true });
    attrs = engine.calculate(map);
    return Number.isFinite(attrs.stars) ? attrs.stars : null;
  } catch (err) {
    console.warn('[customania] difficulty calc failed:', err);
    return null;
  } finally {
    attrs?.free();
    engine?.free();
    map?.free();
  }
}
