// ci on the laptop machine, with GitHub answered by a stand-in that serves a job log in the real format
// (timestamps, a cyan script, ##[error]). The project fails its tests only after its setup step has run,
// so the replay must run the earlier step first; a second run of the same job passes after the fix.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { installed } from "../laptop/machine.mjs";

if (!installed()) {
  console.log("ci: skipped, the laptop machine is not installed (npm run machine)");
  process.exit(0);
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-ci-"));
fs.writeFileSync(
  path.join(dir, "package.json"),
  JSON.stringify({
    name: "ci-demo",
    private: true,
    scripts: { setup: "node setup.js", test: "node --test" },
  }),
);
fs.writeFileSync(
  path.join(dir, "setup.js"),
  `require("fs").writeFileSync("ready.json", '{"rate": 2}')\n`,
);
fs.writeFileSync(
  path.join(dir, "price.test.js"),
  `const test = require("node:test"), assert = require("node:assert");
const { rate } = require("./ready.json");
test("price", () => assert.equal(10 * rate, 30));
`,
);
const git = (...a) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
git("init", "-q");
git("remote", "add", "origin", "https://github.com/odgra-test/ci-demo.git");

const T = (s) => `2026-12-31T10:00:${s}.0000000Z `,
  log = [
    "##[group]Run actions/checkout@v4",
    "with:",
    "  repository: odgra-test/ci-demo",
    "##[endgroup]",
    "Syncing repository: odgra-test/ci-demo",
    "##[group]Run npm run setup",
    "\x1b[36;1mnpm run setup\x1b[0m",
    "shell: /usr/bin/bash -e {0}",
    "##[endgroup]",
    "> ci-demo@ setup",
    "##[group]Run npm test",
    "\x1b[36;1mnpm test\x1b[0m",
    "shell: /usr/bin/bash -e {0}",
    "##[endgroup]",
    "not ok 1 - price",
    "  expected: 30, actual: 20",
    "##[error]Process completed with exit code 1.",
    "Post job cleanup.",
    "Cleaning up orphan processes",
  ]
    .map((l, i) => T(String(i).padStart(2, "0")) + l)
    .join("\n");
const seen = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  seen.push(u.replace("https://api.github.com", ""));
  const json = (o) => new Response(JSON.stringify(o), { status: 200 });
  if (u.includes("/actions/runs?status=failure")) return json({ workflow_runs: [{ id: 77001 }] });
  if (u.endsWith("/actions/runs/77001"))
    return json({
      id: 77001,
      name: "test",
      head_branch: "main",
      head_sha: "a".repeat(40),
      conclusion: "failure",
      status: "completed",
      html_url: "https://github.com/odgra-test/ci-demo/actions/runs/77001",
    });
  if (u.includes("/actions/runs/77001/jobs"))
    return json({
      jobs: [
        {
          id: 501,
          name: "test (22)",
          conclusion: "failure",
          labels: ["ubuntu-latest"],
          steps: [{ name: "Run npm test", conclusion: "failure" }],
        },
      ],
    });
  if (u.endsWith("/actions/jobs/501/logs")) return new Response(log, { status: 200 });
  if (u.endsWith("/api/fixes")) return fixes(JSON.parse(opts.body));
  return new Response("{}", { status: 404 });
};
// the model of the server, played by hand: a wrong fix first, the right one once it has seen that fail
const asked = [];
function fixes(q) {
  asked.push(q);
  const src = q.files["price.js"],
    edit = (title, replace) => ({
      title,
      why: "test",
      files: {
        ...q.files,
        "price.js": src.replace("if (n > 5) throw Error('bad rate'); ", replace),
      },
    });
  return new Response(
    JSON.stringify({
      provider: "stand-in",
      proposals: [
        q.tried.length
          ? edit("drop the bad guard", "")
          : edit("raise the limit", "if (n > 9) throw Error('bad rate'); "),
      ],
    }),
    { status: 200 },
  );
}
process.env.GITHUB_TOKEN = "test-token";

const { LaptopOdgra } = await import("../plugin/server/laptop-engine.mjs"),
  { Session } = await import("../plugin/server/session.mjs"),
  og = new LaptopOdgra(),
  s = new Session({ laptop: og });
try {
  await s.put({ files: ["."], project: dir });
  const a = await s.ci({});
  console.log(a);
  assert.match(a, /Failed job: test \(22\), step "Run npm test"/);
  assert.match(a, /Error: Process completed with exit code 1\./);
  assert.match(a, /expected: 30, actual: 20/);
  assert.doesNotMatch(a, /Cleaning up orphan processes/);
  assert.match(a, /Reproduced in world \d+: the same script exits with 1/);
  assert.match(a, /Ran the 1 earlier script step of the job first/);
  assert.ok(
    seen.some((u) => u.includes("branch=")),
    "asks for the failed run of the current branch",
  );

  // after a fix in the project, the same job passes in the replay
  fs.writeFileSync(
    path.join(dir, "setup.js"),
    `require("fs").writeFileSync("ready.json", '{"rate": 3}')\n`,
  );
  await s.put({ files: ["setup.js"], project: dir });
  const b = await s.ci({ run: "https://github.com/odgra-test/ci-demo/actions/runs/77001/job/501" });
  assert.match(b, /Not reproduced: in world \d+ the script passes/);
  assert.throws(() => s.project("relative"), /absolute/);
  await assert.rejects(s.ci({ run: "nope" }), /run must be/);

  // --fix: the error points at price.js, the first round fails, the second passes
  fs.writeFileSync(
    path.join(dir, "price.js"),
    `module.exports = (n) => { if (n > 5) throw Error('bad rate'); return n * 3; };\n`,
  );
  fs.writeFileSync(
    path.join(dir, "price.test.js"),
    `const test = require("node:test"), assert = require("node:assert");
test("price", () => assert.equal(require("./price")(10), 30));
`,
  );
  await s.put({ files: ["price.js", "price.test.js"], project: dir });
  const c = await s.ci({ fix: true, tries: 1 });
  console.log(c);
  assert.match(c, /Reproduced in world \d+/);
  assert.equal(asked.length, 2, "a second round after the first fix failed");
  assert.ok("price.js" in asked[0].files, "sends the file the error names");
  assert.match(asked[1].tried[0].title, /raise the limit/);
  assert.match(c, /world \d+ "raise the limit": failed/);
  assert.match(c, /Fixed in world \d+: drop the bad guard/);
  assert.match(c, /price\.js, line 1:\n\s+- module\.exports/);
  assert.match(c, /The project on this computer was not changed/);
  assert.match(fs.readFileSync(path.join(dir, "price.js"), "utf8"), /bad rate/);
  console.log("ci: all passed");
} finally {
  await og.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
