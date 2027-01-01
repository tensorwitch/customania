const DATABASE = 'customania.beatmap-manifest';
const STORE = 'manifest';
const VERSION = 1;

/**
 * @typedef {Object} ManifestLevel
 * @property {string} osuName
 * @property {string} name
 * @property {string} artist
 * @property {number} keys
 * @property {number | null} difficulty
 * @property {string | null} audioFilename
 * @property {number} noteCount
 * @property {number} lines
 * @typedef {Object} ManifestArchive
 * @property {string} name
 * @property {number | null} size
 * @property {ManifestLevel[]} levels
 * @property {boolean} starred
 * @property {boolean} file_availability
 * @typedef {Map<string, ManifestArchive>} Archives
 * @typedef {{version: number, archives: ManifestArchive[]}} ManifestDocument
 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** @param {unknown} value @returns {ManifestLevel | null} */
function parseLevel(value) {
  if (!isRecord(value)) return null;
  const { osuName, name, artist, keys, difficulty, audioFilename, noteCount, lines } = value;
  if (typeof osuName !== 'string' || typeof name !== 'string' || typeof artist !== 'string') return null;
  if (!Number.isInteger(keys) || /** @type {number} */ (keys) < 1) return null;
  if (difficulty !== null && (typeof difficulty !== 'number' || !Number.isFinite(difficulty))) return null;
  if (audioFilename !== null && typeof audioFilename !== 'string') return null;
  if (!Number.isInteger(noteCount) || /** @type {number} */ (noteCount) < 1) return null;
  if (!Number.isInteger(lines) || /** @type {number} */ (lines) < 1) return null;
  return {
    osuName,
    name,
    artist,
    keys: /** @type {number} */ (keys),
    difficulty: /** @type {number | null} */ (difficulty),
    audioFilename: /** @type {string | null} */ (audioFilename),
    noteCount: /** @type {number} */ (noteCount),
    lines: /** @type {number} */ (lines),
  };
}

/** @param {string} name @returns {ManifestArchive} */
function emptyArchive(name) {
  return { name, size: null, levels: [], starred: false, file_availability: false };
}

/** @param {unknown} value @returns {value is number} */
function isArchiveSize(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** @param {unknown} value @returns {ManifestArchive | null} */
function parseArchive(value) {
  if (!isRecord(value)) return null;
  const { name, size, levels, starred, file_availability } = value;
  if (typeof name !== 'string' || name === '' || (size !== null && !isArchiveSize(size))) return null;
  if (typeof starred !== 'boolean' || typeof file_availability !== 'boolean' || !Array.isArray(levels)) return null;
  const parsedLevels = [];
  for (const level of levels) {
    const parsed = parseLevel(level);
    if (parsed === null) return null;
    parsedLevels.push(parsed);
  }
  return { name, size, levels: parsedLevels, starred, file_availability };
}

/** @param {unknown} value @param {boolean} allowLegacy @returns {Archives | null} */
function parseDocument(value, allowLegacy) {
  if (!isRecord(value) || value.version !== VERSION || !Array.isArray(value.archives)) return null;
  const archives = new Map();
  const legacy = allowLegacy && value.archives.every((item) => typeof item === 'string' && item !== '');
  for (const item of value.archives) {
    const archive = legacy ? { ...emptyArchive(item), starred: true } : parseArchive(item);
    if (archive === null || (!legacy && archives.has(archive.name))) return null;
    archives.set(archive.name, archive);
  }
  return archives;
}

/** @param {Archives} archives @returns {ManifestDocument} */
function documentOf(archives) {
  return { version: VERSION, archives: [...archives.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

/** @param {string} key @param {boolean} required @returns {unknown} */
function readLegacy(key, required) {
  const text = localStorage.getItem(key);
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch (err) {
    const message = `beatmap manifest: could not read legacy ${key}`;
    if (required) throw new Error(message, { cause: err });
    console.warn(`[customania] ${message}:`, err);
    return undefined;
  }
}

/** @returns {Archives} */
function migrateLegacyManifest() {
  /** @type {Archives} */
  const archives = new Map();
  const catalog = readLegacy('customania.catalog.v1', false);
  if (isRecord(catalog) && catalog.version === 1 && isRecord(catalog.archives)) {
    for (const value of Object.values(catalog.archives)) {
      if (!isRecord(value) || typeof value.name !== 'string' || !isArchiveSize(value.size) || !Array.isArray(value.diffs)) continue;
      if (value.name === '') continue;
      const levels = value.diffs.map(parseLevel).filter((level) => level !== null);
      archives.set(value.name, { ...emptyArchive(value.name), size: value.size, levels, file_availability: true });
    }
  }
  const savedStars = readLegacy('customania.starred.v1', true);
  if (savedStars !== undefined) {
    const stars = parseDocument(savedStars, true);
    if (stars === null) throw new Error('beatmap manifest: legacy starred list is invalid; refusing to replace it');
    for (const { name, starred } of stars.values()) {
      if (starred) archives.set(name, { ...(archives.get(name) ?? emptyArchive(name)), starred: true });
    }
  }
  return archives;
}

/** @returns {Promise<IDBDatabase>} */
function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('beatmap manifest: could not open browser storage', { cause: request.error }));
  });
}

export async function openManifest() {
  const db = await openDatabase();

  /** @param {(archives: Archives) => void} [change] @returns {Promise<Archives>} */
  function readOrUpdate(change) {
    return new Promise((resolve, reject) => {
      const tx = change ? db.transaction(STORE, 'readwrite', { durability: 'strict' }) : db.transaction(STORE);
      const store = tx.objectStore(STORE);
      const request = store.get(STORE);
      /** @type {Archives} */
      let archives;
      tx.oncomplete = () => resolve(archives);
      tx.onabort = () => reject(new Error('beatmap manifest: storage transaction failed', { cause: tx.error }));
      request.onsuccess = () => {
        try {
          archives = request.result === undefined ? migrateLegacyManifest() : requireStoredManifest(request.result);
          if (change) {
            change(archives);
            store.put(documentOf(archives), STORE);
          }
        } catch (err) {
          reject(err);
          tx.abort();
        }
      };
    });
  }

  return {
    read: () => readOrUpdate(),
    /** @param {ReadonlyMap<string, Pick<ManifestArchive, 'size' | 'levels'> | null>} live */
    refresh(live) {
      return readOrUpdate((archives) => {
        for (const [name, archive] of archives) {
          if (live.has(name)) continue;
          if (archive.starred) archives.set(name, { ...archive, file_availability: false });
          else archives.delete(name);
        }
        for (const [name, indexed] of live) {
          const archive = archives.get(name) ?? emptyArchive(name);
          archives.set(name, {
            ...archive, size: indexed?.size ?? null, levels: indexed?.levels ?? archive.levels, file_availability: true,
          });
        }
      });
    },
    /** @param {string} name @param {boolean} starred */
    setStarred(name, starred) {
      return readOrUpdate((archives) => {
        const archive = archives.get(name) ?? emptyArchive(name);
        if (!starred && !archive.file_availability) archives.delete(name);
        else archives.set(name, { ...archive, starred });
      });
    },
    /** @param {Blob} file */
    async importFile(file) {
      let text;
      try {
        text = await file.text();
      } catch (err) {
        throw new Error('beatmap manifest: could not read import file', { cause: err });
      }
      /** @type {unknown} */
      let value;
      try {
        value = JSON.parse(text);
      } catch {
        throw new Error('beatmap manifest: import is not valid JSON');
      }
      const imported = parseDocument(value, true);
      if (imported === null) throw new Error('beatmap manifest: unsupported or invalid import');
      return readOrUpdate((archives) => {
        for (const [name, archive] of imported) {
          if (!archive.starred) continue;
          const local = archives.get(name);
          const metadata = local === undefined || (!local.file_availability && local.levels.length === 0) ? archive : local;
          archives.set(name, { ...metadata, starred: true, file_availability: local?.file_availability ?? false });
        }
      });
    },
    async exportFile() {
      return new Blob([`${JSON.stringify(documentOf(await readOrUpdate()), null, 2)}\n`], { type: 'application/json' });
    },
  };
}

/** @param {unknown} value */
function requireStoredManifest(value) {
  const archives = parseDocument(value, false);
  if (archives === null) throw new Error('beatmap manifest: stored index is invalid; refusing to overwrite it');
  return archives;
}

/** @param {Archives} archives */
export function starredArchiveNames(archives) {
  const names = new Set();
  for (const archive of archives.values()) if (archive.starred) names.add(archive.name);
  return names;
}
