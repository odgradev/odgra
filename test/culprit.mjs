// Which dependency update broke it, with real packages on the laptop machine. npm: chalk 5 is ESM only and
// breaks code written for chalk 4, next to three harmless updates; the old packages are in a world. pip:
// packaging 22 removed LegacyVersion, next to two harmless updates; the old packages are in git HEAD.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { plugin, ok, failed } from "./live-plugin.mjs";

const npmDir = fs.mkdtempSync(path.join(os.tmpdir(), "og-culprit-npm-")),
  pipDir = fs.mkdtempSync(path.join(os.tmpdir(), "og-culprit-pip-"));
fs.writeFileSync(
  path.join(npmDir, "package.json"),
  JSON.stringify(
    {
      name: "culprit-npm",
      private: true,
      dependencies: { chalk: "4.1.2", kleur: "4.0.0", ms: "2.0.0", semver: "7.5.0" },
    },
    null,
    2,
  ) + "\n",
);
fs.writeFileSync(
  path.join(npmDir, "test.js"),
  `const chalk = require("chalk"), kleur = require("kleur"), ms = require("ms"), semver = require("semver");
if (typeof chalk.red !== "function") throw Error("chalk.red is not a function");
if (ms("2h") !== 7200000 || !semver.gt("1.2.0", "1.1.0") || typeof kleur.red !== "function") throw Error("wrong");
console.log("ok");
`,
);
const git = (...a) =>
  spawnSync("git", ["-C", pipDir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], {
    encoding: "utf8",
    windowsHide: true,
  });
fs.writeFileSync(
  path.join(pipDir, "requirements.txt"),
  "packaging==21.3\nidna==3.4\nsix==1.15.0\n",
);
fs.writeFileSync(
  path.join(pipDir, "check.py"),
  "import idna\nimport six\nfrom packaging.version import LegacyVersion\n\nassert idna.encode('example.com') == b'example.com'\nprint('ok', LegacyVersion('1.0-x'))\n",
);
git("init", "-q");
git("add", ".");
git("commit", "-q", "-m", "old packages");
fs.writeFileSync(
  path.join(pipDir, "requirements.txt"),
  "packaging==24.1\nidna==3.7\nsix==1.16.0\n",
);

const T = plugin();
try {
  let r = await T("machine", { kind: "laptop" });
  if (r.startsWith("ERR")) {
    console.log("skipped: " + r.split("\n")[0]);
  } else {
    r = await T("culprit", { check: "node test.js" });
    ok("refused before the project is in", r.startsWith("ERR"), r);
    await T("put", { files: ["package.json", "test.js"], project: npmDir });
    r = await T("run", {
      command: "npm install --no-audit --no-fund && node test.js",
      seconds: 200,
    });
    const before = /World (\d+)/.exec(r)[1];
    ok("the old packages pass", r.includes("exit 0") && r.includes("ok"), r);
    r = await T("run", {
      command:
        "npm install --no-audit --no-fund chalk@5.3.0 kleur@4.1.5 ms@2.1.3 semver@7.6.3 && node test.js",
      seconds: 200,
    });
    ok("the update breaks it", !r.includes("exit 0"), r);
    let t = performance.now();
    r = await T("culprit", { check: "node test.js", before });
    console.log(`      npm: ${((performance.now() - t) / 1000).toFixed(1)} s`);
    const fix = +/World (\d+) has every other update/.exec(r)?.[1];
    ok(
      "npm: chalk is named, and only chalk",
      /4 packages changed version between world \d+ and world \d+/.test(r) &&
        /enough for the check to pass:\n  chalk 4\.1\.2 -> 5\.3\.0 \(direct\)\n    https:\/\/www\.npmjs\.com\/package\/chalk\/v\/5\.3\.0/.test(
          r,
        ) &&
        !/^  (kleur|ms|semver) /m.test(r),
      r,
    );
    ok("npm: chalk alone breaks it", r.includes("the cause is in this package"), r);
    r = await T("keep", { world: fix });
    r = await T("run", {
      command:
        "node test.js && node -p \"require('ms/package.json').version + ' ' + require('chalk/package.json').version\"",
    });
    ok(
      "npm: the world left behind has the other updates and works",
      r.includes("exit 0") && r.includes("2.1.3 4.1.2"),
      r,
    );

    await T("put", { files: ["requirements.txt", "check.py"], project: pipDir });
    t = performance.now();
    r = await T("culprit", { check: "python3 check.py" });
    ok("both npm and pip: asks which", r.startsWith("ERR") && r.includes("Say which in `kind`"), r);
    t = performance.now();
    r = await T("culprit", { check: "python3 check.py", kind: "pip" });
    console.log(`      pip: ${((performance.now() - t) / 1000).toFixed(1)} s`);
    ok(
      "pip: packaging is named from git HEAD",
      /3 packages changed version between git HEAD and world \d+/.test(r) &&
        /enough for the check to pass:\n  packaging 21\.3 -> 24\.1 \(pinned in requirements\.txt\)\n    https:\/\/pypi\.org\/project\/packaging\/24\.1\//.test(
          r,
        ) &&
        /World \d+ has every other update/.test(r),
      r,
    );
    r = await T("culprit", { check: "python3 check.py", kind: "pip", before: "no-such-branch" });
    ok(
      "an unknown revision is refused",
      r.startsWith("ERR") && r.includes("git does not know no-such-branch"),
      r,
    );
  }
} finally {
  ok("the process exits by itself", (await T.end()) === 0);
  fs.rmSync(npmDir, { recursive: true, force: true });
  fs.rmSync(pipDir, { recursive: true, force: true });
}
process.exit(failed() ? 1 : 0);
