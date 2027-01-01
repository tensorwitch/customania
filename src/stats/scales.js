/** @typedef {'line' | 'points'} ViewMode */
/** @typedef {{ x: string, y: string, view: ViewMode, colSpan?: number, rowSpan?: number }} Widget */
/** @typedef {{ rows: number, cols: number }} StatsGrid */

export const SCALE_IDS = [
  'accuracy',
  'accuracyLate',
  'accuracyEarly',
  'sliderPressed',
  'score',
  'combo',
  'maxLossCombo',
  'offset',
  'delta',
];

/** @type {Record<string, string>} */
export const STDEV_BASE = {
  stdevAccuracy: 'accuracy',
  stdevSliderPressed: 'sliderPressed',
  stdevScore: 'score',
};

export const STDEV_IDS = Object.keys(STDEV_BASE);

export const SOURCE_IDS = ['time', ...SCALE_IDS, ...STDEV_IDS];

/** @type {Record<string, string>} */
export const SOURCE_LABELS = {
  time: 'time',
  accuracy: 'accuracy',
  accuracyLate: 'accuracy −',
  accuracyEarly: 'accuracy +',
  sliderPressed: 'slider pressed',
  score: 'score',
  combo: 'combo',
  maxLossCombo: 'max loss combo',
  offset: 'suggested offset',
  delta: 'hit delta',
  stdevAccuracy: 'stdev accuracy',
  stdevSliderPressed: 'stdev slider',
  stdevScore: 'stdev score',
};

export const VIEW_MODES = ['line', 'points'];

/** @type {Record<string, number>} */
export const STDEV_LOOKBACK_INDEX = Object.fromEntries(STDEV_IDS.map((id, i) => [id, i]));

/** @param {number} deltaMs @param {number} windowMs @returns {number} */
export function contribution(deltaMs, windowMs) {
  if (!(windowMs > 0)) return 0;
  return Math.max(0, Math.min(1, 1 - Math.abs(deltaMs) / windowMs));
}

/** @param {number[]} values @returns {number | null} */
export function populationStdev(values) {
  if (values.length === 0) return null;
  let sum = 0;
  for (const value of values) sum += value;
  const mean = sum / values.length;
  let squares = 0;
  for (const value of values) {
    const d = value - mean;
    squares += d * d;
  }
  return Math.sqrt(squares / values.length);
}

/** @param {string} source @param {number | null} value @returns {string} */
export function formatValue(source, value) {
  if (value === null || !Number.isFinite(value)) return 'n/a';
  switch (source) {
    case 'accuracy':
    case 'accuracyLate':
    case 'accuracyEarly':
    case 'sliderPressed':
      return `${(value * 100).toFixed(1)}%`;
    case 'stdevAccuracy':
    case 'stdevSliderPressed':
      return `${(value * 100).toFixed(2)}%`;
    case 'score':
    case 'combo':
    case 'maxLossCombo':
      return Math.round(value).toString();
    case 'offset':
    case 'delta':
      return `${value >= 0 ? '+' : ''}${value.toFixed(1)} ms`;
    case 'stdevScore':
      return value.toFixed(1);
    case 'time':
      return `${value.toFixed(2)}s`;
    default:
      return value.toFixed(2);
  }
}

/** @param {number[]} sorted */
export function medianSorted(sorted) {
  if (!sorted.length) return null;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** @param {string} source @param {number[]} samples */
export function chartSummary(source, samples) {
  const peak = ['combo', 'maxLossCombo', 'score', 'time'].includes(source);
  const prefix = source === 'maxLossCombo' ? '' : peak ? 'max ' : 'median ';
  let value = source === 'combo' || source === 'maxLossCombo' ? 0 : null;
  if (samples.length) value = peak ? samples.reduce((a, b) => Math.max(a, b)) : medianSorted(samples.slice().sort((a, b) => a - b));
  return `${prefix}${SOURCE_LABELS[source]}: ${formatValue(source, value)}`;
}

/** @param {string} text @returns {StatsGrid | null} */
export function parseGrid(text) {
  const match = /^(\d+)x(\d+)$/.exec(text.trim());
  if (match === null) return null;
  const rows = Number(match[1]);
  const cols = Number(match[2]);
  if (!Number.isInteger(rows) || !Number.isInteger(cols)) return null;
  if (rows < 1 || rows > 8 || cols < 1 || cols > 8) return null;
  return { rows, cols };
}

/** @param {number} rows @param {number} cols @returns {string} */
export function formatGrid(rows, cols) {
  return `${rows}x${cols}`;
}

/** @param {unknown} value @returns {value is Widget} */
export function isWidget(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const widget = /** @type {Record<string, unknown>} */ (value);
  return (
    typeof widget.x === 'string' && SOURCE_IDS.includes(widget.x) &&
    typeof widget.y === 'string' && SOURCE_IDS.includes(widget.y) &&
    typeof widget.view === 'string' && VIEW_MODES.includes(widget.view) &&
    isWidgetSpan(widget.colSpan) && isWidgetSpan(widget.rowSpan)
  );
}

/** @param {unknown} span */
function isWidgetSpan(span) {
  return span === undefined || (typeof span === 'number' && Number.isInteger(span) && span >= 1);
}

/**
 * @param {(Widget | null)[]} widgets
 * @param {StatsGrid} grid
 * @param {number} index
 * @param {number} [colSpan]
 * @param {number} [rowSpan]
 */
export function canPlaceWidget(widgets, grid, index, colSpan = 1, rowSpan = 1) {
  const col = index % grid.cols;
  const row = Math.floor(index / grid.cols);
  if (col + colSpan > grid.cols || row + rowSpan > grid.rows) return false;
  return !widgets.some((widget, i) => {
    if (i === index || widget === null) return false;
    const otherCol = i % grid.cols;
    const otherRow = Math.floor(i / grid.cols);
    return col < otherCol + (widget.colSpan ?? 1) && otherCol < col + colSpan &&
      row < otherRow + (widget.rowSpan ?? 1) && otherRow < row + rowSpan;
  });
}

/** @param {string} [y] @returns {Widget} */
export function createWidget(y = 'accuracy') {
  return { x: 'time', y, view: 'line' };
}

/** @param {number} rows @param {number} cols @returns {(Widget | null)[]} */
export function defaultWidgets(rows, cols) {
  return Array.from({ length: rows * cols }, (_, i) => SOURCE_IDS[i + 1] ? createWidget(SOURCE_IDS[i + 1]) : null);
}

/** @param {(Widget | null)[]} widgets @param {StatsGrid} from @param {StatsGrid} to @returns {(Widget | null)[]} */
export function resizeWidgets(widgets, from, to) {
  /** @type {(Widget | null)[]} */
  const out = new Array(to.rows * to.cols).fill(null);
  const cols = Math.min(from.cols, to.cols);
  for (let row = 0; row < Math.min(from.rows, to.rows); row++) {
    for (let col = 0; col < cols; col++) {
      const widget = widgets[row * from.cols + col];
      if (widget == null) continue;
      out[row * to.cols + col] = {
        ...widget,
        colSpan: Math.min(widget.colSpan ?? 1, to.cols - col),
        rowSpan: Math.min(widget.rowSpan ?? 1, to.rows - row),
      };
    }
  }
  return out;
}

/** @param {unknown} widgets @param {StatsGrid} grid @returns {(Widget | null)[]} */
export function sanitizeWidgets(widgets, grid) {
  if (!Array.isArray(widgets)) return defaultWidgets(grid.rows, grid.cols);
  /** @type {(Widget | null)[]} */
  const out = Array.from({ length: grid.rows * grid.cols }, (_, i) => isWidget(widgets[i]) ? widgets[i] : null);
  if (!out.some((widget, i) => widget !== null || widgets[i] === null)) return defaultWidgets(grid.rows, grid.cols);
  for (const [i, widget] of out.entries()) {
    if (widget === null || canPlaceWidget(out, grid, i, widget.colSpan, widget.rowSpan)) continue;
    out[i] = { ...widget, colSpan: 1, rowSpan: 1 };
  }
  return out;
}
