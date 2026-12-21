// Moving projects to a newer Node or Python on the laptop machine, with real builds and packages. Needs `npm run machine`.
import fs from "node:fs";
import path from "node:path";
import { ok, project, bad } from "./project.mjs";
const saved = (r) => JSON.parse(/To take .*? and save (\[.*?\])/.exec(r)[1]),
  winner = (r) => +/Newest that works: .*?, world (\d+)/.exec(r)?.[1];

await Promise.all([
  project(
    "node",
    {
      ".nvmrc": "18\n",
      Dockerfile: 'FROM node:18-alpine\nCOPY . .\nCMD ["node", "list.js"]\n',
      ".github/workflows/ci.yml":
        "jobs:\n  test:\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 18\n",
      "package.json": JSON.stringify({
        name: "list",
        scripts: { test: "node --test" },
        engines: { node: ">=18" },
        dependencies: { ms: "2.1.3" },
      }),
      // util.isString is gone since Node 23
      "list.js":
        'const util = require("util");\nconst ms = require("ms");\nexports.sum = (l) => (l.filter((x) => util.isString(x)).map((x) => ms(x)).reduce((a, b) => a + b, 0));\n',
      "list.test.js":
        'const test = require("node:test");\nconst assert = require("node:assert");\ntest("sum", () => assert.equal(require("./list").sum(["1s", "2s"]), 3000));\n',
    },
    async (T, dir) => {
      let r = await T("runtime");
      ok(
        "node: tells when support ended",
        r.includes("Node 18 has had no security fixes since 2025-04-30") &&
          r.includes(".nvmrc (18)") &&
          r.includes("Nothing was changed"),
        r,
      );
      r = await T("runtime", { check: "npm test" });
      ok(
        "node: finds the newest that works",
        /Newest that works: Node 22,/.test(r) && /Node 24 .*the check fails/.test(r),
        r,
      );
      ok("node: shows why newer ones fail", r.includes("isString is not a function"), r);
      ok("node: the check does use Node", !r.includes("WARNING"), r);
      r = await T("keep", { world: winner(r), save: saved(r) });
      const now = (f) => fs.readFileSync(path.join(dir, f), "utf8");
      ok(
        "node: updates every file that names the version",
        now(".nvmrc") === "22\n" &&
          now("Dockerfile").startsWith("FROM node:22-alpine\n") &&
          now(".github/workflows/ci.yml").includes("node-version: 22\n") &&
          now("package.json").includes('">=18"') &&
          !fs.existsSync(path.join(dir, "package-lock.json")),
        r,
      );
      r = await T("run", { command: "node -v && npm test 2>&1 | grep -E '^. pass'" });
      ok("node: the kept world runs the new version", /v22\./.test(r) && r.includes("pass 1"), r);
      r = await T("runtime", { check: "true", to: "24" });
      ok("node: notices a check that runs nothing", r.includes("WARNING"), r);
      r = await T("runtime", { check: "false", to: "24" });
      ok(
        "node: a check that always fails proves nothing",
        r.includes("fails on every version") && !r.includes("must change"),
        r,
      );
    },
  ),
  project(
    "python",
    {
      ".python-version": "3.9\n",
      "pyproject.toml": '[project]\nname = "shop"\nversion = "1"\nrequires-python = ">=3.9"\n',
      // This version has no build for Python 3.13 and later
      "requirements.txt": "pydantic==2.5.3  # models\n",
      "shop.py":
        "from pydantic import BaseModel\n\nclass Item(BaseModel):\n    price: float\n\ndef total(rows):\n    return sum(Item(**r).price for r in rows)\n",
      "test_shop.py":
        'import unittest\nfrom shop import total\n\nclass T(unittest.TestCase):\n    def test_total(self):\n        self.assertEqual(total([{"price": "1.5"}, {"price": 2}]), 3.5)\n',
    },
    async (T, dir) => {
      let r = await T("runtime", { check: "python3 -m unittest -q" });
      ok("python: finds a newer one that works", /Newest that works: Python 3\.1[45]/.test(r), r);
      ok("python: takes newer packages where needed", /pydantic 2\.5\.3 -> 2\.\d/.test(r), r);
      ok("python: support date", r.includes("no security fixes since 2025-10-31"), r);
      r = await T("keep", { world: winner(r), save: saved(r) });
      const now = (f) => fs.readFileSync(path.join(dir, f), "utf8");
      ok(
        "python: keeps the style of the files",
        /^3\.1[45]\n$/.test(now(".python-version")) &&
          /^pydantic==2\.\d+\.\d+  # models\n$/.test(now("requirements.txt")) &&
          now("pyproject.toml").includes('">=3.9"'),
        r + now("requirements.txt"),
      );
    },
  ),
]);
process.exit(bad ? 1 : 0);
