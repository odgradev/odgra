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
globalThis.fetch = async (url) => {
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
  return new Response("{}", { status: 404 });
};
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
  console.log("ci: all passed");
} finally {
  await og.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
