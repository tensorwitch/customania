export const MAX_INSTANCES_PER_ANCHOR = 34;

const TAU = Math.PI * 2;

/** @param {number} value @returns {number} */
const clamp01 = (value) => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * @typedef {{ x: number, y: number, r: number, o: number }} Dot
 * @typedef {Object} Out
 * @property {(x: number, y: number, r: number, o: number) => void} dot
 * @property {(x0: number, y0: number, x1: number, y1: number, thickness: number, alpha: number, o?: number) => void} line
 * @property {(x0: number, y0: number, x1: number, y1: number, thickness: number, alpha: number) => void} marker
 * @typedef {(dot: Dot, u: number, e: number, rng: () => number, out: Out, rangePx: number) => void} EffectShape
 * @typedef {{ id: string, duration: number, rangePx: number, shape: EffectShape, instances: (dot: Dot, age: number, rng: () => number, out: Out) => void }} Effect
 */

/** @param {string} id @param {number} duration @param {EffectShape} shape @returns {Effect} */
function effect(id, duration, shape) {
  return {
    id,
    duration,
    rangePx: 0,
    shape,
    instances(dot, age, rng, out) {
      if (age >= this.duration) return;
      const u = age / this.duration;
      shape(dot, u, 1 - u, rng, out, this.rangePx);
    },
  };
}

const { sin, cos, sqrt, abs, max, PI } = Math;
const noise = Float32Array.from({length: 64}, (_, i) => {
  const n = sin(i*91.7+47)*7589.313;
  return n-Math.floor(n);
});

/**
 * @typedef {{dot: (x:number, y:number, radius:number, outline?:number) => void, line: (x:number, y:number, endX:number, endY:number, width:number) => void, bar: (x:number, y:number, length:number, width:number) => void}} GalleryBrush
 * @param {string} id
 * @param {number} ms
 * @param {(brush:GalleryBrush, t:number, e:number, p:number) => void} draw
 */
function galleryEffect(id, ms, draw) {
  return effect(id, ms / 1000, (d, t, e, _rng, out) => {
    const scale = d.r / 18;
    /** @type {GalleryBrush} */
    const brush = {
      dot(x, y, radius, outline = 0) {
        if (radius <= 0) return;
        const o = outline < radius ? -outline * scale : 0;
        out.dot(d.x + x * scale, d.y + y * scale, radius * scale, o);
        if (x !== 0) out.dot(d.x - x * scale, d.y + y * scale, radius * scale, o);
      },
      line(x, y, endX, endY, width) {
        if (width <= 0 || (x === endX && y === endY)) return;
        out.line(d.x + x * scale, d.y + y * scale, d.x + endX * scale, d.y + endY * scale, width * scale, 1);
        if (x !== 0 || endX !== 0) out.line(d.x - x * scale, d.y + y * scale, d.x - endX * scale, d.y + endY * scale, width * scale, 1);
      },
      bar(x, y, length, width) {
        if (width <= 0 || length <= 0) return;
        const half = length / 2;
        out.line(d.x + (x - half) * scale, d.y + y * scale, d.x + (x + half) * scale, d.y + y * scale, width * scale, 1);
        if (x !== 0) out.line(d.x - (x + half) * scale, d.y + y * scale, d.x - (x - half) * scale, d.y + y * scale, width * scale, 1);
      },
    };
    if (t < 0.14) brush.dot(0, 0, 18 * (1 - t / 0.14));
    draw(brush, t, e, 1 - e ** 3);
  });
}

/** @type {Effect[]} */
export const EFFECTS = [
  effect('none', 0.01, () => {}),

  effect('ring', 0.36, (d, u, _e, _rng, out, rangePx) => {
    for (let k = 0; k < 2; k++) {
      const uk = clamp01(1.4 * u - 0.4 * k);
      out.dot(d.x, d.y, d.r + rangePx * uk, -Math.max(0.5, d.r * 0.22 * (1 - uk)));
    }
  }),

  effect('shrd', 0.34, (d, u, e, rng, out) => {
    const R = d.r * (0.4 + 3.2 * u);
    const dr = d.r * 0.26 * e;
    for (let k = 0; k < 7; k++) {
      const ang = rng() * TAU;
      out.dot(d.x + Math.cos(ang) * R, d.y + Math.sin(ang) * R, dr, 0);
    }
  }),

  effect('snap', 0.20, (d, u, _e, _rng, out, rangePx) => {
    const s = Math.sin(Math.PI * u);
    out.dot(d.x, d.y, d.r + rangePx * s, Math.max(0.5, d.r * 0.55 * s));
  }),

  galleryEffect('imp', 180, ({ dot, line }, t, e, p) => {
    for (let i = 0; i < 9; i++) {
      const a = (i+.23+noise[i]*.54)*PI/9-PI/2;
      const x = cos(a)*1.48;
      const y = sin(a)*.94;
      const end = (29+noise[i+6]*34)*p;
      const start = end*t*t;
      const w = (i%3 ? 2.5 : 6)*e*e;
      line(x*start, y*start, x*end, y*end, w);
      if (!(i%3)) line(x*start, y*start, x*end*.5, y*end*.5, 2*w);
      if (i%2) line(x*(end+4), y*(end+4), x*(end+9*e+4), y*(end+9*e+4), 2*e);
    }
    dot(0, 0, 17*e*e);
  }),

  galleryEffect('shr', 150, ({ bar }, _t, e, p) => {
    for (let i = -4; i <= 4; i++) {
      const span = sqrt(22*22-(i*4.8)**2);
      const shift = span*e/2+(3+noise[i+9]*33)*p;
      bar(shift, i*5, span*e, 5*e);
      if (i%2) bar(shift+46*p, i*5-2, (span+10)*e, 1.7*e);
    }
  }),

  galleryEffect('frac', 260, ({ line }, t, e, p) => {
    for (let i = 0; i < 12; i++) {
      const a = (i+.5)*PI/12-PI/2;
      const r = (13+noise[i+4]*51)*p;
      const x = cos(a)*r*1.35;
      const y = sin(a)*r*.83+24*t*t;
      const size = (i%3 ? 15 : 6)*e;
      const turn = a+noise[i]*8*t;
      line(x, y, x+size*cos(turn), y+size*sin(turn), (.22+.63*noise[i+7])*size);
    }
  }),

  galleryEffect('skim', 160, ({ line, bar }, t, e, p) => {
    const x = 94*p;
    bar(x, 0, 19*e, 9*e*e);
    line(x, 0, x*t, 0, 3*e);
    for (let i = 0; i < 5; i++) {
      const y = (i%2 ? -1 : 1)*(5+i*4)*p;
      bar(x*(.21+noise[i]*.77), y, (51-i*8)*e, (2.5-i*.25)*e);
    }
    bar(0, 0, 25*e, 28*e**5);
  }),

  galleryEffect('spr', 320, ({ dot }, t, e, p) => {
    for (let i = 0; i < 11; i++) {
      const x = (noise[i]-.5)*163*p;
      const y = -(17+noise[i+6]*73)*p+69*t*t;
      dot(x, y, (1.5+noise[i+3]*4.5)*e);
      if (i%3 === 0) dot(x*.79, y*.87, 2*e);
    }
  }),

  galleryEffect('trem', 220, ({ line }, _t, e, p) => {
    let x = 0, y = 0;
    for (let i = 1; i <= 14; i++) {
      const u = i/14;
      const nextX = i*7;
      const nextY = (i%2 ? -1 : 1)*max(0, 1-abs(u-p*.87)*3.2)**2*45*e;
      line(x, y, nextX, nextY, e*(1.9+abs(y)*.08));
      x = nextX;
      y = nextY;
    }
  }),

  galleryEffect('flsh', 120, ({ bar }, _t, e, p) => {
    bar(0, 0, 12*e**4, 112*p);
    bar(0, 0, 156*p, 2*e);
    for (let i = 1; i <= 6; i++) {
      const width = 90*e/(i+1);
      bar(0, 0, width, i*5*e);
    }
    for (let i = 0; i < 4; i++) {
      const x = (noise[i+5]-.5)*35*p;
      const y = (noise[i]-.5)*103*p;
      bar(x, y, 2*e, 12*e);
    }
  }),

  galleryEffect('peel', 240, ({ line }, t, e, p) => {
    for (let i = 0; i < 3; i++) {
      const a = (i-1)*PI/3+.46*t;
      const d = (20+noise[i]*18)*p;
      const x = cos(a)*d;
      const y = sin(a)*d;
      const r = 19+6*p;
      let ax = x+r*cos(a-.61), ay = y+r*sin(a-.61);
      for (let j = 1; j <= 5; j++) {
        const angle = a-.61+j*.31*e;
        const bx = x+r*cos(angle), by = y+r*sin(angle);
        line(ax, ay, bx+(bx-ax)*.12, by+(by-ay)*.12, e*(11-j*1.8));
        ax = bx;
        ay = by;
      }
    }
  }),

  galleryEffect('drop', 200, ({ bar }, t, e, p) => {
    for (let i = 0; i <= 3; i++) {
      for (let j = -2; j <= 2; j++) {
        if (i*i+j*j > 10) continue;
        const k = 18+5*i+j;
        const r = (4+4*noise[k])*e;
        const x = i*(6+7*p);
        const y = j*8+(noise[k+6]*53+10)*p*t;
        bar(x, y, r, r);
      }
    }
  }),

  galleryEffect('casc', 300, ({ dot }, t, _e, p) => {
    for (let i = 0; i < 5; i++) {
      const u = clamp01((t-i*.09)*1.56);
      if (u === 0 || u === 1) continue;
      const a = i*2.4;
      const d = i ? (32+noise[i]*36)*p : 0;
      const x = cos(a)*d*1.33, y = sin(a)*d*.83;
      const r = (i ? 9+noise[i+9]*10 : 27)*(1-(1-u)**3);
      dot(x, y, r, (i ? 4 : 7)*(1-u)**2);
    }
  }),
];

/** @type {ReadonlySet<string>} */
export const EFFECT_IDS = new Set(EFFECTS.map((e) => e.id));

/** @param {Effect} effect @param {number} durationSec @returns {Effect} */
export function withDuration(effect, durationSec) {
  return { ...effect, duration: durationSec };
}

/** @param {Effect} effect @param {number} rangePx @returns {Effect} */
export function withRange(effect, rangePx) {
  return { ...effect, rangePx };
}

const RANGED_IDS = new Set(['ring', 'snap']);

/**
 * @param {string} text
 * @param {number} defaultMs
 * @returns {{ effect: Effect | null, durationMs: number, rangePx: number | null } | null}
 */
export function parseEffectToken(text, defaultMs) {
  const [id, ...args] = text.trim().split(':');
  const base = EFFECTS.find(candidate => candidate.id === id);
  if (!base || (RANGED_IDS.has(id) ? args.length !== 2 : args.length > 1)) return null;
  if (!args.every(arg => /^\d+(\.\d+)?$/.test(arg))) return null;
  const values = args.map(Number);
  if (!values.every(value => Number.isFinite(value) && value > 0)) return null;
  const durationMs = values[0] ?? (id === 'shrd' || id === 'none' ? defaultMs : base.duration * 1000);
  return { effect: id === 'none' ? null : base, durationMs, rangePx: values[1] ?? null };
}

/**
 * @param {string} token
 * @param {number} defaultMs
 * @returns {{ effect: Effect, durationSec: number } | null}
 */
export function resolveEffect(token, defaultMs) {
  const parsed = parseEffectToken(token, defaultMs);
  if (parsed === null) throw new Error(`resolveEffect: invalid effect token \`${token}\``);
  if (parsed.effect === null) return null;
  const durationSec = parsed.durationMs / 1000;
  let effect = withDuration(parsed.effect, durationSec);
  if (parsed.rangePx !== null) effect = withRange(effect, parsed.rangePx);
  return { effect, durationSec };
}

export const EFFECT_DURATIONS = { effectSingleDot: 360, effectScd: 340, effectSliderBorders: 200 };

/** @param {Record<keyof typeof EFFECT_DURATIONS, string>} playfield @param {keyof typeof EFFECT_DURATIONS} key */
export function resolvePlayfieldEffect(playfield, key) {
  return resolveEffect(playfield[key], EFFECT_DURATIONS[key]);
}

/** @param {number} seed @returns {() => number} */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @param {string} effectId @param {number} anchorIndex @returns {number} */
export function seedFor(effectId, anchorIndex) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < effectId.length; i++) {
    hash = Math.imul(hash ^ effectId.charCodeAt(i), 0x01000193);
  }
  return (hash ^ Math.imul(anchorIndex + 1, 0x9e3779b1)) >>> 0;
}
