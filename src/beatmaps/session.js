const VERSION = 1;

/** @typedef {{ archiveName: string | null, name: string | null, search: string }} Session */
/** @typedef {Map<string, number>} PlayCounts */
/** @typedef {'session'|'playcounts'|'collection'} DockStore */

/** @param {DockStore} store */
const storageKey = store => `customania.${store}.v${VERSION}`;

/** @param {DockStore} store @returns {Record<string, unknown>} */
export function readDockState(store) {
  const raw = localStorage.getItem(storageKey(store));
  if (raw === null) return {};
  try {
    const doc = JSON.parse(raw);
    return doc?.version === VERSION ? doc : {};
  } catch {
    console.warn(`[customania] ${store}: corrupt JSON dropped`);
    return {};
  }
}

/** @param {DockStore} store @param {object} state */
export function writeDockState(store, state) {
  try {
    localStorage.setItem(storageKey(store), JSON.stringify({ version: VERSION, ...state }));
  } catch (err) {
    console.warn(`[customania] ${store}: save failed:`, err);
  }
}

/** @returns {Session} */
export function loadSession() {
  const { archiveName, name, search } = readDockState('session');
  return {
    archiveName: typeof archiveName === 'string' ? archiveName : null,
    name: typeof name === 'string' ? name : null,
    search: typeof search === 'string' ? search : '',
  };
}

/** @param {Session} session */
export function saveSession(session) {
  writeDockState('session', session);
}

/** @returns {PlayCounts} */
export function loadPlayCounts() {
  const { counts } = readDockState('playcounts');
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return new Map();
  return new Map(Object.entries(counts).filter(([, count]) => Number.isInteger(count) && count >= 0));
}

/** @param {PlayCounts} counts */
export function savePlayCounts(counts) {
  writeDockState('playcounts', { counts: Object.fromEntries(counts) });
}
