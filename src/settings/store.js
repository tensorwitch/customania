import { SETTINGS_VERSION, defaultSettings, migrate, sanitizeSettings, validateSettings } from './schema.js';

/**
 * @typedef {import('./schema.js').Settings} Settings
 * @typedef {{ settings: Settings, reverted: { path: string, message: string }[] }} LoadResult
 */

const KEY = 'customania.settings.v1';
const BACKUP_KEY = 'customania.settings.backup';
const CORRUPT_KEY = 'customania.settings.corrupt';

/** @returns {LoadResult} */
export function loadSettings() {
  const rawText = localStorage.getItem(KEY);
  if (rawText === null) return { settings: defaultSettings(), reverted: [] };
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    localStorage.setItem(CORRUPT_KEY, rawText);
    return {
      settings: defaultSettings(),
      reverted: [{ path: '(root)', message: 'corrupt JSON preserved; defaults restored' }],
    };
  }
  const migrated = migrate(parsed);
  if (!migrated.ok) {
    localStorage.setItem(CORRUPT_KEY, rawText);
    return {
      settings: defaultSettings(),
      reverted: [{ path: 'version', message: `${migrated.error}; defaults restored` }],
    };
  }
  return sanitizeSettings(migrated.raw);
}

/** @param {Settings} settings */
export function saveSettings(settings) {
  const doc = { ...settings, version: SETTINGS_VERSION };
  localStorage.setItem(KEY, JSON.stringify(doc));
}

/** @param {Settings} settings @returns {Blob} */
export function exportSettingsFile(settings) {
  const doc = { ...settings, version: SETTINGS_VERSION };
  return new Blob([`${JSON.stringify(doc, null, 2)}\n`], { type: 'application/json' });
}

/** @param {File} file @param {{ levelLines?: number }} [ctx] @returns {Promise<{ ok: true, settings: Settings } | { ok: false, message: string }>} */
export async function readSettingsFile(file, ctx = {}) {
  let text;
  try {
    text = await file.text();
  } catch (err) {
    return { ok: false, message: `read failed: ${err instanceof Error ? err.message : 'unknown'}` };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, message: 'import rejected: not valid JSON' };
  }
  const migrated = migrate(parsed);
  if (!migrated.ok) return { ok: false, message: `import rejected: ${migrated.error}` };
  const validated = validateSettings(migrated.raw, ctx);
  if (validated.ok) return validated;
  const { path, message } = validated.errors[0];
  return { ok: false, message: `import rejected: ${path}: ${message}` };
}

/** @param {Settings} settings @returns {{ ok: true } | { ok: false, message: string }} */
export function commitSettings(settings) {
  const previous = localStorage.getItem(KEY);
  try {
    localStorage.setItem(BACKUP_KEY, previous ?? '{}');
    saveSettings(settings);
    return { ok: true };
  } catch (err) {
    if (localStorage.getItem(KEY) !== previous) {
      if (previous === null) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, previous);
    }
    return { ok: false, message: `commit failed, rolled back: ${String(err)}` };
  }
}
