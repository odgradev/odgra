// Draws the recorded plugin session from the home page as an animated SVG for the README.
// The lines come from scripts/pages/home.html, so the two never drift apart.
// SMIL animation, because GitHub shows SVG through <img>, where scripts never run.
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("..", import.meta.url);
const html = readFileSync(new URL("scripts/pages/home.html", root), "utf8");
const block = html.match(/class="code replay"[\s\S]*?<code>([\s\S]*?)<\/code>/)[1];
const decode = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
// spaces become no-break spaces: not every renderer honours white-space in SVG text
const esc = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/ /g, "\u00a0");
const lines = [
  ...block.matchAll(/<span class="([^"]+)"(?: data-tool="(\w+)")?>([\s\S]*?)<\/span>/g),
].map(([, cls, tool, text]) => ({
  cls: cls.split(" "),
  tool,
  text: decode(text),
}));
if (lines.length < 5) throw new Error("replay lines not found in home.html");

// the same pacing as the replay in public/home.js, in seconds
let t = 0.6;
for (const l of lines) {
  l.at = t;
  if (l.tool) {
    t += 0.5;
    const step = l.text.length > 30 ? 0.018 : 0.045;
    l.keys = [...l.text].map((_, i) => t + step * (i + 1));
    t += step * l.text.length + (l.tool === "fork" ? 0.9 : 0.35);
    l.typed = t;
  } else t += 0.11;
}
const T = +(t + 5).toFixed(3);

const FS = 14,
  CW = FS * 0.6, // every line is fitted to this advance, whatever monospace font the viewer has
  LH = 23,
  PAD = 26,
  BAR = 40,
  W = 780,
  H = BAR + PAD * 2 + LH * lines.length - 6;
const C = {
  ground: "#050505",
  panel: "#0b0b0c",
  edge: "#3c3d40",
  line: "#242526",
  ink: "#f2f2f2",
  soft: "#8e9094",
  accent: "#c9ccd1",
  lost: "#6f7276",
};
const k = (s) => +(s / T).toFixed(5);
const anim = (attr, pairs) =>
  `<animate attributeName="${attr}" dur="${T}s" repeatCount="indefinite" calcMode="discrete" values="${pairs.map((p) => p[1]).join(";")}" keyTimes="${pairs
    .map((p) => p[0])
    .join(";")}"/>`;
const show = (from, to = T - 0.05) =>
  anim("opacity", [
    [0, 0],
    [k(from), 1],
    [k(to), 0],
  ]);

let body = "",
  defs = "";
lines.forEach((l, i) => {
  const y = BAR + PAD + LH * i + FS - 2,
    x = PAD;
  if (l.tool) {
    const prefix = `› ${l.tool}  `,
      full = prefix + l.text,
      px = x + prefix.length * CW;
    defs += `<clipPath id="c${i}"><rect x="0" y="${y - FS}" height="${LH}" width="${px}">${anim(
      "width",
      [[0, px], ...l.keys.map((s, j) => [k(s), px + (j + 1) * CW])],
    )}</rect></clipPath>`;
    body += `<g opacity="0">${show(l.at)}<text x="${x}" y="${y}" textLength="${full.length * CW}" lengthAdjust="spacingAndGlyphs" clip-path="url(#c${i})"><tspan fill="${C.accent}">${esc(
      prefix,
    )}</tspan><tspan fill="${C.ink}">${esc(l.text)}</tspan></text>`;
    body += `<rect y="${y - FS + 2}" width="${CW}" height="${FS + 3}" fill="${C.accent}" opacity="0">${anim(
      "x",
      [[0, px], ...l.keys.map((s, j) => [k(s), px + (j + 1) * CW])],
    )}${show(l.at, l.typed)}</rect></g>`;
  } else {
    const ok = l.cls.includes("ok"),
      fill = ok ? C.ground : l.cls.includes("bad") ? C.lost : C.soft;
    body += `<g opacity="0">${show(l.at)}`;
    if (ok)
      body += `<rect x="${x - 6}" y="${y - FS + 1}" width="${l.text.length * CW + 12}" height="${FS + 6}" fill="${C.accent}"/>`;
    body += `<text x="${x}" y="${y}" textLength="${l.text.length * CW}" lengthAdjust="spacingAndGlyphs" fill="${fill}">${esc(l.text)}</text></g>`;
  }
});

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="A recorded Odgra plugin session: files removed, one step rewound, then the computer split into three worlds and only one passes the check.">
<defs>${defs}</defs>
<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="6" fill="${C.panel}" stroke="${C.edge}"/>
<path d="M1 ${BAR}H${W - 1}" stroke="${C.line}"/>
<g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace" font-size="12" fill="${C.soft}">
<circle cx="${PAD}" cy="${BAR / 2}" r="4" fill="${C.accent}"/>
<text x="${PAD + 14}" y="${BAR / 2 + 4}">odgra plugin · shop/</text>
<text x="${W - PAD}" y="${BAR / 2 + 4}" text-anchor="end">recorded from a real run</text>
</g>
<g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace" font-size="${FS}">${body}</g>
</svg>
`;
writeFileSync(new URL("public/demo.svg", root), svg);
console.log(
  `public/demo.svg: ${lines.length} lines, ${T}s loop, ${(svg.length / 1024).toFixed(1)} KB`,
);
