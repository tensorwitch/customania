import { matchEntry, parseSearchQuery } from '../input/searchQuery.js';

/**
 * @typedef {import('./library.js').BeatmapEntry} BeatmapEntry
 * @typedef {'apply' | 'refilter' | 'next' | 'previous' | 'nextTrack' | 'previousTrack' | 'harder' | 'easier'} Navigation
 * @typedef {'osu' | 'osz'} Unit
 * @typedef {'reset' | 'advance'} Round
 * @typedef {{ index: number, search: string, at?: number, round?: Round, unit?: Unit }} Landing
 * @typedef {{ index: number, seen: Set<string>, charts: Set<number> }} SearchProgress
 */

export const SORTS = /** @type {const} */ ({
  name: 'library', title: 'beatmap', artist: 'artist', keys: 'keys', difficulty: 'stars', noteCount: 'notes', plays: 'least played',
  archiveName: '.osz', osuName: '.osu', archiveSize: 'size', shuffle: 'shuffle',
});

/** @typedef {keyof typeof SORTS} Sort */
/** @typedef {{ by: Sort, reverse: boolean }} Order */

/** @param {string} search */
const searchKey = search => JSON.stringify(parseSearchQuery(search));

/** @param {BeatmapEntry[]} entries @param {Map<string, number>} playCounts */
export function createPlaybackQueue(entries, playCounts) {
  /** @type {Landing[]} */
  const history = [];
  /** @type {Landing[]} */
  const retraced = [];
  /** @type {Map<string, SearchProgress>} */
  const searches = new Map();
  let cursor = -1;
  /** @type {Record<Unit, Order>} */
  const orders = { osu: { by: 'name', reverse: false }, osz: { by: 'plays', reverse: false } };
  let random = new Float64Array(0);
  function reshuffle() { random = Float64Array.from(entries, Math.random); }

  /** @param {number} index */
  const title = index => entries[index].name.slice(entries[index].artist.length + 3);
  /** @param {number} index */
  const plays = index => playCounts.get(entries[index].archiveName) ?? 0;

  /** @param {Landing} landing */
  function commit({ index, search, at, round, unit }) {
    const key = searchKey(search);
    const progress = searches.get(key) ?? { index, seen: new Set(), charts: new Set() };
    if (at !== undefined) {
      cursor = at;
      if (cursor === history.length - 1) retraced.length = 0;
      else retraced.push(history[cursor]);
    } else {
      const current = history[cursor];
      if (current?.index === index && searchKey(current.search) === key) {
        history[cursor] = { index, search };
        return;
      }
      for (const visit of retraced) history.push(visit);
      retraced.length = 0;
      if (current?.index === index) history.pop();
      history.push({ index, search });
      cursor = history.length - 1;
      if (unit === 'osu') {
        if (round === 'reset') progress.charts.clear();
        else if (round === 'advance') progress.charts.add(current.index);
      } else if (round === 'reset') progress.seen.clear();
      else if (round === 'advance') progress.seen.add(entries[current.index].archiveName);
      progress.charts.add(index);
      progress.seen.add(entries[index].archiveName);
    }
    progress.index = index;
    searches.set(key, progress);
  }

  /** @param {number} at */
  const archiveAt = at => entries[history[at].index].archiveName;

  /** @param {1 | -1} direction @param {boolean} wholeTrack */
  function retrace(direction, wholeTrack, from = cursor) {
    let at = from + direction;
    if (wholeTrack) {
      while (history[at] && archiveAt(at) === archiveAt(from)) at += direction;
      if (direction > 0) {
        while (history[at + 1] && archiveAt(at + 1) === archiveAt(at)) at++;
      }
    }
    if (history[at]) return { ...history[at], at };
  }

  /** @param {import('../input/searchQuery.js').SearchQuery} query @param {Set<string>} starred @param {Order} order */
  function filter(query, starred, { by, reverse }) {
    const matches = [];
    for (let i = 0; i < entries.length; i++) {
      if (matchEntry(entries[i], query, starred, query.plays && plays(i))) matches.push(i);
    }
    if (by === 'shuffle' && !random.length) reshuffle();
    if (by !== 'name' || reverse) {
      /** @param {number} i */
      const value = i => by === 'title' ? title(i) : by === 'plays' ? plays(i) : by === 'shuffle' ? random[i] : entries[i][by];
      matches.sort((a, b) => {
        const x = value(a), y = value(b);
        if (x === null || y === null) return Number(x === null) - Number(y === null);
        return (reverse ? -1 : 1) * (typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y));
      });
    }
    return matches;
  }

  /** @param {number[]} matches @param {number} index @param {Unit} unit @param {SearchProgress | undefined} progress */
  function upcoming(matches, index, unit, progress, full = false) {
    const { by } = orders[unit];
    if (unit === 'osu' && by !== 'plays') {
      const at = matches.indexOf(index);
      const start = at < 0 && progress ? Math.max(0, matches.indexOf(progress.index)) : at + 1;
      const rows = matches.slice(start).concat(matches.slice(0, at < 0 ? start : at));
      return { rows, remaining: rows.length, round: undefined };
    }
    /** @type {Map<string, number[]>} */
    const groups = new Map();
    if (unit === 'osz') {
      for (const i of matches) {
        const name = entries[i].archiveName;
        const group = groups.get(name);
        if (group) group.push(i);
        else groups.set(name, [i]);
      }
    }
    const fresh = [], used = [];
    const current = entries[index];
    const candidates = unit === 'osz' ? Array.from(groups.values(), group => group[0]) : matches;
    for (const i of candidates) {
      const name = entries[i].archiveName;
      if (unit === 'osz' ? name === current?.archiveName : i === index) continue;
      const seen = unit === 'osz' ? progress?.seen.has(name) : progress?.charts.has(i);
      if (seen) used.push(i);
      else fresh.push(i);
    }
    if (unit === 'osu' && full) {
      const round = fresh.length ? fresh : used;
      const next = new Map(), rank = new Float64Array(entries.length);
      const most = orders.osu.reverse;
      for (const [position, i] of round.entries()) {
        const name = entries[i].archiveName;
        rank[i] = next.get(name) ?? (most ? position : plays(i));
        next.set(name, rank[i] + (most ? 0 : 1));
      }
      round.sort((a, b) => rank[a] - rank[b] || a - b);
    }
    const rows = fresh.concat(used);
    if (!rows.length && matches.length && !matches.includes(index)) rows.push(matches[0]);
    if (unit === 'osz' && !['keys', 'difficulty', 'noteCount', 'osuName'].includes(by)) {
      let previous = current;
      for (let j = 0; previous && j < rows.length; j++) {
        const group = groups.get(entries[rows[j]].archiveName);
        if (group) rows[j] = closest(group, previous);
        if (!full) break;
        previous = entries[rows[j]];
      }
    }
    /** @type {Round} */
    const round = fresh.length ? 'advance' : 'reset';
    return { rows, remaining: fresh.length || rows.length, round };
  }

  /** @param {string} search @param {Set<string>} starred @param {Unit} unit */
  function preview(search, starred, unit) {
    const recent = history.slice(Math.max(0, cursor - 4), cursor + 1).map(move => move.index);
    const forward = [];
    const query = parseSearchQuery(search);
    const key = JSON.stringify(query);
    let at = cursor;
    if (history[at] && searchKey(history[at].search) === key) {
      for (let step; (step = retrace(1, unit === 'osz', at));) {
        forward.push(step.index);
        at = step.at;
      }
    }
    const matches = filter(query, starred, orders[unit]);
    const { rows, remaining } = upcoming(matches, history[at]?.index ?? -1, unit, searches.get(key), true);
    return { recent, forward, rows, remaining, total: matches.length, archives: new Set(matches.map(i => entries[i].archiveName)).size };
  }

  /** @param {Navigation} action @param {string} search @param {Set<string>} starred @param {Unit} [unit] @returns {Landing | null | undefined} */
  function plan(action, search, starred, unit = 'osu') {
    if (action === 'previous' || action === 'previousTrack') return retrace(-1, unit === 'osz' || action === 'previousTrack');
    if (action === 'nextTrack') unit = 'osz';
    const current = history[cursor];
    const query = parseSearchQuery(search);
    const key = JSON.stringify(query);
    const sameSearch = current && key === searchKey(current.search);
    if (action === 'refilter' && (!sameSearch || !query.fav)) return;
    if (sameSearch && (action === 'next' || action === 'nextTrack')) {
      const forward = retrace(1, unit === 'osz');
      if (forward) return forward;
    }
    const matches = filter(query, starred, orders[unit]);
    if (!matches.length) return null;
    const progress = searches.get(key);
    const index = current?.index ?? -1;
    if (action === 'refilter' && matches.includes(index)) return;
    if (action === 'apply' || action === 'refilter' || !current) {
      return { index: progress && matches.includes(progress.index) ? progress.index : matches[0], search };
    }
    if (action === 'next' || action === 'nextTrack') {
      const { rows, round } = upcoming(matches, index, unit, progress);
      if (rows.length) return { index: rows[0], search, round, unit };
      if (unit === 'osu') return { index, search };
      return;
    }
    const entry = entries[index];
    const candidates = matches.filter(i => entries[i].archiveName === entry.archiveName && entries[i].keys === entry.keys);
    candidates.sort((a, b) => (entries[a].difficulty ?? Infinity) - (entries[b].difficulty ?? Infinity) || entries[a].name.localeCompare(entries[b].name));
    const at = candidates.indexOf(index);
    const target = candidates[at + (action === 'harder' ? 1 : -1)];
    if (at !== -1 && target !== undefined) return { index: target, search };
  }

  /** @param {number[]} group @param {BeatmapEntry} current */
  function closest(group, current) {
    if (group.length === 1) return group[0];
    const sameKeys = group.filter(i => entries[i].keys === current.keys);
    const candidates = sameKeys.length ? sameKeys : group;
    let target = candidates[0];
    let bestGap = Infinity;
    for (const i of candidates) {
      const rating = entries[i].difficulty;
      const gap = rating === current.difficulty ? 0 : rating === null || current.difficulty === null ? Infinity : Math.abs(rating - current.difficulty);
      if (gap < bestGap) {
        target = i;
        bestGap = gap;
      }
    }
    return target;
  }

  return { plan, commit, orders, preview, reshuffle, plays, title };
}
