import { el } from '../core/screens.js';
import { FIELDS, crossCheck, defaultSettings, formatField, revertToLastGood } from './schema.js';
import { commitSettings, exportSettingsFile, readSettingsFile } from './store.js';
import { parseGrid, resizeWidgets } from '../stats/scales.js';
import { speedBounds } from '../scroll/gss.js';
import { createInspector } from './inspector.js';

/**
 * @typedef {import('./schema.js').Settings} Settings
 */

/**
 * @param {Object} options
 * @param {HTMLElement} options.root
 * @param {{lines: number}} options.level
 * @param {Settings} options.settings
 * @param {() => { width: number, height: number } | null} options.viewport
 * @param {(settings: Settings) => void} options.onCommit
 * @param {(report: (message: string) => void) => DocumentFragment} options.manifestControls
 */
export function createSettingsUI({ root, level, settings, viewport, onCommit, manifestControls }) {
  const defaults = defaultSettings();
  let committed = structuredClone(settings);
  let draft = structuredClone(settings);
  let open = false;
  root.className = 'cm-settings';
  root.hidden = true;
  const panel = el('div', 'cm-panel');
  const preview = el('div', 'cm-preview');
  const inspector = createInspector(preview, level, viewport);
  const palette = el('input', 'cm-input cm-palette');
  palette.placeholder = 'filter · radius 18 · reset radius · modified';
  palette.setAttribute('aria-label', 'filter or edit settings');
  palette.spellcheck = false;
  const status = el('div', 'cm-status');
  status.setAttribute('role', 'status');
  const fieldRows = el('div', 'cm-fields');
  const actions = el('div', 'cm-actions');
  const exportBtn = el('button', 'cm-btn', 'export backup');
  const importBtn = el('button', 'cm-btn', 'import backup');
  const fileInput = el('input', 'cm-file');
  fileInput.type = 'file';
  fileInput.accept = 'application/json';
  fileInput.hidden = true;
  const closeBtn = el('button', 'cm-btn', 'apply (esc)');
  actions.append(exportBtn, importBtn, fileInput, manifestControls(message => { status.textContent = message; }), closeBtn);
  panel.append(palette, status, fieldRows, actions);
  root.append(panel, preview);

  const sections = new Map([
    ['playfield.alignment', 'layout'], ['playfield.dotOutline', 'notes & effects'],
    ['velocity', 'speed & size'], ['hitMarkers.mode', 'hit markers & windows'],
    ['keybinds', 'input & audio timing'], ['stats.grid', 'staz'],
  ]);
  let section = el('section', 'cm-section');
  const rows = FIELDS.map(spec => {
    const title = sections.get(spec.id);
    if (title) {
      section = el('section', 'cm-section');
      section.append(el('h3', 'cm-section-title', title));
      fieldRows.append(section);
    }
    const [name, unit = ''] = spec.label.split(' ');
    const row = el('div', 'cm-row');
    const input = el('input', 'cm-input');
    input.spellcheck = false;
    input.id = `setting-${spec.id}`;
    const label = el('label', 'cm-label', name);
    label.htmlFor = input.id;
    label.title = input.title = spec.hint;
    const err = el('div', 'cm-err');
    err.id = `error-${spec.id}`;
    err.setAttribute('role', 'alert');
    input.setAttribute('aria-describedby', `setting-hint ${err.id}`);
    row.append(label, input, el('span', 'cm-unit', unit), err);
    section.append(row);
    input.addEventListener('focus', () => inspect(entry));
    input.addEventListener('input', () => edit(entry, input.value));
    const terms = `${name} ${spec.id} ${section.firstChild?.textContent}`.toLowerCase();
    const entry = { spec, name, terms, row, input, err, error: '', initial: formatField(spec.id, defaults) };
    return entry;
  });

  function command() {
    const query = palette.value.trim();
    const reset = /^reset(?:\s|$)/i.test(query);
    const key = reset ? query.slice(5).trim() : query;
    const [name] = key.split(/\s+/);
    const target = rows.find(entry => entry.name === name.toLowerCase() || entry.spec.id === name);
    return { reset, target, key: key.toLowerCase(), value: key.slice(name.length).trim() };
  }

  function filter() {
    const { key, target, value } = command();
    const words = key.split(/\s+/);
    for (const { spec, terms, row, initial, input } of rows) {
      if (key === 'modified') row.hidden = formatField(spec.id, draft) === initial && document.activeElement !== input;
      else if (target && value) row.hidden = target.spec !== spec;
      else row.hidden = !words.every(word => terms.includes(word));
    }
    status.textContent = '';
    if (rows.every(entry => entry.row.hidden)) status.textContent = key === 'modified' ? 'all settings at default' : 'no matches';
    return target;
  }

  const shortcuts = el('div', 'cm-shortcuts');
  preview.append(shortcuts);
  /** @param {typeof rows[number]} [entry] */
  function inspect(entry) {
    inspector.show(draft, entry?.spec);
    shortcuts.replaceChildren();
    if (!entry) return;
    /** @param {string} name @param {string} value */
    const shortcut = (name, value) => {
      const button = el('button', 'cm-btn', name);
      button.addEventListener('click', () => edit(entry, value, true));
      shortcuts.append(button);
    };
    if (entry.spec.id === 'scroll.gss') {
      const bounds = speedBounds(draft.scroll.gss);
      if (!bounds) return;
      const scale = (/** @type {number} */ factor) => [...new Set(bounds.map(n => Math.max(0.0001, n * factor)))].join('-');
      shortcut('÷2', scale(0.5));
      shortcut('×1', '1');
      shortcut('×2', scale(2));
    } else if (entry.spec.id === 'hitMarkers.mode') {
      shortcut('none', 'none');
      shortcut('bar', 'global');
      shortcut('ticks', 'perLine');
      shortcut('circles', 'circular:40:outline=2');
    }
  }

  function paintErrors() {
    const cross = crossCheck(draft, { levelLines: level.lines });
    for (const { spec, input, err, error } of rows) {
      const message = error || cross.find(item => item.path === spec.id)?.message || '';
      input.setAttribute('aria-invalid', String(!!message));
      err.textContent = message;
    }
  }

  /** @param {typeof rows[number]} entry @param {string} text @param {boolean} [viaCommand] */
  function edit(entry, text, viaCommand = false) {
    const { spec, input } = entry;
    const parsed = spec.parse(text);
    let error = parsed.ok ? '' : parsed.error;
    if (parsed.ok) {
      const previousGrid = draft.stats.grid;
      const next = structuredClone(draft);
      spec.set(next, parsed.value);
      error = crossCheck(next, { levelLines: level.lines }).find(item => item.path === spec.id)?.message ?? '';
      if (!error) {
        if (next.stats.grid !== previousGrid) {
          const from = parseGrid(previousGrid);
          const to = parseGrid(next.stats.grid);
          if (from && to) next.stats.widgets = resizeWidgets(next.stats.widgets, from, to);
        }
        draft = next;
      }
    }
    if (viaCommand && error) {
      status.textContent = error;
      return;
    }
    entry.error = error;
    if (viaCommand) {
      input.value = formatField(spec.id, draft);
      if (document.activeElement === palette) {
        palette.value = entry.name;
        palette.select();
      }
    }
    paintErrors();
    filter();
    inspect(entry);
    if (viaCommand) status.textContent = `${entry.name} → ${input.value}`;
  }

  function search() {
    inspect(filter());
  }
  palette.addEventListener('input', search);
  palette.addEventListener('focus', search);
  palette.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    const { reset, target, value } = command();
    if (reset && (!target || value)) status.textContent = 'use reset followed by one setting name';
    else if (target && (reset || value)) edit(target, reset ? target.initial : value, true);
    else (target ?? rows.find(entry => !entry.row.hidden))?.input.select();
  });

  function syncInputs() {
    for (const entry of rows) {
      entry.input.value = formatField(entry.spec.id, draft);
      entry.error = '';
    }
    palette.value = '';
    fieldRows.scrollTop = 0;
    paintErrors();
    search();
  }

  exportBtn.addEventListener('click', () => downloadBackup(exportSettingsFile(draft), 'customania-settings.json'));
  importBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (file === undefined) return;
    const result = await readSettingsFile(file, { levelLines: level.lines });
    if (result.ok) {
      draft = structuredClone(result.settings);
      syncInputs();
    } else {
      status.textContent = result.message;
    }
    fileInput.value = '';
  });

  function openScreen() {
    open = true;
    draft = structuredClone(committed);
    root.hidden = false;
    syncInputs();
    palette.focus();
  }

  function closeScreen() {
    if (!open) return;
    const result = revertToLastGood(draft, committed, { levelLines: level.lines });
    for (const error of result.reverted) {
      console.warn('[customania] settings:', error.path, error.message, '- reverted to last-good');
    }
    if (result.ok) {
      committed = structuredClone(draft);
    } else {
      console.error('[customania] settings: draft unresolvable, applying last-good unchanged');
    }
    const saved = commitSettings(committed);
    if (!saved.ok) console.error('[customania]', saved.message);
    root.hidden = true;
    open = false;
    onCommit(committed);
  }

  closeBtn.addEventListener('click', closeScreen);
  root.addEventListener('click', (event) => {
    if (event.target === root) closeScreen();
  });
  window.addEventListener('keydown', (event) => {
    if (open && !root.hidden && event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      closeScreen();
    }
  });

  return {
    open: openScreen,
    close: closeScreen,
    animate: inspector.animate,
    /** @param {Settings['stats']['widgets']} widgets */
    adoptStatsWidgets(widgets) {
      committed.stats.widgets = structuredClone(widgets);
      const from = parseGrid(committed.stats.grid);
      const to = parseGrid(draft.stats.grid);
      draft.stats.widgets = from !== null && to !== null && draft.stats.grid !== committed.stats.grid
        ? resizeWidgets(widgets, from, to)
        : structuredClone(widgets);
    },
    get isOpen() {
      return open;
    },
  };
}

/** @param {Blob} blob @param {string} filename */
function downloadBackup(blob, filename) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

/**
 * @param {Awaited<ReturnType<typeof import('../beatmaps/manifest.js').openManifest>>} manifest
 * @param {(archives: import('../beatmaps/manifest.js').Archives) => void} onImport
 * @param {(message: string) => void} report
 */
export function createManifestControls(manifest, onImport, report) {
  /** @param {string} label */
  function button(label) {
    const element = el('button', 'cm-btn', label);
    element.type = 'button';
    return element;
  }

  const exportButton = button('export manifest');
  const importButton = button('import manifest');
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.hidden = true;

  /** @param {'export' | 'import'} action @param {unknown} err */
  function reportFailure(action, err) {
    console.error(`[customania] beatmap manifest ${action} failed:`, err);
    report(err instanceof Error ? err.message : `beatmap manifest: ${action} failed`);
  }

  exportButton.addEventListener('click', async () => {
    try {
      downloadBackup(await manifest.exportFile(), 'customania-beatmap-manifest.json');
    } catch (err) {
      reportFailure('export', err);
    }
  });
  importButton.addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = '';
    if (file === undefined) return;
    try {
      onImport(await manifest.importFile(file));
      report('manifest imported · existing stars kept');
    } catch (err) {
      reportFailure('import', err);
    }
  });

  const controls = document.createDocumentFragment();
  controls.append(exportButton, importButton, input);
  return controls;
}
