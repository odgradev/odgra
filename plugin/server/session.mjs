// The tree of computers an agent works in: every command is a step that can be forked, rewound, compared and kept.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { NodeOdgra, load } from "./node-engine.mjs";
const { diffFiles } = await load("diff.js"),
  S = await load("share.js"),
  arena = await load("arena.js"),
  weather = await load("storm.js"),
  { blame } = await load("blame.js");
const WRAP = `cd "$(cat /odgra/cwd 2>/dev/null || echo /work)" 2>/dev/null || cd /work
[ -f /odgra/env ] && . /odgra/env
trap 'c=$?; pwd > /odgra/cwd; export -p > /odgra/env; exit $c' EXIT
. /odgra/cmd
`;
// Secret files and bulky folders are never copied in or written back.
const NEVER =
  /(^|\/)(\.git|\.env[^/]*|\.dev\.vars|\.npmrc|\.ssh|\.aws|node_modules|__pycache__|\.venv|venv|id_rsa[^/]*|id_ed25519[^/]*|[^/]*\.(pem|key|p12|pfx))(\/|$)/i;
const NAME = /^[\w-][\w.-]*(\/[\w-][\w.-]*)*$/,
  slash = (f) => f.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
const cut = (s, n) =>
  s.length > n
    ? s.slice(0, n >> 1) + `\n[... ${s.length - n} characters cut ...]\n` + s.slice(-(n >> 1))
    : s;

export class Session {
  constructor({
    site = process.env.ODGRA_URL || "http://localhost:8787",
    budget = 768 << 20,
  } = {}) {
    this.og = new NodeOdgra();
    this.site = site.replace(/\/$/, "");
    this.budget = budget;
    this.nodes = [];
    this.at = null;
    this.seen = new Map();
    this.root = null;
    this.log = [];
    this.guess = null;
  }
  async ready() {
    if (this.nodes.length) return;
    await this.og.load();
    this.w = await this.og.fork();
    await this.w.call("put", { path: "/odgra/wrap", body: WRAP });
    await this.store(this.add(null, "start"), this.w);
    this.at = 0;
  }
  add(parent, label) {
    const n = { id: this.nodes.length, parent, label, status: "ok" };
    this.nodes.push(n);
    return n;
  }
  node(id) {
    const n = this.nodes[id];
    if (!n) throw Error(`there is no world ${id}`);
    if (!n.snap) throw Error(`world ${id} is no longer stored`);
    return n;
  }
  async store(n, w) {
    this.hold(n, await w.call("save"));
  }
  hold(n, s) {
    n.snap = s.snap;
    n.bytes = s.bytes;
    let sum = this.nodes.reduce((a, x) => a + (x.snap ? x.bytes : 0), 0);
    for (const x of this.nodes) {
      if (sum <= this.budget) break;
      if (!x.snap || x === n || x.id === 0 || x.id === this.at) continue;
      sum -= x.bytes;
      x.snap = null;
    }
  }
  async live() {
    await this.ready();
    if (!this.w || this.w.dead) this.w = await this.og.fork(this.node(this.at).snap);
    return this.w;
  }

  // ---- the project on the real machine ----
  project(p) {
    if (p) {
      if (!path.isAbsolute(p)) throw Error("project must be an absolute path");
      this.root = p;
    }
    this.root ??= process.env.CLAUDE_PROJECT_DIR || null;
    if (!this.root) throw Error("give the absolute path of the project folder in `project`");
    const r = fs.realpathSync(this.root);
    if (
      !fs.statSync(r).isDirectory() ||
      path.dirname(r) === r ||
      r === fs.realpathSync(os.homedir())
    )
      throw Error("project must be a project folder, not a disk or home folder");
    return r;
  }
  // Refuse any path that leaves the project, symlinks included.
  inside(root, f) {
    if (!NAME.test(f) || NEVER.test(f)) throw Error(`${f}: this file name is not allowed`);
    const full = path.join(root, f);
    let d = full;
    while (!fs.existsSync(d)) d = path.dirname(d);
    const real = path.relative(root, fs.realpathSync(d));
    if (real.startsWith("..") || path.isAbsolute(real)) throw Error(`${f} is outside the project`);
    if (NEVER.test(slash(real))) throw Error(`${f}: this file name is not allowed`);
    return full;
  }
  read(root, list) {
    const files = {},
      skipped = [];
    let sum = 0;
    const one = (f) => {
      let full;
      try {
        full = this.inside(root, f);
      } catch (e) {
        skipped.push(e.message);
        return;
      }
      if (!fs.existsSync(full)) throw Error(`${f} does not exist`);
      const st = fs.statSync(full);
      if (st.isDirectory()) {
        for (const x of fs.readdirSync(full).sort()) one(f + "/" + x);
        return;
      }
      if (st.size > 300000) {
        skipped.push(f + ": too large");
        return;
      }
      const b = fs.readFileSync(full);
      if (b.includes(0)) {
        skipped.push(f + ": not text");
        return;
      }
      sum += b.length;
      if (sum > 1500000 || Object.keys(files).length >= 200)
        throw Error("too much: send at most 200 files and 1.5 MB, choose only what is needed");
      files[f] = b.toString("utf8");
    };
    for (const f of list) one(slash(f));
    return { files, skipped };
  }

  // ---- the forkable computer ----
  // Each command gets its own process. Working folder and exported variables carry over.
  async exec(w, command, seconds) {
    const n = Math.max(1, Math.min(240, seconds || 60));
    await w.call("put", { path: "/odgra/cmd", body: command + "\n" });
    const r = await w.call("sh", {
      ms: n * 1000 + 30000,
      cmd: `timeout -s KILL ${n} sh /odgra/wrap > /odgra/cmdout 2>&1 < /dev/null; C=$?; Z=$(wc -c < /odgra/cmdout); if [ $Z -gt 24000 ]; then head -c 12000 /odgra/cmdout; echo; echo "[... $Z bytes in total, middle cut ...]"; tail -c 12000 /odgra/cmdout; else cat /odgra/cmdout; fi; (exit $C)`,
    });
    return {
      code: r.code,
      out: r.out,
      ms: Math.round(r.ms),
      late: r.code === 137 && r.ms >= n * 900,
    };
  }
  async write(w, files) {
    for (const [f, b] of Object.entries(files || {})) {
      if (!NAME.test(f)) throw Error(`bad file name ${f}`);
      await w.call("put", { path: "/work/" + f, body: String(b) });
    }
  }
  // One step. If it fails halfway we are back at the previous world, never in a half-changed one.
  async step(label, f) {
    const w = await this.live(),
      n = this.add(this.at, label);
    try {
      const r = await f(w);
      if (r?.late) throw Error("the command ran too long, so it was stopped and undone");
      if (r) {
        n.code = r.code;
        n.out = r.out;
      }
      await this.store(n, w);
      this.at = n.id;
      return { n, r };
    } catch (e) {
      w.kill();
      this.w = null;
      n.status = "undone";
      throw e;
    }
  }
  async put({ files, project }) {
    const root = this.project(project),
      { files: F, skipped } = this.read(root, files),
      names = Object.keys(F);
    if (!names.length) throw Error("nothing to copy. " + skipped.join("; "));
    const { n } = await this.step(`copy ${names.length} files in`, (w) => this.write(w, F));
    for (const f of names) this.seen.set(root + "|" + f, F[f]);
    this.note("put");
    return `World ${n.id}: copied to /work: ${names.join(", ")}${skipped.length ? `\nSkipped: ${skipped.join("; ")}` : ""}`;
  }
  // ---- running ahead ----
  // Agents repeat themselves: change a file, run the tests, change a file, run the tests. After each step
  // the likely next command already runs in a spare copy. If the guess is right that copy becomes the
  // current world, because it started from the same moment. If not, it is thrown away.
  next() {
    const L = this.log,
      last = L.at(-1);
    for (let i = L.length - 2; i >= 0; i--)
      if (L[i].key === last.key && L[i + 1].command) return L[i + 1];
    return last.command ? null : L.findLast((x) => x.command);
  }
  note(key, x = {}) {
    this.log.push({ key, ...x });
    if (this.log.length > 200) this.log.shift();
    const g = process.env.ODGRA_GUESS === "0" ? null : this.next();
    if (
      !g ||
      g.ms > 30000 ||
      this.og.live ||
      this.og.maxLive < 2 ||
      os.freemem() < 2 ** 31 ||
      !this.node(this.at).snap
    )
      return;
    const guess = { at: this.at, command: g.command, seconds: g.seconds, from: performance.now() };
    guess.done = (async () => {
      const free = await this.og.slot();
      try {
        const w = await this.og.fork(this.node(guess.at).snap);
        guess.w = w;
        if (guess.off) throw Error("not needed");
        const r = await this.exec(w, g.command, g.seconds);
        if (r.late) throw Error("too slow");
        const s = await w.call("save");
        return { w, r, s };
      } catch {
        guess.w?.kill();
        return null;
      } finally {
        free();
      }
    })();
    this.guess = guess;
  }
  forget() {
    if (!this.guess) return;
    this.guess.off = true;
    this.guess.w?.kill();
    this.guess = null;
  }
  async ahead(command, seconds) {
    const g = this.guess;
    if (g?.at !== this.at || g?.command !== command || g.seconds !== seconds) return null;
    this.guess = null;
    const t = performance.now(),
      got = await g.done;
    if (!got) return null;
    const n = this.add(this.at, command.split("\n")[0].slice(0, 80));
    Object.assign(n, { code: got.r.code, out: got.r.out });
    this.w?.kill();
    this.w = got.w;
    this.at = n.id;
    this.hold(n, got.s);
    return { n, r: got.r, waited: Math.round(performance.now() - t) };
  }
  async run({ command, seconds }) {
    await this.ready();
    const early = await this.ahead(command, seconds);
    if (early) {
      const { n, r, waited } = early;
      this.note("run:" + command, { command, seconds, ms: r.ms });
      return `World ${n.id} (exit ${r.code}, ${r.ms} ms, ran ahead, you waited ${waited} ms)\n${r.out || "(no output)"}`;
    }
    this.forget();
    const { n, r } = await this.step(command.split("\n")[0].slice(0, 80), (w) =>
      this.exec(w, command, seconds),
    );
    this.note("run:" + command, { command, seconds, ms: r.ms });
    return `World ${n.id} (exit ${r.code}, ${r.ms} ms)\n${r.out || "(no output)"}`;
  }
  async fork({ tries, check, seconds }) {
    await this.live();
    const from = this.node(this.at),
      t = performance.now(),
      ns = tries.map((x) => this.add(from.id, x.name));
    await Promise.all(
      tries.map(async (x, i) => {
        const n = ns[i],
          free = await this.og.slot();
        let w;
        try {
          w = await this.og.fork(from.snap);
          await this.write(w, x.files);
          let r = x.command ? await this.exec(w, x.command, seconds) : { code: 0, out: "", ms: 0 };
          n.out = r.out;
          let ms = r.ms;
          if (check && !r.late) {
            r = await this.exec(w, check, seconds);
            n.checked = r.out;
            ms += r.ms;
          }
          if (r.late) throw Error("ran too long");
          n.code = r.code;
          n.ms = ms;
          await this.store(n, w);
          n.status = r.code ? "failed" : "passed";
        } catch (e) {
          n.status = "dead";
          n.why = e.message;
        } finally {
          w?.kill();
          free();
        }
      }),
    );
    const line = (n) =>
      `\nWorld ${n.id} "${n.label}": ${n.status}${n.code !== undefined ? ` (exit ${n.code}, ${n.ms} ms)` : ""}${n.why ? ", " + n.why : ""}\n${cut([n.out, n.checked && "check: " + n.checked].filter(Boolean).join("\n"), 2500)}`;
    return `Split world ${from.id} into ${ns.length} worlds in ${((performance.now() - t) / 1000).toFixed(1)} s. ${ns.filter((n) => n.status === "passed").length} passed.\n${ns.map(line).join("\n")}\n\nYou are still in world ${from.id}. Use keep to continue in one of them.`;
  }
  async go(id) {
    const n = this.node(id);
    if (id === this.at && this.w && !this.w.dead) return n;
    const w = await this.og.fork(n.snap);
    this.w?.kill();
    this.w = w;
    this.at = id;
    return n;
  }
  async rewind({ world }) {
    await this.ready();
    world ??= this.nodes[this.at].parent ?? 0;
    const t = performance.now(),
      n = await this.go(world);
    return `Back in world ${n.id} "${n.label}" after ${Math.round(performance.now() - t)} ms. Files, processes and memory are as they were.\n\n${this.tree()}`;
  }
  tree() {
    const kids = {},
      o = [];
    for (const n of this.nodes) (kids[n.parent] ??= []).push(n);
    const go = (n, d) => {
      o.push(
        `${"  ".repeat(d)}${n.id} ${n.label}${n.status === "ok" ? "" : ` [${n.status}]`}${n.snap || n.status === "undone" ? "" : " (not stored)"}${n.id === this.at ? "  <- you are here" : ""}`,
      );
      const k = kids[n.id] || [];
      for (const x of k) go(x, k.length > 1 ? d + 1 : d);
    };
    go(this.nodes[0], 0);
    return o.slice(-120).join("\n");
  }
  // Read /work of a world from a copy, so the world itself stays untouched.
  async files(id, need) {
    const free = await this.og.slot();
    let w;
    try {
      w = await this.og.fork(this.node(id).snap);
      const l = await w.call("sh", {
        ms: 60000,
        cmd: "cd /work; find . -type f ! -path '*/__pycache__/*' | sort | head -n 2000 | tr '\\n' '\\0' | xargs -0 -r sha1sum",
      });
      const h = Object.fromEntries(
        l.out
          .split("\n")
          .filter(Boolean)
          .map((x) => [x.slice(42).replace(/^\.\//, ""), x.slice(0, 40)]),
      );
      return await need(h, async (f) => {
        if (!NAME.test(f)) return null;
        const r = await w.call("sh", {
          ms: 60000,
          cmd: `[ $(wc -c < '/work/${f}') -le 300000 ] && base64 '/work/${f}'`,
        });
        if (r.code) return null;
        const b = Buffer.from(r.out.replace(/\s/g, ""), "base64");
        return b.includes(0) ? null : b.toString("utf8");
      });
    } finally {
      w?.kill();
      free();
    }
  }
  async compare({ a, b }) {
    await this.ready();
    const all = (list) => async (h, read) => {
        const t = {};
        for (const f of list) if (h[f]) t[f] = await read(f);
        return t;
      },
      ha = await this.files(a, (h) => h),
      hb = await this.files(b, (h) => h);
    const ch = [...new Set([...Object.keys(ha), ...Object.keys(hb)])]
        .filter((f) => ha[f] !== hb[f])
        .slice(0, 40),
      [A, B] = ch.length ? [await this.files(a, all(ch)), await this.files(b, all(ch))] : [{}, {}];
    const out = ch.map((f) => {
      if (A[f] === null || B[f] === null) return `${f}: changed (large or not text)`;
      const d = diffFiles({ [f]: A[f] ?? "" }, { [f]: B[f] ?? "" })[f] || [];
      return `${f}${A[f] === undefined ? ` (only in ${b})` : B[f] === undefined ? ` (only in ${a})` : ""}\n${cut(d.map((x) => `${x.op}${x.line} ${x.text}`).join("\n"), 4000)}`;
    });
    const x = this.nodes[a],
      y = this.nodes[b],
      o = (n) => cut(n.out || "(none)", 1500);
    return `World ${a} "${x.label}" and world ${b} "${y.label}"\n${out.length ? out.join("\n\n") : "The files in /work are the same."}${(x.out || "") !== (y.out || "") ? `\n\nOutput of ${a}:\n${o(x)}\n\nOutput of ${b}:\n${o(y)}` : ""}`;
  }
  async keep({ world, save, project, overwrite }) {
    await this.ready();
    this.node(world);
    if (!save?.length) {
      const n = await this.go(world);
      return `You are now in world ${n.id} "${n.label}". Nothing was written to the project.`;
    }
    const root = this.project(project),
      todo = save.map((f) => [slash(f), this.inside(root, slash(f))]);
    const got = await this.files(world, async (h, read) => {
      const o = {};
      for (const [f] of todo) {
        if (!h[f]) throw Error(`${f} does not exist in /work of world ${world}`);
        o[f] = await read(f);
        if (o[f] === null) throw Error(`${f} is too large or not text`);
      }
      return o;
    });
    for (const [f, full] of todo)
      if (fs.existsSync(full)) {
        const now = fs.readFileSync(full, "utf8");
        if (now === got[f] || overwrite) continue;
        const old = this.seen.get(root + "|" + f);
        if (old === undefined)
          throw Error(
            `${f} already exists in the project and Odgra has not read it yet. Nothing was written. Call put with this file, make sure the new version keeps what it needs, then call keep again.`,
          );
        if (now !== old)
          throw Error(
            `${f} was changed in the project after Odgra read it. Nothing was written. Pass overwrite only if the user agrees.`,
          );
      }
    await this.go(world);
    for (const [f, full] of todo) {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, got[f]);
      this.seen.set(root + "|" + f, got[f]);
    }
    return `You are now in world ${world}. Written to the project: ${todo.map((x) => x[0]).join(", ")}`;
  }

  // ---- the worst day, and who broke it ----
  async storm({ command, seconds }) {
    await this.live();
    const from = this.node(this.at);
    return weather.report(await weather.storm(this.og, { from: from.snap, command, seconds }));
  }
  async blame({ check, seconds }) {
    await this.ready();
    const steps = [];
    for (let n = this.nodes[this.at]; n; n = this.nodes[n.parent]) if (n.snap) steps.unshift(n);
    const test = async (n) => {
      const free = await this.og.slot();
      let w;
      try {
        w = await this.og.fork(n.snap);
        const r = await this.exec(w, check, seconds);
        return r.late ? null : r.code === 0;
      } finally {
        w?.kill();
        free();
      }
    };
    const r = await blame(steps, test, Math.max(1, Math.min(4, this.og.maxLive)));
    if (!r.bad) return `No culprit found: ${r.reason}.`;
    const gap = r.between.length
      ? ` The check could not run in between, so ${r.between.map((n) => n.id).join(", ")} are suspects too.`
      : "";
    return `World ${r.bad.id} "${r.bad.label}" broke it. The check passes in world ${r.good.id} and fails from ${r.bad.id} on.${gap} Tested ${r.tested} of ${steps.length} worlds.\n\n${await this.compare({ a: r.good.id, b: r.bad.id })}\n\nYou are still in world ${this.at}. Use rewind with world ${r.good.id} to go back to before it broke.`;
  }

  // ---- links and code checks ----
  links() {
    return path.join(os.homedir(), ".odgra", "links.json");
  }
  saved() {
    try {
      return JSON.parse(fs.readFileSync(this.links(), "utf8"));
    } catch {
      return [];
    }
  }
  async share({ title, allow_secrets }) {
    const w = await this.live(),
      s = await w.call("save"),
      f = {
        snaps: [s.snap],
        meta: {
          kind: "computer",
          tty: false,
          title: String(title || this.nodes[this.at].label).slice(0, 60),
          screen: "",
        },
      },
      bad = S.secrets(f);
    if (bad.length && !allow_secrets)
      return `NOT shared. This computer seems to contain ${bad.length} secret(s): ${bad.map((x) => `${x.kind} ${x.hint}`).join(", ")}. Tell the user. Rewind to a world before they were added, or pass allow_secrets only if the user explicitly agrees.`;
    let l;
    try {
      l = await S.publish({ ...f, base: this.og.meta.id, origin: this.site });
    } catch (e) {
      throw Error(`could not create the link on ${this.site}: ${e.message}`);
    }
    const a = this.saved();
    fs.mkdirSync(path.dirname(this.links()), { recursive: true });
    fs.writeFileSync(
      this.links(),
      JSON.stringify([{ ...l, site: this.site }, ...a].slice(0, 200)),
      { mode: 0o600 },
    );
    return `${l.url}\n${(l.bytes / 1048576).toFixed(1)} MB, encrypted, expires ${new Date(l.until).toISOString().slice(0, 10)}. Anyone with the link gets a copy of the whole computer, including its memory. To delete it, call unshare with id ${l.id}.`;
  }
  async unshare({ id }) {
    const a = this.saved(),
      l = a.find((x) => x.id === id);
    if (!l) throw Error("this link was not created on this machine");
    const r = await fetch(`${l.site}/api/links/${id}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer " + l.token },
    });
    if (!r.ok && r.status !== 404) throw Error("could not delete the link");
    fs.writeFileSync(this.links(), JSON.stringify(a.filter((x) => x.id !== id)), { mode: 0o600 });
    return "The link was deleted.";
  }
  async check({ file, support, rivals, calls, project }) {
    const root = this.project(project),
      f = slash(file),
      { files, skipped } = this.read(root, [f, ...(support || [])]);
    if (!files[f]) throw Error(skipped.join("; ") || "file not found");
    for (const x in files) this.seen.set(root + "|" + x, files[x]); // the agent has seen this version
    await this.og.load();
    return arena.report(
      await arena.check(this.og, { file: f, files, rivals: rivals || [], calls }),
    );
  }
}
