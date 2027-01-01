/**
 * @typedef {{ x: Float32Array, y: Float32Array, r: Float32Array, o: Float32Array }} Circles
 * @typedef {{ x0: Float32Array, y0: Float32Array, x1: Float32Array, y1: Float32Array, thickness: Float32Array, alpha: Float32Array, o?: Float32Array }} Segments
 * @typedef {Object} Renderer
 * @property {(w: number, h: number) => void} resize
 * @property {(list: DrawListSnapshot) => void} render
 * @property {HTMLCanvasElement} canvas
 * @property {string} kind
 * @typedef {Object} DrawListSnapshot
 * @property {{ dots: number, lines: number, markers: number, markerCircles: number }} counts
 * @property {Circles} dots
 * @property {Segments & {o: Float32Array}} lines
 * @property {Segments} markers
 * @property {Circles} markerCircles
 */

/** @param {number} capacity */
function circleBatch(capacity) {
  const x = new Float32Array(capacity), y = new Float32Array(capacity);
  const r = new Float32Array(capacity), o = new Float32Array(capacity);
  let count = 0;
  return {
    reset() { count = 0; },
    /** @param {number} cx @param {number} cy @param {number} radius @param {number} outline */
    push(cx, cy, radius, outline) {
      if (count >= capacity) return;
      x[count] = cx;
      y[count] = cy;
      r[count] = radius;
      o[count++] = outline;
    },
    view() {
      return Object.freeze({ x: x.subarray(0, count), y: y.subarray(0, count), r: r.subarray(0, count), o: o.subarray(0, count) });
    },
  };
}

/** @param {number} capacity @param {boolean} outlined */
function segmentBatch(capacity, outlined) {
  const o = outlined ? new Float32Array(capacity) : null;
  const x0 = new Float32Array(capacity), y0 = new Float32Array(capacity);
  const x1 = new Float32Array(capacity), y1 = new Float32Array(capacity);
  const thickness = new Float32Array(capacity), alpha = new Float32Array(capacity);
  let count = 0;
  return {
    reset() { count = 0; },
    /** @param {number} ax @param {number} ay @param {number} bx @param {number} by @param {number} width @param {number} opacity @param {number} [outline] */
    push(ax, ay, bx, by, width, opacity, outline = 0) {
      if (count >= capacity) return;
      x0[count] = ax;
      y0[count] = ay;
      x1[count] = bx;
      y1[count] = by;
      thickness[count] = width;
      if (o) o[count] = outline;
      alpha[count++] = opacity;
    },
    view() {
      /** @type {Segments} */
      const view = {
        x0: x0.subarray(0, count), y0: y0.subarray(0, count), x1: x1.subarray(0, count), y1: y1.subarray(0, count),
        thickness: thickness.subarray(0, count), alpha: alpha.subarray(0, count),
      };
      if (o) view.o = o.subarray(0, count);
      return Object.freeze(view);
    },
  };
}

export class DrawList {
  /** @param {number} maxDots @param {number} maxSegments */
  constructor(maxDots, maxSegments) {
    this.dots = circleBatch(maxDots);
    this.markerCircles = circleBatch(maxSegments);
    this.lines = segmentBatch(maxSegments, true);
    this.markers = segmentBatch(maxSegments, false);
    this.pushLine = this.lines.push;
    this.pushDot = this.dots.push;
    this.pushMarkerCircle = this.markerCircles.push;
    this.pushMarker = this.markers.push;
  }

  begin() {
    this.dots.reset();
    this.markerCircles.reset();
    this.lines.reset();
    this.markers.reset();
  }

  /** @returns {DrawListSnapshot} */
  end() {
    const dots = this.dots.view();
    const markerCircles = this.markerCircles.view();
    const lines = /** @type {DrawListSnapshot['lines']} */ (this.lines.view());
    const markers = this.markers.view();
    const counts = Object.freeze({ dots: dots.x.length, lines: lines.x0.length, markers: markers.x0.length, markerCircles: markerCircles.x.length });
    return Object.freeze({ counts, dots, lines, markers, markerCircles });
  }
}
