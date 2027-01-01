import { DurableObject } from "cloudflare:workers";
import { ideas, ciFixes, available, racers } from "./ideas.js";
import { rivals, signatures } from "./rivals.js";
import { known } from "./audit.js";
import * as intel from "../plugin/server/intel.mjs";
import { guard } from "../plugin/server/guard.mjs";
import { readToken, webhook } from "./bot.js";
export { Bot } from "./bot.js";
// Intel answers are kept in the edge cache, so the free quotas of the sources last.
const edge = () => {
  const key = (k) => new Request("https://intel.odgra.dev/" + encodeURIComponent(k));
  return {
    async get(k) {
      const r = await caches.default.match(key(k));
      return r ? r.json() : undefined;
    },
    async put(k, v, ms) {
      await caches.default.put(
        key(k),
        Response.json(v, { headers: { "Cache-Control": `max-age=${Math.ceil(ms / 1000)}` } }),
      );
    },
  };
};
// Calls a day to each keyed source, kept under what its key allows. QUOTA_<SOURCE> in the settings changes one.
const QUOTA = {
  socket: 2, // 100 of its quota units a call
  virustotal: 450,
  urlscan: 900,
  gitguardian: 300,
  abuseipdb: 900,
  vulners: 500,
};
const list = (x, max) => Array.isArray(x) && x.length > 0 && x.length <= max;
const json = (o, status = 200, cache = "no-store") =>
  Response.json(o, {
    status,
    headers: { "Cache-Control": cache, "X-Content-Type-Options": "nosniff" },
  });
// README badges, printed by odgra flaky and audit when they find nothing. The numbers are whatever that run had.
export function badge(kind, n) {
  const runs = /^\d{1,4}$/.test(n || "") ? +n : 0;
  const [left, right] =
    kind === "flaky" && runs
      ? ["flaky tests", `none in ${runs} runs`]
      : kind === "audit"
        ? ["install", "audited"]
        : kind === "ci" && runs
          ? ["ci", `fixed in ${runs} worlds`]
          : [];
  if (!left) return null;
  // Verdana 11px is about 6.6px a character; good enough for short ASCII labels
  const w = (s) => Math.round(s.length * 6.6) + 14,
    a = w("odgra · " + left),
    b = w(right),
    t = (x, s, fill) =>
      `<text x="${x}" y="14" fill="${fill}" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">${s}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${a + b}" height="20" role="img" aria-label="odgra ${left}: ${right}"><title>odgra ${left}: ${right}</title><rect width="${a}" height="20" fill="#171718"/><rect x="${a}" width="${b}" height="20" fill="#c9ccd1"/>${t(7, "odgra · " + left, "#f2f1ee")}${t(a + 7, right, "#0b0b0c")}</svg>`;
}
const oops = (status, error) => json({ error }, status),
  hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))),
  rand = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const LINK_MAX = 24 << 20,
  LIMIT = 256 * 1024,
  ID = /^[0-9a-f]{20}$/,
  day = () => new Date().toISOString().slice(0, 10);
async function bytes(req, max) {
  // enforce the limit on what arrives, not on what Content-Length claims
  const c = [];
  let n = 0;
  if (!req.body) throw Object.assign(Error("empty body"), { status: 400 });
  for await (const x of req.body) {
    n += x.length;
    if (n > max) throw Object.assign(Error("too large"), { status: 413 });
    c.push(x);
  }
  return new Blob(c);
}
async function body(req, max = LIMIT) {
  const b = await bytes(req, max);
  try {
    return JSON.parse(await b.text());
  } catch {
    throw Object.assign(Error("bad json"), { status: 400 });
  }
}
export const okFiles = (o, max) =>
  o &&
  typeof o === "object" &&
  !Array.isArray(o) &&
  Object.keys(o).length > 0 &&
  Object.keys(o).length <= max &&
  Object.entries(o).every(
    ([k, v]) =>
      /^[A-Za-z0-9_][\w-]*(\/[A-Za-z0-9_][\w-]*)*\.(py|txt|json|csv|md)$/.test(k) &&
      k.length < 100 &&
      typeof v === "string" &&
      v.length <= 60000,
  ) &&
  JSON.stringify(o).length <= 120000;
// The body of a fix request for a failed script: any language, so paths are checked by shape only.
export function ciQuery(b) {
  const files = b.files,
    okPath = (k) =>
      typeof k === "string" &&
      k.length < 200 &&
      /^[\w.@+-]+(\/[\w.@+-]+)*$/.test(k) &&
      !k.split("/").some((s) => s === ".." || s === ".");
  if (
    typeof b.command !== "string" ||
    !b.command.trim() ||
    b.command.length > 4000 ||
    typeof b.log !== "string" ||
    b.log.length > 20000 ||
    !files ||
    typeof files !== "object" ||
    Array.isArray(files) ||
    !Object.keys(files).length ||
    Object.keys(files).length > 12 ||
    !Object.entries(files).every(
      ([k, v]) => okPath(k) && typeof v === "string" && v.length <= 60000,
    ) ||
    JSON.stringify(files).length > 200000
  )
    return null;
  const tried = (Array.isArray(b.tried) ? b.tried : [])
    .slice(0, 12)
    .filter((t) => typeof t?.title === "string")
    .map((t) => ({ title: t.title, out: String(t.out || "") }));
  return {
    command: b.command,
    log: b.log,
    files,
    tried,
    n: Math.max(1, Math.min(6, b.n | 0 || 3)),
  };
}
const bearer = (r) => (r.headers.get("Authorization") || "").replace(/^Bearer /, "");

export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url),
      p = u.pathname.split("/").filter(Boolean);
    if (p[0] !== "api") return env.ASSETS.fetch(req);
    try {
      const o = req.headers.get("Origin");
      if (o && o !== u.origin) return oops(403, "cross-origin request");
      const hub = env.HUB.get(env.HUB.idFromName("hub")),
        ip = (
          await sha(
            day() + (env.IP_SALT || "odgra") + (req.headers.get("CF-Connecting-IP") || "local"),
          )
        ).slice(0, 16);
      if (p[1] === "github" && req.method === "POST") return webhook(req, env);
      if (p[1] === "health")
        return json({
          ok: true,
          ai: available(env),
          intel: [
            ...intel.SOURCES.filter((s) => !s.key || env[s.key]).map((s) => s.id),
            "osv",
            "epss",
          ],
        });
      if (p[1] === "intel" && p.length === 3) {
        // The plugin asks here, so the keys of the intel sources stay on the server.
        if (req.method !== "POST") return oops(405, "method not allowed");
        const kind = p[2],
          b = await body(req, kind === "secrets" ? 4 << 20 : LIMIT),
          opts = {
            cache: edge(),
            allow: (src) =>
              !(src in QUOTA) ||
              hub.spend(
                "source:" + src,
                +env["QUOTA_" + src.toUpperCase().replace(/\W/g, "_")] || QUOTA[src],
              ),
          };
        let r;
        if (
          kind === "osv" &&
          ["npm", "pip"].includes(b.kind) &&
          list(b.packages, 60) &&
          b.packages.every((x) => typeof x?.name === "string" && typeof x?.version === "string")
        )
          r = () => known(b.kind, b.packages);
        else if (kind === "vulns" && list(b.ids, 60) && b.ids.every((x) => typeof x === "string"))
          r = () => intel.vulns(env, b.ids, opts);
        else if (
          kind === "packages" &&
          ["npm", "pip"].includes(b.kind) &&
          list(b.packages, 200) &&
          b.packages.every((x) => typeof x?.name === "string" && typeof x?.version === "string")
        )
          r = () =>
            intel.packages(env, b.kind, b.packages, {
              ...opts,
              deep: !!b.deep,
              only: Array.isArray(b.only) ? b.only.filter((w) => typeof w === "string") : undefined,
              vt: Math.min(4, +b.vt || 4),
            });
        else if (
          kind === "hosts" &&
          list(b.hosts, 40) &&
          b.hosts.every((x) => typeof x === "string")
        )
          r = () => intel.hosts(env, b.hosts, opts);
        else if (
          kind === "secrets" &&
          list(b.files, 100) &&
          b.files.every((x) => typeof x?.filename === "string" && typeof x?.document === "string")
        )
          r = () => intel.secrets(env, b.files, opts);
        else if (
          kind === "guard" &&
          ["npm", "pip"].includes(b.kind) &&
          list(b.packages, 30) &&
          b.packages.every(
            (x) =>
              typeof x?.name === "string" &&
              typeof x?.version === "string" &&
              (x.from === undefined || x.from === null || typeof x.from === "string"),
          )
        )
          r = async () => {
            const c = edge(),
              k = `guard:${b.kind}:${b.packages.map((x) => `${x.name}@${x.version}<${x.from || ""}`).join(",")}`,
              hit = await c.get(k);
            if (hit) return hit;
            const g = await guard(b.kind, b.packages, { token: await readToken(env) });
            if (!Object.keys(g.failed).length) await c.put(k, g, 6 * 3600e3);
            return g;
          };
        else return oops(400, "bad intel request");
        if (!(await hub.spend("intel:" + ip, +env.INTEL_PER_IP_DAY || 400)))
          return oops(429, "daily intel limit reached");
        return json(await r());
      }
      if (p[1] === "live" && req.method === "GET") return json(await hub.list());
      if (p[1] === "links") {
        // links are encrypted before upload; the server never has the key
        if (p.length === 2) {
          if (req.method !== "POST") return oops(405, "method not allowed");
          const b = new Uint8Array(await (await bytes(req, LINK_MAX)).arrayBuffer());
          if (b.length < 32) return oops(400, "empty link");
          if (!(await hub.spend("link:" + ip, +env.LINKS_PER_IP_DAY)))
            return oops(429, "daily link limit reached");
          const id = rand(10),
            token = rand(24),
            until = await env.LINK.get(env.LINK.idFromName(id)).init(await sha(token), b);
          return json({ id, token, until }, 201);
        }
        if (!ID.test(p[2]) || p.length > 3) return oops(404, "link not found");
        const l = env.LINK.get(env.LINK.idFromName(p[2]));
        if (req.method === "GET") {
          const b = await l.read();
          return b
            ? new Response(b, {
                headers: {
                  "Content-Type": "application/octet-stream",
                  "Cache-Control": "no-store",
                  "X-Content-Type-Options": "nosniff",
                },
              })
            : oops(404, "link not found");
        }
        if (req.method === "DELETE") {
          if (!(await l.wipe(await sha(bearer(req))))) return oops(403, "not your link");
          await hub.hide(p[2]);
          return json({ deleted: true });
        }
        return oops(405, "method not allowed");
      }
      if (p[1] === "gallery") {
        // shared links their owners chose to show; the key in the list opens them, as the link itself would
        if (p.length === 2 && req.method === "GET")
          return json({ runs: await hub.shown() }, 200, "public, max-age=30");
        if (p.length === 2 && req.method === "POST") {
          const b = await body(req),
            title = String(b.title ?? "")
              .replace(/[\u0000-\u001f\u007f]/g, " ")
              .trim();
          if (
            !ID.test(b.id) ||
            !/^[\w-]{22}$/.test(b.key) ||
            !["/computer", "/alive"].includes(b.page) ||
            title.length < 3 ||
            title.length > 80
          )
            return oops(400, "send the id, key, page and a title of 3 to 80 characters");
          const l = env.LINK.get(env.LINK.idFromName(b.id)),
            until = await l.owned(await sha(bearer(req)));
          if (!until) return oops(403, "not your link");
          if (!(await hub.spend("gallery:" + ip, +env.GALLERY_PER_IP_DAY)))
            return oops(429, "daily gallery limit reached");
          await hub.show({ id: b.id, key: b.key, page: b.page, title, until });
          return json({ shown: true, path: "/runs" }, 201);
        }
        if (p.length === 3 && ID.test(p[2]) && req.method === "DELETE") {
          if (!(await env.LINK.get(env.LINK.idFromName(p[2])).owned(await sha(bearer(req)))))
            return oops(403, "not your link");
          await hub.hide(p[2]);
          return json({ hidden: true });
        }
        return oops(405, "method not allowed");
      }
      if (p[1] === "badge" && req.method === "GET") {
        const svg = badge(p[2], p[3]);
        return svg
          ? new Response(svg, {
              headers: {
                "Content-Type": "image/svg+xml",
                "Cache-Control": "public, max-age=86400",
                "X-Content-Type-Options": "nosniff",
              },
            })
          : oops(404, "no such badge");
      }
      if (p[1] === "rivals" && req.method === "POST") {
        // rivals are written from the task alone; function bodies are never sent to the model
        const b = await body(req);
        if (
          typeof b.task !== "string" ||
          b.task.trim().length < 10 ||
          b.task.length > 8000 ||
          !okFiles({ [b.file]: b.code }, 1) ||
          !b.file.endsWith(".py")
        )
          return oops(400, "describe the task and send one Python file");
        if (!signatures(b.code).length)
          return oops(400, "no public top-level function found in this file");
        if (!available(env).length) return oops(503, "no AI key configured");
        if (
          !(await hub.spend("ai:" + ip, +env.AI_PER_IP_DAY)) ||
          !(await hub.spend("ai", +env.AI_PER_DAY))
        )
          return oops(429, "daily AI limit reached");
        const budget = { left: () => hub.budget(+env.CLAUDE_USD_PER_DAY), add: (x) => hub.paid(x) };
        try {
          return json(await rivals(env, b, undefined, budget));
        } catch (e) {
          return oops(e.status || 502, "the model gave no usable answer");
        }
      }
      if (p[1] === "fixes" && req.method === "POST") {
        // fixes for a failed CI script, asked by odgra ci --fix
        const q = ciQuery(await body(req));
        if (!q) return oops(400, "send the failing script, its output and 1 to 12 files");
        if (!available(env).length) return oops(503, "no AI key configured");
        if (
          !(await hub.spend("ai:" + ip, +env.AI_PER_IP_DAY)) ||
          !(await hub.spend("ai", +env.AI_PER_DAY))
        )
          return oops(429, "daily AI limit reached");
        const budget = { left: () => hub.budget(+env.CLAUDE_USD_PER_DAY), add: (x) => hub.paid(x) };
        try {
          return json(await ciFixes(env, q, undefined, budget));
        } catch (e) {
          return oops(e.status || 502, "the model gave no usable answer");
        }
      }
      if (p[1] === "race" && p.length === 2 && req.method === "POST") {
        // one fix from every model at once, asked by odgra race; the worlds of the plugin decide
        const q = ciQuery(await body(req));
        if (!q) return oops(400, "send the failing script, its output and 1 to 12 files");
        const who = racers(env);
        if (who.length < 2) return oops(503, "a race needs two models or more");
        if (
          !(await hub.spend("ai:" + ip, +env.AI_PER_IP_DAY)) ||
          !(await hub.spend("ai", +env.AI_PER_DAY))
        )
          return oops(429, "daily AI limit reached");
        const budget = { left: () => hub.budget(+env.CLAUDE_USD_PER_DAY), add: (x) => hub.paid(x) },
          results = await Promise.all(
            who.map(async (id) => {
              const t = Date.now();
              try {
                const o = await ciFixes(env, { ...q, n: 1 }, undefined, budget, id);
                return { provider: id, model: o.model, ms: o.ms, proposal: o.proposals[0] };
              } catch (e) {
                return { provider: id, ms: Date.now() - t, error: e.message.slice(0, 160) };
              }
            }),
          ),
          id = rand(10);
        await hub.race(
          id,
          results
            .filter((r) => r.proposal)
            .map((r) => ({ provider: r.provider, model: r.model, ms: r.ms })),
          // a refused key (billing, access) says nothing about the model
          results.filter((r) => r.proposal || !/ 40[123]\b/.test(r.error)).map((r) => r.provider),
        );
        return json({ race: id, results });
      }
      if (p[1] === "race" && ID.test(p[2] || "") && req.method === "POST") {
        // what the worlds said about each answer of a race; told once
        const b = await body(req);
        if (
          !list(b.results, 12) ||
          !b.results.every(
            (r) => typeof r?.provider === "string" && typeof r.passed === "boolean",
          ) ||
          (b.winner !== null && typeof b.winner !== "string")
        )
          return oops(400, "send results of provider and passed, and the winner or null");
        return (await hub.score(p[2], b.results, b.winner))
          ? json({ counted: true, path: "/models" })
          : oops(409, "this race is unknown or was already counted");
      }
      if (p[1] === "models" && req.method === "GET")
        return json(await hub.models(), 200, "public, max-age=60");
      if (p[1] !== "runs") return oops(404, "not found");
      if (p.length === 2) {
        if (req.method !== "POST") return oops(405, "method not allowed");
        const b = await body(req);
        const life = b.kind === "life";
        if (life) {
          if (
            !okFiles(b.files, 12) ||
            typeof b.main !== "string" ||
            !b.main.endsWith(".py") ||
            !Object.hasOwn(b.files, b.main)
          )
            return oops(400, "send 1 to 12 files and the name of the Python file to run");
        } else if (
          !okFiles(b.files, 12) ||
          !okFiles(b.test, 1) ||
          Object.keys(b.test)[0] in b.files ||
          !Object.keys(b.test)[0].endsWith(".py")
        )
          return oops(400, "send 1 to 12 source files and one Python test file");
        if (!(await hub.spend("run:" + ip, +env.RUNS_PER_IP_DAY)))
          return oops(429, "daily run limit reached");
        const id = rand(10),
          token = rand(24),
          title = String(b.title || Object.keys(b.files)[0]).slice(0, 80),
          pub = b.public === true;
        await env.RUN.get(env.RUN.idFromName(id)).init({
          id,
          title,
          public: pub,
          hash: await sha(token),
          files: b.files,
          test: life ? null : b.test,
          ...(life ? { kind: "life", main: b.main } : {}),
        });
        if (pub) await hub.put({ id, title });
        return json({ id, token }, 201);
      }
      if (!ID.test(p[2])) return oops(404, "run not found");
      const room = env.RUN.get(env.RUN.idFromName(p[2]));
      if (p[3] === "live")
        return req.headers.get("Upgrade") === "websocket"
          ? room.fetch(req)
          : oops(426, "websocket required");
      if (!p[3] && req.method === "GET") {
        const r = await room.read(+u.searchParams.get("after") || 0);
        return r ? json(r) : oops(404, "run not found");
      }
      const own = await room.owns(await sha(bearer(req)));
      if (!own) return oops(403, "not your run");
      if (!p[3] && req.method === "DELETE") {
        await room.wipe();
        await hub.drop(p[2]);
        return json({ deleted: true });
      }
      if (p[3] === "ideas" && req.method === "POST") {
        const b = await body(req),
          n = Math.max(1, Math.min(8, b.n | 0 || 4));
        const crash =
          b.crash && typeof b.crash.err === "string"
            ? {
                ...b.crash,
                samples: Array.isArray(b.crash.samples) ? b.crash.samples.slice(0, 5) : [],
              }
            : null;
        if (!okFiles(b.files, 12) || (!crash && (!Array.isArray(b.tests) || b.tests.length > 200)))
          return oops(400, "bad request");
        if (!available(env).length) return oops(503, "no AI key configured");
        if (!(await room.useAi(+env.AI_PER_RUN))) return oops(429, "AI limit for this run reached");
        if (
          !(await hub.spend("ai:" + ip, +env.AI_PER_IP_DAY)) ||
          !(await hub.spend("ai", +env.AI_PER_DAY))
        )
          return oops(429, "daily AI limit reached");
        const q = {
            files: b.files,
            test: okFiles(b.test, 1) ? b.test : await room.tests(),
            tests: b.tests,
            crash,
            main: String(b.main || ""),
            suspects: (Array.isArray(b.suspects) ? b.suspects : [])
              .slice(0, 12)
              .filter((s) => typeof s?.score === "number"),
            tried: Array.isArray(b.tried) ? b.tried.slice(0, 16) : [],
            instruction: typeof b.instruction === "string" ? b.instruction : "",
            n,
          },
          budget = { left: () => hub.budget(+env.CLAUDE_USD_PER_DAY), add: (x) => hub.paid(x) };
        if (b.stream !== true) return json(await ideas(env, q, undefined, budget));
        // One JSON object per line: { idea } for each proposal, then { end } or { error }.
        const { readable, writable } = new TransformStream(),
          w = writable.getWriter(),
          say = (o) => w.write(new TextEncoder().encode(JSON.stringify(o) + "\n")).catch(() => {});
        ctx.waitUntil(
          ideas(env, q, undefined, budget, (idea) => say({ idea }))
            .then(
              (end) => say({ end }),
              (e) => say({ error: e.status ? e.message : "server error", status: e.status || 500 }),
            )
            .finally(() => w.close().catch(() => {})),
        );
        return new Response(readable, {
          headers: {
            "Content-Type": "application/x-ndjson",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      return oops(404, "not found");
    } catch (e) {
      if (!e.status) console.error(e.stack || e.message);
      return oops(e.status || 500, e.status ? e.message : "server error");
    }
  },
};

// One room per run: stores events for replay and broadcasts them to viewers.
export class RunRoom extends DurableObject {
  constructor(c, e) {
    super(c, e);
    this.sql = c.storage.sql;
  }
  // Tables are created with the run, so guessing ids leaves no storage behind.
  schema() {
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS ev(seq INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT, size INTEGER); CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT)",
    );
  }
  get(k) {
    if (!this.sql.exec("SELECT 1 FROM sqlite_master WHERE name='kv'").toArray().length) return null;
    const r = this.sql.exec("SELECT v FROM kv WHERE k=?", k).toArray()[0];
    return r ? JSON.parse(r.v) : null;
  }
  set(k, v) {
    this.sql.exec("INSERT OR REPLACE INTO kv VALUES(?,?)", k, JSON.stringify(v));
  }
  async init({ hash, files, test, ...m }) {
    this.schema();
    if (this.get("meta")) throw Error("exists");
    this.set("meta", { ...m, at: Date.now(), state: "running" });
    this.set("hash", hash);
    this.set("files", files);
    this.set("test", test);
    await this.ctx.storage.setAlarm(Date.now() + this.env.KEEP_DAYS * 864e5);
  }
  owns(h) {
    return !!this.get("meta") && this.get("hash") === h;
  }
  tests() {
    return this.get("test");
  }
  useAi(max) {
    const n = this.get("ai") || 0;
    if (max && n >= max) return false;
    this.set("ai", n + 1);
    return true;
  }
  read(after) {
    const meta = this.get("meta");
    if (!meta) return null;
    const rows = this.sql
      .exec("SELECT seq, body FROM ev WHERE seq>? ORDER BY seq LIMIT 1000", after)
      .toArray();
    return {
      ...meta,
      ...(after ? {} : { files: this.get("files"), test: this.get("test") }),
      watching: this.watchers(),
      events: rows.map((r) => ({ seq: r.seq, ...JSON.parse(r.body) })),
    };
  }
  watchers() {
    return this.ctx.getWebSockets("watch").length;
  }
  async wipe() {
    for (const w of this.ctx.getWebSockets()) w.close(1000, "deleted");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
  async alarm() {
    const m = this.get("meta");
    if (m?.public) await this.env.HUB.get(this.env.HUB.idFromName("hub")).drop(m.id);
    await this.wipe();
  }
  cast(s, but) {
    for (const w of this.ctx.getWebSockets("watch"))
      if (w !== but)
        try {
          w.send(s);
        } catch {}
  }
  fetch() {
    if (!this.get("meta")) return oops(404, "run not found");
    if (this.ctx.getWebSockets().length >= 500) return oops(503, "room is full");
    const [a, b] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(b, ["watch"]);
    b.serializeAttachment({ host: false });
    b.send(JSON.stringify({ type: "hello", watching: this.watchers() }));
    return new Response(null, { status: 101, webSocket: a });
  }
  async webSocketMessage(ws, m) {
    if (typeof m !== "string" || m.length > 96 * 1024) return ws.close(1009, "too large");
    let d;
    try {
      d = JSON.parse(m);
    } catch {
      return ws.close(1007, "bad json");
    }
    if (d.type === "ping") return ws.send('{"type":"pong"}');
    if (d.type === "auth") {
      const ok = typeof d.token === "string" && this.owns(await sha(d.token));
      if (!ok) return ws.close(1008, "not your run");
      ws.serializeAttachment({ host: true });
      return ws.send(JSON.stringify({ type: "ready", last: this.get("last") ?? -1 }));
    }
    if (!ws.deserializeAttachment()?.host) return ws.close(1008, "viewers cannot send");
    if (d.type !== "event" || !Number.isInteger(d.n) || typeof d.event?.type !== "string") return;
    const last = this.get("last") ?? -1;
    // sent again after a reconnect
    if (d.n <= last) return ws.send(JSON.stringify({ type: "ack", n: last }));
    const s = JSON.stringify(d.event),
      used = this.get("bytes") || 0;
    if (used + s.length > 4 << 20) return ws.send('{"type":"full"}');
    const seq = this.sql
      .exec("INSERT INTO ev(body,size) VALUES(?,?) RETURNING seq", s, s.length)
      .one().seq;
    this.set("bytes", used + s.length);
    this.set("last", d.n);
    if (d.event.type === "end") {
      const meta = {
        ...this.get("meta"),
        state:
          d.event.heals !== undefined
            ? d.event.code === 0
              ? "won"
              : "lost"
            : d.event.winner === null || d.event.winner === undefined
              ? "lost"
              : d.event.contested
                ? "contested"
                : "won",
      };
      this.set("meta", meta);
      if (meta.public)
        await this.env.HUB.get(this.env.HUB.idFromName("hub")).put({
          id: meta.id,
          title: meta.title,
          state: meta.state,
        });
    }
    this.cast(JSON.stringify({ type: "event", seq, event: d.event }), ws);
    ws.send(JSON.stringify({ type: "ack", n: d.n }));
  }
  webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {}
  }
}

// One room per shared computer: encrypted chunks, deleted by the owner or when they expire.
export class LinkRoom extends DurableObject {
  constructor(c, e) {
    super(c, e);
    this.sql = c.storage.sql;
  }
  has() {
    return this.sql.exec("SELECT 1 FROM sqlite_master WHERE name='part'").toArray().length > 0;
  }
  async init(hash, b) {
    if (this.has()) throw Error("exists");
    const until = Date.now() + this.env.KEEP_DAYS * 864e5;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "CREATE TABLE part(i INTEGER PRIMARY KEY, b BLOB); CREATE TABLE own(hash TEXT)",
      );
      this.sql.exec("INSERT INTO own VALUES(?)", hash);
      for (let o = 0, i = 0; o < b.length; o += 1 << 20)
        this.sql.exec("INSERT INTO part VALUES(?,?)", i++, b.slice(o, o + (1 << 20)));
    });
    await this.ctx.storage.setAlarm(until);
    return until;
  }
  read() {
    if (!this.has()) return null;
    const c = this.sql
        .exec("SELECT b FROM part ORDER BY i")
        .toArray()
        .map((r) => new Uint8Array(r.b)),
      o = new Uint8Array(c.reduce((n, x) => n + x.length, 0));
    let n = 0;
    for (const x of c) {
      o.set(x, n);
      n += x.length;
    }
    return o;
  }
  async wipe(hash) {
    if (!this.has() || this.sql.exec("SELECT hash FROM own").one().hash !== hash) return false;
    await this.alarm();
    return true;
  }
  // when the link expires, for its owner; null for anyone else
  async owned(hash) {
    if (!this.has() || this.sql.exec("SELECT hash FROM own").one().hash !== hash) return null;
    return (await this.ctx.storage.getAlarm()) || null;
  }
  async alarm() {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
}

// The list of public runs and the daily counters.
export class Hub extends DurableObject {
  constructor(c, e) {
    super(c, e);
    this.sql = c.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, title TEXT, state TEXT, at INTEGER); CREATE TABLE IF NOT EXISTS used(d TEXT, k TEXT, n INTEGER, PRIMARY KEY(d,k)); CREATE TABLE IF NOT EXISTS gallery(id TEXT PRIMARY KEY, key TEXT, page TEXT, title TEXT, at INTEGER, until INTEGER); CREATE TABLE IF NOT EXISTS race(id TEXT PRIMARY KEY, who TEXT, at INTEGER); CREATE TABLE IF NOT EXISTS model(provider TEXT, model TEXT, races INTEGER, answered INTEGER, passed INTEGER, wins INTEGER, ms INTEGER, PRIMARY KEY(provider, model))",
    );
  }
  // A race asks every model; those that answered wait for the verdict of the worlds, for a day at most.
  race(id, answered, asked) {
    this.sql.exec("DELETE FROM race WHERE at<?", Date.now() - 864e5);
    this.sql.exec("INSERT INTO race VALUES(?,?,?)", id, JSON.stringify(answered), Date.now());
    for (const p of asked) {
      const a = answered.find((x) => x.provider === p);
      this.sql.exec(
        "INSERT INTO model VALUES(?,?,1,?,0,0,?) ON CONFLICT(provider, model) DO UPDATE SET races=races+1, answered=answered+excluded.answered, ms=ms+excluded.ms",
        p,
        a?.model || "",
        a ? 1 : 0,
        a?.ms || 0,
      );
    }
  }
  score(id, results, winner) {
    const r = this.sql.exec("SELECT who FROM race WHERE id=?", id).toArray()[0];
    if (!r) return false;
    this.sql.exec("DELETE FROM race WHERE id=?", id);
    const who = JSON.parse(r.who);
    for (const a of who) {
      const passed = results.some((x) => x.provider === a.provider && x.passed);
      this.sql.exec(
        "UPDATE model SET passed=passed+?, wins=wins+? WHERE provider=? AND model=?",
        passed ? 1 : 0,
        passed && winner === a.provider ? 1 : 0,
        a.provider,
        a.model,
      );
    }
    return true;
  }
  // per provider, every model it ran under summed; the model is the latest one seen
  models() {
    const rows = this.sql.exec("SELECT * FROM model").toArray(),
      by = {};
    for (const x of rows) {
      const o = (by[x.provider] ??= {
        provider: x.provider,
        model: "",
        races: 0,
        answered: 0,
        passed: 0,
        wins: 0,
        ms: 0,
      });
      for (const k of ["races", "answered", "passed", "wins", "ms"]) o[k] += x[k];
      if (x.model) o.model = x.model;
    }
    return {
      models: Object.values(by)
        .map(({ ms, ...o }) => ({ ...o, avgMs: o.answered ? Math.round(ms / o.answered) : null }))
        .sort(
          (a, b) => b.wins - a.wins || b.passed - a.passed || a.provider.localeCompare(b.provider),
        ),
    };
  }
  show({ id, key, page, title, until }) {
    this.sql.exec(
      "INSERT OR REPLACE INTO gallery VALUES(?,?,?,?,?,?)",
      id,
      key,
      page,
      title,
      Date.now(),
      until,
    );
  }
  hide(id) {
    this.sql.exec("DELETE FROM gallery WHERE id=?", id);
  }
  shown() {
    this.sql.exec("DELETE FROM gallery WHERE until<?", Date.now());
    return this.sql
      .exec("SELECT id, key, page, title, at, until FROM gallery ORDER BY at DESC LIMIT 60")
      .toArray();
  }
  spend(k, max) {
    if (!max) return true;
    const d = day();
    this.sql.exec("DELETE FROM used WHERE d<>?", d);
    const n = this.sql.exec("SELECT n FROM used WHERE d=? AND k=?", d, k).toArray()[0]?.n || 0;
    if (n >= max) return false;
    this.sql.exec("INSERT OR REPLACE INTO used VALUES(?,?,?)", d, k, n + 1);
    return true;
  }
  // model spend today, in millionths of a dollar
  budget(usd) {
    return (
      !usd ||
      (this.sql.exec("SELECT n FROM used WHERE d=? AND k='usd'", day()).toArray()[0]?.n || 0) <
        usd * 1e6
    );
  }
  paid(usd) {
    this.sql.exec(
      "INSERT INTO used VALUES(?,'usd',?) ON CONFLICT(d,k) DO UPDATE SET n=n+excluded.n",
      day(),
      Math.ceil(usd * 1e6),
    );
  }
  put({ id, title, state = "running" }) {
    this.sql.exec(
      "INSERT INTO runs VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state",
      id,
      title,
      state,
      Date.now(),
    );
  }
  drop(id) {
    this.sql.exec("DELETE FROM runs WHERE id=?", id);
  }
  list() {
    return {
      runs: this.sql.exec("SELECT * FROM runs ORDER BY at DESC LIMIT 50").toArray(),
      totals: Object.fromEntries(
        this.sql
          .exec("SELECT state, COUNT(*) n FROM runs GROUP BY state")
          .toArray()
          .map((r) => [r.state, r.n]),
      ),
    };
  }
}
