// The start page: the globe, copy buttons, words that light up on scroll, and pictures in scan lines.
import { globe } from "/globe.js";
import { field, steps } from "/scan.js";

const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const canvas = document.getElementById("globe"),
  button = document.getElementById("split"),
  g = globe(canvas);
if (g) {
  let open = false;
  const toggle = (on) => {
    open = on;
    button.textContent = on ? "keep one" : "split it";
    button.setAttribute("aria-pressed", String(on));
    return on ? g.open() : g.close();
  };
  button.onclick = () => toggle(!open);
  g.intro();
} else {
  canvas.replaceWith(document.querySelector(".brand svg").cloneNode(true));
  button.remove();
}

for (const b of document.querySelectorAll(".copy"))
  b.onclick = async () => {
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      b.textContent = "copied";
    } catch {
      b.textContent = "select it";
    }
    setTimeout(() => (b.textContent = "copy"), 1600);
  };

// How far a section has travelled through the window, from 0 to 1.
const travel = (el, from = 0.85, to = 0.35) => {
  const r = el.getBoundingClientRect(),
    h = innerHeight;
  return Math.min(1, Math.max(0, (h * from - r.top) / (r.height + h * (from - to))));
};
const words = [...document.querySelectorAll(".reveal span")],
  ticks = document.querySelector(".ticks");
const onScroll = () => {
  const p = still ? 1 : travel(words[0].parentElement);
  words.forEach((w, i) => w.classList.toggle("lit", p >= (i + 0.5) / words.length));
  ticks.style.setProperty("--p", still ? 1 : travel(ticks, 1, 0.3).toFixed(3));
};
addEventListener("scroll", onScroll, { passive: true });
addEventListener("resize", onScroll);
onScroll();

// The Odgra mark in black lines on silver: the dark world solid, the living one faint.
async function mark(c) {
  const svg = new XMLSerializer().serializeToString(document.querySelector(".brand svg")),
    img = new Image();
  img.src = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  await img.decode();
  const x = c.getContext("2d");
  const draw = () => {
    const d = devicePixelRatio || 1,
      w = (c.width = Math.round(c.clientWidth * d)),
      h = (c.height = Math.round(c.clientHeight * d)),
      size = h,
      left = Math.round((w - size) / 2),
      gap = Math.max(5, Math.round(size / 70)),
      src = new OffscreenCanvas(size, size),
      s = src.getContext("2d");
    s.drawImage(img, 0, 0, size, size);
    const px = s.getImageData(0, 0, size, size).data;
    x.clearRect(0, 0, w, h);
    x.fillStyle = "#050505";
    for (let y = 0; y < size; y += gap)
      for (let i = 0; i < size;) {
        const at = (y * size + i) * 4,
          kind = px[at + 3] < 128 ? 0 : px[at + 1] > 150 ? 2 : 1;
        let j = i + 1;
        while (j < size) {
          const b = (y * size + j) * 4,
            k = px[b + 3] < 128 ? 0 : px[b + 1] > 150 ? 2 : 1;
          if (k !== kind) break;
          j++;
        }
        if (kind) {
          x.globalAlpha = kind === 1 ? 1 : 0.28;
          x.fillRect(left + i, y, j - i, Math.ceil(gap * 0.5));
        }
        i = j;
      }
  };
  new ResizeObserver(draw).observe(c);
}

// The hero: steps of lines with noise flowing through them, and the living world rising now
// and then as a dome of brighter lines on the right.
const hero = document.querySelector(".hero-field");
if (hero)
  field(hero, {
    shape: steps([
      [0, 0.18, 0.26],
      [0.18, 0.42, 0.02],
      [0.42, 0.66, 0.42],
      [0.66, 1.01, 0.62],
    ]),
    glow: (u, v, t, aspect) => {
      const p = (t % 11) / 11,
        r = 0.42 * Math.sin(Math.PI * Math.min(1, p * 1.6)) ** 2,
        dx = (u - 0.78) * aspect * 0.5,
        dy = 1 - v;
      return dx * dx + dy * dy < r * r ? 0.95 : 0;
    },
  });
// Silver rising in steps towards the silver sections below them.
for (const edge of document.querySelectorAll(".field.edge"))
  field(edge, {
    shape: steps([
      [0, 0.25, 0.55],
      [0.25, 0.5, 0.2],
      [0.5, 0.75, 0.7],
      [0.75, 1.01, 0.35],
    ]),
    glow: (u, v) => (v > 0.7 ? ((v - 0.7) / 0.3) ** 1.5 : 0),
    grow: true,
    pitch: 6,
    speed: 0.7,
  });
const end = document.querySelector(".scan.mark");
if (end) mark(end).catch(() => end.remove());

// A recorded plugin session, typed out again while it is on screen.
const replay = document.querySelector(".replay");
if (replay && !still) {
  for (const n of [...replay.firstChild.childNodes]) if (n.nodeType === 3) n.remove();
  const lines = [...replay.querySelectorAll("span")],
    full = lines.map((l) => l.textContent),
    wait = (ms) => new Promise((r) => setTimeout(r, ms));
  replay.classList.add("playing");
  lines.forEach((l) => (l.hidden = true));
  let seen = false,
    running = false;
  const play = async () => {
    running = true;
    replay.classList.add("playing");
    while (seen) {
      lines.forEach((l) => (l.hidden = true));
      for (const [i, l] of lines.entries()) {
        l.hidden = false;
        if (l.classList.contains("cmd-line")) {
          l.textContent = "";
          l.classList.add("typing");
          await wait(500);
          for (let c = 1; c <= full[i].length; c++) {
            l.textContent = full[i].slice(0, c);
            await wait(full[i].length > 30 ? 18 : 45);
          }
          await wait(l.dataset.tool === "fork" ? 900 : 350);
          l.classList.remove("typing");
        } else await wait(110);
      }
      await wait(5000);
    }
    running = false;
  };
  new IntersectionObserver(([e]) => {
    seen = e.isIntersecting;
    if (seen && !running) play();
  }).observe(replay);
}

// What the server can reach right now, asked on every visit.
const live = document.getElementById("live");
fetch("/api/health")
  .then((r) => (r.ok ? r.json() : null))
  .then((h) => {
    if (!h?.ok) return;
    live.textContent = `${h.ai.length} models and ${h.intel.length} security sources online`;
    live.hidden = false;
  })
  .catch(() => {});
