/**
 * Archive byte cache: OPFS directory keyed `size-name` (name + size, so a
 * replaced archive is a different key), cache-first reads, stale keys purged
 * against the live listing. Without OPFS (or on write failure) a memory map
 * keeps the same contract so audio extraction still works this session.
 */

const DIR_NAME = 'customania-beatmaps';

/** lib-less view of the File System Access API's async iteration */
/** @typedef {{ entries(): AsyncIterableIterator<[string, FileSystemHandle]> }} DirEntries */

/**
 * @typedef {Object} ArchiveCache
 * @property {boolean} enabled OPFS-backed (false = memory fallback)
 * @property {(key: string) => Promise<Uint8Array | null>} read
 * @property {(key: string, bytes: Uint8Array) => Promise<void>} write
 * @property {(live: Set<string>) => Promise<void>} purgeStale drop keys not live
 */

/**
 * @param {string} name archive file name
 * @param {number} size archive byte size
 * @returns {string} cache key: name + size, flattened to one path segment
 */
export function archiveKey(name, size) {
  return `${size}-${name.replace(/[^\w.\- ]/g, '_')}`;
}

/**
 * @returns {Promise<ArchiveCache>}
 */
export async function openCache() {
  /** @type {FileSystemDirectoryHandle | null} */
  let dir = null;
  try {
    const root = await navigator.storage.getDirectory();
    dir = await root.getDirectoryHandle(DIR_NAME, { create: true });
  } catch (err) {
    console.warn('[customania] OPFS cache unavailable, keeping archives in memory:', err);
  }
  /** @type {Map<string, Uint8Array>} */
  const memory = new Map();

  return {
    enabled: dir !== null,
    async read(key) {
      if (dir !== null) {
        try {
          const handle = await dir.getFileHandle(key);
          return new Uint8Array(await (await handle.getFile()).arrayBuffer());
        } catch (err) {
          if (/** @type {DOMException} */ (err).name !== 'NotFoundError') {
            console.warn(`[customania] cache read failed for ${key}:`, err);
          }
          return null;
        }
      }
      return memory.get(key) ?? null;
    },
    async write(key, bytes) {
      if (dir !== null) {
        try {
          const handle = await dir.getFileHandle(key, { create: true });
          const sink = await handle.createWritable();
          await sink.write(/** @type {Uint8Array<ArrayBuffer>} */ (bytes));
          await sink.close();
          return;
        } catch (err) {
          console.warn(`[customania] cache write failed for ${key}, keeping in memory:`, err);
        }
      }
      memory.set(key, bytes);
    },
    async purgeStale(live) {
      if (dir !== null) {
        for await (const [name] of /** @type {DirEntries} */ (/** @type {unknown} */ (dir)).entries()) {
          if (live.has(name)) continue;
          try {
            await dir.removeEntry(name);
            console.info(`[customania] cache: purged stale ${name}`);
          } catch (err) {
            console.warn(`[customania] cache: purge failed for ${name}:`, err);
          }
        }
      }
      for (const key of [...memory.keys()]) {
        if (!live.has(key)) memory.delete(key);
      }
    },
  };
}
