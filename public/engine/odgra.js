// The tree of worlds: fork a Linux computer, test a repair in each copy, keep the one that survives.
import { indexBase } from "./snapshot.js";
import { mutants, suspects } from "./mutate.js";
import { diffFiles } from "./diff.js";

export class World {
  constructor() {
    this.w = new Worker(new URL("./world.js", import.meta.url), { type: "module" });
    this.p = new Map();
    this.n = 0;
    this.dead = false;
    this.w.onmessage = ({ data: d }) => {
      if (d.tty !== undefined)
        return this.ontty ? this.ontty(d.tty) : (this.early ??= []).push(d.tty);
      if (d.ev) return this.onev?.(d.ev);
      const q = this.p.get(d.id);
      if (!q) return;
      this.p.delete(d.id);
      d.e ? q.no(Error(d.e)) : q.ok(d.r);
    };
    this.w.onerror = (e) => this.fail(Error(e.message || "world crashed"));
  }
  fail(e) {
    for (const q of this.p.values()) q.no(e);
    this.p.clear();
  }
  call(op, args) {
    return this.dead
      ? Promise.reject(Error("world is dead"))
      : new Promise((ok, no) => {
          this.p.set(++this.n, { ok, no });
          this.w.postMessage({ id: this.n, op, args });
        });
  }
  kill() {
    if (this.dead) return;
    this.dead = true;
    this.w.terminate();
    this.fail(Error("world is dead"));
  }
}

export class Odgra {
  constructor({ maxLive } = {}) {
    const c = navigator.hardwareConcurrency || 4,
      m = navigator.deviceMemory || 4;
    this.maxLive =
      maxLive ||
      Math.max(1, Math.min(8, Math.floor(c / 2), m >= 8 ? (c >= 16 ? 8 : 4) : m >= 4 ? 2 : 1));
    this.live = 0;
    this.q = [];
  }
  get(f) {
    if (!self.crossOriginIsolated) throw Error("page is not cross-origin isolated");
    return fetch("/vm/" + f);
  }
  load(onProgress = () => {}, id) {
    if (id && this.meta && this.meta.id !== id)
      return Promise.reject(Error("this link needs another Linux version, reload the page"));
    return (this.loading ??= (async () => {
      const m = (this.meta = await (async () => {
        let r = await this.get("base.json"),
          j = await r.json();
        if (!id || j.id === id) return j;
        r = await this.get(`base-${id}.json`);
        if (!r.ok)
          throw Error("this link was made with a Linux version that is no longer available");
        return r.json();
      })());
      let got = 0;
      const part = async (f) => {
        const r = await this.get(f);
        if (!r.ok) throw Error("vm download " + r.status);
        const c = [];
        for await (const x of r.body) {
          c.push(x);
          got += x.length;
          onProgress(got / m.gz);
        }
        return c;
      };
      const z = new Blob((await Promise.all(m.parts.map(part))).flat())
        .stream()
        .pipeThrough(new DecompressionStream("gzip"));
      const sab = new SharedArrayBuffer(m.bytes),
        u = new Uint8Array(sab);
      let o = 0;
      for await (const x of z) {
        u.set(x, o);
        o += x.length;
      }
      if (o !== m.bytes) throw Error("vm image is damaged");
      this.base = indexBase(sab);
      return m;
    })());
  }
  async slot() {
    if (this.live >= this.maxLive) await new Promise((r) => this.q.push(r));
    else this.live++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const n = this.q.shift();
      n ? n() : this.live--;
    };
  }
  async fork(snap, raw) {
    await this.load();
    const w = new World();
    try {
      w.forkStat = await w.call("fork", { base: this.base, snap, raw });
      return w;
    } catch (e) {
      w.kill();
      throw e;
    }
  }
  run(o) {
    return new Run(this, o);
  }
}

const score = (r) => r.tests.filter((t) => t.ok).length;
export class Run extends EventTarget {
  // propose({ node, files, test, tests, suspects, tried, n, instruction }, each) -> [{ title, why, files }]
  // It may call each(proposal) early. Those are tested while the others are still being written.
  constructor(og, { files, test, propose, snapBudget = 384 << 20 }) {
    super();
    Object.assign(this, { og, test, propose, snapBudget });
    this.source = files;
    this.nodes = new Map();
    this.n = 0;
    this.stopped = false;
    this.worlds = new Set();
    this.maxTotal = 0;
    this.t0 = performance.now();
    this.stats = { forks: 0, screened: 0, ai: 0 };
  }
  emit(type, data) {
    const e = { t: Math.round(performance.now() - this.t0), type, ...data };
    this.dispatchEvent(new CustomEvent("event", { detail: e }));
    return e;
  }
  pub(n) {
    this.emit("node", {
      node: {
        id: n.id,
        parent: n.parent,
        depth: n.depth,
        title: n.title,
        why: n.why,
        source: n.source,
        status: n.status,
        passed: n.passed,
        total: n.total,
        tests: n.tests?.map(({ lines, ...t }) => t),
        diff: n.diff,
        ms: n.ms,
        snapBytes: n.snapBytes,
      },
    });
  }
  add(parent, p) {
    const n = {
      id: this.n++,
      parent: parent?.id ?? null,
      depth: parent ? parent.depth + 1 : 0,
      title: p.title,
      why: p.why,
      source: p.source,
      files: p.files,
      status: "waiting",
      diff: parent ? diffFiles(parent.files, p.files) : {},
    };
    this.nodes.set(n.id, n);
    this.pub(n);
    return n;
  }
  async enter(snap) {
    const free = await this.og.slot();
    if (this.stopped) {
      free();
      throw Error("stopped");
    }
    try {
      const w = await this.og.fork(snap);
      this.stats.forks++;
      this.worlds.add(w);
      const k = w.kill.bind(w);
      w.kill = () => {
        if (!w.dead) {
          k();
          this.worlds.delete(w);
          free();
        }
      };
      if (this.stopped) {
        w.kill();
        throw Error("stopped");
      }
      return w;
    } catch (e) {
      free();
      throw e;
    }
  }
  // A live world at this node's checkpoint. If the snapshot was dropped, it is rebuilt from the files.
  async base(node) {
    const w = await this.enter(node.snap);
    try {
      if (!node.snap) await w.call("write", { files: { ...node.files, ...this.test } });
      return w;
    } catch (e) {
      w.kill();
      throw e;
    }
  }
  get testFile() {
    return Object.keys(this.test)[0];
  }
  judge(n, r) {
    n.tests = r.tests;
    n.passed = score(r);
    n.total = r.tests.length;
    n.crash = r.crash;
    this.maxTotal = Math.max(this.maxTotal, n.total);
    n.ok = n.total > 0 && n.passed === n.total && n.total >= this.maxTotal && !r.timeout;
  }
  keep(n, s) {
    n.snap = s.snap;
    n.snapBytes = s.bytes;
    let sum = 0;
    const all = [...this.nodes.values()].filter((x) => x.snap);
    for (const x of all) sum += x.snapBytes;
    for (const x of all.sort(
      (a, b) => (a.status === "dead" ? 0 : 1) - (b.status === "dead" ? 0 : 1) || a.id - b.id,
    )) {
      if (sum <= this.snapBudget) break;
      if (x === n) continue;
      sum -= x.snapBytes;
      x.snap = null;
    }
  }
  async start() {
    const root = this.add(null, { title: "origin", source: "user", files: this.source });
    root.status = "alive";
    this.pub(root);
    const w = await this.enter();
    try {
      const t = performance.now();
      await w.call("write", { files: { ...root.files, ...this.test } });
      this.judge(root, await w.call("test", { test: this.testFile }));
      this.keep(root, await w.call("save"));
      root.ms = Math.round(performance.now() - t);
    } finally {
      w.kill();
    }
    root.status = root.ok ? "won" : "survived";
    this.pub(root);
    return root;
  }
  async live(parent, node) {
    let w;
    try {
      w = await this.base(parent);
      node.status = "alive";
      this.pub(node);
      const t = performance.now();
      const ch = Object.fromEntries(
        Object.entries(node.files).filter(([f, b]) => parent.files[f] !== b),
      );
      await w.call("write", { files: { ...ch, ...this.test } });
      this.judge(node, await w.call("test", { test: this.testFile }));
      this.keep(node, await w.call("save"));
      node.ms = Math.round(performance.now() - t);
      node.status = node.ok ? "survived" : "tested";
    } catch (e) {
      node.status = this.stopped ? "stopped" : "dead";
      node.error = e.message;
      node.passed ??= 0;
    } finally {
      w?.kill();
    }
    this.pub(node);
    return node;
  }
  // Scouts: screen many small edits in a few worlds. Only edits that help get a world of their own.
  async screen(parent, { limit = 160, ms = 25000 } = {}) {
    const it = mutants(parent.files, parent.tests),
      good = [],
      end = performance.now() + ms;
    let n = 0,
      won = 0;
    await Promise.all(
      Array.from({ length: Math.min(2, this.og.maxLive) }, async () => {
        let w;
        try {
          w = await this.base(parent);
          while (!this.stopped && n < limit && won < 4 && performance.now() < end) {
            const b = [];
            for (let x; b.length < 3 && !(x = it.next()).done;) b.push(x.value);
            if (!b.length) break;
            n += b.length;
            const batch = b.map((m, id) => ({ id, files: m.files }));
            const r = await w.call("test", {
              test: this.testFile,
              batch,
              restore: parent.files,
              quick: true,
              need: parent.passed + 1,
              timeout: 0.7,
              total: 25,
            });
            for (const x of r.tests)
              if (x.passed > parent.passed) {
                good.push({ ...b[x.id], s: x.passed });
                if (x.passed === x.total && x.total >= this.maxTotal) won++;
              }
          }
        } catch (e) {
          if (!this.stopped) this.emit("log", { text: "scout lost: " + e.message });
        } finally {
          w?.kill();
        }
      }),
    );
    this.stats.screened += n;
    this.emit("screen", { parent: parent.id, screened: n, promising: good.length });
    return good.sort((a, b) => b.s - a.s);
  }
  async grow(parent, proposals) {
    const ns = proposals.map((p) => this.add(parent, p));
    await Promise.all(ns.map((n) => this.live(parent, n)));
    return ns;
  }
  async ideas(node, n, instruction, each) {
    if (!this.propose) return [];
    const tried = [...this.nodes.values()]
      .filter((x) => x.parent === node.id)
      .map((x) => ({ title: x.title, passed: x.passed, total: x.total, diff: x.diff }));
    this.emit("think", { node: node.id });
    this.stats.ai++;
    const ask = {
      node: node.id,
      files: node.files,
      test: this.test,
      tests: node.tests.map(({ lines, ...t }) => t),
      suspects: suspects(node.tests).slice(0, 12),
      tried,
      n,
      instruction,
    };
    let early = 0;
    const r = await this.propose(ask, (p) => {
      this.emit("idea", { node: node.id, n: ++early, title: p.title });
      each({ ...p, source: "ai" });
    });
    this.emit("ideas", { node: node.id, count: r.length, model: r.model });
    return r.map((p) => ({ ...p, source: "ai", model: r.model }));
  }
  // Two repairs can pass every test and still behave differently. A duel looks for the input that tells them apart.
  async duel(nodes) {
    const u = [];
    for (const n of nodes)
      if (!u.some((x) => JSON.stringify(x.files) === JSON.stringify(n.files))) u.push(n);
    if (u.length < 2) return null;
    const w = await this.enter();
    try {
      const r = await w.call("test", {
        variants: u.slice(0, 8).map((n) => ({ id: n.id, files: n.files })),
        test: this.test,
        timeout: 1.5,
        total: 45,
      });
      const d = r.tests.find((x) => x.duel)?.duel ?? null;
      this.emit("duel", { nodes: u.map((n) => n.id), ...(d ?? { error: "duel did not finish" }) });
      return d;
    } finally {
      w.kill();
    }
  }
  // The user says what one input should give. Worlds that answer differently are out.
  async answer(question, value) {
    const a = question.answers.find((x) => x.value === value),
      out = question.answers.filter((x) => x !== a).flatMap((x) => x.nodes);
    for (const id of out) {
      const n = this.nodes.get(id);
      n.ok = false;
      n.status = "dead";
      n.killedBy = `${question.fn}${question.args} should be ${value}`;
      this.pub(n);
    }
    if (!/^(raises |timeout$)/.test(value)) {
      const t = this.testFile;
      this.answers = (this.answers || 0) + 1;
      this.test = {
        [t]:
          this.test[t].trimEnd() +
          `\n\ndef test_answer_${this.answers}():\n    from ${question.module} import ${question.fn}\n    assert ${question.fn}(*${question.args}) == ${value}\n`,
      };
    }
    this.emit("answer", { fn: question.fn, args: question.args, value, killed: out });
    const left = [...this.nodes.values()].filter((n) => n.ok);
    return this.finish(
      left.length ? (await this.pick(left, this.nodes.get(left[0].parent), 2)).win : null,
    );
  }
  async pick(nodes, parent, beam) {
    const oks = nodes.filter((n) => n.ok).sort((a, b) => size(a) - size(b) || a.id - b.id),
      win = oks[0];
    this.questions = [];
    if (oks.length > 1) {
      try {
        this.questions = (await this.duel(oks))?.questions ?? [];
      } catch (e) {
        if (!this.stopped) this.emit("log", { text: "duel failed: " + e.message });
      }
    }
    const alive = win
      ? []
      : nodes
          .filter((n) => n.status === "tested" && n.passed > parent.passed)
          .sort((a, b) => b.passed - a.passed || size(a) - size(b))
          .slice(0, beam);
    for (const n of nodes) {
      if (n.status === "dead" || n.status === "stopped") continue;
      n.status = n === win ? "won" : n.ok || alive.includes(n) ? "survived" : "dead";
      this.pub(n);
    }
    return { win, alive };
  }
  async evolve({ from, width = 8, depth = 4, beam = 2, mode = "auto", instruction } = {}) {
    let front = [from ?? this.nodes.get(0)];
    if (front[0].ok && !instruction) return this.finish(front[0]);
    for (let d = 0; d < depth && !this.stopped; d++) {
      const gen = [];
      let win;
      for (const p of front) {
        let got = [];
        if (mode !== "ai" && !instruction) {
          got = await this.screen(p);
          if (got.length) {
            const ns = await this.grow(p, got.slice(0, width)),
              r = await this.pick(ns, p, beam);
            if (r.win) {
              win = r.win;
              break;
            }
            gen.push(...r.alive);
          }
        }
        if (mode !== "mutation" && !this.stopped && this.propose) {
          try {
            const going = [];
            let ps = [];
            try {
              ps = await this.ideas(
                p,
                Math.max(2, Math.ceil(width / front.length)),
                d ? undefined : instruction,
                (x) => going.push(this.grow(p, [x])),
              );
            } catch (e) {
              if (!going.length) throw e;
            }
            if (!going.length) going.push(this.grow(p, ps));
            const ns = (await Promise.all(going)).flat(),
              r = await this.pick(ns, p, beam);
            if (r.win) {
              win = r.win;
              break;
            }
            gen.push(...r.alive);
          } catch (e) {
            this.emit("log", { text: "ideas failed: " + e.message });
          }
        }
      }
      if (win) return this.finish(win);
      const nx = gen.sort((a, b) => b.passed - a.passed).slice(0, beam);
      if (nx.length) front = nx;
      else if (mode === "mutation" || !this.propose) break;
    }
    return this.finish(null);
  }
  finish(win) {
    this.emit("end", {
      contested: !!(win && this.questions?.length),
      questions: win ? this.questions : [],
      winner: win?.id ?? null,
      path: win ? this.path(win) : [],
      stats: this.stats,
      reason: win ? "passed" : this.stopped ? "stopped" : "no world passed",
    });
    return win;
  }
  path(n) {
    const p = [];
    while (n) {
      p.unshift(n.id);
      n = this.nodes.get(n.parent);
    }
    return p;
  }
  branch(id, o = {}) {
    const from = this.nodes.get(id);
    if (!from?.tests) throw Error("no checkpoint");
    this.stopped = false;
    return this.evolve({ ...o, from });
  }
  // Go back: a live world at this node, for the terminal.
  async open(id) {
    const n = this.nodes.get(id);
    if (!n?.tests) throw Error("no checkpoint");
    return this.base(n);
  }
  // Turn work done by hand in the terminal into a new branch.
  async adopt(w, id, title = "by hand") {
    await w.call("tty", { on: false });
    const p = this.nodes.get(id),
      files = {};
    for (const f of Object.keys(p.files)) {
      const r = await w.call("sh", { cmd: `base64 /work/${f}` });
      files[f] = r.code
        ? ""
        : new TextDecoder().decode(
            Uint8Array.from(atob(r.out.replace(/\s/g, "")), (c) => c.charCodeAt(0)),
          );
    }
    const n = this.add(p, { title, source: "user", files });
    n.status = "alive";
    await w.call("write", { files: this.test });
    this.judge(n, await w.call("test", { test: this.testFile }));
    this.keep(n, await w.call("save"));
    n.status = n.ok ? "won" : "survived";
    this.pub(n);
    return n;
  }
  compare(a, b) {
    const A = this.nodes.get(a),
      B = this.nodes.get(b),
      k = new Map(A.tests.map((t) => [t.name, t.ok]));
    return {
      files: diffFiles(A.files, B.files),
      tests: B.tests
        .filter((t) => k.get(t.name) !== t.ok)
        .map((t) => ({ name: t.name, a: k.get(t.name) ?? null, b: t.ok })),
    };
  }
  stop() {
    this.stopped = true;
    for (const w of [...this.worlds]) w.kill();
  }
}
const size = (n) => Object.values(n.diff || {}).reduce((s, d) => s + d.length, 0);
