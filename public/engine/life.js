// A program that cannot die: run it, checkpoint as it goes, and at an error fork the world to try repairs.
import { diffFiles } from "./diff.js";
const now = () => performance.now(),
  size = (d) => Object.values(d || {}).reduce((s, x) => s + x.length, 0);
// Queue of events coming from the program inside a world.
class Ear {
  constructor(w, tap) {
    this.q = [];
    this.w = w;
    w.onev = (e) => {
      tap?.(e);
      if (e.type === "beat") return;
      const i = this.wait?.(e);
      if (!i) this.q.push(e);
    };
  }
  next(types, ms = 60000) {
    const i = this.q.findIndex((e) => types.includes(e.type));
    if (i >= 0) return Promise.resolve(this.q.splice(i, 1)[0]);
    return new Promise((ok, no) => {
      const t =
        ms &&
        setTimeout(() => {
          this.wait = null;
          no(Error("timeout"));
        }, ms);
      this.wait = (e) => {
        if (!types.includes(e.type)) return false;
        clearTimeout(t);
        this.wait = null;
        ok(e);
        return true;
      };
    });
  }
}
const HALT = ["crash", "done", "pick", "dead"];
// The surviving world with the earliest path always wins, no matter which one finishes first.
const before = (a, b) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
};
export class Life extends EventTarget {
  // propose({ files, main, crash, n, tried }, each) -> [{ title, why, files }]
  // It may call each(proposal) early. Those are tried while the others are still being written.
  constructor(
    og,
    {
      files,
      main,
      propose,
      every = 2500,
      width = 8,
      patience = 15000,
      maxHeals = 6,
      maxWorlds = 400,
      limit = 60000,
    },
  ) {
    super();
    Object.assign(this, { og, main, propose, every, width, patience, maxHeals, maxWorlds, limit });
    this.files = files;
    this.nodes = [];
    this.heals = [];
    this.cks = [];
    this.branches = [];
    this.worlds = new Set();
    this.t0 = now();
  }
  emit(type, d) {
    this.dispatchEvent(
      new CustomEvent("event", { detail: { t: Math.round(now() - this.t0), type, ...d } }),
    );
  }
  async enter(snap) {
    const free = await this.og.slot();
    try {
      if (this.stopped) throw Error("stopped");
      const w = await this.og.fork(snap);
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
  async mark(w, tick) {
    const s = await w.call("save");
    this.cks.push({ tick, snap: s.snap, bytes: s.bytes });
    if (this.cks.length > 8) this.cks.splice(1, 1);
    this.emit("checkpoint", { tick, bytes: s.bytes, freeze: Math.round(s.freeze) });
  }
  // A crash as a link: the frozen moment, plus one earlier checkpoint to rewind to.
  crashLink(i = this.heals.length) {
    const h = this.heals[i - 1];
    if (!h?.frozen) throw Error("no crash to share");
    const top = h.crash.units?.at(-1)?.tick ?? h.crash.tick,
      c = h.cks.filter((c) => c.tick < top).at(-1);
    return {
      snaps: [h.frozen, ...(c ? [c.snap] : [])],
      meta: {
        kind: "crash",
        main: this.main,
        files: h.files,
        crash: h.crash,
        ck: c ? { tick: c.tick, take: c.take } : null,
      },
    };
  }
  static fromLink(og, { meta, snaps }, o) {
    const l = new Life(og, { ...o, files: meta.files, main: meta.main });
    l.start = {
      crash: meta.crash,
      frozen: snaps[0],
      cks: meta.ck && snaps[1] ? [{ ...meta.ck, snap: snaps[1] }] : [],
    };
    return l;
  }
  async run() {
    if (this.start) return this.resume(this.start);
    let w = await this.enter();
    try {
      await w.call("write", { files: this.files });
      let ear = this.listen(w);
      await w.call("ctl", { data: { main: this.main, stop: 1 } });
      let e = await ear.next(["stopped", ...HALT]);
      if (e.type === "stopped") {
        await this.mark(w, e.tick);
        await w.call("ctl", { data: { op: "go" } });
        e = null;
      }
      return await this.follow(w, ear, e);
    } finally {
      for (const x of [...this.worlds]) x.kill();
    }
  }
  // A crash from someone's link: open the machine at the moment of the error, repair it and go on.
  async resume({ crash, frozen, cks }) {
    this.cks = cks;
    const w = await this.enter(frozen);
    try {
      return await this.follow(w, this.listen(w), crash);
    } finally {
      for (const x of [...this.worlds]) x.kill();
    }
  }
  pubB(b) {
    this.emit("branch", {
      branch: {
        id: b.id,
        parent: b.parent,
        label: b.label,
        line: b.line,
        status: b.status,
        reason: b.reason,
        out: b.out?.slice(-400),
      },
    });
  }
  // pick(): every option gets its own computer. A failed check() ends a world, and worlds that can no longer win are stopped.
  async search(w0, ear0, e0) {
    const todo = [],
      live = new Set(),
      t = now();
    let win = null,
      made = 0,
      over = false,
      fail,
      done;
    const all = new Promise((ok, no) => {
      done = ok;
      fail = no;
    });
    const split = async (x, e) => {
      const s = await x.w.call("save");
      const kids = e.options.map((label, i) => {
        const b = {
          id: this.branches.length + 1,
          parent: x.b?.id ?? null,
          path: [...(x.b?.path || []), i],
          label,
          line: e.line,
          i,
          from: s.snap,
          tick: e.tick,
          status: "waiting",
        };
        this.branches.push(b);
        made++;
        this.pubB(b);
        return b;
      });
      if (x.b) {
        x.b.status = "split";
        this.pubB(x.b);
      }
      x.b = kids[0];
      todo.push(...kids.slice(1));
      if (made > this.maxWorlds) {
        over = true;
        for (const b of todo.splice(0)) {
          b.status = "skipped";
          this.pubB(b);
        }
      } else todo.sort((a, b) => before(a.path, b.path));
      await take(x);
      pump();
    };
    const take = async (x) => {
      x.b.status = "alive";
      this.pubB(x.b);
      await x.w.call("ctl", { data: { op: "take", i: x.b.i } });
    };
    const prune = () => {
      for (const x of [...live])
        if (x.b && x.b !== win && before(x.b.path, win.path) > 0) {
          x.cut = true;
          x.w?.kill();
        }
      for (const b of todo.splice(0))
        if (before(b.path, win.path) > 0) {
          b.status = "skipped";
          this.pubB(b);
        } else todo.push(b);
    };
    const go = async (x, first) => {
      live.add(x);
      try {
        if (!x.w) {
          x.w = await this.enter(x.b.from);
          if (x.cut) throw Error("cut");
          x.ear = new Ear(x.w);
          await take(x);
        }
        let e = first;
        for (;;) {
          e ??= await x.ear.next(["paused", ...HALT], this.limit);
          if (e.type === "paused") await x.w.call("ctl", { data: { op: "go" } });
          else if (e.type === "pick") await split(x, e);
          else break;
          e = null;
        }
        const b = x.b;
        b.out = e.out;
        b.snap = (await x.w.call("save")).snap;
        b.last = e;
        if (e.type === "done" && !e.code) {
          if (!win || before(b.path, win.path) < 0) {
            if (win) {
              win.status = "survived";
              this.pubB(win);
            }
            win = b;
            b.status = "won";
            prune();
          } else b.status = "survived";
        } else {
          b.status = "dead";
          b.reason =
            e.type === "dead"
              ? e.reason
              : e.type === "crash"
                ? "crashed: " + e.err.trim().split("\n").at(-1).slice(0, 160)
                : (e.err || "exit code " + e.code).trim().split("\n").at(-1).slice(0, 160);
        }
        this.pubB(b);
      } catch (err) {
        if (this.stopped) fail(Error("stopped"));
        else if (x.b) {
          x.b.status = x.cut ? "skipped" : "dead";
          x.b.reason = x.cut
            ? undefined
            : err.message === "timeout"
              ? "took too long"
              : err.message;
          this.pubB(x.b);
        } else fail(err);
      } finally {
        x.w?.kill();
        live.delete(x);
        this.tidy();
        pump();
      }
    };
    const pump = () => {
      if (this.stopped) return fail(Error("stopped"));
      while (todo.length && live.size < this.og.maxLive) go({ b: todo.shift() });
      if (!live.size && !todo.length) done();
    };
    go({ w: w0, ear: ear0 }, e0);
    await all;
    this.emit("picked", {
      winner: win?.id ?? null,
      worlds: made,
      over,
      ms: Math.round(now() - t),
      choices: win ? this.trail(win).map((b) => b.label) : [],
    });
    if (win) return { w: null, e: win.last, snap: win.snap };
    const c = this.branches
      .filter((b) => b.last?.type === "crash" && b.snap)
      .sort((a, b) => before(a.path, b.path))[0];
    if (!c)
      return {
        e: {
          type: "done",
          code: 1,
          out: "",
          err: over
            ? `no world survived in the first ${made} tried`
            : "every world failed its check",
        },
      };
    this.cks.push({ tick: c.tick, snap: c.from, take: c.i });
    const w = await this.enter(c.snap);
    // Nobody survived, but this one died of an error, which can be repaired.
    return { w, ear: this.listen(w), e: c.last };
  }
  trail(b) {
    const p = [];
    while (b) {
      p.unshift(b);
      b = this.branches[b.parent - 1];
    }
    return p;
  }
  tidy() {
    const d = this.branches.filter(
      (b) => b.snap && b.status === "dead" && b.last?.type !== "crash",
    );
    for (const b of d.slice(0, -24)) b.snap = null;
  }
  async follow(w, ear, e) {
    for (;;) {
      e ??= await this.drive(w, ear);
      let snap;
      if (e.type === "pick") {
        ({ w, ear, e, snap } = await this.search(w, ear, e));
        if (e.type !== "done") continue;
      }
      if (e.type === "dead") e = { ...e, type: "done", code: 1, err: "check failed: " + e.reason };
      if (e.type === "done") {
        this.final = snap || (w && !w.dead ? (await w.call("save")).snap : null);
        this.result = { ...e, heals: this.heals, files: this.files };
        this.emit("end", {
          code: e.code,
          err: e.err,
          out: e.out,
          sha: e.sha,
          heals: this.heals.length,
          tick: e.tick,
          redone: this.heals.reduce((s, h) => s + h.redone, 0),
        });
        return this.result;
      }
      if (this.heals.length >= this.maxHeals) throw Error("too many crashes");
      ({ w, ear, e } = await this.heal(w, ear, e));
      if (!w) {
        this.emit("end", { code: 1, err: "no world survived the crash", heals: this.heals.length });
        return (this.result = {
          code: 1,
          err: "no world survived the crash",
          heals: this.heals,
          files: this.files,
        });
      }
    }
  }
  // The user prefers another future: reopen it from the same frozen moment with the chosen repair.
  async choose(id) {
    const n = this.nodes.find((x) => x.id === id),
      h = this.heals[n.heal - 1];
    if (!h?.frozen || !n.plan.ok) throw Error("this world cannot be reopened");
    this.stopped = false;
    this.heals.length = n.heal;
    this.cks = h.cks.slice();
    try {
      await this.attempt(n, h.crash, h.frozen);
      if (n.status === "dead") throw Error(n.reason);
      for (const m of this.nodes)
        if (m.heal === n.heal && m.status === "won") {
          m.status = "survived";
          this.pub(m);
        }
      n.status = "won";
      this.pub(n);
      this.files = n.files;
      h.winner = id;
      h.redone = n.redone;
      h.contested = false;
      this.cks = this.cks.filter((c) => c.tick < n.plan.tick);
      this.emit("chosen", { winner: id, tick: h.tick, value: n.value });
      return await this.follow(n.world, n.ear, n.last);
    } finally {
      for (const x of [...this.worlds]) x.kill();
    }
  }
  listen(w) {
    return new Ear(w, (e) => {
      if (e.type === "beat") this.emit("beat", { tick: e.tick, out: e.out });
    });
  }
  // Run with regular checkpoints until an error or the end.
  async drive(w, ear) {
    for (;;) {
      let e;
      try {
        e = await ear.next(HALT, this.every);
      } catch {
        if (w.dead) throw Error("stopped");
        await w.call("pause");
        e = await ear.next(["paused", ...HALT], 0);
      }
      if (e.type !== "paused") return e;
      await this.mark(w, e.tick);
      await w.call("ctl", { data: { op: "go" } });
    }
  }
  async heal(w, ear, crash) {
    const t = now(),
      files0 = this.files,
      h = { tick: crash.tick, err: crash.err, nodes: [], redone: 0 };
    this.heals.push(h);
    this.emit("crash", {
      tick: crash.tick,
      unit: crash.unit,
      err: crash.err,
      locals: crash.locals,
      out: crash.out,
    });
    const frozen = await w.call("save");
    Object.assign(h, { crash, files: files0, frozen: frozen.snap, cks: this.cks.slice() });
    this.emit("frozen", { tick: crash.tick, bytes: frozen.bytes });
    for (let round = 0; round < 2; round++) {
      this.emit("think", { round });
      const tried = this.nodes
        .filter((n) => n.heal === this.heals.length)
        .map((n) => ({ title: n.title, reason: n.reason || n.status, diff: n.diff }));
      if (w.dead) {
        w = await this.enter(frozen.snap);
        ear = this.listen(w);
      }
      const ns = [],
        jobs = [];
      let early = 0,
        line = Promise.resolve();
      // The frozen program itself plans each repair, one at a time. Good ones start right away.
      const take = (p) => {
        line = line.then(async () => {
          await w.call("ctl", { data: { op: "plan", list: [p.files] } });
          const [plan] = (await ear.next(["plan"])).plans,
            n = {
              id: this.nodes.length + 1,
              heal: this.heals.length,
              title: p.title,
              why: p.why,
              files: p.files,
              diff: diffFiles(files0, p.files),
              plan,
              status: plan.ok ? "waiting" : "dead",
              reason: plan.reason,
            };
          this.nodes.push(n);
          ns.push(n);
          this.pub(n);
          if (plan.ok) jobs.push(this.attempt(n, crash, frozen.snap));
        });
        line.catch(() => {});
      };
      const ask = {
        files: files0,
        main: this.main,
        crash: {
          err: crash.err,
          locals: crash.locals,
          samples: crash.samples,
          out: crash.out,
          tick: crash.tick,
          unit: crash.unit,
        },
        n: this.width,
        tried,
      };
      try {
        const ps = await this.propose(ask, (p) => {
          this.emit("idea", { n: ++early, title: p.title });
          take(p);
        });
        this.emit("ideas", { count: ps.length, model: ps.model });
        if (!early) ps.forEach(take);
      } catch (e) {
        if (!early) throw e;
      }
      await line;
      w.kill();
      await Promise.all(jobs);
      const win = this.judge(ns, crash);
      for (const n of ns) if (n !== win) n.world?.kill();
      if (win) {
        Object.assign(h, {
          winner: win.id,
          ms: Math.round(now() - t),
          redone: win.redone,
          contested: win.contested,
          groups: win.groups,
        });
        this.files = win.files;
        this.cks = this.cks.filter((c) => c.tick < win.plan.tick);
        this.emit("healed", {
          winner: win.id,
          tick: crash.tick,
          value: win.value,
          redone: win.redone,
          contested: win.contested,
          groups: win.groups,
          ms: h.ms,
        });
        return { w: win.world, ear: win.ear, e: win.last };
      }
    }
    return {};
  }
  pub(n) {
    this.emit("node", {
      node: {
        id: n.id,
        heal: n.heal,
        title: n.title,
        why: n.why,
        diff: n.diff,
        status: n.status,
        reason: n.reason,
        value: n.value,
        tick: n.tick,
        mode: n.mode,
        redone: n.redone,
        past: n.past,
        out: n.last?.out?.slice(-400),
      },
    });
  }
  async attempt(n, crash, frozen) {
    let w;
    try {
      const { tick, body, clean, unit } = n.plan;
      let ear;
      if (clean) {
        n.mode = "in place";
        n.redone = crash.tick - tick;
        w = await this.enter(frozen);
        n.status = "alive";
        this.pub(n);
        ear = this.listen(w);
        await w.call("ctl", { data: { op: "retry", files: n.files, body, tick } });
      } else {
        // data already changed: rewind to a checkpoint and replay up to just before the failing unit
        const c =
          this.cks.filter((c) => c.tick < tick).at(-1) ||
          this.cks.find((c) => c.tick <= tick && c.take === undefined);
        if (!c) throw Error("no checkpoint before the crash");
        n.mode = "rewound";
        n.redone = crash.tick - c.tick;
        w = await this.enter(c.snap);
        n.status = "alive";
        this.pub(n);
        ear = this.listen(w);
        if (c.tick < tick) {
          await w.call("ctl", {
            data:
              c.take === undefined
                ? { op: "go", stop: tick }
                : { op: "take", i: c.take, stop: tick },
          });
          const s = await ear.next(["stopped", "crash", "done"], 30000);
          if (s.type !== "stopped" || s.unit !== unit)
            throw Error("the past did not replay the same way");
        }
        await w.call("ctl", { data: { op: "apply", files: n.files, body } });
      }
      const a = await ear.next(["applied"], 20000);
      if (!a.ok) throw Error(a.reason);
      n.past = a.past;
      if (!clean) await w.call("ctl", { data: { op: "go" } });
      n.world = w;
      n.ear = ear;
      try {
        n.last = await ear.next(HALT, this.patience);
      } catch {
        if (w.dead) throw Error("stopped");
      }
      const v = ear.q.find((e) => e.type === "healed");
      if (v) {
        n.value = v.value;
        ear.q.splice(ear.q.indexOf(v), 1);
      }
      n.tick = n.last?.tick ?? null;
      n.status = "tested";
      if (
        (n.last?.type === "crash" && n.last.tick <= crash.tick + 1) ||
        n.last?.type === "dead" ||
        (n.last?.type === "done" && n.last.code)
      ) {
        n.status = "dead";
        n.reason =
          "crashed again: " +
          (n.last.err || n.last.reason || "").trim().split("\n").at(-1).slice(0, 160);
      }
    } catch (e) {
      n.status = "dead";
      n.reason = e.message;
      w?.kill();
    }
    this.pub(n);
  }
  judge(ns) {
    const ok = ns.filter((n) => n.status === "tested");
    for (const n of ok) if (n.past?.length) n.reason = `changes ${n.past.length} earlier answers`;
    const good = ok.some((n) => !n.past?.length) ? ok.filter((n) => !n.past?.length) : ok,
      G = new Map();
    for (const n of good) {
      const k = n.last?.type === "done" ? "out:" + n.last.sha : "val:" + n.value;
      (G.get(k) || G.set(k, []).get(k)).push(n);
    }
    const gs = [...G.values()].sort(
        (a, b) => b.length - a.length || size(a[0].diff) - size(b[0].diff),
      ),
      win = gs[0]?.sort((a, b) => size(a.diff) - size(b.diff) || a.redone - b.redone)[0];
    for (const n of ns) {
      if (n.status !== "tested") continue;
      n.status = n === win ? "won" : good.includes(n) ? "survived" : "dead";
      this.pub(n);
    }
    if (win) {
      win.contested = gs.length > 1;
      win.groups = gs.map((g) => ({
        nodes: g.map((n) => n.id),
        value: g[0].value,
        out: g[0].last?.out?.slice(-300),
      }));
    }
    return win;
  }
  stop() {
    this.stopped = true;
    for (const w of [...this.worlds]) w.kill();
  }
}
