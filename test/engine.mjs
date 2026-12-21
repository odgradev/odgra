import { serve, chrome } from "../scripts/browser.mjs";
import { FIX } from "./cases/repair.mjs";
const s = await serve(),
  c = await chrome(s.url + "/blank.html"),
  only = process.argv.slice(2);
let bad = 0;
const report = (n, ok, x = "") => {
  console.log(ok ? "OK   " : "FAIL ", n, x);
  if (!ok) bad++;
};
try {
  const L = await c.page.evaluate(async () => {
    const { Odgra } = await import("/engine/odgra.js");
    const t = performance.now();
    window.og = new Odgra();
    await og.load();
    return { ms: performance.now() - t, live: og.maxLive };
  });
  console.log("VM loaded in", L.ms | 0, "ms, live worlds at most", L.live);
  for (const k of only.length ? only.filter((x) => FIX[x]) : Object.keys(FIX)) {
    const r = await c.page.evaluate(async (f) => {
      const ev = [],
        run = (window.run = og.run(f));
      run.addEventListener("event", (e) => ev.push(e.detail));
      const t = performance.now();
      const root = await run.start(),
        a = performance.now();
      const w = await run.evolve({ mode: "mutation" });
      return {
        root: root.passed + "/" + root.total,
        rootMs: a - t,
        ms: performance.now() - a,
        win: w && { id: w.id, title: w.title, depth: w.depth, diff: w.diff, snap: w.snapBytes },
        stats: run.stats,
        live: og.live,
        worlds: run.worlds.size,
        log: ev.filter((e) => ["log", "screen", "duel"].includes(e.type)),
        nodes: [...run.nodes.values()].map(
          (n) =>
            `${n.id}<${n.parent} ${n.title} ${n.passed}/${n.total} ${n.status}${n.error ? " " + n.error : ""} ${(n.snapBytes / 1048576).toFixed(1)}MB ${n.ms}ms`,
        ),
      };
    }, FIX[k]);
    report(
      k,
      !!r.win && r.live === 0 && r.worlds === 0,
      `start ${r.root} ${r.rootMs | 0}ms, search ${r.ms | 0}ms, screened ${r.stats.screened}, forks ${r.stats.forks}, ${JSON.stringify(r.win)}`,
    );
    console.log("  " + r.nodes.join("\n  "), r.log.length ? "\n  " + JSON.stringify(r.log) : "");
  }
  if (only.includes("rewind") || !only.length) {
    const r = await c.page.evaluate(async (f) => {
      const run = og.run(f);
      await run.start();
      const w = await run.open(0);
      await w.call("sh", {
        cmd: "python3 -c \"import time;open('/work/pid','w').write('x');time.sleep(999)\" & sleep 2; echo marker > /work/a",
      });
      const s = await w.call("save");
      const full = s.full,
        bytes = s.bytes;
      w.kill();
      const t = performance.now(),
        v = await og.fork(s.snap),
        ms = performance.now() - t,
        o = await v.call("sh", { cmd: "cat a; ps | grep -c 'time.slee[p]'" });
      v.kill();
      const z = await run.open(0);
      const clean = (await z.call("sh", { cmd: "ls /work | tr '\\n' ' '" })).out;
      let tty = "";
      z.ontty = (d) => (tty += d);
      await z.call("tty", { on: true });
      await z.call("input", { data: "echo ha$((1+1))lo\n" });
      await new Promise((r) => setTimeout(r, 1200));
      await z.call("sh", { cmd: "sed -i 's/lo < hi/lo <= hi/' search.py" }).catch(() => {});
      const n = await run.adopt(z, 0);
      z.kill();
      return {
        full,
        bytes,
        ms,
        o: o.out,
        clean,
        tty,
        byHand: n.passed + "/" + n.total,
        diff: run.compare(0, n.id),
        live: og.live,
      };
    }, FIX.search);
    report(
      "a live process survives the small snapshot",
      r.o === "marker\n1",
      JSON.stringify(r.o) +
        ` ${(r.bytes / 1048576).toFixed(1)}MB of ${(r.full / 1048576).toFixed(1)}MB, fork ${r.ms | 0}ms`,
    );
    report("rewind leaves nothing behind", !/\ba\b|pid/.test(r.clean), r.clean);
    report("terminal", r.tty.includes("ha2lo"));
    report(
      "manual edit becomes a branch",
      r.byHand === "6/6",
      r.byHand + " " + JSON.stringify(r.diff),
    );
    report("slots are returned", r.live === 0, r.live);
  }
} catch (e) {
  report("run", false, e.message);
} finally {
  await c.close();
  s.close();
}
process.exit(bad ? 1 : 0);
