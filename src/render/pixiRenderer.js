import { Application, Buffer, BufferUsage, Geometry, GlProgram, Mesh, Shader } from '../../vendor/pixi.mjs';

/** @typedef {import('./drawlist.js').Renderer} Renderer */

const STRIDE_FLOATS = 12;
const STRIDE_BYTES = STRIDE_FLOATS * 4;

const VERT = `
in vec2 aPosition;
in vec2 aCenter;
in vec2 aHalf;
in vec4 aParams;
in vec3 aColor;

uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;

out vec2 vLocal;
out vec2 vHalf;
out float vRadius;
out float vAlpha;
out vec3 vColor;
out float vOutline;

void main(void) {
  vLocal = aPosition;
  vHalf = aHalf;
  vRadius = aParams.x;
  vAlpha = aParams.z;
  vOutline = aParams.w;
  vColor = aColor;
  float c = cos(aParams.y);
  float s = sin(aParams.y);
  vec2 p = aPosition * (aHalf + vec2(aParams.x));
  vec2 world = vec2(c * p.x - s * p.y, s * p.x + c * p.y) + aCenter;
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix;
  gl_Position = vec4((mvp * vec3(world, 1.0)).xy, 0.0, 1.0);
}
`;

const FRAG = `
in vec2 vLocal;
in vec2 vHalf;
in float vRadius;
in float vAlpha;
in vec3 vColor;
in float vOutline;

out vec4 finalColor;

void main(void) {
  vec2 p = vLocal * (vHalf + vec2(vRadius));
  vec2 q = abs(p) - vHalf;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - vRadius;
  float aa = 0.75;
  float alpha = 1.0 - smoothstep(-aa, aa, d);
  if (alpha <= 0.0) discard;
  float w = min(abs(vOutline), max(vRadius, min(vHalf.x, vHalf.y)));
  if (w > 0.0) {
    float inner = smoothstep(-w - aa, -w + aa, d);
    if (vOutline < 0.0) {
      float band = alpha * inner;
      if (band <= 0.0) discard;
      finalColor = vec4(vColor, band * vAlpha);
    } else {
      finalColor = vec4(mix(vec3(0.0), vColor, inner), alpha * vAlpha);
    }
    return;
  }
  finalColor = vec4(vColor, alpha * vAlpha);
}
`;

const DOT_COLOR = [0.87, 0.87, 0.87];
const LINE_COLOR = [1.0, 1.0, 1.0];

/** @param {HTMLCanvasElement} canvas @param {number} maxInstances @returns {Promise<Renderer>} */
export async function createPixiRenderer(canvas, maxInstances) {
  const app = new Application();
  await app.init({
    preference: 'webgl',
    canvas,
    autoStart: false,
    antialias: true,
    backgroundAlpha: 1,
  });

  const instanceData = new Float32Array(maxInstances * STRIDE_FLOATS);
  let i = 0;
  /** @type {(cx: number, cy: number, hx: number, hy: number, radius: number, angle: number, alpha: number, outline: number, color: number[]) => void} */
  const put = (cx, cy, hx, hy, radius, angle, alpha, outline, color) => {
    const o = i * STRIDE_FLOATS;
    instanceData[o] = cx;
    instanceData[o + 1] = cy;
    instanceData[o + 2] = hx;
    instanceData[o + 3] = hy;
    instanceData[o + 4] = radius;
    instanceData[o + 5] = angle;
    instanceData[o + 6] = alpha;
    instanceData[o + 7] = outline;
    instanceData[o + 8] = color[0];
    instanceData[o + 9] = color[1];
    instanceData[o + 10] = color[2];
    i++;
  };
  const instanceBuffer = new Buffer({
    data: instanceData,
    usage: BufferUsage.VERTEX,
    shrinkToFit: false,
    label: 'customania-instances',
  });
  const geometry = new Geometry({
    label: 'customania-playfield',
    attributes: {
      aPosition: {
        buffer: new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]),
        format: 'float32x2',
      },
      aCenter: { buffer: instanceBuffer, format: 'float32x2', stride: STRIDE_BYTES, offset: 0, instance: true },
      aHalf: { buffer: instanceBuffer, format: 'float32x2', stride: STRIDE_BYTES, offset: 8, instance: true },
      aParams: { buffer: instanceBuffer, format: 'float32x4', stride: STRIDE_BYTES, offset: 16, instance: true },
      aColor: { buffer: instanceBuffer, format: 'float32x3', stride: STRIDE_BYTES, offset: 32, instance: true },
    },
    indexBuffer: new Uint16Array([0, 1, 2, 0, 2, 3]),
    instanceCount: 0,
  });
  const shader = new Shader({ glProgram: GlProgram.from({ name: 'customania-sdf', vertex: VERT, fragment: FRAG }) });
  const mesh = new Mesh({ geometry, shader });
  mesh.cullable = false;
  app.stage.addChild(mesh);

  /** @type {(seg: import('./drawlist.js').Segments, count: number, color: number[]) => void} */
  const stampSegments = (seg, count, color) => {
    for (let k = 0; k < count && i < maxInstances; k++) {
      const dx = seg.x1[k] - seg.x0[k];
      const dy = seg.y1[k] - seg.y0[k];
      const len = Math.hypot(dx, dy);
      put(
        (seg.x0[k] + seg.x1[k]) / 2,
        (seg.y0[k] + seg.y1[k]) / 2,
        Math.max(len / 2, 0.01),
        seg.thickness[k] / 2,
        0,
        Math.atan2(dy, dx),
        seg.alpha[k],
        seg.o?.[k] ?? 0,
        color,
      );
    }
  };

  return {
    kind: 'pixi-webgl',
    canvas: app.canvas,
    resize(w, h) {
      app.renderer.resize(w, h);
    },
    render(list) {
      i = 0;
      stampSegments(list.lines, list.counts.lines, LINE_COLOR);
      stampSegments(list.markers, list.counts.markers, LINE_COLOR);
      for (let k = 0; k < list.counts.markerCircles && i < maxInstances; k++) {
        put(list.markerCircles.x[k], list.markerCircles.y[k], 0, 0, list.markerCircles.r[k], 0, 1, list.markerCircles.o[k], LINE_COLOR);
      }
      for (let k = 0; k < list.counts.dots && i < maxInstances; k++) {
        put(list.dots.x[k], list.dots.y[k], 0, 0, list.dots.r[k], 0, 1, list.dots.o[k], DOT_COLOR);
      }
      if (i > 0) instanceBuffer.update(i * STRIDE_BYTES);
      geometry.instanceCount = i;
      app.render();
    },
  };
}
