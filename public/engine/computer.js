import { blame } from "./blame.js";
import { gather, apply } from "./files.js";
import { build, choices, WORDS } from "./merge.js";

const passes = async (w, cmd) =>
  (await w.call("sh", { cmd: `(${cmd}\n) </dev/null >/dev/null 2>&1`, ms: 60000 })).code === 0;

// A computer with undo: every command is a step with a checkpoint, and typing after going back starts a branch.
export class Computer extends EventTarget {
  constructor(og, { budget = 384 << 20 } = {}) {
    super();
    Object.assign(this, { og, budget });
    this.steps = [];
    this.at = null;
    this.screen = "";
    this.chain = Promise.resolve();
  }
  tell() {
    this.dispatchEvent(new Event("change"));
  }
  lock(f) {
    const p = this.chain.then(() => {
      if (this.closed) throw Error("computer is closed");
      return f();
    });
    this.chain = p.catch(() => {});
    return p;
  }
  // tty: this checkpoint already has an open terminal, maybe with a program running in it
  open({ snap = null, tty = false, screen = "", files } = {}) {
    return this.lock(async () => {
      this.steps = [{ id: 0, parent: null, label: "start", tty }];
      this.at = 0;
      await this.enter(snap, tty, screen, files);
      this.tell();
    });
  }
  async enter(snap, tty, screen, files) {
    this.w?.kill();
    this.w = null;
    const free = await this.og.slot();
    let w;
    try {
      w = await this.og.fork(snap, tty);
    } catch (e) {
      free();
      throw e;
    }
    const k = w.kill.bind(w);
    w.kill = () => {
      if (!w.dead) {
        k();
        free();
      }
    };
    if (this.closed) {
      w.kill();
      throw Error("computer is closed");
    }
    this.w = w;
    this.screen = screen;
    const dec = new TextDecoder();
    w.ontty = (d) => {
      if (this.w !== w) return;
      this.show(
        dec.decode(
          Uint8Array.from(d, (c) => c.charCodeAt(0)),
          { stream: true },
        ),
      );
    };
    for (const d of (w.early || []).splice(0)) w.ontty(d);
    if (files) await w.call("write", { files });
    await w.call("tty", { on: true, resume: tty });
  }
  show(d) {
    let s = this.screen;
    for (const p of d.replace(/\r|\x07|\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/(\x08)/))
      s = p === "\x08" ? s.slice(0, -1) : s + p;
    this.screen = s.slice(-20000);
    this.dispatchEvent(new Event("screen"));
  }
  step(id = this.at) {
    return this.steps.find((s) => s.id === id);
  }
  // Save the current state before leaving it. Oldest checkpoints go first when over budget.
  async keep() {
    const s = this.step();
    if (s.snap) return s;
    const r = await this.w.call("save");
    Object.assign(s, { snap: r.snap, bytes: r.bytes, screen: this.screen, tty: true });
    let sum = this.steps.reduce((n, x) => n + (x.snap ? x.bytes : 0), 0);
    for (const x of this.steps) {
      if (sum <= this.budget) break;
      if (!x.snap || x === s || x.id === 0) continue;
      sum -= x.bytes;
      x.snap = null;
      x.gone = true;
    }
    return s;
  }
  exec(line) {
    return this.lock(async () => {
      await this.keep();
      const s = { id: this.steps.length, parent: this.at, label: line };
      this.steps.push(s);
      this.at = s.id;
      await this.w.call("input", { data: line + "\n" });
      this.tell();
      return s.id;
    });
  }
  // Ctrl+C and the like. Not a step.
  key(data) {
    return this.w?.call("input", { data });
  }
  go(id) {
    return this.lock(async () => {
      const s = this.step(id);
      if (!s || id === this.at) return 0;
      if (!s.snap) throw Error("this step is no longer stored");
      await this.keep();
      const t = performance.now();
      await this.enter(s.snap, true, s.screen);
      this.at = id;
      this.tell();
      return Math.round(performance.now() - t);
    });
  }
  undo() {
    const p = this.step()?.parent;
    return p === null || p === undefined ? Promise.resolve(0) : this.go(p);
  }
  // Run something in a throwaway copy of a step. Fails when a program owns the terminal: there is no shell to ask.
  async visit(s, f) {
    const free = await this.og.slot();
    let w;
    try {
      w = await this.og.fork(s.snap, s.tty);
      if (s.tty)
        try {
          await w.call("sh", { cmd: "stty -echo; PS1=", ms: 5000 });
        } catch {
          throw Error(`step ${s.id} has a program open in the terminal`);
        }
      return await f(w);
    } finally {
      w?.kill();
      free();
    }
  }
  // Splits the computer: each command runs at the same time in its own copy of this step. The computer itself
  // is not touched. Copies of a step where a program owns the terminal cannot be asked.
  split(cmds) {
    return this.lock(async () => {
      const s = await this.keep();
      return Promise.all(
        cmds.map((cmd) => {
          const t = performance.now();
          return this.visit(s, async (w) => {
            const r = await w.call("sh", { cmd: `(${cmd}\n) </dev/null 2>&1`, ms: 60000 });
            return { cmd, code: r.code, out: r.out, ms: Math.round(performance.now() - t) };
          }).catch((e) => ({ cmd, error: e.message }));
        }),
      );
    });
  }
  // Which command broke it? Runs a check in copies of earlier steps. The computer itself is not touched.
  blame(cmd) {
    return this.lock(async () => {
      await this.keep();
      const steps = this.past().filter((s) => s.snap),
        test = (s) => this.visit(s, (w) => passes(w, cmd)).catch(() => null);
      return blame(steps, test, Math.max(1, Math.min(4, this.og.maxLive - 1)));
    });
  }
  // The steps that led here, oldest first.
  past(id = this.at) {
    const out = [];
    for (let s = this.step(id); s; s = this.step(s.parent)) out.unshift(s);
    return out;
  }
  // Steps on other branches whose files could be joined with the current ones.
  others() {
    const here = new Set(this.past().map((s) => s.id));
    return this.steps.filter(
      (s) => s.snap && !here.has(s.id) && !this.past(s.id).some((p) => p.id === this.at),
    );
  }
  // Adds the file changes of another branch to this one. Lines both changed are settled by `ways`, or by
  // trying every way against `check`. Without either it only reports them.
  merge(id, { check, ways } = {}) {
    return this.lock(async () => {
      const a = await this.keep(),
        b = this.step(id),
        up = new Set(this.past().map((s) => s.id)),
        base = this.past(id).findLast((s) => up.has(s.id) && s.snap);
      if (!b?.snap || !base) throw Error("this step is no longer stored");
      const at = { base, a, b },
        J = await gather((s, f) => this.visit(at[s], f), false);
      if (!J.changed.b.length) return { reason: "that branch changed no files" };
      if (J.clashes.length && !check && !ways) return { clashes: J.clashes };
      const made = await Promise.all(
        (ways ? [ways] : choices(J.clashes)).map(async (ways) => {
          const built = build(J, ways),
            packed = await J.pack(built.take);
          return this.visit(a, async (w) => {
            await apply(w, built, packed);
            if (check && !(await passes(w, check))) return null;
            return { ways, ...(await w.call("save")) };
          });
        }),
      );
      const good = made.filter(Boolean);
      if (!good.length) return { failed: made.length, clashes: J.clashes };
      const ids = good.map((r) => {
        const s = {
          id: this.steps.length,
          parent: a.id,
          label: `join with step ${b.id}${r.ways.length ? ` (${[...new Set(r.ways.map((w) => WORDS[w]))].join("; ")})` : ""}`,
          snap: r.snap,
          bytes: r.bytes,
          screen: a.screen,
          tty: false,
        };
        this.steps.push(s);
        return s.id;
      });
      const s = this.step(ids[0]);
      await this.enter(s.snap, false, s.screen);
      this.at = s.id;
      this.tell();
      return { joined: ids, tried: made.length, files: J.changed.b };
    });
  }
  // The machine as it is right now, ready to become a link.
  freeze() {
    return this.lock(async () => {
      const r = await this.w.call("save");
      return { snaps: [r.snap], meta: { kind: "computer", tty: true, screen: this.screen } };
    });
  }
  close() {
    this.closed = true;
    this.w?.kill();
    this.w = null;
  }
}
