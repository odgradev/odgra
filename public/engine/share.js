// A computer as a link. It is compressed and encrypted before upload; the key lives only behind the # of the link.
const P = 4096,
  b64 = (u) =>
    btoa(String.fromCharCode(...u))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, ""),
  unb64 = (s) =>
    Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function drain(stream, max) {
  const c = [];
  let n = 0;
  for await (const x of stream) {
    n += x.length;
    if (n > max) throw Error("this link is too large");
    c.push(x);
  }
  const o = new Uint8Array(n);
  n = 0;
  for (const x of c) {
    o.set(x, n);
    n += x.length;
  }
  return o;
}
export async function pack({ meta, snaps, base }) {
  const head = new TextEncoder().encode(
    JSON.stringify({
      v: 1,
      base,
      meta,
      snaps: snaps.map((s) => ({
        length: s.length,
        refs: s.refs.byteLength,
        own: s.own.byteLength,
      })),
    }),
  );
  const parts = [new Uint8Array(new Uint32Array([head.length]).buffer), head];
  for (const s of snaps)
    parts.push(
      new Uint8Array(s.refs.buffer, s.refs.byteOffset, s.refs.byteLength).slice(),
      new Uint8Array(s.own).slice(),
    );
  const gz = await drain(
      new Blob(parts).stream().pipeThrough(new CompressionStream("gzip")),
      Infinity,
    ),
    key = crypto.getRandomValues(new Uint8Array(16)),
    iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]),
    body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, gz)),
    out = new Uint8Array(12 + body.length);
  out.set(iv);
  out.set(body, 12);
  return { bytes: out, key: b64(key) };
}
export async function unpack(bytes, key) {
  let gz;
  try {
    const k = await crypto.subtle.importKey("raw", unb64(key), "AES-GCM", false, ["decrypt"]);
    gz = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12) },
      k,
      bytes.slice(12),
    );
  } catch {
    throw Error("this link is incomplete or damaged");
  }
  const u = await drain(
      new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip")),
      256 << 20,
    ),
    n = new DataView(u.buffer).getUint32(0, true),
    h = JSON.parse(new TextDecoder().decode(u.subarray(4, 4 + n)));
  let o = 4 + n;
  if (h.v !== 1 || !/^[0-9a-f]{12}$/.test(h.base) || !Array.isArray(h.snaps) || h.snaps.length > 4)
    throw Error("this link is damaged");
  const snaps = h.snaps.map((s) => {
    if (
      ![s.length, s.refs, s.own].every((x) => Number.isInteger(x) && x >= 0) ||
      s.length > 256 << 20 ||
      s.refs % 8 ||
      s.own + (s.refs / 8) * P !== s.length ||
      o + s.refs + s.own > u.length
    )
      throw Error("this link is damaged");
    const refs = new Int32Array(u.slice(o, o + s.refs).buffer);
    let last = 0;
    for (let i = 0; i < refs.length; i += 2) {
      if (refs[i] < last || refs[i] * 4 + P > s.length || refs[i + 1] < 0)
        throw Error("this link is damaged");
      last = refs[i] + P / 4;
    }
    const own = new SharedArrayBuffer(s.own);
    new Uint8Array(own).set(u.subarray(o + s.refs, o + s.refs + s.own));
    o += s.refs + s.own;
    return { length: s.length, refs, own };
  });
  return { meta: h.meta, base: h.base, snaps };
}
// Look for secrets in the files and in the whole memory of the computer about to be shared.
const SECRET = [
  ["Anthropic key", /sk-ant-[\w-]{20,}/g],
  ["OpenAI key", /sk-(?:proj-)?[A-Za-z0-9_]{32,}/g],
  ["GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{40,})/g],
  ["npm token", /\bnpm_[A-Za-z0-9]{36}/g],
  ["AWS key", /\bAKIA[0-9A-Z]{16}\b/g],
  ["Google key", /\bAIza[\w-]{35}/g],
  ["Slack token", /\bxox[abprs]-[\w-]{10,}/g],
  ["Stripe key", /\b[rs]k_live_\w{16,}/g],
  ["Telegram token", /\b\d{8,10}:AA[\w-]{33}/g],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ["login token", /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/g],
  [
    "password in a URL",
    /\b[a-z][a-z0-9+]{2,15}:\/\/[^\s:@\/"'<>\x00-\x1f]{1,60}:[^\s:@\/"'<>\x00-\x1f]{3,80}@[\w.-]+/g,
  ],
  [
    "password or secret",
    /\b[\w-]{0,30}(?:password|passwd|secret|api_?key|access_?token|auth_?token)["']?[ \t]{0,3}[=:][ \t]{0,3}["'][^"'\s\x00-\x1f\x7f-\xff{}%<>]{8,100}["']/gi,
  ],
];
export function secrets({ meta, snaps }) {
  const L = new TextDecoder("latin1"),
    T = [
      JSON.stringify(meta).replace(/\\"/g, '"'),
      ...snaps.map((s) => L.decode(new Uint8Array(s.own).slice())),
    ],
    out = new Map();
  for (const t of T)
    for (const [kind, re] of SECRET)
      for (const [x] of t.matchAll(re))
        if (!out.has(x) && out.size < 50)
          out.set(x, {
            kind,
            hint: kind === "private key" ? "PRIVATE KEY" : x.slice(0, 7) + "...",
          });
  return [...out.values()];
}
const store = () => {
    if (typeof document === "undefined") return [];
    try {
      return JSON.parse(localStorage.getItem("odgra.links")) || [];
    } catch {
      return [];
    }
  },
  put = (l) =>
    typeof document === "undefined" || localStorage.setItem("odgra.links", JSON.stringify(l));
export const myLinks = store;
export async function publish({
  meta,
  snaps,
  base,
  page = "/computer",
  origin = globalThis.location?.origin,
}) {
  const { bytes, key } = await pack({ meta, snaps, base }),
    r = await fetch(origin + "/api/links", {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: bytes,
    }),
    j = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(j.error || "upload failed");
  const l = {
    id: j.id,
    token: j.token,
    url: `${origin}${page}#${j.id}.${key}`,
    title: String(meta.title || meta.kind).slice(0, 80),
    bytes: bytes.length,
    at: Date.now(),
    until: j.until,
  };
  put([l, ...store()].slice(0, 200));
  return l;
}
export async function fetchLink(hash) {
  const m = /^#?([0-9a-f]{20})\.([\w-]{22})$/.exec(hash);
  if (!m) throw Error("this link is incomplete");
  const r = await fetch("/api/links/" + m[1]);
  if (!r.ok)
    throw Error(
      r.status === 404 ? "this link was deleted or has expired" : "could not open this link",
    );
  return unpack(await drain(r.body, 32 << 20), m[2]);
}
// List a link of this browser on /runs, or take it off again. Anyone can open what is listed.
export async function showcase(id, on) {
  const l = store().find((x) => x.id === id);
  if (!l) throw Error("not your link");
  const m = /\/(computer|alive)#[0-9a-f]{20}\.([\w-]{22})$/.exec(l.url),
    r = await fetch("/api/gallery" + (on ? "" : "/" + id), {
      method: on ? "POST" : "DELETE",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + l.token },
      ...(on
        ? {
            body: JSON.stringify({
              id,
              key: m?.[2],
              page: "/" + (m?.[1] || "computer"),
              title: l.title.length >= 3 ? l.title : `computer ${id.slice(0, 6)}`,
            }),
          }
        : {}),
    });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(j.error || "could not change the list");
  put(store().map((x) => (x.id === id ? { ...x, listed: on } : x)));
}
export async function unpublish(id) {
  const l = store().find((x) => x.id === id);
  if (!l) throw Error("not your link");
  const r = await fetch("/api/links/" + id, {
    method: "DELETE",
    headers: { Authorization: "Bearer " + l.token },
  });
  if (!r.ok && r.status !== 404) throw Error("could not delete");
  put(store().filter((x) => x.id !== id));
}
