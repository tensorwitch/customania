import { el } from '../core/screens.js';
import {
  SOURCE_IDS,
  SOURCE_LABELS,
  STDEV_BASE,
  STDEV_LOOKBACK_INDEX,
  VIEW_MODES,
  canPlaceWidget,
  chartSummary,
  createWidget,
  formatValue,
  parseGrid,
} from './scales.js';

/**
 * @typedef {import('../settings/schema.js').Settings} Settings
 * @typedef {import('./run.js').StatsRun} StatsRun
 * @typedef {import('./run.js').HistoryEntry} HistoryEntry
 * @typedef {import('./scales.js').Widget} Widget
 * @typedef {{ canvas: HTMLCanvasElement, readout: HTMLElement, cross: HTMLElement, xLabel: HTMLElement, yLabel: HTMLElement }} Chart
 * @typedef {{ cell: HTMLElement, chart: Chart | null }} Cell
 * @typedef {{ pointerId: number, index: number, x: number, y: number }} ResizeDrag
 */

/**
 * @param {Object} options
 * @param {HTMLElement} options.root
 * @param {StatsRun} options.run
 * @param {() => Settings} options.getSettings
 * @param {(widgets: (Widget | null)[]) => void} options.onWidgetsChange
 * @param {() => void} options.onClose
 * @returns {{ open: () => void, close: () => void, syncFromSettings: () => void, redraw: () => void, readonly isOpen: boolean }}
 */
export function createStatsUI({ root, run, getSettings, onWidgetsChange, onClose }) {
  let open = false;
  let grid = { rows: 3, cols: 4 };
  /** @type {(Widget | null)[]} */
  let widgets = [];
  /** @type {Cell[]} */
  let cells = [];
  /** @type {ResizeDrag | null} */
  let drag = null;

  root.className = 'cm-stats';
  root.hidden = true;
  const head = el('div', 'cm-stats-head');
  const title = el('h2', 'cm-title', 'staz');
  const closeBtn = button('cm-btn', 'close (esc)', onClose);
  head.append(title, closeBtn, el('span', '', 'Ctrl-drag a chart to resize into empty slots'));
  const gridEl = el('div', 'cm-stats-grid');
  const preview = el('div', 'cm-stat-resize');
  preview.hidden = true;
  preview.setAttribute('aria-hidden', 'true');
  root.append(head, gridEl);

  /** @param {readonly string[]} options @param {string} value @param {string} label @returns {HTMLSelectElement} */
  function select(options, value, label) {
    const node = el('select', 'cm-stat-select');
    node.setAttribute('aria-label', label);
    for (const option of options) {
      const item = document.createElement('option');
      item.value = option;
      item.textContent = SOURCE_LABELS[option] ?? option;
      node.append(item);
    }
    node.value = value;
    return node;
  }

  /** @param {number} index @returns {Cell} */
  function buildCell(index) {
    const widget = widgets[index];
    const cell = el('div', 'cm-stat-cell');
    if (widget === null) {
      cell.classList.add('cm-stat-blank');
      cell.append(button('cm-btn', '+ chart', () => saveWidget(index, createWidget())));
      return { cell, chart: null };
    }
    cell.dataset.widget = String(index);
    const controls = el('div', 'cm-stat-controls');
    const x = select(SOURCE_IDS, widget.x, 'x axis');
    const y = select(SOURCE_IDS, widget.y, 'y axis');
    const view = select(VIEW_MODES, widget.view, 'view mode');
    const remove = button('cm-btn cm-stat-remove', '×', () => saveWidget(index, null));
    remove.setAttribute('aria-label', 'remove chart');
    remove.title = 'remove chart';
    controls.append(x, y, view, remove);
    const canvas = el('canvas', 'cm-stat-canvas');
    const readout = el('div', 'cm-stat-readout');
    const plot = el('div', 'cm-stat-plot');
    const cross = el('div', 'cm-stat-cross');
    const xLabel = el('span', 'cm-stat-x');
    const yLabel = el('span', 'cm-stat-y');
    cross.hidden = true;
    cross.append(xLabel, yLabel);
    canvas.onpointerleave = () => { cross.hidden = true; };
    plot.append(canvas, cross);
    cell.append(controls, plot, readout);
    const update = () => {
      const current = widgets[index];
      if (current === null) return;
      saveWidget(index, { ...current, x: x.value, y: y.value, view: /** @type {Widget['view']} */ (view.value) });
    };
    x.addEventListener('change', update);
    y.addEventListener('change', update);
    view.addEventListener('change', update);
    return { cell, chart: { canvas, readout, cross, xLabel, yLabel } };
  }

  /** @param {HTMLElement} node @param {number} index @param {number} [colSpan] @param {number} [rowSpan] */
  function placeCell(node, index, colSpan = 1, rowSpan = 1) {
    node.style.gridArea = `${Math.floor(index / grid.cols) + 1} / ${index % grid.cols + 1} / span ${rowSpan} / span ${colSpan}`;
  }

  function layoutCells() {
    for (const [i, { cell }] of cells.entries()) {
      const widget = widgets[i];
      placeCell(cell, i, widget?.colSpan, widget?.rowSpan);
      cell.hidden = widget === null && !canPlaceWidget(widgets, grid, i);
    }
  }

  /** @param {number} index @param {Widget | null} widget */
  function saveWidget(index, widget) {
    const old = widgets[index];
    widgets = widgets.slice();
    widgets[index] = widget;
    const replaced = (old === null) !== (widget === null);
    if (replaced) {
      const entry = buildCell(index);
      cells[index].cell.replaceWith(entry.cell);
      cells[index] = entry;
    }
    layoutCells();
    if (replaced) {
      const { cell } = cells[index];
      (cell.querySelector('select') ?? cell.querySelector('button'))?.focus();
    }
    onWidgetsChange(widgets);
    redraw();
  }

  function syncFromSettings() {
    const stats = getSettings().stats;
    const nextGrid = parseGrid(stats.grid) ?? { rows: 3, cols: 4 };
    if (widgets === stats.widgets && grid.rows === nextGrid.rows && grid.cols === nextGrid.cols) return;
    cancelResize();
    grid = nextGrid;
    widgets = stats.widgets;
    cells = widgets.map((_, i) => buildCell(i));
    gridEl.style.setProperty('--cols', String(grid.cols));
    gridEl.style.setProperty('--rows', String(grid.rows));
    gridEl.replaceChildren(...cells.map((entry) => entry.cell), preview);
    layoutCells();
  }

  function cancelResize() {
    if (drag === null) return;
    const { pointerId } = drag;
    drag = null;
    preview.hidden = true;
    gridEl.classList.remove('cm-stat-resizing');
    if (gridEl.hasPointerCapture(pointerId)) gridEl.releasePointerCapture(pointerId);
  }

  /** @param {PointerEvent} event */
  function previewResize(event) {
    if (drag === null || event.pointerId !== drag.pointerId) return null;
    if (!event.ctrlKey) {
      cancelResize();
      return null;
    }
    const { index, x, y } = drag;
    const widget = widgets[index];
    if (widget === null) return null;
    const rect = gridEl.getBoundingClientRect();
    const style = getComputedStyle(gridEl);
    const colStep = (rect.width + parseFloat(style.columnGap)) / grid.cols;
    const rowStep = (rect.height + parseFloat(style.rowGap)) / grid.rows;
    const colSpan = Math.max(1, Math.min(grid.cols - index % grid.cols, (widget.colSpan ?? 1) + Math.round((event.clientX - rect.left - x) / colStep)));
    const rowSpan = Math.max(1, Math.min(grid.rows - Math.floor(index / grid.cols), (widget.rowSpan ?? 1) + Math.round((event.clientY - rect.top - y) / rowStep)));
    const fits = canPlaceWidget(widgets, grid, index, colSpan, rowSpan);
    placeCell(preview, index, colSpan, rowSpan);
    preview.classList.toggle('cm-blocked', !fits);
    preview.hidden = false;
    if (!fits || (colSpan === (widget.colSpan ?? 1) && rowSpan === (widget.rowSpan ?? 1))) return null;
    return { index, widget: { ...widget, colSpan, rowSpan } };
  }

  gridEl.addEventListener('pointerdown', (event) => {
    if (drag !== null || event.button !== 0 || !event.ctrlKey || !(event.target instanceof Element)) return;
    if (event.target.closest('button, select')) return;
    const cell = event.target.closest('[data-widget]');
    if (!(cell instanceof HTMLElement)) return;
    event.preventDefault();
    const chart = cells[Number(cell.dataset.widget)].chart;
    if (chart) chart.cross.hidden = true;
    const rect = gridEl.getBoundingClientRect();
    drag = { pointerId: event.pointerId, index: Number(cell.dataset.widget), x: event.clientX - rect.left, y: event.clientY - rect.top };
    gridEl.setPointerCapture(event.pointerId);
    gridEl.classList.add('cm-stat-resizing');
  });
  gridEl.addEventListener('pointermove', previewResize);
  gridEl.addEventListener('pointerup', (event) => {
    if (event.pointerId !== drag?.pointerId) return;
    const next = previewResize(event);
    cancelResize();
    if (next !== null) saveWidget(next.index, next.widget);
  });
  for (const type of /** @type {const} */ (['pointercancel', 'lostpointercapture'])) {
    gridEl.addEventListener(type, (event) => {
      if (event.pointerId === drag?.pointerId) cancelResize();
    });
  }
  window.addEventListener('keyup', (event) => {
    if (event.key === 'Control' && !event.ctrlKey) cancelResize();
  });
  window.addEventListener('blur', cancelResize);

  /** @param {string} source @param {HistoryEntry[]} history @param {Settings['stats']} stats @returns {(number | null)[]} */
  function series(source, history, stats) {
    if (source === 'time') return history.map((entry) => entry.t);
    const base = STDEV_BASE[source];
    if (base !== undefined) {
      const index = STDEV_LOOKBACK_INDEX[source] ?? 0;
      return run.stdevSeries(base, stats.lookbacks[index] ?? 32);
    }
    return history.map((entry) => {
      const value = entry[/** @type {keyof HistoryEntry} */ (source)];
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    });
  }

  /** @param {Chart} chart @param {(number | null)[]} xs @param {(number | null)[]} ys @param {Widget} widget */
  function drawChart(chart, xs, ys, widget) {
    const { canvas, cross, readout, xLabel, yLabel } = chart;
    const { view } = widget;
    cross.hidden = true;
    canvas.onpointermove = null;
    /** @type {number[]} */
    const samples = [];
    const width = Math.max(1, Math.floor(canvas.clientWidth));
    const height = Math.max(1, canvas.clientHeight);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);
    let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
    const count = Math.min(xs.length, ys.length);
    for (let i = 0; i < count; i++) {
      const x = xs[i], y = ys[i];
      if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      xMin = Math.min(xMin, x);
      xMax = Math.max(xMax, x);
      yMin = Math.min(yMin, y);
      yMax = Math.max(yMax, y);
      samples.push(y);
    }
    readout.textContent = chartSummary(widget.y, samples);
    if (xMin === Infinity) {
      ctx.fillStyle = '#fff';
      ctx.font = '11px ui-monospace, monospace';
      ctx.fillText('no samples', 6, 16);
      return;
    }
    if (xMin === xMax) {
      xMin -= 1;
      xMax += 1;
    }
    if (yMin === yMax) {
      yMin -= 1;
      yMax += 1;
    }
    const pad = Math.min(6, (width - 1) / 2, (height - 1) / 2);
    canvas.onpointermove = (event) => {
      if (drag) return;
      const x = Math.max(pad, Math.min(width - pad, event.offsetX));
      const y = Math.max(pad, Math.min(height - pad, event.offsetY));
      const xValue = xMin + (x - pad) / (width - 2 * pad) * (xMax - xMin);
      const yValue = yMax - (y - pad) / (height - 2 * pad) * (yMax - yMin);
      cross.style.setProperty('--x', `${x}px`);
      cross.style.setProperty('--y', `${y}px`);
      xLabel.textContent = formatValue(widget.x, xValue);
      yLabel.textContent = formatValue(widget.y, yValue);
      cross.hidden = false;
    };
    /** @param {number} x @returns {number} */
    const px = (x) => pad + ((x - xMin) / (xMax - xMin)) * (width - pad * 2);
    /** @param {number} y @returns {number} */
    const py = (y) => height - pad - ((y - yMin) / (yMax - yMin)) * (height - pad * 2);
    if (yMin <= 0 && yMax >= 0) {
      ctx.strokeStyle = '#555';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(pad, py(0));
      ctx.lineTo(width - pad, py(0));
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.strokeStyle = '#fff';
    ctx.fillStyle = '#fff';
    if (view === 'line') ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const x = xs[i], y = ys[i];
      if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (view === 'line') ctx.lineTo(px(x), py(y));
      else ctx.fillRect(px(x) - 1, py(y) - 1, 2, 2);
    }
    if (view === 'line') ctx.stroke();
  }

  function redraw() {
    if (!open || root.hidden) return;
    const history = run.history();
    const stats = getSettings().stats;
    /** @type {Map<string, (number | null)[]>} */
    const axes = new Map();
    /** @param {string} source */
    function axis(source) {
      const cached = axes.get(source);
      if (cached) return cached;
      const values = series(source, history, stats);
      axes.set(source, values);
      return values;
    }
    for (let i = 0; i < cells.length; i++) {
      const entry = cells[i].chart;
      const widget = widgets[i];
      if (entry === null || widget === null) continue;
      drawChart(entry, axis(widget.x), axis(widget.y), widget);
    }
  }

  function openScreen() {
    open = true;
    root.hidden = false;
    syncFromSettings();
    redraw();
  }

  function closeScreen() {
    cancelResize();
    open = false;
    if (document.activeElement instanceof HTMLElement && root.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    root.hidden = true;
  }

  const observer = new ResizeObserver(() => {
    if (open) redraw();
  });
  observer.observe(root);

  window.addEventListener('keydown', (event) => {
    if (!open || root.hidden) return;
    if (event.defaultPrevented) return;
    if (event.key === 'Escape' && drag !== null) {
      event.preventDefault();
      cancelResize();
      return;
    }
    if (event.target instanceof HTMLSelectElement) return;
    if (event.key === 'Escape' && !event.repeat) {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === 'Enter' && !event.repeat && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      onClose();
    }
  });

  return {
    open: openScreen,
    close: closeScreen,
    syncFromSettings,
    redraw,
    get isOpen() {
      return open;
    },
  };
}

/** @param {string} className @param {string} text @param {() => void} onClick */
function button(className, text, onClick) {
  const node = el('button', className, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}
