// The start page: the globe, copy buttons, words that light up on scroll, and pictures in scan lines.
import { globe } from "/globe.js";
import { field, noise, steps } from "/scan.js";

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

// The Odgra mark in lines on the dark footer. The other worlds are dim silver that noise
// drifts through; the kept piece is bright and breathes. A light sweeps down now and then,
// a few rows slip sideways for a moment, and lines near the pointer light up.
async function mark(c) {
  const svg = new XMLSerializer().serializeToString(document.querySelector(".brand svg")),
    img = new Image();
  img.src = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  await img.decode();
  const x = c.getContext("2d");
  let runs = [],
    w = 0,
    h = 0,
    d = 1,
    size = 0,
    left = 0,
    gap = 6,
    on = false,
    raf = 0,
    near = null;
  const t0 = performance.now();
  const measure = () => {
    d = Math.min(2, devicePixelRatio || 1);
    w = c.width = Math.round(c.clientWidth * d);
    h = c.height = Math.round(c.clientHeight * d);
    size = h;
    left = Math.round((w - size) / 2);
    gap = Math.max(5, Math.round(size / 70));
    const src = new OffscreenCanvas(size, size),
      s = src.getContext("2d");
    s.drawImage(img, 0, 0, size, size);
    const px = s.getImageData(0, 0, size, size).data;
    runs = [];
    for (let y = 0, row = 0; y < size; y += gap, row++)
      for (let i = 0; i < size;) {
        const kind = (at) => (px[at + 3] < 128 ? 0 : px[at + 1] > 150 ? 2 : 1),
          k = kind((y * size + i) * 4);
        let j = i + 1;
        while (j < size && kind((y * size + j) * 4) === k) j++;
        if (k) runs.push({ y, row, i, j, kept: k === 2 });
        i = j;
      }
  };
  const frame = (now) => {
    const t = (now - t0) / 1000,
      sweep = ((t % 7) / 7) * 1.4 - 0.2,
      breathe = 0.82 + 0.18 * Math.sin(t * 1.6),
      tall = Math.ceil(gap * 0.5);
    x.clearRect(0, 0, w, h);
    for (const r of runs) {
      const v = r.y / size,
        mid = (r.i + r.j) / 2 / size,
        n = noise(mid * 6 + t * 0.35, r.row * 0.18 - t * 0.25),
        lit = Math.max(0, 1 - Math.abs(v - sweep) * 9);
      let a = r.kept ? breathe : 0.22 + 0.32 * n;
      a += lit * (r.kept ? 0.18 : 0.45);
      if (near) {
        const dx = (mid * size + left) / w - near.u,
          dy = v - near.v;
        a += Math.max(0, 1 - Math.hypot(dx * (w / h), dy) * 3) * 0.5;
      }
      // Now and then a row slips sideways, as if two worlds disagreed about it.
      const slip =
        noise(r.row * 0.7, Math.floor(t * 3)) > 0.86 ? (noise(r.row, t) - 0.5) * gap * 3 : 0;
      x.globalAlpha = Math.min(1, a);
      x.fillStyle = r.kept ? "#f2f2f2" : "#c9ccd1";
      x.fillRect(left + r.i + slip, r.y, r.j - r.i, tall);
    }
    x.globalAlpha = 1;
    if (on && !still) raf = requestAnimationFrame(frame);
  };
  const start = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(frame);
  };
  new ResizeObserver(() => (measure(), start())).observe(c);
  new IntersectionObserver(([e]) => {
    on = e.isIntersecting;
    if (on) start();
    else cancelAnimationFrame(raf);
  }).observe(c);
  if (!still)
    addEventListener(
      "pointermove",
      (e) => {
        const b = c.getBoundingClientRect();
        near =
          e.clientY > b.top && e.clientY < b.bottom
            ? { u: (e.clientX - b.left) / b.width, v: (e.clientY - b.top) / b.height }
            : null;
      },
      { passive: true },
    );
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

// The npm terminal: the chosen tab types its command and prints its output again.
const tty = document.querySelector(".tty");
if (tty && !still) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const saved = new Map(
    [...tty.querySelectorAll(".pane code")].map((c) => [
      c,
      [...c.childNodes].map((n) => n.cloneNode(true)),
    ]),
  );
  let turn = 0;
  const play = async () => {
    const pane = [...tty.querySelectorAll(".pane")].find((p) => p.offsetParent),
      code = pane?.querySelector("code");
    if (!code) return;
    const mine = ++turn,
      nodes = saved.get(code);
    code.replaceChildren(...nodes.map((n) => n.cloneNode(true)));
    pane.style.minHeight = "";
    pane.style.minHeight = pane.offsetHeight + "px";
    const cursor = code.querySelector(".cursor") || document.createElement("span");
    cursor.className = "cursor";
    code.replaceChildren(cursor);
    const put = (n) => code.insertBefore(n, cursor);
    let prompt = false;
    for (const node of nodes) {
      if (mine !== turn) return;
      if (node.nodeType === 1 && node.classList.contains("cursor")) continue;
      const n = node.cloneNode(true),
        text = n.textContent;
      if (prompt && n.nodeType === 1 && n.classList.contains("c")) {
        n.textContent = "";
        put(n);
        await wait(350);
        for (let i = 1; i <= text.length; i++) {
          if (mine !== turn) return;
          n.textContent = text.slice(0, i);
          await wait(28 + Math.random() * 40);
        }
        await wait(500);
      } else if (n.nodeType === 1 && text.includes("\n")) {
        n.textContent = "";
        put(n);
        for (const line of text.split(/(?<=\n)/)) {
          if (mine !== turn) return;
          n.textContent += line;
          await wait(90);
        }
      } else {
        put(n);
        if (n.nodeType === 1) await wait(n.classList.contains("p") ? 0 : 70);
        else if (text.includes("\n")) await wait(40);
      }
      prompt =
        n.nodeType === 1 && n.classList.contains("p")
          ? true
          : n.nodeType === 3 && !text.trim()
            ? prompt
            : false;
    }
  };
  tty.addEventListener("change", play);
  new IntersectionObserver(
    ([e], o) => {
      if (!e.isIntersecting) return;
      o.disconnect();
      play();
    },
    { threshold: 0.3 },
  ).observe(tty);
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
