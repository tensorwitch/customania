import { readZip } from './zip.js';
import { parseOsu } from './osu.js';
import { archiveKey, openCache } from './cache.js';
import { createDifficultyPool } from './difficultyPool.js';

/**
 * @typedef {import('./osu.js').Level} Level
 * @typedef {import('./manifest.js').ManifestLevel} ManifestLevel
 * @typedef {ManifestLevel & {archiveName: string, archiveSize: number}} BeatmapEntry
 * @typedef {{level: Level, loadAudioBytes: () => Promise<Uint8Array | null>}} LoadedLevel
 * @typedef {Object} BeatmapLibrary
 * @property {BeatmapEntry[]} entries
 * @property {import('./manifest.js').Archives} archives
 * @property {(entry: BeatmapEntry) => Promise<LoadedLevel>} loadLevel
 * @typedef {{ phase: 'catalog', done: number, total: number } | { phase: 'loading', archive: string }} LibraryStatus
 */

const HEAD_CONCURRENCY = 8;
const ARCHIVE_CONCURRENCY = 4;

export const BEATMAP_DIR = 'user_data/beatmaps';

/** @param {string} archiveName @returns {string} */
export function beatmapPath(archiveName) {
  return `${BEATMAP_DIR}/${archiveName}`;
}

/**
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
async function mapLimit(items, limit, fn) {
  /** @type {R[]} */
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/** @param {string} dir @returns {Promise<{ name: string, url: string }[]>} */
async function listArchives(dir) {
  const response = await fetch(dir);
  if (!response.ok) throw new Error(`boot: cannot list ${dir} (HTTP ${response.status})`);
  const html = await response.text();
  /** @type {{ name: string, url: string }[]} */
  const found = [];
  const names = new Set();
  const base = new URL(dir, location.href);
  for (const match of html.matchAll(/href=["']([^"']+\.osz)["']/gi)) {
    const url = new URL(match[1], base);
    const name = decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf('/') + 1));
    if (names.has(name)) continue;
    names.add(name);
    found.push({ name, url: url.href });
  }
  found.sort((a, b) => a.name.localeCompare(b.name));
  return found;
}

/** @param {string} url @returns {Promise<number>} */
async function archiveSize(url) {
  const head = await fetch(url, { method: 'HEAD' });
  if (!head.ok) throw new Error(`boot: cannot stat ${url} (HTTP ${head.status})`);
  const size = Number(head.headers.get('content-length'));
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error(`boot: no content-length for ${url}`);
  return size;
}

/** @param {import('./cache.js').ArchiveCache} cache @param {{ name: string, url: string, key: string }} load @returns {Promise<Uint8Array | null>} */
async function readArchiveBytes(cache, load) {
  let bytes = await cache.read(load.key);
  if (bytes !== null) return bytes;
  const response = await fetch(load.url);
  if (!response.ok) {
    console.warn(`[customania] skipping ${load.name}: fetch failed (HTTP ${response.status})`);
    return null;
  }
  bytes = new Uint8Array(await response.arrayBuffer());
  await cache.write(load.key, bytes);
  return bytes;
}

/** @param {import('./osu.js').DiffError[]} errors */
const describeErrors = errors => errors.map(error => `${error.path}: ${error.message}`).join('; ');

/** @param {Uint8Array} bytes @param {string} filename */
async function extractFile(bytes, filename) {
  const wanted = filename.toLowerCase();
  const files = await readZip(bytes, name => name.toLowerCase() === wanted);
  return files.get(filename) ?? files.values().next().value ?? null;
}

/**
 * @param {{ manifest: Awaited<ReturnType<typeof import('./manifest.js').openManifest>>, onStatus?: (status: LibraryStatus) => void }} options
 * @returns {Promise<BeatmapLibrary>}
 */
export async function loadLibrary({ manifest, onStatus }) {
  const [archives, previous, cache] = await Promise.all([listArchives(`./${BEATMAP_DIR}/`), manifest.read(), openCache()]);
  onStatus?.({ phase: 'catalog', done: 0, total: archives.length });

  const stats = await mapLimit(archives, HEAD_CONCURRENCY, async (archive) => {
    try {
      const size = await archiveSize(archive.url);
      return { ...archive, size, key: archiveKey(archive.name, size) };
    } catch (err) {
      console.warn('[customania]', err);
      return null;
    }
  });
  const loads = stats.filter((load) => load !== null);
  const byName = new Map(loads.map(load => [load.name, load]));
  await cache.purgeStale(new Set(loads.map((load) => load.key)));

  const pool = createDifficultyPool();
  /** @type {BeatmapEntry[]} */
  const entries = [];
  /** @type {Map<string, {size: number, levels: ManifestLevel[]} | null>} */
  const live = new Map(archives.map(({ name }) => [name, null]));
  let done = archives.length - loads.length;

  try {
    await mapLimit(loads, ARCHIVE_CONCURRENCY, async (load) => {
      onStatus?.({ phase: 'loading', archive: load.name });
      const cached = previous.get(load.name);
      const levels = cached?.file_availability && cached.size === load.size ? cached.levels : await indexArchive(load);
      if (levels !== null) {
        live.set(load.name, { size: load.size, levels });
        for (const diff of levels) entries.push({ ...diff, archiveName: load.name, archiveSize: load.size });
      }
      onStatus?.({ phase: 'catalog', done: ++done, total: archives.length });
    });
  } finally {
    pool.close();
  }
  entries.sort((a, b) => a.name.localeCompare(b.name) || a.archiveName.localeCompare(b.archiveName) || a.osuName.localeCompare(b.osuName));
  const savedArchives = await manifest.refresh(live);

  /** @param {(typeof loads)[number]} load @returns {Promise<ManifestLevel[] | null>} */
  async function indexArchive(load) {
    try {
      const bytes = await readArchiveBytes(cache, load);
      if (bytes === null) return null;
      const files = await readZip(bytes, (name) => name.toLowerCase().endsWith('.osu'));
      const levels = [];
      for (const [osuName, diffBytes] of files) {
        const text = new TextDecoder().decode(diffBytes);
        const parsed = parseOsu(text);
        if (!parsed.ok) {
          console.warn(`[customania] skipping ${load.name} :: ${osuName}: ${describeErrors(parsed.errors)}`);
          continue;
        }
        levels.push({
          osuName,
          ...parsed.meta,
          difficulty: await pool.rate(text),
          noteCount: parsed.level.notes.length,
          lines: parsed.level.lines,
        });
      }
      return levels;
    } catch (err) {
      console.warn(`[customania] could not index ${load.name}:`, err);
      return null;
    }
  }

  return {
    entries,
    archives: savedArchives,
    async loadLevel(entry) {
      const load = byName.get(entry.archiveName);
      const bytes = load && await readArchiveBytes(cache, load);
      if (!bytes) throw new Error(`loadLevel: cannot read archive ${entry.archiveName}`);
      const diff = await extractFile(bytes, entry.osuName);
      if (!diff) throw new Error(`loadLevel: ${entry.osuName} missing in ${entry.archiveName}`);
      const parsed = parseOsu(new TextDecoder().decode(diff));
      if (!parsed.ok) throw new Error(`loadLevel: ${entry.archiveName} :: ${entry.osuName}: ${describeErrors(parsed.errors)}`);
      return {
        level: parsed.level,
        async loadAudioBytes() {
          return entry.audioFilename === null ? null : extractFile(bytes, entry.audioFilename);
        },
      };
    },
  };
}
