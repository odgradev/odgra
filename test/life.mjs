import { serve, chrome } from "../scripts/browser.mjs";
import { LIFE } from "./cases/life.mjs";
const s = await serve({ "/cases.js": "test/cases/life.mjs" }),
  c = await chrome(s.url + "/blank.html");
let bad = 0;
const only = process.argv.slice(2);
try {
  for (const k of only.length ? only : Object.keys(LIFE)) {
    const r = await c.page.evaluate(async (k) => {
      const { Odgra } = await import("/engine/odgra.js"),
        { Life } = await import("/engine/life.js"),
        { LIFE, patch } = await import("/cases.js"),
        C = LIFE[k];
      const og = (window.og ??= new Odgra());
      await og.load();
      const go = async (files, propose) => {
        const ev = [],
          l = new Life(og, { files, main: C.main, propose });
        l.addEventListener("event", (e) => {
          if (e.detail.type !== "beat") ev.push(e.detail);
        });
        const t = performance.now();
        let res, err;
        try {
          res = await l.run();
        } catch (e) {
          err = e.message;
        }
        return {
          res,
          err,
          ev,
          ms: Math.round(performance.now() - t),
          nodes: l.nodes,
          live: og.live,
        };
      };
      const want = await go(patch(C.files, C.main, C.good), async () => []),
        got = await go(C.files, async (q) =>
          C.fixes
            .map(([title, e]) => ({ title, files: patch(q.files, C.main, e) }))
            .filter((p) => p.files),
        );
      return {
        want: want.res?.out,
        wantErr: want.err || want.res?.err,
        wantMs: want.ms,
        out: got.res?.out,
        code: got.res?.code,
        err: got.err || got.res?.err,
        ms: got.ms,
        live: got.live,
        heals: got.res?.heals.map(({ nodes, err, ...h }) => ({
          ...h,
          err: err.trim().split("\n").at(-1),
        })),
        crash: got.ev.filter((e) => e.type === "crash").map((e) => e.err),
        ck: got.ev
          .filter((e) => e.type === "checkpoint")
          .map((e) => [e.tick, (e.bytes / 1048576).toFixed(1), e.freeze, e.t]),
        nodes: got.nodes.map(
          (n) =>
            `#${n.id} [${n.status}] ${n.title} | ${n.mode || "-"} redone ${n.redone ?? "-"} | ${n.value ?? ""} ${n.reason || ""}`,
        ),
      };
    }, k);
    const ok = r.want && r.out === r.want && r.code === 0 && r.live === 0;
    if (!ok) bad++;
    console.log(
      `${ok ? "OK   " : "FAIL "} ${k}: clean run ${r.wantMs}ms, with the error ${r.ms}ms ${r.err || ""} ${r.wantErr || ""}\n  got: ${JSON.stringify(r.out)}\n  want: ${JSON.stringify(r.want)}\n  heal: ${JSON.stringify(r.heals)}\n  checkpoints [tick,MB,freeze ms,t]: ${JSON.stringify(r.ck)}\n  ${r.nodes.join("\n  ")}\n  ${r.crash[0]?.trim().split("\n").slice(-7).join("\n  ")}`,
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
