// Screenshots of the web servers shown with preview, taken by the Chrome or Edge already on this computer
// (headless, a fresh profile for each shot), and how much of each page differs from the first one.
// No packages: PNG files are read with node:zlib.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { inflateSync } from "node:zlib";

export function chrome(env = process.env) {
  const given = env.ODGRA_CHROME || env.CHROME;
  if (given) return fs.existsSync(given) ? given : null;
  const P = env.ProgramFiles || "C:\\Program Files",
    X = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    L = env.LOCALAPPDATA || "";
  const places = {
    win32: [
      `${P}\\Google\\Chrome\\Application\\chrome.exe`,
      `${X}\\Google\\Chrome\\Application\\chrome.exe`,
      `${L}\\Google\\Chrome\\Application\\chrome.exe`,
      `${X}\\Microsoft\\Edge\\Application\\msedge.exe`,
      `${P}\\Microsoft\\Edge\\Application\\msedge.exe`,
    ],
    darwin: [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ],
  }[process.platform];
  for (const p of places || []) if (fs.existsSync(p)) return p;
  for (const name of [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "microsoft-edge",
  ]) {
    const r = spawnSync("which", [name], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

export async function shot(exe, url, { width = 1280, height = 800, ms = 45000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odgra-look-")),
    file = path.join(dir, "shot.png");
  try {
    await new Promise((ok, no) => {
      const p = spawn(
        exe,
        [
          "--headless=new",
          "--disable-gpu",
          "--hide-scrollbars",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-extensions",
          `--user-data-dir=${path.join(dir, "profile")}`,
          `--window-size=${width},${height}`,
          "--virtual-time-budget=6000",
          `--screenshot=${file}`,
          url,
        ],
        { stdio: "ignore" },
      );
      const t = setTimeout(() => (p.kill(), no(Error("the browser took too long"))), ms);
      p.on("error", (e) => (clearTimeout(t), no(e)));
      p.on("close", () => (clearTimeout(t), ok()));
    });
    if (!fs.existsSync(file)) throw Error("the browser made no screenshot");
    return fs.readFileSync(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

// 8-bit RGB or RGBA PNG -> { width, height, px } with 4 bytes per pixel
export function png(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw Error("not a PNG");
  let i = 8,
    w = 0,
    h = 0,
    type = 0;
  const idat = [];
  while (i < buf.length) {
    const len = buf.readUInt32BE(i),
      t = buf.toString("latin1", i + 4, i + 8),
      d = buf.subarray(i + 8, i + 8 + len);
    if (t === "IHDR") {
      w = d.readUInt32BE(0);
      h = d.readUInt32BE(4);
      if (d[8] !== 8 || ![2, 6].includes(d[9]) || d[12]) throw Error("unsupported PNG");
      type = d[9];
    } else if (t === "IDAT") idat.push(d);
    i += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3,
    raw = inflateSync(Buffer.concat(idat)),
    stride = w * bpp,
    out = Buffer.alloc(w * h * 4),
    prev = Buffer.alloc(stride),
    cur = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    raw.copy(cur, 0, y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0,
        b = prev[x],
        c = x >= bpp ? prev[x - bpp] : 0;
      let v = cur[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c,
          pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 255;
    }
    for (let x = 0; x < w; x++) {
      cur.copy(out, (y * w + x) * 4, x * bpp, x * bpp + 3);
      out[(y * w + x) * 4 + 3] = bpp === 4 ? cur[x * bpp + 3] : 255;
    }
    cur.copy(prev);
  }
  return { width: w, height: h, px: out };
}

// share of pixels that differ clearly between two screenshots of the same size
export function differ(a, b) {
  const A = png(a),
    B = png(b);
  if (A.width !== B.width || A.height !== B.height) return 1;
  let n = 0;
  for (let i = 0; i < A.px.length; i += 4)
    if (
      Math.abs(A.px[i] - B.px[i]) +
        Math.abs(A.px[i + 1] - B.px[i + 1]) +
        Math.abs(A.px[i + 2] - B.px[i + 2]) >
      48
    )
      n++;
  return n / (A.width * A.height);
}
