// Flaky tests through the packaged plugin. On the small computer: a unittest file with a test that depends on
// the hash seed, one that depends on the time zone, one that always fails and one that never does. On the
// laptop machine, when it is installed: pytest and node --test, with a test that fails by chance, which must
// also fail on its own.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { plugin, ok, failed } from "./live-plugin.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-flaky-"));
fs.writeFileSync(
  path.join(dir, "test_mix.py"),
  `import time
import unittest


class T(unittest.TestCase):
    def test_stable(self):
        self.assertEqual(1 + 1, 2)

    def test_chance(self):
        self.assertEqual(hash("odgra") % 2, 0, "depends on the hash seed")

    def test_clock(self):
        self.assertEqual(time.localtime().tm_hour, time.gmtime().tm_hour, "local hour")

    def test_broken(self):
        self.assertEqual(round(2.675, 2), 2.68)
`,
);
fs.writeFileSync(
  path.join(dir, "test_coin.py"),
  "import random\n\n\ndef test_coin():\n    assert random.random() < 0.5, 'tails'\n\n\ndef test_fine():\n    assert True\n",
);
fs.writeFileSync(
  path.join(dir, "coin.test.js"),
  'const test = require("node:test"),\n  assert = require("node:assert");\ntest("node coin", () => assert.ok(Math.random() < 0.5));\ntest("node fine", () => {});\n',
);

const T = plugin();
try {
  await T("put", { files: ["test_mix.py"], project: dir });
  const t = performance.now();
  let r = await T("flaky", { command: "python3 -m unittest -v test_mix", runs: 8 });
  console.log(`      small computer: ${((performance.now() - t) / 1000).toFixed(1)} s for 8 runs`);
  ok(
    "a test that depends on the hash seed is flaky by chance",
    /FLAKY test_mix\.T\.test_chance: failed in [1-7] of 8 runs[\s\S]*?looks like chance/.test(r),
    r,
  );
  ok(
    "a test that depends on the time zone is named with its zones",
    r.includes("FLAKY test_mix.T.test_clock: failed in 6 of 8 runs") &&
      r.includes("Fails exactly when the time zone is Los Angeles or Kolkata or Kiritimati"),
    r,
  );
  ok(
    "a test that always fails is broken, not flaky",
    /broken rather than flaky: test_mix\.T\.test_broken/.test(r),
    r,
  );
  ok("a stable test is not named", !r.includes("test_stable"), r);
  ok("the world is not changed", r.endsWith("You are still in world 1."), r);

  r = await T("machine", { kind: "laptop" });
  if (r.startsWith("ERR")) console.log("      laptop part skipped: " + r.split("\n")[0]);
  else {
    await T("put", { files: ["."], project: dir });
    r = await T("run", {
      command:
        "python3 -m venv .v && .v/bin/pip install -q pytest && .v/bin/python -m pytest --version",
      seconds: 240,
    });
    ok("pytest installed", r.includes("pytest"), r);
    r = await T("flaky", { command: ".v/bin/python -m pytest -q test_coin.py", runs: 16 });
    ok(
      "pytest: a test that fails by chance, also on its own",
      /FLAKY test_coin\.py::test_coin: failed in \d+ of 16 runs\n  AssertionError: tails/.test(r) &&
        /On its own it failed in [1-9]\d* of 8 runs: the cause is inside the test/.test(r) &&
        !r.includes("test_fine"),
      r,
    );
    r = await T("flaky", { command: "node --test coin.test.js", runs: 12 });
    ok(
      "node --test: the flaky test is named",
      /FLAKY node coin: failed in \d+ of 12 runs/.test(r) && !r.includes("node fine"),
      r,
    );
    r = await T("flaky", { command: "[ $(od -An -N1 -tu1 /dev/urandom) -lt 128 ]", runs: 12 });
    ok(
      "without test names, the exit codes are compared",
      r.includes("The command itself is flaky"),
      r,
    );
  }
} finally {
  ok("the process exits by itself", (await T.end()) === 0);
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed() ? 1 : 0);
