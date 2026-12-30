// Pictures made of thin horizontal lines. A coarse grid of cells is computed each frame from a
// shape and a flowing noise field, then scaled up and cut into lines. Frames run only while the
// canvas is on screen, and not at all for people who ask for less motion.
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

// Smooth value noise on a 256 grid.
const P = new Uint8Array(512);
{
  let s = 7;
  const r = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const p = [...Array(256).keys()].sort(() => r() - 0.5);
  for (let i = 0; i < 512; i++) P[i] = p[i & 255];
}
const fade = (t) => t * t * (3 - 2 * t);
const hash = (x, y) => P[(P[x & 255] + y) & 511] / 255;
export function noise(x, y) {
  const xi = Math.floor(x),
    yi = Math.floor(y),
    u = fade(x - xi),
    v = fade(y - yi);
  const a = hash(xi, yi),
    b = hash(xi + 1, yi),
    c = hash(xi, yi + 1),
    d = hash(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/**
 * Draws a field of lines on a canvas.
 * shape(u, v, t) gives 0..1 for a cell, u across and v down, both 0..1; t is seconds.
 * glow(u, v, t, aspect) may add light on top, for shapes that rise and fade. With grow, lines
 * thicken towards the bottom, to run into a block of the same colour below.
 */
export function field(
  canvas,
  { shape, glow, color = "#c9ccd1", pitch = 4, cell = 6, speed = 1, grow = false },
) {
  const ctx = canvas.getContext("2d"),
    small = document.createElement("canvas"),
    sctx = small.getContext("2d"),
    lines = document.createElement("canvas"),
    lctx = lines.getContext("2d");
  const [cr, cg, cb] = color.match(/\w\w/g).map((h) => parseInt(h, 16));
  let cols = 0,
    rows = 0,
    img = null,
    w = 0,
    h = 0,
    d = 1,
    on = false,
    raf = 0,
    t0 = performance.now(),
    mouse = null,
    aspect = 1;

  const size = () => {
    d = Math.min(2, devicePixelRatio || 1);
    w = canvas.width = Math.round(canvas.clientWidth * d);
    h = canvas.height = Math.round(canvas.clientHeight * d);
    cols = small.width = Math.max(1, Math.ceil(canvas.clientWidth / cell));
    rows = small.height = Math.max(1, Math.ceil(canvas.clientHeight / pitch));
    img = sctx.createImageData(cols, rows);
    aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    // One bright row in each pitch, the rest dark: the cut that turns blocks into lines.
    // With grow, the lines thicken towards the bottom until they nearly close up.
    lines.width = 1;
    lines.height = grow ? h : Math.round(pitch * d);
    lctx.clearRect(0, 0, 1, lines.height);
    lctx.fillStyle = "#000";
    for (let y = 0; y < lines.height; y += Math.round(pitch * d)) {
      const k = grow ? (y / h) ** 2 : 0;
      lctx.fillRect(0, y, 1, Math.max(1, Math.round(d * (1 + (pitch - 1.4) * k))));
    }
  };
  const frame = (now) => {
    const t = ((now - t0) / 1000) * speed,
      px = img.data;
    for (let y = 0; y < rows; y++) {
      const v = y / rows;
      for (let x = 0; x < cols; x++) {
        const u = x / cols,
          m = shape(u, v, t);
        let a = 0;
        if (m > 0) {
          // Flowing noise: holes drift through the lines, some runs are brighter.
          const n = noise(x * 0.045 + t * 0.35, y * 0.11 - t * 0.12),
            k = noise(x * 0.012 - t * 0.08, y * 0.05 + 40);
          a =
            m *
            (n < 0.24 ? 0.14 : 0.5 + 0.5 * fade(Math.min(1, (n - 0.24) / 0.55))) *
            (0.7 + 0.3 * k);
        }
        if (glow) a = Math.max(a, glow(u, v, t, aspect));
        if (mouse) {
          const dx = (u - mouse.u) * (cols / rows) * 0.66,
            dy = v - mouse.v,
            near = Math.max(0, 1 - Math.hypot(dx, dy) * 3.2);
          if (m > 0) a = Math.min(1, a + near * near * 0.6);
        }
        const i = (y * cols + x) * 4;
        px[i] = cr;
        px[i + 1] = cg;
        px[i + 2] = cb;
        px[i + 3] = Math.round(Math.min(1, a) * 255);
      }
    }
    sctx.putImageData(img, 0, 0);
    ctx.globalCompositeOperation = "copy";
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, 0, 0, cols, rows, 0, 0, cols * cell * d, rows * pitch * d);
    ctx.globalCompositeOperation = "destination-in";
    ctx.fillStyle = ctx.createPattern(lines, "repeat");
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "source-over";
    if (on && !still) raf = requestAnimationFrame(frame);
  };
  const start = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(frame);
  };
  new ResizeObserver(() => (size(), start())).observe(canvas);
  new IntersectionObserver(([e]) => {
    on = e.isIntersecting;
    if (on) start();
    else cancelAnimationFrame(raf);
  }).observe(canvas);
  if (!still) {
    addEventListener(
      "pointermove",
      (e) => {
        const r = canvas.getBoundingClientRect();
        const inside = e.clientY > r.top - 60 && e.clientY < r.bottom + 60;
        mouse = inside
          ? { u: (e.clientX - r.left) / r.width, v: (e.clientY - r.top) / r.height }
          : null;
      },
      { passive: true },
    );
  }
}

// Steps: a list of [from, to, top] in fractions. Each step is filled from its top down, with
// ragged ends that drift, and its lines thin out towards the top.
export const steps = (list) => (u, v, t) => {
  for (const [from, to, top] of list)
    if (u >= from && u < to) {
      const edge = top + (noise(u * 40, v * 9 + t * 0.2) - 0.5) * 0.04;
      return v < edge ? 0 : Math.min(1, 0.45 + (v - edge) * 3);
    }
  return 0;
};
