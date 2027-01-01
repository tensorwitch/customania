import { el } from '../core/screens.js';
import { FILTERS, filterKeys, formatSearch, searchFields } from '../input/searchQuery.js';
import { SORTS } from './playbackQueue.js';
import { readDockState, writeDockState } from './session.js';

/**
 * @typedef {import('./playbackQueue.js').Unit} Unit
 * @typedef {import('./playbackQueue.js').Sort} Sort
 * @typedef {ReturnType<typeof import('./playbackQueue.js').createPlaybackQueue>} Queue
 * @typedef {import('./library.js').BeatmapEntry} Entry
 */
const widths = { title: 28, artist: 15, keys: 8, difficulty: 9, noteCount: 9, plays: 9, archiveSize: 11, archiveName: 18, osuName: 18 };
const columns = /** @type {(keyof typeof widths)[]} */ (Object.keys(widths));

/** @param {{ root: HTMLElement, search: HTMLInputElement, entries: Entry[], queue: Queue, stars: () => Set<string>, toggleStar: (entry: Entry) => void, play: (index: number | 'next') => void, close: () => void, cancel: () => void }} options */
export function createCollectionUI({ root, search, entries, queue, stars, toggleStar, play, close, cancel }) {
  /** @param {string} selector */
  const get = selector => /** @type {HTMLElement} */ (root.querySelector(selector));
  /** @param {string} name */
  const select = name => /** @type {HTMLSelectElement} */ (get(`select[name=${name}]`));
  const unit = select('unit'), sort = select('sort'), height = select('height'), endAction = select('end');
  const reverse = get('[name=reverse]'), fav = get('[name=fav]'), filters = get('.cm-filters');
  const sheet = get('.cm-sheet'), fixed = get('.cm-fixed'), body = get('.cm-queue'), windowRows = get('.cm-queue > div');
  const inputs = /** @type {(HTMLInputElement & {name: 'name' | 'artist' | keyof typeof FILTERS})[]} */ (Array.from(filters.querySelectorAll('input')));
  const saved = readDockState('collection');
  const visible = new Set(Array.isArray(saved.columns) ? saved.columns : ['title', 'artist', 'keys', 'difficulty', 'noteCount', 'plays', 'archiveName']);
  visible.add('title');
  if (saved.unit === 'osz') unit.value = 'osz';
  if (saved.end === 'next' || saved.end === 'repeat') endAction.value = saved.end;
  if (['20', '25', '32'].includes(String(saved.height))) height.value = String(saved.height);
  for (const [mode, order] of Object.entries(queue.orders)) {
    const by = String(saved[mode]);
    if (Object.hasOwn(SORTS, by)) order.by = /** @type {Sort} */ (by);
    order.reverse = saved[mode + 'Reverse'] === true;
  }
  const mode = () => /** @type {Unit} */ (unit.value);
  const order = () => queue.orders[mode()];
  for (const [key, label] of Object.entries(SORTS)) sort.add(new Option(label, key));
  for (const key of columns.slice(1)) {
    const box = el('input', '');
    box.type = 'checkbox';
    box.checked = visible.has(key);
    box.onchange = () => {
      if (box.checked) visible.add(key);
      else visible.delete(key);
      configure(false);
    };
    const label = el('label', '', key === 'plays' ? 'plays' : SORTS[key]);
    label.prepend(box);
    get('details div').append(label);
  }
  const details = /** @type {HTMLDetailsElement} */ (get('details'));
  root.addEventListener('click', event => { if (!details.contains(/** @type {Node} */ (event.target))) details.open = false; });
  get('[name=close]').onclick = close;
  unit.onchange = () => configure();
  height.onchange = endAction.onchange = () => configure(false);
  sort.onchange = () => changeSort(/** @type {Sort} */ (sort.value));
  reverse.onclick = () => changeSort(order().by);

  /** @param {Sort} by */
  function changeSort(by) {
    const current = order();
    if (by === 'shuffle') queue.reshuffle();
    current.reverse = by === current.by && !current.reverse && by !== 'shuffle';
    current.by = by;
    configure();
  }

  function configure(reset = true) {
    const { osu, osz } = queue.orders;
    writeDockState('collection', { unit: mode(), end: endAction.value, osu: osu.by, osuReverse: osu.reverse, osz: osz.by, oszReverse: osz.reverse, height: height.value, columns: [...visible] });
    if (reset) cancel();
    refresh(reset);
  }

  for (const key of filterKeys) {
    const input = inputs.find(input => input.name === key);
    if (input) input.pattern = FILTERS[key][1].source;
  }
  /** @param {string} text */
  function writeSearch(text) {
    search.value = text;
    search.dispatchEvent(new Event('input', { bubbles: true }));
  }
  filters.oninput = () => {
    if (inputs.some(input => !input.validity.valid)) return;
    const fields = searchFields(search.value);
    for (const input of inputs) fields[input.name] = input.value.trim();
    writeSearch(formatSearch(fields));
  };
  fav.onclick = () => {
    const fields = searchFields(search.value);
    writeSearch(formatSearch({ ...fields, fav: !fields.fav }));
  };
  get('[name=clear]').onclick = () => writeSearch('');
  search.addEventListener('input', () => refresh());

  /** @type {number[]} */
  let upcoming = [];
  let forward = 0, remaining = 0, first = 0, last = 0;
  let shown = columns;
  function refresh(reset = true) {
    if (root.hidden) return;
    const fields = searchFields(search.value);
    for (const input of inputs) if (input !== document.activeElement) input.value = fields[input.name];
    fav.setAttribute('aria-pressed', String(fields.fav));
    fav.textContent = fields.fav ? '★ starred' : '☆ starred';
    const view = queue.preview(search.value, stars(), mode());
    get('output').textContent = `${view.archives} .osz / ${view.total} .osu`;
    upcoming = view.forward.concat(view.rows);
    forward = view.forward.length;
    remaining = forward + view.remaining;
    const { by, reverse: desc } = order();
    sort.value = by;
    sort.querySelector('option[value=plays]')?.replaceChildren(desc && by === 'plays' ? 'most played' : 'least played');
    reverse.textContent = by === 'shuffle' ? 'reshuffle' : desc ? '↓' : '↑';
    reverse.setAttribute('aria-label', by === 'shuffle' ? 'reshuffle' : 'reverse order');
    shown = columns.filter(key => visible.has(key));
    sheet.style.setProperty('--row', `${height.value}px`);
    sheet.style.setProperty('--pinned', `${(view.recent.length + 1) * Number(height.value)}px`);
    sheet.style.setProperty('--columns', '8ch 4ch ' + shown.map(key => widths[key] < 12 ? `${widths[key]}ch` : `${key === 'title' ? 3 : key === 'artist' ? 1 : 2}fr`).join(' '));
    get('.cm-sheet > div').style.minWidth = `${shown.reduce((sum, key) => sum + widths[key], 12)}ch`;
    const header = el('div', 'cm-map cm-head');
    header.append(el('span', 'num', 'order'), el('span', 'fav', '★'));
    for (const key of shown) {
      const button = el('button', widths[key] < 12 ? 'num' : '', (key === 'plays' ? 'plays' : SORTS[key]) + (by === key ? desc ? ' ↓' : ' ↑' : ''));
      if (by === key) button.setAttribute('aria-sort', desc ? 'descending' : 'ascending');
      button.onclick = () => changeSort(key);
      header.append(button);
    }
    fixed.replaceChildren(header, ...view.recent.map((index, i) => row(index, i + 1 - view.recent.length)));
    body.style.height = `${upcoming.length * Number(height.value)}px`;
    if (reset) sheet.scrollTop = 0;
    first = last = 0;
    windowRows.replaceChildren();
    render();
  }

  /** @param {number} index @param {number} position */
  function row(index, position) {
    const entry = entries[index];
    const on = stars().has(entry.archiveName);
    const line = el('div', 'cm-map' + (position === 0 ? ' now' : position < 0 ? ' past' : ''));
    line.dataset.position = String(position);
    const rank = position <= 0 ? String(position || 'now') : position <= forward ? 'redo' : position > remaining ? '·' : `+${position}`;
    const star = el('button', 'fav', on ? '★' : '☆');
    star.setAttribute('aria-label', `star ${entry.archiveName}`);
    star.setAttribute('aria-pressed', String(on));
    star.onclick = () => toggleStar(entry);
    line.append(el('span', 'num', rank), star);
    for (const key of shown) {
      const text = key === 'plays' ? queue.plays(index) : key === 'difficulty' ? entry.difficulty?.toFixed(2) ?? '—'
        : key === 'archiveSize' ? `${(entry.archiveSize / 1048576).toFixed(1)} MB`
        : key === 'title' ? visible.has('artist') ? queue.title(index) : entry.name : entry[key];
      const cell = el(key === 'title' ? 'button' : 'span', widths[key] < 12 ? 'num' : '', String(text));
      if (widths[key] >= 12) cell.title = key === 'title' ? entry.name : String(text);
      line.append(cell);
    }
    line.onclick = event => { if (event.target !== star) play(position === 1 ? 'next' : index); };
    return line;
  }

  function render() {
    if (root.hidden) return;
    const size = Number(height.value);
    const start = Math.max(0, Math.floor(sheet.scrollTop / size) - 5);
    const end = Math.min(upcoming.length, start + Math.ceil(sheet.clientHeight / size) + 10);
    if (first === start && last === end) return;
    while (first < start && first < last) { windowRows.firstChild?.remove(); first++; }
    while (last > end && last > first) { windowRows.lastChild?.remove(); last--; }
    if (last === first) first = last = start;
    while (first > start) {
      first--;
      windowRows.prepend(row(upcoming[first], first + 1));
    }
    while (last < end) {
      windowRows.append(row(upcoming[last], last + 1));
      last++;
    }
    windowRows.style.top = `${start * size}px`;
  }
  root.onkeydown = event => {
    if (event.isComposing || event.target instanceof HTMLSelectElement || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '/' && !(event.target instanceof HTMLInputElement)) {
      event.preventDefault();
      inputs[0].focus();
      return;
    }
    if (!upcoming.length) return;
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement && filters.contains(event.target)) {
      event.preventDefault();
      if (inputs.every(input => input.validity.valid)) play('next');
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const current = Number(document.activeElement?.closest('.cm-map')?.getAttribute('data-position')) || 0;
    const next = Math.max(1, Math.min(upcoming.length, current + (event.key === 'ArrowDown' ? 1 : -1)));
    const size = Number(height.value);
    sheet.scrollTop = Math.min((next - 1) * size, Math.max(sheet.scrollTop, next * size - sheet.clientHeight + fixed.offsetHeight));
    render();
    get(`[data-position="${next}"] button:not(.fav)`).focus({ preventScroll: true });
  };
  sheet.onscroll = render;
  new ResizeObserver(render).observe(sheet);
  return { refresh, mode, endAction: () => endAction.value };
}
