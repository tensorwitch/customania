/**
 * @typedef {import('../beatmaps/library.js').BeatmapEntry} BeatmapEntry
 * @typedef {{ lo: number | null, hi: number | null }} Bounds
 * @typedef {{ notes?: Bounds, plays?: Bounds, fuzzy: string[], difficulty: number | null, keys: number | null, stars: Bounds | null, artist: string | null, fav: boolean }} SearchQuery
 */

export const SEARCH_HINT = `Type words to match a name, then add filters:
:k4 → exactly 4 keys
:fav → starred archives only
:3 → 3 stars or less
:s2-3 → 2 to 3 stars, inclusive
:s-3 → under 3 stars
:s2 → over 2 stars
:n500-1500 → notes (inclusive)
:p0 → unplayed · :p2- → at least two plays
:src artist → artist name goes last`;

export const FILTERS = /** @type {const} */ ({
  keys: ['k', /^\d+$/],
  stars: ['s', /^(?:\d+(?:\.\d+)?(?:-(?:\d+(?:\.\d+)?)?)?|-\d+(?:\.\d+)?)$/],
  cap: ['', /^\d+(?:\.\d+)?$/],
  notes: ['n', /^(?:\d+(?:-\d*)?|-\d+)$/],
  plays: ['p', /^(?:\d+(?:-\d*)?|-\d+)$/],
});

/** @param {string} text */
export function searchFields(text) {
  const tokens = text.trim().split(/\s+/);
  const src = tokens.findIndex(token => token.toLowerCase() === ':src');
  const artist = src < 0 ? '' : tokens.splice(src).slice(1).join(' ');
  const fields = { name: '', artist, fav: false, keys: '', stars: '', cap: '', notes: '', plays: '' };
  while (tokens.length) {
    const token = tokens[tokens.length - 1].toLowerCase();
    if (token === ':fav') fields.fav = true;
    else {
      const key = filterKeys.find(key => {
        const [prefix, pattern] = FILTERS[key];
        return token.startsWith(':' + prefix) && pattern.test(token.slice(1 + prefix.length));
      });
      if (!key) break;
      fields[key] = token.slice(1 + FILTERS[key][0].length);
    }
    tokens.pop();
  }
  fields.name = tokens.join(' ');
  return fields;
}

export const filterKeys = /** @type {(keyof typeof FILTERS)[]} */ (Object.keys(FILTERS));

/** @param {ReturnType<typeof searchFields>} fields */
export function formatSearch(fields) {
  return [fields.name, fields.fav && ':fav', ...filterKeys.map(key => fields[key] && `:${FILTERS[key][0]}${fields[key]}`),
    fields.artist && ':src ' + fields.artist].filter(Boolean).join(' ');
}

/** @param {string} text @param {boolean} [exact] @returns {Bounds} */
function bounds(text, exact = true) {
  const [lo, hi = exact ? lo : ''] = text.split('-');
  return { lo: lo ? Number(lo) : null, hi: hi ? Number(hi) : null };
}

/** @param {string} text @returns {SearchQuery} */
export function parseSearchQuery(text) {
  const { name, artist, keys, cap, stars, fav, notes, plays } = searchFields(text);
  return {
    fuzzy: name ? name.toLowerCase().split(' ') : [], artist: artist.toLowerCase() || null, fav,
    keys: keys ? Number(keys) : null, difficulty: cap ? Number(cap) : null, stars: stars ? bounds(stars, false) : null,
    ...notes && { notes: bounds(notes) }, ...plays && { plays: bounds(plays) },
  };
}

/** @param {number} value @param {Bounds} range */
const outside = (value, { lo, hi }) => (lo !== null && value < lo) || (hi !== null && value > hi);

/** @param {string} haystack @param {string} needle @returns {boolean} */
function looseMatch(haystack, needle) {
  let at = 0;
  for (const char of needle) {
    at = haystack.indexOf(char, at);
    if (at === -1) return false;
    at++;
  }
  return true;
}

/**
 * @param {BeatmapEntry} entry
 * @param {SearchQuery} query
 * @param {Set<string>} starred
 * @param {number} [plays]
 * @returns {boolean}
 */
export function matchEntry(entry, query, starred, plays = 0) {
  if (query.notes && outside(entry.noteCount, query.notes)) return false;
  if (query.plays && outside(plays, query.plays)) return false;
  if (query.fav && !starred.has(entry.archiveName)) return false;
  if (query.keys !== null && entry.keys !== query.keys) return false;
  if (query.difficulty !== null && (entry.difficulty === null || entry.difficulty > query.difficulty)) {
    return false;
  }
  if (query.stars !== null) {
    const stars = entry.difficulty;
    if (stars === null) return false;
    const { lo, hi } = query.stars;
    if (lo !== null && (hi === null ? stars <= lo : stars < lo)) return false;
    if (hi !== null && (lo === null ? stars >= hi : stars > hi)) return false;
  }
  if (query.artist !== null && !entry.artist.toLowerCase().includes(query.artist)) return false;
  if (!query.fuzzy.length) return true;
  const name = entry.name.toLowerCase();
  return query.fuzzy.every((token) => looseMatch(name, token));
}
