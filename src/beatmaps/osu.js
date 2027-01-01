/**
 * @typedef {{ time: number, line: number, end?: number }} Note
 * @typedef {{ lines: number, notes: Note[] }} Level
 * @typedef {{ name: string, artist: string, keys: number, audioFilename: string | null }} DiffMeta
 * @typedef {{ path: string, message: string }} DiffError
 * @typedef {{ ok: true, meta: DiffMeta, level: Level } | { ok: false, errors: DiffError[] }} DiffResult
 */

const MANIA_MODE = 3;
const MAX_KEYS = 18;

/** @param {string} text @returns {DiffResult} */
export function parseOsu(text) {
  /** @type {DiffError[]} */
  const errors = [];
  /** @type {Record<string, string>} */
  const general = {};
  /** @type {Record<string, string>} */
  const metadata = {};
  /** @type {Record<string, string>} */
  const difficulty = {};
  /** @type {string[]} */
  const hitObjects = [];
  /** @type {Record<string, Record<string, string>>} */
  const section = { General: general, Metadata: metadata, Difficulty: difficulty };
  let current = '';

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;
    const header = line[0] === '[' ? /^\[(.+)\]$/.exec(line) : null;
    if (header !== null) {
      current = header[1];
      continue;
    }
    if (current === 'HitObjects') {
      hitObjects.push(line);
      continue;
    }
    if (!Object.hasOwn(section, current)) continue;
    const target = section[current];
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    target[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }

  if (Number(general.Mode) !== MANIA_MODE) {
    errors.push({ path: 'General.Mode', message: `expected ${MANIA_MODE} (osu!mania), got ${String(general.Mode)}` });
  }

  const keys = Number(difficulty.CircleSize);
  if (!Number.isInteger(keys) || keys < 1 || keys > MAX_KEYS) {
    errors.push({
      path: 'Difficulty.CircleSize',
      message: `expected integer 1..${MAX_KEYS} (key count), got ${String(difficulty.CircleSize)}`,
    });
  }

  const artist = metadata.Artist ?? '';
  const title = metadata.Title ?? '';
  const creator = metadata.Creator ?? '';
  const version = metadata.Version ?? '';
  if (artist === '') errors.push({ path: 'Metadata.Artist', message: 'expected non-empty' });
  if (title === '') errors.push({ path: 'Metadata.Title', message: 'expected non-empty' });
  const name = `${artist} - ${title}${creator === '' ? '' : ` (${creator})`}${version === '' ? '' : ` [${version}]`}`;

  const audioFilename = general.AudioFilename || null;

  /** @type {Note[]} */
  const notes = [];
  let sorted = true;
  for (let i = 0; i < hitObjects.length; i++) {
    const fields = hitObjects[i].split(',', 6);
    if (fields.length < 5) {
      errors.push({ path: `HitObjects[${i}]`, message: 'expected x,y,time,type,hitSound[,...]' });
      continue;
    }
    const before = errors.length;
    const x = Number(fields[0].trim() || NaN);
    const time = Number(fields[2].trim() || NaN);
    const type = Number(fields[3]);
    if (!Number.isFinite(x) || x < 0 || x > 512) {
      errors.push({ path: `HitObjects[${i}].x`, message: 'expected finite 0..512 (osu column space)' });
    }
    if (!Number.isFinite(time) || time < 0) {
      errors.push({ path: `HitObjects[${i}].time`, message: 'expected finite >= 0 (ms)' });
    }
    if (!Number.isInteger(type) || type <= 0) {
      errors.push({ path: `HitObjects[${i}].type`, message: 'expected positive integer bitfield' });
    }
    const hold = (type & 128) !== 0;
    let end = -1;
    if (hold) {
      end = Number(fields[5]?.split(':', 1)[0]);
      if (!Number.isFinite(end) || end <= time) {
        errors.push({ path: `HitObjects[${i}].end`, message: 'hold needs endTime strictly > time (ms)' });
      }
    }
    if (errors.length !== before) continue;
    if (notes.length && time < notes[notes.length - 1].time) sorted = false;
    const line = Math.min(Math.floor((x * keys) / 512), keys - 1) + 1;
    notes.push(hold ? { time, line, end } : { time, line });
  }

  if (notes.length === 0 && errors.length === 0) {
    errors.push({ path: 'HitObjects', message: 'expected at least one hit object' });
  }
  if (errors.length > 0) return { ok: false, errors };
  if (!sorted) notes.sort((a, b) => a.time - b.time);
  return {
    ok: true,
    meta: { name, artist, keys, audioFilename },
    level: { lines: keys, notes },
  };
}
