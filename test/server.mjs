// Against a real `wrangler dev`: one browser owns a run while another client watches it.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import { chrome } from "../scripts/browser.mjs";
import { FIX } from "./cases/repair.mjs";
import { createHmac } from "node:crypto";
const PORT = 8801,
  U = `http://localhost:${PORT}`;
fs.mkdirSync("results", { recursive: true });
fs.rmSync("results/e2e-state", { recursive: true, force: true });
let bad = 0;
const report = (n, ok, x = "") => {
  console.log(ok ? "OK   " : "FAIL ", n, x);
  if (!ok) bad++;
};
fs.writeFileSync("results/empty.env", "");
const srv = spawn(
  process.execPath,
  [
    "node_modules/wrangler/bin/wrangler.js",
    "dev",
    "--port",
    PORT,
    "--persist-to",
    "results/e2e-state",
    "--var",
    "RUNS_PER_IP_DAY:6",
    "--var",
    "WORKERS_AI_MODEL:off",
    "--var",
    "GITHUB_WEBHOOK_SECRET:e2e-secret",
    "--show-interactive-dev-session=false",
    "--env-file",
    "results/empty.env",
  ],
  {
    stdio: [
      "ignore",
      fs.openSync("results/e2e-server.log", "w"),
      fs.openSync("results/e2e-server.log", "a"),
    ],
  },
);
let c;
try {
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(U + "/api/health")).ok) break;
    } catch {}
    if (i > 60) throw Error("server did not start");
    await new Promise((r) => setTimeout(r, 500));
  }
  const post = (b, h = {}) =>
    fetch(U + "/api/runs", {
      method: "POST",
      headers: h,
      body: typeof b === "string" ? b : JSON.stringify(b),
    });
  report(
    "refuses dangerous file names",
    (await post({ files: { "../x.py": "" }, test: { "t.py": "" } })).status === 400,
  );
  report("refuses broken json", (await post("{")).status === 400);
  report("refuses oversized bodies", (await post("x".repeat(300000))).status === 413);
  report(
    "refuses other origins",
    (await post({}, { Origin: "https://evil.example" })).status === 403,
  );
  report("unknown run", (await fetch(U + "/api/runs/" + "a".repeat(20))).status === 404);
  {
    // Without keys the intel hub still answers from the sources that need none.
    const ask = (kind, b) =>
      fetch(U + "/api/intel/" + kind, { method: "POST", body: JSON.stringify(b) });
    const h = await (await fetch(U + "/api/health")).json(),
      v = await (await ask("vulns", { ids: ["CVE-2021-44228"] })).json(),
      p = await (
        await ask("packages", { kind: "npm", packages: [{ name: "vite", version: "7.1.0" }] })
      ).json();
    report(
      "intel without keys",
      h.intel.join() === "cisa-kev,deps.dev,scorecard,registry,osv,epss" &&
        v.cves["CVE-2021-44228"].kev?.ransomware === true &&
        p.packages["vite@7.1.0"].provenance === true &&
        p.packages["vite@7.1.0"].scorecard?.score > 0,
      JSON.stringify([h.intel, v.sources, p.sources]),
    );
    report(
      "intel refuses bad requests",
      (await ask("vulns", { ids: "CVE-2021-44228" })).status === 400 &&
        (await ask("nope", {})).status === 400 &&
        (await fetch(U + "/api/intel/vulns")).status === 405,
    );
  }
  c = await chrome(U + "/vm/base.json");
  const r = await c.page.evaluate(async (f) => {
    const { Odgra } = await import("/engine/odgra.js"),
      L = await import("/engine/client.js");
    const og = (window.og = new Odgra());
    await og.load();
    const h = (window.h = await L.host({ ...f, title: "cart test", isPublic: true })),
      seen = [],
      run = og.run({ ...f, propose: h.propose });
    let sent = 0,
      lag = [];
    const stop = L.watch(h.id, (e) => {
      seen.push(e);
      lag.push(performance.now() - run.t0 - e.t);
    });
    run.addEventListener("event", (e) => {
      h.send(e.detail);
      if (++sent === 12) h.drop();
    }); // drops the connection halfway on purpose
    await run.start();
    let ai;
    try {
      await h.propose({ files: f.files, tests: [], n: 2 });
    } catch (e) {
      ai = e.status;
    }
    const w = await run.evolve({ mode: "mutation" });
    await h.settled();
    await new Promise((r) => setTimeout(r, 1500));
    stop();
    const rep = await L.readRun(h.id),
      list = await L.liveRuns();
    lag.sort((a, b) => a - b);
    return {
      id: h.id,
      token: h.token,
      win: w?.id,
      sent,
      seen: seen.map((e) => e.t + e.type),
      rep: rep.events.map((e) => e.t + e.type),
      state: rep.state,
      ai,
      lag: lag[lag.length >> 1],
      list: list.runs,
      q: run.questions,
      ms: performance.now() - run.t0,
    };
  }, FIX.cart);
  report("wins through the server", r.win > 0, `${r.ms | 0}ms`);
  report(
    "viewer receives everything in order",
    r.seen.length === r.sent && r.seen.join() === r.rep.join(),
    `${r.seen.length}/${r.sent}, median delay ${r.lag | 0}ms`,
  );
  report("answers 503 without a key", r.ai === 503, r.ai);
  const send = (path, b) =>
    fetch(U + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(b),
    }).then((x) => x.status);
  const fixes = (b) =>
    fetch(U + "/api/fixes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(b),
    }).then((x) => x.status);
  report(
    "fixes refuses paths that leave the project",
    (await fixes({ command: "npm test", log: "x", files: { "../etc/passwd": "a" } })) === 400,
  );
  report(
    "fixes answers 503 without a key",
    (await fixes({ command: "npm test", log: "x", files: { "src/a.js": "a" } })) === 503,
  );
  report(
    "race refuses a bad request and answers 503 without models",
    (await send("/api/race", { command: "npm test", log: "x", files: {} })) === 400 &&
      (await send("/api/race", { command: "npm test", log: "x", files: { "a.js": "a" } })) === 503,
  );
  report(
    "race results need a race the server started",
    (await send("/api/race/" + "c".repeat(20), {
      results: [{ provider: "claude", passed: true }],
      winner: "claude",
    })) === 409,
  );
  const board = await fetch(U + "/api/models");
  report("model board", board.ok && Array.isArray((await board.json()).models));
  const hook = (event, body, secret = "e2e-secret") =>
    fetch(U + "/api/github", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": event,
        "X-Hub-Signature-256": "sha256=" + createHmac("sha256", secret).update(body).digest("hex"),
      },
      body,
    }).then((x) => x.status);
  report(
    "GitHub webhook checks the signature and ignores what it does not handle",
    (await hook("ping", '{"zen":"x"}')) === 200 &&
      (await hook("ping", '{"zen":"x"}', "wrong")) === 401 &&
      (await hook(
        "pull_request",
        JSON.stringify({
          action: "closed",
          number: 1,
          pull_request: { head: { ref: "x" } },
          repository: { full_name: "o/r" },
          installation: { id: 1 },
        }),
      )) === 200,
  );
  const svg = await fetch(U + "/api/badge/flaky/16");
  report(
    "serves README badges",
    svg.headers.get("content-type") === "image/svg+xml" &&
      (await svg.text()).includes("none in 16 runs") &&
      (await fetch(U + "/api/badge/flaky/x")).status === 404,
  );
  report(
    "gallery needs the token of the link",
    (await fetch(U + "/api/gallery", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer nope" },
      body: JSON.stringify({
        id: "a".repeat(20),
        key: "b".repeat(22),
        page: "/computer",
        title: "abc",
      }),
    }).then((x) => x.status)) === 403,
  );
  report(
    "appears in the public list",
    r.list.some((x) => x.id === r.id && x.state === r.state),
    r.state,
  );
  const ans = await c.page.evaluate(async (f) => {
    // stubbed proposals: this proves the flow, not the quality of a model
    const run = og.run({
      ...f,
      propose: async (q) =>
        Object.assign(
          [
            ["lo < hi", "lo <= hi"],
            ["len(xs) - 1", "len(xs)"],
            ["return -1", "return 0"],
            ["lo = mid + 1", "lo = mid"],
          ].map(([a, b]) => ({
            title: b,
            files: { "search.py": q.files["search.py"].replace(a, b) },
          })),
          { model: "stub" },
        ),
    });
    await run.start();
    await run.evolve({ mode: "ai" });
    const q = run.questions[0],
      w = q && (await run.answer(q, "0"));
    const k = await run.live(
      run.nodes.get(0),
      run.add(run.nodes.get(0), { title: "wrong again", files: run.nodes.get(2).files }),
    );
    return {
      q,
      again: k.ok,
      tot: k.passed + "/" + k.total,
      title: w?.title,
      n: [...run.nodes.values()].map((x) => x.title + ":" + x.status + ":" + x.passed),
    };
  }, FIX.search);
  report(
    "the user's answer removes wrong worlds",
    ans.title === "lo <= hi" && ans.again === false && ans.tot === "6/7",
    JSON.stringify(ans),
  );
  const del = (t) =>
    fetch(U + "/api/runs/" + r.id, { method: "DELETE", headers: { Authorization: "Bearer " + t } });
  report("others cannot delete", (await del("x")).status === 403);
  report(
    "the owner can delete",
    (await del(r.token)).status === 200 && (await fetch(U + "/api/runs/" + r.id)).status === 404,
  );
  const v = await new Promise((ok) => {
    fetch(U + "/api/runs", { method: "POST", body: JSON.stringify(FIX.cart) })
      .then((x) => x.json())
      .then(({ id }) => {
        const w = new WebSocket(`ws://localhost:${PORT}/api/runs/${id}/live`);
        w.onopen = () => w.send('{"type":"event","n":0,"event":{"type":"end"}}');
        w.onclose = (e) => ok(e.code);
      });
  });
  report("viewers cannot send", v === 1008, v);
  let st;
  for (let i = 0; i < 8; i++) st = (await post(FIX.cart)).status;
  report("daily limit", st === 429, st);
} catch (e) {
  report("run", false, e.message);
} finally {
  await c?.close();
  if (process.platform === "win32")
    execFileSync("taskkill", ["/pid", String(srv.pid), "/t", "/f"], { stdio: "ignore" });
  else srv.kill();
}
process.exit(bad ? 1 : 0);
