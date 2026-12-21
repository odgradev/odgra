// pick() and check(). Usage: node test/fork.mjs [name...]
import { serve, chrome } from "../scripts/browser.mjs";
import { FORK } from "./cases/fork.mjs";
const s = await serve({ "/cases.js": "test/cases/fork.mjs" }),
  c = await chrome(s.url + "/blank.html");
let bad = 0;
const only = process.argv.slice(2);
try {
  for (const k of only.length ? only : Object.keys(FORK)) {
    const r = await c.page.evaluate(async (k) => {
        const { Odgra } = await import("/engine/odgra.js"),
          { Life } = await import("/engine/life.js"),
          { FORK } = await import("/cases.js"),
          C = FORK[k],
          og = (window.og ??= new Odgra());
        await og.load();
        let asked = 0;
        const l = new Life(og, {
            files: C.files,
            main: C.main,
            propose: async (q) => {
              asked++;
              return [C.cheat, C.fix].filter(Boolean).map((e, i) => ({
                title: C.cheat && !i ? "cheat" : "fix",
                files: { ...q.files, [C.main]: q.files[C.main].replace(...e) },
              }));
            },
          }),
          ev = [];
        l.addEventListener("event", (e) => ev.push(e.detail));
        const t = performance.now();
        let res, err;
        try {
          res = await l.run();
        } catch (e) {
          err = e.message;
        }
        let ls = "";
        if (l.final) {
          const w = await og.fork(l.final);
          ls = (await w.call("sh", { cmd: "ls /work /work/db 2>/dev/null | tr '\\n' ' '" })).out;
          w.kill();
        }
        return {
          asked,
          err: err || res?.err,
          out: res?.out,
          code: res?.code,
          ms: Math.round(performance.now() - t),
          live: og.live,
          picked: ev.filter((e) => e.type === "picked"),
          B: l.branches.map(
            (b) => `${b.path.join(".")} ${b.label} [${b.status}] ${b.reason || ""}`,
          ),
          N: l.nodes.map((n) => `${n.title} [${n.status}] ${n.mode || ""} ${n.reason || ""}`),
          kept: l.branches.filter((b) => b.snap).length,
          ls,
        };
      }, k),
      C = FORK[k];
    const ok =
      r.live === 0 &&
      (C.dead
        ? r.code === 1 && r.err === C.dead && !r.asked
        : r.code === 0 && r.out === C.want && r.asked === (C.fix ? 1 : 0)) &&
      (!C.cheat || r.N[0].includes("removes or changes a check()"));
    if (!ok) bad++;
    console.log(
      `${ok ? "OK   " : "FAIL "} ${k} ${r.ms}ms live ${r.live} ${r.err || ""}\n  ${JSON.stringify(r.out)}\n  ${JSON.stringify(r.picked)} stored ${r.kept} | ${r.ls}\n  ${[...(r.B.length > 14 ? [...r.B.slice(0, 5), `... ${r.B.length} worlds, skipped ${r.B.filter((x) => x.includes("skipped")).length}`] : r.B), ...r.N].join("\n  ")}`,
    );
  }
} catch (e) {
  bad++;
  console.log("FAIL ", e.message);
} finally {
  await c.close();
  s.close();
}
process.exit(bad ? 1 : 0);
