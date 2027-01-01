/** @typedef {import('./drawlist.js').Renderer} Renderer */

/** @param {HTMLCanvasElement} canvas @returns {Renderer} */
export function createCanvas2dRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('createCanvas2dRenderer: 2d context unavailable');
  /** @type {CanvasRenderingContext2D} */
  const g = ctx;

  /** @type {(seg: import('./drawlist.js').Segments, count: number) => void} */
  const stampSegments = (seg, count) => {
    for (let k = 0; k < count; k++) {
      const dx = seg.x1[k] - seg.x0[k];
      const dy = seg.y1[k] - seg.y0[k];
      const len = Math.hypot(dx, dy);
      g.save();
      g.translate(seg.x0[k], seg.y0[k]);
      g.rotate(Math.atan2(dy, dx));
      g.globalAlpha = seg.alpha[k];
      const signed = seg.o?.[k] ?? 0;
      const h = seg.thickness[k];
      const w = Math.min(Math.abs(signed), Math.min(len, h) / 2);
      if (w === 0) {
        g.fillRect(0, -h / 2, Math.max(len, 0.01), h);
      } else {
        if (signed > 0) {
          g.fillStyle = '#000';
          g.fillRect(0, -h / 2, Math.max(len, 0.01), h);
          g.fillStyle = '#fff';
        }
        g.strokeStyle = '#fff';
        g.lineWidth = w;
        g.strokeRect(w / 2, -h / 2 + w / 2, Math.max(len - w, 0.01), Math.max(h - w, 0.01));
      }
      g.restore();
    }
  };

  /** @type {(circles: import('./drawlist.js').Circles, count: number, color: string) => void} */
  const stampCircles = (circles, count, color) => {
    g.fillStyle = color;
    g.strokeStyle = color;
    for (let k = 0; k < count; k++) {
      const x = circles.x[k];
      const y = circles.y[k];
      const r = circles.r[k];
      const signed = circles.o[k];
      const w = Math.min(Math.abs(signed), r);
      if (w === 0) {
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
        continue;
      }
      if (signed > 0) {
        g.fillStyle = '#000';
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = color;
      }
      g.lineWidth = w;
      g.beginPath();
      g.arc(x, y, Math.max(r - w / 2, 0.01), 0, Math.PI * 2);
      g.stroke();
    }
  };

  return {
    kind: 'canvas2d',
    canvas,
    resize(w, h) {
      canvas.width = w;
      canvas.height = h;
    },
    render(list) {
      g.fillStyle = '#000';
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.fillStyle = '#fff';
      stampSegments(list.lines, list.counts.lines);
      stampSegments(list.markers, list.counts.markers);
      stampCircles(list.markerCircles, list.counts.markerCircles, '#fff');
      stampCircles(list.dots, list.counts.dots, '#ddd');
    },
  };
}
