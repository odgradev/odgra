// The tree of computers an agent works in: every command is a step that can be forked, rewound, compared and kept.
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { NodeOdgra, load } from "./node-engine.mjs";
import { upgrade } from "./upgrade.mjs";
import { runtime } from "./runtime.mjs";
import { GitHub, shapes, repoOf, token } from "./github.mjs";
import { Lookout } from "./lookout.mjs";
import { Router } from "./preview.mjs";
import { Sentry, issueOf, PICK, testFile, stack } from "./incident.mjs";
import * as flaky from "./flaky.mjs";
import { culprit } from "./culprit.mjs";
import { audit } from "./audit.mjs";
import * as ci from "./ci.mjs";
import * as look from "./look.mjs";
const { diffFiles } = await load("diff.js"),
  S = await load("share.js"),
  arena = await load("arena.js"),
  weather = await load("storm.js"),
  { blame } = await load("blame.js"),
  { NAME, scan, hash, bytes, decode, gather, apply } = await load("files.js"),
  { build, choices, WORDS } = await load("merge.js");
const WRAP = `cd "$(cat /odgra/cwd 2>/dev/null || echo /work)" 2>/dev/null || cd /work
[ -f /odgra/env ] && . /odgra/env
trap 'c=$?; pwd > /odgra/cwd; export -p > /odgra/env; exit $c' EXIT
. /odgra/cmd
`;
// Secret files and bulky folders are never copied in or written back.
const NEVER =
  /(^|\/)(\.git|\.env[^/]*|\.dev\.vars|\.npmrc|\.ssh|\.aws|node_modules|__pycache__|\.venv|venv|id_rsa[^/]*|id_ed25519[^/]*|[^/]*\.(pem|key|p12|pfx))(\/|$)/i;
const sha = (b) => createHash("sha1").update(b).digest("hex"),
  slash = (f) => f.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
const cut = (s, n) =>
  s.length > n
    ? s.slice(0, n >> 1) + `\n[... ${s.length - n} characters cut ...]\n` + s.slice(-(n >> 1))
    : s;

export class Session {
  constructor({
    site = process.env.ODGRA_URL || "https://odgra.dev",
    budget = 768 << 20,
    laptop = null, // a LaptopOdgra: full speed, internet, disk checkpoints only
    shared = { seen: new Map(), root: null },
  } = {}) {
    this.og = laptop || new NodeOdgra();
    this.big = !!laptop;
    this.shared = shared;
    this.site = site.replace(/\/$/, "");
    this.budget = budget;
    this.nodes = [];
    this.at = null;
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
      this.shared.root = p;
    }
    this.shared.root ??= process.env.CLAUDE_PROJECT_DIR || process.env.ODGRA_PROJECT || null;
    if (!this.shared.root) throw Error("give the absolute path of the project folder in `project`");
    const r = fs.realpathSync(this.shared.root);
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
    const n = Math.max(1, Math.min(this.big ? 540 : 240, seconds || 60));
    await w.call("put", { path: "/odgra/cmd", body: command + "\n" });
    const r = await w.call("sh", {
      ms: n * 1000 + 30000,
      cmd: `timeout -s KILL ${n} sh /odgra/wrap > /odgra/cmdout 2>&1 < /dev/null; C=$?; Z=$(wc -c < /odgra/cmdout); if [ $Z -gt 24000 ]; then head -c 12000 /odgra/cmdout; echo; echo "[... $Z bytes in total, middle cut ...]"; tail -c 12000 /odgra/cmdout; else cat /odgra/cmdout; fi; (exit $C)`,
    });
    return {
      code: r.code,
      out: r.out,
      ms: Math.round(r.ms),
      late: [124, 137].includes(r.code) && r.ms >= n * 900,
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
    if (this.big) return this.putAll({ files, project });
    const root = this.project(project),
      { files: F, skipped } = this.read(root, files),
      names = Object.keys(F);
    if (!names.length) throw Error("nothing to copy. " + skipped.join("; "));
    const { n } = await this.step(`copy ${names.length} files in`, (w) => this.write(w, F));
    for (const f of names) this.shared.seen.set(root + "|" + f, sha(F[f]));
    this.note("put");
    return `World ${n.id}: copied to /work: ${names.join(", ")}${skipped.length ? `\nSkipped: ${skipped.join("; ")}` : ""}`;
  }
  // Whole projects, on the laptop machine: everything git knows or would add, or the folder without junk.
  async putAll({ files, project }) {
    const root = this.project(project),
      names = [],
      skipped = [];
    let sum = 0;
    const one = (f, walk) => {
      if (NEVER.test(f) || !NAME.test(f)) return void skipped.push(f);
      const st = fs.lstatSync(path.join(root, f), { throwIfNoEntry: false });
      if (!st) return;
      if (st.isDirectory()) {
        if (walk) for (const x of fs.readdirSync(path.join(root, f)).sort()) one(f + "/" + x, true);
        return;
      }
      if (!st.isFile()) return void skipped.push(f);
      this.inside(root, f);
      sum += st.size;
      if (names.push(f) > 30000 || sum > 500 << 20)
        throw Error("too much: at most 30,000 files and 500 MB. Name the folders that are needed");
    };
    const git = spawnSync(
      "git",
      ["-C", root, "ls-files", "-co", "--exclude-standard", "-z", "--", ...files],
      { encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true },
    );
    if (git.status === 0 && git.stdout)
      for (const f of new Set(git.stdout.split("\0"))) f && one(f);
    else
      for (const x of files.map(slash)) {
        if (x !== "." && x !== "") {
          if (!fs.existsSync(path.join(root, x))) throw Error(`${x} does not exist`);
          one(x, true);
        } else for (const y of fs.readdirSync(root).sort()) one(y, true);
      }
    if (!names.length)
      throw Error(
        "nothing to copy" +
          (skipped.length ? ". Not allowed: " + skipped.slice(0, 5).join(", ") : ""),
      );
    const { n } = await this.step(`copy ${names.length} files in`, async (w) => {
      const tar = spawn(
          process.platform === "win32"
            ? path.join(process.env.SystemRoot, "System32", "tar.exe")
            : "tar",
          ["-cf", "-", "-C", root, "--null", "-T", "-"],
          { windowsHide: true },
        ),
        end = new Promise((ok, no) => {
          tar.on("error", no);
          tar.on("close", (c) => (c ? no(Error("reading the project failed")) : ok()));
        });
      end.catch(() => {});
      tar.stderr.resume();
      tar.stdin.on("error", () => {});
      tar.stdin.end(names.map((f) => f + "\0").join(""));
      await w.unpack(tar.stdout);
      await end;
    });
    for (const f of names)
      this.shared.seen.set(root + "|" + f, sha(fs.readFileSync(path.join(root, f))));
    return `World ${n.id}: copied ${names.length} files (${(sum / 1048576).toFixed(1)} MB) to /work${skipped.length ? `\nSkipped: ${skipped.slice(0, 20).join(", ")}${skipped.length > 20 ? ` and ${skipped.length - 20} more` : ""}` : ""}`;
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
      this.big || // it has internet, and a guess must not send anything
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
    return `Back in world ${n.id} "${n.label}" after ${Math.round(performance.now() - t)} ms. ${this.big ? "Files are as they were. Programs that were running are not restored." : "Files, processes and memory are as they were."}\n\n${this.tree()}`;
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
  // Run something in a throwaway copy of a world, so the world itself stays untouched.
  async visit(id, f) {
    const free = await this.og.slot();
    let w;
    try {
      w = await this.og.fork(this.node(id).snap);
      return await f(w);
    } finally {
      w?.kill();
      free();
    }
  }
  async compare({ a, b }) {
    await this.ready();
    const both = (f) => Promise.all([this.visit(a, f), this.visit(b, f)]);
    let [ha, hb] = await both((w) => scan(w, this.big));
    const differ = () =>
      [...new Set([...Object.keys(ha), ...Object.keys(hb)])].filter((f) => ha[f] !== hb[f]).sort();
    let ch = differ();
    if (this.big) {
      [ha, hb] = await both((w) => hash(w, ch));
      ch = differ();
    }
    const more = ch.length - 40;
    ch = ch.slice(0, 40);
    const [A, B] = ch.length
      ? await both(async (w) => {
          const o = {};
          for (const f of ch) o[f] = decode(await bytes(w, f));
          return o;
        })
      : [{}, {}];
    const out = ch.map((f) => {
      if (A[f] === null || B[f] === null) return `${f}: changed (large or not text)`;
      const d = diffFiles({ [f]: A[f] ?? "" }, { [f]: B[f] ?? "" })[f] || [];
      return `${f}${A[f] === undefined ? ` (only in ${b})` : B[f] === undefined ? ` (only in ${a})` : ""}\n${cut(d.map((x) => `${x.op}${x.line} ${x.text}`).join("\n"), 4000)}`;
    });
    if (more > 0) out.push(`and ${more} more changed files`);
    const x = this.nodes[a],
      y = this.nodes[b],
      o = (n) => cut(n.out || "(none)", 1500);
    return `World ${a} "${x.label}" and world ${b} "${y.label}"\n${out.length ? cut(out.join("\n\n"), 24000) : "The files in /work are the same."}${(x.out || "") !== (y.out || "") ? `\n\nOutput of ${a}:\n${o(x)}\n\nOutput of ${b}:\n${o(y)}` : ""}`;
  }
  // ---- joining two worlds ----
  // The last stored moment both worlds come from.
  origin(a, b) {
    const up = new Set();
    for (let n = this.nodes[a]; n; n = this.nodes[n.parent]) up.add(n.id);
    let n = this.nodes[b];
    while (n && !(up.has(n.id) && n.snap)) n = this.nodes[n.parent];
    if (!n) throw Error("the moment where these worlds split is no longer stored");
    return n.id;
  }
  async merge({ a, b, check, resolve = {}, seconds }) {
    await this.ready();
    a ??= this.at;
    this.node(a);
    this.node(b);
    const base = this.origin(a, b);
    if (base === a || base === b)
      return `Nothing to join: world ${base} is an earlier moment of the other one, which already contains it.`;
    for (const f of Object.keys(resolve)) if (!NAME.test(f)) throw Error(`bad file name ${f}`);
    const at = { base, a, b },
      J = await gather((s, f) => this.visit(at[s], f), this.big),
      open = J.clashes.filter((c) => !Object.hasOwn(resolve, c.file)),
      settled = { ...J, clashes: open, files: { ...J.files } };
    for (const f of Object.keys(resolve)) delete settled.files[f];
    if (!J.changed.b.length)
      return `Nothing to join: world ${b} has no file changes since world ${base}.`;
    const show = (c, i) =>
        `${i + 1}. ${c.file}\n${c.part ? `in ${a}:\n${cut(c.a, 1200) || "(removed)"}\nin ${b}:\n${cut(c.b, 1200) || "(removed)"}` : `changed in both, or deleted in one (${a}: ${c.a === undefined ? "deleted" : "changed"}, ${b}: ${c.b === undefined ? "deleted" : "changed"})`}`,
      clash = open.slice(0, 12).map(show).join("\n\n");
    if (open.length && !check)
      return `World ${a} and world ${b} disagree in ${open.length} place${open.length > 1 ? "s" : ""}. Nothing was joined. Call merge again with a check, and every way of settling it is tried, or with resolve.\n\n${clash}`;
    const seen = new Set(),
      tries = choices(open)
        .map((ways) => ({ ways, built: build(settled, ways) }))
        .filter(({ built }) => {
          const k = JSON.stringify(built);
          return !seen.has(k) && seen.add(k);
        }),
      ns = tries.map(({ ways }) => {
        const n = this.add(
          a,
          `join ${a} and ${b}${ways.length ? ` (${[...new Set(ways.map((w) => WORDS[w]))].join("; ")})` : ""}`,
        );
        n.joined = b;
        return n;
      });
    // Packed before a slot is taken: packing needs a world of its own.
    const packs = new Map(),
      pack = (fs) => {
        const k = fs.join("\n");
        if (!packs.has(k)) packs.set(k, J.pack(fs));
        return packs.get(k);
      };
    await Promise.all(
      tries.map(async ({ built }, i) => {
        const n = ns[i],
          packed = await pack(built.take),
          free = await this.og.slot();
        let w;
        try {
          w = await this.og.fork(this.node(a).snap);
          await apply(w, { files: { ...built.files, ...resolve } }, packed);
          let r = { code: 0, out: "", ms: 0 };
          if (check) r = await this.exec(w, check, seconds);
          if (r.late) throw Error("the check ran too long");
          Object.assign(n, { code: r.code, out: r.out, ms: r.ms });
          await this.store(n, w);
          n.status = r.code ? "failed" : check ? "passed" : "ok";
        } catch (e) {
          n.status = "dead";
          n.why = e.message;
        } finally {
          w?.kill();
          free();
        }
      }),
    );
    const good = ns.filter((n) => n.status === "passed" || n.status === "ok"),
      line = (n) =>
        `World ${n.id} "${n.label}": ${n.status}${n.why ? ", " + n.why : ""}${n.out ? "\n" + cut(n.out, 1500) : ""}`,
      head = `Joined world ${a} (${J.changed.a.length} changed files) and world ${b} (${J.changed.b.length} changed files), which split at world ${base}.`,
      where = open.length ? `\n\nThey disagreed here:\n\n${clash}` : "";
    if (good.length === 1) {
      await this.go(good[0].id);
      return `${head} ${check ? "The check passes." : "They did not touch the same lines. That does not prove that they work together, so run your tests."} You are now in world ${good[0].id}.${open.length ? ` ${ns.length} ways to settle ${open.length} conflict${open.length > 1 ? "s" : ""} were tried and only this one passed.` : ""}\n\n${ns.map(line).join("\n")}${where}`;
    }
    if (good.length)
      return `${head} ${good.length} of ${ns.length} ways to settle the conflicts pass the check, so the check cannot decide. Use compare on them, then keep one. You are still in world ${this.at}.\n\n${ns.map(line).join("\n")}${where}`;
    return `${head} ${open.length ? `None of the ${ns.length} ways to settle the conflicts passes the check. Write the file yourself and pass it in resolve.` : "The changes fit together as text, but the check fails. The two changes do not work together."} You are still in world ${this.at}.\n\n${ns.map(line).join("\n")}${where}`;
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
    const got = await this.visit(world, async (w) => {
      const o = {};
      for (const [f] of todo) {
        const b = await bytes(w, f, this.big ? 20 << 20 : 300000);
        if (b === undefined) throw Error(`${f} does not exist in /work of world ${world}`);
        if (b === null) throw Error(`${f} is too large`);
        o[f] = Buffer.from(b, "base64");
      }
      return o;
    });
    const { seen } = this.shared;
    for (const [f, full] of todo)
      if (fs.existsSync(full)) {
        const now = sha(fs.readFileSync(full));
        if (now === sha(got[f]) || overwrite) continue;
        const old = seen.get(root + "|" + f);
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
      seen.set(root + "|" + f, sha(got[f]));
    }
    return `You are now in world ${world}. Written to the project: ${todo.map((x) => x[0]).join(", ")}`;
  }

  // ---- a pull request from a world ----
  async pr({ world, files, title, body, repo, base, draft, project }) {
    await this.ready();
    const n = this.node(world),
      root = this.project(project),
      list = [...new Set(files.map(slash))];
    for (const f of list) if (!this.good(f)) throw Error(`${f} is not a file Odgra sends anywhere`);
    if (!repo) {
      let url = "";
      try {
        url = spawnSync("git", ["-C", root, "remote", "get-url", "origin"], {
          encoding: "utf8",
        }).stdout;
      } catch {}
      repo = repoOf(url);
      if (!repo)
        throw Error("the project has no GitHub remote named origin. Give repo as owner/name");
    }
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw Error("repo must be owner/name");
    const got = await this.visit(world, async (w) => {
      const o = {};
      for (const f of list) {
        const b = await bytes(w, f, 20 << 20);
        if (b === undefined) throw Error(`${f} does not exist in /work of world ${world}`);
        if (b === null) throw Error(`${f} is too large`);
        o[f] = Buffer.from(b, "base64");
      }
      return o;
    });
    // Leaked keys are looked for before anything leaves: by shape here, and by GitGuardian.
    const docs = Object.entries(got)
        .filter(([, b]) => !b.includes(0))
        .map(([filename, b]) => ({ filename, document: b.toString("utf8") })),
      L = (this.lookout ??= new Lookout(this.site)),
      gg = await L.ask("secrets", { files: docs }).catch(() => ({ found: null })),
      found = [...shapes(docs), ...(gg.found || [])].filter(
        (x, i, a) => a.findIndex((y) => y.file === x.file && y.line === x.line) === i,
      );
    if (found.length)
      throw Error(
        `no pull request: these files hold what looks like keys or passwords. Remove them, then try again.\n${found.map((x) => `  ${x.file}${x.line ? ` line ${x.line}` : ""}: ${x.kind}${x.valid ? " (still valid)" : ""}`).join("\n")}`,
      );
    const t = token();
    if (!t)
      throw Error(
        "no GitHub token. Set GITHUB_TOKEN, with Contents and Pull requests write access to the repository, or sign in with gh auth login",
      );
    const steps = [];
    for (let x = n; x; x = this.nodes[x.parent]) steps.unshift(x);
    const story = steps
        .filter((x) => x.parent !== undefined && x.parent !== null)
        .map((x) => `- ${x.label}${x.status === "ok" ? "" : ` (${x.status})`}`)
        .join("\n"),
      text = `${body ? body.trim() + "\n\n" : ""}### How this was made\n\nIn a copy of the project on [Odgra](https://github.com/odgradev/odgra), world ${world}:\n\n${story || "- the files as they were put in"}${n.out && !shapes([{ filename: "output", document: n.out }]).length ? `\n\nLast output there:\n\n\`\`\`\n${cut(n.out, 3000).replace(/\`\`\`/g, "\`\`\u200b\`")}\n\`\`\`` : ""}\n\nChecked for leaked keys${gg.found ? " with GitGuardian and" : ""} by key shapes before sending.`,
      branch = `odgra/${
        String(title)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 40) || "change"
      }-${Date.now().toString(36)}`;
    const r = await new GitHub(t).open({
      repo,
      base,
      branch,
      title,
      body: text,
      files: got,
      draft,
    });
    if (r.same)
      return `Nothing to propose: the files of world ${world} are the same as on ${r.base}.`;
    return `Opened pull request #${r.number} on ${repo}: ${r.url}\nBranch ${r.branch} into ${r.base}, ${list.length} file${list.length > 1 ? "s" : ""}: ${list.join(", ")}. The project on this computer was not changed.`;
  }

  // ---- a crash from Sentry, replayed ----
  async incident({ issue, seconds }) {
    const token = process.env.SENTRY_AUTH_TOKEN;
    if (!token)
      throw Error(
        "no Sentry token. Ask the user to set SENTRY_AUTH_TOKEN, a token with read access to issues and events",
      );
    const S = new Sentry(token, process.env.SENTRY_URL || undefined);
    let ref = issue === undefined ? null : issueOf(issue, process.env.SENTRY_ORG);
    if (issue !== undefined && !ref)
      throw Error("issue must be a link to a Sentry issue or its number");
    if (!ref) {
      const org = process.env.SENTRY_ORG,
        project = process.env.SENTRY_PROJECT;
      if (!org || !project)
        throw Error("give the issue, or set SENTRY_ORG and SENTRY_PROJECT to take the latest one");
      ref = { org, id: await S.latestIssue(org, project) };
    }
    if (!ref.org) throw Error("give a link to the issue, or set SENTRY_ORG");
    const c = await S.crash(ref.org, ref.id),
      head = `Sentry issue ${c.id}: ${c.type}: ${c.value}\nSeen ${c.count} time${c.count > 1 ? "s" : ""}${c.users ? ` by ${c.users} user${c.users > 1 ? "s" : ""}` : ""}, last ${(c.last || "").slice(0, 16).replace("T", " ")}${c.runtime ? `, on ${c.runtime}` : ""}. ${c.link || ""}\n\n${stack(c)}`;
    if (c.platform !== "python")
      return `${head}\n\nOnly Python crashes can be replayed so far. Nothing was changed.`;
    await this.live();
    const pick = await this.visit(this.at, async (w) => {
      await w.call("put", { path: "/odgra/pick.py", body: PICK });
      await w.call("put", { path: "/odgra/frames.json", body: JSON.stringify(c.frames) });
      const r = await w.call("sh", {
        cmd: "python3 /odgra/pick.py < /odgra/frames.json",
        ms: 60000,
      });
      return JSON.parse(r.out.trim().split("\n").at(-1));
    });
    if (!pick.file)
      return `${head}\n\nNo test was written: ${pick.why.join("; ")}. Put the project in first, or reproduce it by hand with the values above.`;
    const t = testFile(c, pick),
      { n, r } = await this.step(`reproduce Sentry issue ${c.id}`, async (w) => {
        await this.write(w, { [t.path]: t.body });
        return this.exec(w, `python3 ${t.path}`, seconds || 60);
      });
    const same = r.code !== 0 && r.out.includes(c.type),
      cut = pick.cut.length
        ? ` Sentry cut the recorded value of ${pick.cut.join(", ")}, so the call may differ from production.`
        : "";
    if (same)
      return `${head}\n\nReproduced in world ${n.id}: ${t.path} calls ${pick.fn} with the recorded arguments and raises ${c.type} again.${cut}\n\nNext: fix the code (fork to try several fixes), with check \`python3 ${t.path}\`. It passes when the bug is gone. Then keep the fix together with ${t.path}, so the crash cannot come back unnoticed.\n\n${t.body}`;
    return `${head}\n\nNot reproduced: in world ${n.id}, ${pick.fn} with the recorded arguments ${r.code === 0 ? "runs without error" : "fails differently"}. The crash depends on something else, such as other state, data or the environment.${cut}\n\n${r.out.slice(-1500)}`;
  }

  // ---- a failed GitHub Actions run, replayed in a world ----
  async ci({ run, repo, seconds, project, fix, tries, pr }) {
    const root = this.project(project),
      git = (...a) =>
        spawnSync("git", ["-C", root, ...a], { encoding: "utf8" }).stdout?.trim() || "";
    repo ||= repoOf(git("remote", "get-url", "origin"));
    if (!repo)
      throw Error("the project has no GitHub remote named origin. Give repo as owner/name");
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw Error("repo must be owner/name");
    const ref = run === undefined ? null : ci.runOf(run);
    if (run !== undefined && !ref)
      throw Error("run must be the number or the link of a workflow run");
    const t = token();
    if (!t) throw Error("no GitHub token. Ask the user to set GITHUB_TOKEN or sign in with gh");
    const gh = new GitHub(t),
      id = ref?.run || (await gh.failedRun(repo, git("rev-parse", "--abbrev-ref", "HEAD"))).id,
      { info, jobs } = await gh.failedJobs(repo, id),
      job = (ref?.job && jobs.find((j) => String(j.id) === ref.job)) || jobs[0];
    const head = `GitHub Actions run ${info.id} "${info.name}" on ${info.head_branch} (${String(info.head_sha).slice(0, 7)}): ${info.conclusion}. ${info.html_url}`;
    if (!job)
      return `${head}\n\nNo job of this run failed${info.status !== "completed" ? "; it is still running" : ""}. Nothing was changed.`;
    const f = ci.failed(await gh.log(repo, job.id)),
      step = job.steps?.find((s) => s.conclusion === "failure")?.name,
      others = jobs.filter((j) => j !== job).map((j) => j.name);
    let text = `${head}\n\nFailed job: ${job.name}${step ? `, step "${step}"` : ""}${others.length ? `\nAlso failed: ${others.join(", ")}` : ""}`;
    if (!f)
      return `${text}\n\nThe log of this job has no step that ran a script. Nothing was changed.`;
    text += `\n${f.error ? `Error: ${f.error}\n` : ""}\nThe step ran:\n${f.command || f.first}\n\nWhat it printed last on GitHub:\n${f.tail.join("\n") || "(nothing)"}`;
    if (f.action)
      return `${text}\n\nThat step is an action (${f.first}), not a script, so it is not replayed here.`;
    if (!ci.runnable(f.command))
      return `${text}\n\nThe script uses \${{ }} expressions that GitHub fills in, so it is not replayed as it is. Replace them and run it with run.`;
    if (!this.big)
      return `${text}\n\nTo replay it, call machine with kind laptop (or cloud), put . and call ci again: the small machine has no Node, npm or internet.`;
    const sha = /^[0-9a-f]{40}$/.exec(git("rev-parse", "HEAD"))?.[0],
      runner = (job.labels || []).find((l) => /windows|macos/i.test(l));
    // the earlier script steps of the job first, as on GitHub; then the one that failed
    const prep = f.before.filter((x) => ci.runnable(x.command)),
      skipped = f.before.length - prep.length,
      env = "export CI=true GITHUB_ACTIONS=true\n";
    let broke = null;
    const { n, r } = await this.step(`replay CI: ${job.name}`, async (w) => {
      for (const x of prep) {
        const p = await this.exec(w, env + x.command, seconds || 300);
        if (p.code !== 0) return (broke = { ...p, step: x.command });
      }
      return this.exec(w, env + f.command, seconds || 300);
    });
    if (broke)
      return `${text}\n\nNot replayed: an earlier step already fails in world ${n.id}, unlike on GitHub:\n${broke.step}\n\n${broke.out.trim().split("\n").slice(-20).join("\n")}\n\nFix the setup with run, then ci again.`;
    const notes = [
      sha &&
        info.head_sha !== sha &&
        `The project is at ${sha.slice(0, 7)}, the run at ${String(info.head_sha).slice(0, 7)}, so the code may differ.`,
      runner && `The job ran on ${runner}; this machine is Ubuntu.`,
      prep.length &&
        `Ran the ${prep.length} earlier script step${prep.length > 1 ? "s" : ""} of the job first.`,
      skipped &&
        `Skipped ${skipped} earlier step${skipped > 1 ? "s" : ""} with \${{ }} expressions.`,
    ].filter(Boolean);
    const out = r.out.trim().split("\n").slice(-30).join("\n");
    if (r.code !== 0) {
      const got = `${text}\n\nReproduced in world ${n.id}: the same script exits with ${r.code}.${notes.length ? " " + notes.join(" ") : ""}\n\n${out}`;
      if (!fix)
        return `${got}\n\nNext: fork with one fix per try and this script as the check, or call ci again with fix. When a world passes, open it as a pull request with pr.`;
      const done = await this.ciFix({
        from: n.id,
        check: env + f.command,
        script: f.command,
        out: r.out,
        tries,
        seconds: seconds || 300,
        pr,
        repo,
        project,
        job: job.name,
      });
      return `${got}\n\n${done}`;
    }
    return `${text}\n\nNot reproduced: in world ${n.id} the script passes (${r.ms} ms).${notes.length ? " " + notes.join(" ") : ""} The failure depends on something this world lacks, such as an earlier step that installs or builds, a secret, a service or the runner itself. Run the earlier steps with run, then ci again.\n\n${out}`;
  }

  // Fixes for a reproduced CI failure: the files the output points at go to the model of the server, every
  // proposal runs in its own world with the failing script as the check, and a second round learns from the first.
  async ciFix({ from, check, script, out, tries, seconds, pr, repo, project, job }) {
    tries = Math.max(1, Math.min(6, tries || 3));
    const last = (s, k) =>
      String(s || "")
        .trim()
        .split("\n")
        .slice(-k)
        .join("\n");
    const files = await this.source(from, ci.named(`${out}\n${script}`));
    if (!Object.keys(files).length)
      return "Not fixed: the output names no file of the project that could be changed. Fork with your own fixes and this script as the check.";
    const changed = (p) =>
        Object.fromEntries(Object.entries(p.files).filter(([f, b]) => b !== files[f])),
      tried = [],
      lines = [`Asked for fixes, reading ${Object.keys(files).join(", ")}.`];
    let win = null;
    for (let round = 1; round <= 2 && !win; round++) {
      let got;
      try {
        got = await this.fixes({ command: script, log: last(out, 120), files, tried, n: tries });
      } catch (e) {
        lines.push(`No fixes in round ${round}: ${e.message}`);
        break;
      }
      const ps = got.proposals,
        first = this.nodes.length;
      await this.fork({
        tries: ps.map((p) => ({ name: p.title, files: changed(p) })),
        check,
        seconds,
      });
      lines.push(
        `\nRound ${round}, ${ps.length} fix${ps.length > 1 ? "es" : ""} from ${got.provider}:`,
      );
      this.nodes.slice(first).forEach((m, i) => {
        m.fix = ps[i];
        lines.push(`  world ${m.id} "${ps[i].title}": ${m.status}${m.why ? ", " + m.why : ""}`);
        if (m.status === "passed") win ??= m;
        else tried.push({ title: ps[i].title, out: last(m.checked || m.out || m.why, 15) });
      });
    }
    if (!win)
      return `${lines.join("\n")}\n\nNot fixed: no proposal made the script pass. The worlds are kept, so their output can be read with compare or run. Nothing was changed.`;
    const edits = changed(win.fix),
      names = Object.keys(edits);
    lines.push(
      `\nFixed in world ${win.id}: ${win.fix.title}. ${win.fix.why}\nChanged ${names.join(", ")}:\n${names.map((f) => ci.sketch(f, files[f], edits[f])).join("\n")}`,
    );
    if (!pr)
      return `${lines.join("\n")}\n\nThe project on this computer was not changed. To send it: ci again with pr, or pr with world ${win.id}.`;
    try {
      const sent = await this.pr({
        world: win.id,
        files: names,
        title: `Fix CI: ${win.fix.title}`,
        body: `${win.fix.why}\n\nThe failing step of "${job}" was replayed in a copy of the project, and this change makes it pass there.`,
        repo,
        project,
        draft: true,
      });
      return `${lines.join("\n")}\n\n${sent}`;
    } catch (e) {
      return `${lines.join("\n")}\n\nNo pull request: ${e.message}`;
    }
  }
  // Text files of a world for the model: the ones named, then the project files they import, eight at most.
  async source(id, names, most = 8) {
    return this.visit(id, async (w) => {
      const o = {},
        read = async (f) => {
          if (f in o || !NAME.test(f) || NEVER.test(f)) return false;
          const b = await bytes(w, f, 60000).catch(() => undefined);
          if (!b) return false;
          const t = Buffer.from(b, "base64");
          if (t.includes(0)) return false;
          o[f] = t.toString("utf8");
          return true;
        };
      for (const f of names) if (Object.keys(o).length < most) await read(f);
      for (const f of Object.keys(o))
        for (const choices of ci.linked(f, o[f]))
          for (const c of choices) {
            if (Object.keys(o).length >= most || c in o) break;
            if (await read(c)) break;
          }
      return o;
    });
  }
  // Every model of the server answers the same failing check at once, each answer runs in its own world,
  // and the check decides. Of the fixes that pass, the smallest change wins; a tie goes to the faster answer.
  async race({ check, files: names, seconds }) {
    seconds ||= 300;
    const { n, r } = await this.step(`race: ${check.split("\n")[0].slice(0, 70)}`, (w) =>
      this.exec(w, check, seconds),
    );
    if (r.code === 0)
      return `The check already passes in world ${n.id} (${r.ms} ms), so there is nothing to race.`;
    const last = r.out.trim().split("\n").slice(-120).join("\n"),
      files = await this.source(
        n.id,
        names?.length
          ? names.map((x) => slash(x).replace(/^\/work\//, ""))
          : ci.named(`${r.out}\n${check}`),
      );
    if (!Object.keys(files).length)
      return `The check fails in world ${n.id} (exit ${r.code}), but its output names no file of the project. Give the files to change in files.`;
    const res = await fetch(`${this.site}/api/race`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: check, log: last, files, n: 1 }),
      signal: AbortSignal.timeout(300000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw Error(j.error || `${this.site} answered ${res.status}`);
    const changed = (p) =>
        Object.fromEntries(Object.entries(p.files).filter(([f, b]) => b !== files[f])),
      size = (p) =>
        Object.entries(changed(p)).reduce(
          (s, [f, b]) => s + ci.sketch(f, files[f], b).split("\n").length - 1,
          0,
        ),
      runners = j.results.filter((x) => x.proposal),
      first = this.nodes.length;
    if (runners.length)
      await this.fork({
        tries: runners.map((x) => ({
          name: `${x.provider}: ${x.proposal.title}`,
          files: changed(x.proposal),
        })),
        check,
        seconds,
      });
    const worlds = this.nodes.slice(first);
    runners.forEach((x, i) => {
      x.world = worlds[i];
      x.passed = worlds[i]?.status === "passed";
      x.size = size(x.proposal);
    });
    const won = runners.filter((x) => x.passed).sort((a, b) => a.size - b.size || a.ms - b.ms)[0];
    let counted = "";
    try {
      const c = await fetch(`${this.site}/api/race/${j.race}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          results: runners.map((x) => ({ provider: x.provider, passed: x.passed })),
          winner: won?.provider ?? null,
        }),
        signal: AbortSignal.timeout(20000),
      });
      if (c.ok) counted = `\nAdded to the stats at ${this.site}/models.`;
    } catch {}
    const sec = (ms) => `${(ms / 1000).toFixed(1)} s`,
      rows = j.results.map((x) =>
        x.proposal
          ? `  ${x.provider.padEnd(11)} answered in ${sec(x.ms).padStart(6)}  world ${x.world.id} ${x.passed ? "passed" : x.world.status}, ${x.size} lines changed: ${x.proposal.title}`
          : `  ${x.provider.padEnd(11)} no usable fix (${x.error})`,
      );
    const head = `The check fails in world ${n.id} (exit ${r.code}). Asked ${j.results.length} models for a fix, reading ${Object.keys(files).join(", ")}.\n\n${rows.join("\n")}\n`;
    if (!won)
      return `${head}\nNobody won: no fix made the check pass. The worlds are kept, so their output can be read with compare or run.${counted}`;
    const edits = changed(won.proposal);
    return `${head}\nWinner: ${won.provider} (${won.model}), world ${won.world.id}. ${won.proposal.why}\n${Object.keys(
      edits,
    )
      .map((f) => ci.sketch(f, files[f], edits[f]))
      .join(
        "\n",
      )}\n\nUse keep with world ${won.world.id} to continue there, or pr to send it.${counted}`;
  }
  async fixes(q) {
    const r = await fetch(`${this.site}/api/fixes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(q),
      signal: AbortSignal.timeout(240000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Error(j.error || `${this.site} answered ${r.status}`);
    if (!j.proposals?.length) throw Error("the model gave no usable fix");
    return j;
  }

  // ---- a web server of a world, shown in the browser ----
  async preview({ world, command, port, stop, share }) {
    if (!this.big)
      throw Error(
        "preview needs the laptop or cloud machine. Call machine with kind laptop or cloud",
      );
    await this.ready();
    this.previews ??= new Map();
    world ??= this.at;
    const old = this.previews.get(world);
    if (stop) {
      if (!old) return `World ${world} is not shown.`;
      old.w.kill();
      this.previews.delete(world);
      this.router?.remove(world);
      return `World ${world} is no longer shown.`;
    }
    if (!command || !port) throw Error("give the command that starts the server, and its port");
    if (!old && this.previews.size >= 4)
      throw Error(
        `worlds ${[...this.previews.keys()].join(", ")} are shown already. Stop one with stop`,
      );
    const n = this.node(world);
    old?.w.kill();
    // A world of its own, so that the server keeps running while work goes on elsewhere.
    const w = await this.og.fork(n.snap);
    try {
      await w.call("put", { path: "/odgra/preview.sh", body: command + "\n" });
      const r = await w.call("sh", {
        ms: 150000,
        cmd: `cd "$(cat /odgra/cwd 2>/dev/null || echo /work)" 2>/dev/null || cd /work; [ -f /odgra/env ] && . /odgra/env; export HOST=0.0.0.0 PORT=${port}; nohup sh /odgra/preview.sh > /odgra/preview.log 2>&1 < /dev/null & i=0; while [ $i -lt 90 ]; do curl -s -o /dev/null --max-time 2 http://127.0.0.1:${port}/ && exit 0; kill -0 $! 2>/dev/null || break; sleep 1; i=$((i+1)); done; tail -c 3000 /odgra/preview.log; exit 1`,
      });
      if (r.code)
        throw Error(`nothing answered on port ${port}. The server said:\n${r.out || "(nothing)"}`);
      const { url, local } = await w.call("expose", { port });
      this.previews.set(world, { w, port });
      if (!local)
        return `World ${world} is shown at ${url} (port ${port}). The address is public but hard to guess; it works until the world stops, at most 40 minutes. Stop it with preview stop.`;
      this.router ??= new Router();
      await this.router.start();
      this.router.add(world, url);
      let pub = null,
        why = "";
      if (share) pub = await this.router.publish().catch((e) => ((why = e.message), null));
      const pick = `/?odgra_world=${world}`,
        others = [...this.previews.keys()].filter((x) => x !== world);
      return `World ${world} is shown at ${this.router.local}${pick} (port ${port}), on this computer only.${pub ? ` Public address: ${pub}${pick}. Anyone with it can open the site until the session ends.` : share ? ` No public address: ${why || "NGROK_AUTHTOKEN is not set"}.` : ""}${others.length ? ` Also shown: worlds ${others.join(", ")}; switch with ?odgra_world=N.` : ""}`;
    } catch (e) {
      w.kill();
      throw e;
    }
  }
  // Screenshots of shown worlds, side by side with how much of each page changed against the first.
  async look({ worlds, path: page = "/", width = 1280, height = 800 }) {
    const shown = [...(this.previews?.keys() || [])];
    if (!shown.length)
      throw Error("no world is shown. Start the web server of each world with preview first");
    worlds = worlds?.length ? worlds : shown;
    for (const w of worlds)
      if (!shown.includes(w)) throw Error(`world ${w} is not shown. Shown: ${shown.join(", ")}`);
    if (!/^\/[\w\-./~%?=&]*$/.test(page))
      throw Error("path must start with / and be a plain URL path");
    if (width < 320 || width > 2560 || height < 320 || height > 4000)
      throw Error("width 320 to 2560, height 320 to 4000");
    const exe = look.chrome();
    if (!exe) throw Error("no Chrome or Edge found on this computer. Set ODGRA_CHROME to its path");
    const shots = [];
    for (const w of worlds) {
      const u = new URL(page, this.router.local);
      u.searchParams.set("odgra_world", w);
      shots.push({ w, png: await look.shot(exe, u.href, { width, height }) });
    }
    const lines = shots.map((x, i) => {
      if (!i) return `World ${x.w}: ${page} at ${width}x${height}, the reference.`;
      const d = look.differ(shots[0].png, x.png);
      return `World ${x.w}: ${d === 0 ? "looks exactly the same" : `differs in ${(d * 100).toFixed(1)}% of the page`}.`;
    });
    return {
      text: `${lines.join("\n")}\nThe screenshots follow in the same order. Taken by ${path.basename(exe)} on this computer; nothing was uploaded.`,
      images: shots.map((x) => ({
        world: x.w,
        data: x.png.toString("base64"),
        mimeType: "image/png",
      })),
    };
  }
  async closePreviews() {
    for (const p of this.previews?.values() || []) p.w.kill();
    this.previews?.clear();
    await this.router?.close();
  }

  // ---- the worst day, and who broke it ----
  async storm({ command, seconds }) {
    if (this.big)
      throw Error(
        "storm needs the small computer. Call machine with kind small, then put the files there",
      );
    await this.live();
    const from = this.node(this.at);
    return weather.report(await weather.storm(this.og, { from: from.snap, command, seconds }));
  }
  async blame({ check, seconds }) {
    await this.ready();
    const steps = [];
    for (let n = this.nodes[this.at]; n; n = this.nodes[n.parent]) if (n.snap) steps.unshift(n);
    const test = async (n) => {
      const r = await this.visit(n.id, (w) => this.exec(w, check, seconds));
      return r.late ? null : r.code === 0;
    };
    const r = await blame(steps, test, Math.max(1, Math.min(4, this.og.maxLive)));
    if (!r.bad) return `No culprit found: ${r.reason}.`;
    const gap = r.between.length
      ? ` The check could not run in between, so ${r.between.map((n) => n.id).join(", ")} are suspects too.`
      : "";
    return `World ${r.bad.id} "${r.bad.label}" broke it. The check passes in world ${r.good.id} and fails from ${r.bad.id} on.${gap} Tested ${r.tested} of ${steps.length} worlds.\n\n${await this.compare({ a: r.good.id, b: r.bad.id })}\n\nYou are still in world ${this.at}. Use rewind with world ${r.good.id} to go back to before it broke.`;
  }

  // Run the tests many times in copies of this world, each with its own hash seed and time zone.
  async flaky({ command, runs, seconds }) {
    await this.live();
    const from = this.at,
      n = Math.max(4, Math.min(40, Math.round(runs || 12))),
      go = (cmd, c) =>
        this.visit(from, (w) => this.exec(w, flaky.env(c) + cmd, seconds)).then(
          (r) => ({ ...c, ...r, tests: flaky.results(r.out) }),
          (e) => ({ ...c, dead: e.message, tests: new Map() }),
        ),
      all = await Promise.all(flaky.conditions(n).map((c) => go(command, c))),
      v = flaky.verdict(all),
      alone = new Map(),
      at = command.lastIndexOf("pytest");
    // A flaky pytest test on its own: the same runner, only that test.
    if (at >= 0 && /\bpytest\b/.test(command))
      for (const x of v.flaky.filter((x) => x.name.includes("::")).slice(0, 3)) {
        const cmd = command.slice(0, at + 6) + " '" + x.name.replace(/'/g, "'\\''") + "'",
          rs = (
            await Promise.all(flaky.conditions(Math.max(4, n >> 1)).map((c) => go(cmd, c)))
          ).filter((r) => !r.dead && !r.late && r.tests.has(x.name));
        if (rs.length)
          alone.set(x.name, {
            failed: rs.filter((r) => !r.tests.get(x.name).ok).length,
            of: rs.length,
          });
      }
    this.note("flaky");
    return `${flaky.report(command, all, v, alone)}\n\nYou are still in world ${this.at}.`;
  }

  // ---- vulnerable packages ----
  good(f) {
    return NAME.test(f) && !NEVER.test(f);
  }
  // A text file of a world, undefined when it is not there.
  async text(w, f) {
    const b = await bytes(w, f, 40 << 20);
    if (b === null) throw Error(`${f} is too large`);
    return b && Buffer.from(b, "base64").toString("utf8");
  }
  async upgrade(a) {
    if (!this.big)
      throw Error(
        "upgrade needs the laptop machine. Call machine with kind laptop, then put the project there",
      );
    return upgrade(this, a);
  }
  async audit(a) {
    return audit(this, a);
  }
  async culprit(a) {
    if (!this.big)
      throw Error(
        "culprit needs the laptop or cloud machine. Call machine with kind laptop, then put the project there",
      );
    return culprit(this, a);
  }
  async runtime(a) {
    if (!this.big)
      throw Error(
        "runtime needs the laptop machine. Call machine with kind laptop, then put the project there",
      );
    return runtime(this, a);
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
  async share({ title, allow_secrets, public: show }) {
    if (this.big) throw Error("only the small computer can become a link");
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
    let listed = "";
    if (show) {
      const r = await fetch(`${this.site}/api/gallery`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + l.token },
          body: JSON.stringify({
            id: l.id,
            key: l.url.split(".").at(-1),
            page: "/computer",
            title: f.meta.title.length >= 3 ? f.meta.title : `computer ${l.id.slice(0, 6)}`,
          }),
        }).catch((e) => ({ ok: false, statusText: e.message })),
        j = r.ok ? await r.json() : null;
      listed = j
        ? ` Listed on ${this.site}${j.path}, where anyone can open it.`
        : ` It could not be listed on ${this.site}/runs (${r.status || r.statusText}); the link itself works.`;
    }
    return `${l.url}\n${(l.bytes / 1048576).toFixed(1)} MB, encrypted, expires ${new Date(l.until).toISOString().slice(0, 10)}. Anyone with the link gets a copy of the whole computer, including its memory.${listed} To delete it, call unshare with id ${l.id}.`;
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
    for (const x in files) this.shared.seen.set(root + "|" + x, sha(files[x])); // the agent has seen this version
    await this.og.load();
    return arena.report(
      await arena.check(this.og, { file: f, files, rivals: rivals || [], calls }),
    );
  }
}
