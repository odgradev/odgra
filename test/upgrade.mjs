// Vulnerable packages on the laptop machine, with real packages and the live services. Needs `npm run machine`.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
const only = process.argv.slice(2),
  loud = !!process.env.V;
let bad = 0;
const ok = (n, v, x = "") => {
  if (!v) bad++;
  console.log(v ? "ok   " : "FAIL ", n, v && !loud ? "" : "\n" + x);
};
// One project in one plugin process.
async function project(name, files, work) {
  if (only.length && !only.includes(name)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `og-up-${name}-`)),
    p = spawn("node", [path.resolve("build/plugin/plugins/odgra/server/mcp.mjs")], {
      cwd: os.tmpdir(),
    }),
    wait = new Map();
  let id = 0,
    noise = "";
  for (const [f, b] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), b);
  }
  p.stderr.on("data", (d) => (noise += d));
  createInterface({ input: p.stdout }).on("line", (l) => {
    const m = JSON.parse(l);
    wait.get(m.id)?.((m.result.isError ? "ERR " : "") + m.result.content[0].text);
  });
  const T = (tool, a = {}) =>
    new Promise((r, no) => {
      const i = ++id,
        t = setTimeout(() => no(Error(`no answer: ${tool} ${noise.slice(-300)}`)), 590000);
      wait.set(i, (x) => (clearTimeout(t), r(x)));
      p.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: i,
          method: "tools/call",
          params: { name: tool, arguments: a },
        }) + "\n",
      );
    });
  const t = performance.now();
  try {
    await T("machine", { kind: "laptop" });
    await T("put", { files: ["."], project: dir });
    await work(T, dir);
  } catch (e) {
    ok(name, false, e.stack);
  }
  console.log(`      ${name}: ${((performance.now() - t) / 1000).toFixed(0)} s`);
  p.stdin.end();
  await new Promise((r) => p.on("exit", r));
  fs.rmSync(dir, { recursive: true, force: true });
}
const world = (r) => +/World (\d+) passes the check/.exec(r)?.[1];

await Promise.all([
  project(
    "npm",
    {
      "package.json":
        JSON.stringify(
          {
            name: "blog",
            scripts: { test: "node --test" },
            dependencies: {
              express: "4.17.1",
              lodash: "^4.17.15",
              marked: "1.0.0",
              mkdirp: "0.5.1",
            },
            devDependencies: { minimist: "1.2.0" },
          },
          null,
          4,
        ) + "\n",
      // marked became a named export in version 4, which is the first one without the hole
      "blog.js":
        'const express = require("express");\nconst _ = require("lodash");\nconst marked = require("marked");\nrequire("mkdirp").sync("/tmp/posts");\nconst app = express();\napp.get("/", (q, r) => r.send(marked("# " + _.escape("a & b"))));\nmodule.exports = app;\n',
      "blog.test.js":
        'const test = require("node:test");\nconst assert = require("node:assert");\nconst app = require("./blog");\ntest("page", async (t) => {\n  const s = app.listen(0);\n  t.after(() => s.close());\n  const r = await fetch("http://localhost:" + s.address().port);\n  assert.match(await r.text(), /<h1.*a &amp; b/);\n});\n',
    },
    async (T, dir) => {
      let r = await T("upgrade", { folder: "/work" });
      ok(
        "npm: lists the holes without changing anything",
        /marked 1\.0\.0: high/.test(r) &&
          r.includes("minimist 0.0.8 (inside mkdirp)") &&
          r.includes("Nothing was changed"),
        r,
      );
      r = await T("upgrade", { check: "npm test" });
      ok("npm: finds a world that passes", world(r) > 0, r);
      ok(
        "npm: names the upgrade that breaks it",
        /break the project:\s+marked/.test(r) &&
          !/break the project[^]*\n(express|lodash|mkdirp|minimist)\n/.test(r),
        r,
      );
      ok(
        "npm: says what the tests never touch",
        /WARNING.*minimist/.test(r) && !/WARNING.*(express|lodash|mkdirp)/.test(r),
        r,
      );
      const n = world(r);
      r = await T("keep", { world: n, save: JSON.parse(/and save (\[.*?\])/.exec(r)[1]) });
      const m = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      ok(
        "npm: keeps the style of package.json",
        m.dependencies.marked === "1.0.0" &&
          /^4\./.test(m.dependencies.express) &&
          /^\^4\.1[78]/.test(m.dependencies.lodash) &&
          m.dependencies.express !== "4.17.1" &&
          fs.readFileSync(path.join(dir, "package.json"), "utf8").includes('\n    "name"'),
        r + JSON.stringify(m),
      );
      r = await T("run", {
        command:
          "cd /work && rm -rf node_modules && npm ci 2>&1 | tail -3 && npm test 2>&1 | grep -E '^. pass'",
        seconds: 200,
      });
      ok("npm: the result installs from nothing and passes", r.includes("pass 1"), r);
      r = await T("upgrade", { check: "false" });
      ok("npm: refuses to judge with a failing check", r.includes("already fails"), r);
    },
  ),
  project(
    "pip",
    {
      "app/requirements.txt":
        "# web\nMistune==0.8.4  # keep\nrequests==2.25.1\njinja2>=3.1.2,<3.1.4\n",
      // Renderer was removed in mistune 2, which is the first one without the hole
      "app/web.py":
        'import mistune, requests\nfrom jinja2 import Template\n\nclass Bold(mistune.Renderer):\n    def double_emphasis(self, text):\n        return "<b>" + text + "</b>"\n\ndef page(text):\n    return Template("{{ x }}").render(x=mistune.Markdown(renderer=Bold())(text))\n\ndef link(base, q):\n    return requests.Request("GET", base, params={"q": q}).prepare().url\n',
      "app/test_web.py":
        'import unittest\nfrom web import page, link\n\nclass T(unittest.TestCase):\n    def test_page(self):\n        self.assertIn("<b>x</b>", page("**x**"))\n\n    def test_link(self):\n        self.assertEqual(link("http://a.b/", "a b"), "http://a.b/?q=a+b")\n',
    },
    async (T) => {
      let r = await T("upgrade", { check: "python3 -m unittest -q", folder: "app" });
      ok(
        "pip: finds a world that passes",
        world(r) > 0 && /jinja2 3\.1\.3 -> 3\.1\.[6-9]/.test(r),
        r,
      );
      ok("pip: names the upgrade that breaks it", /break the project:\s+mistune/.test(r), r);
      r = await T("run", { command: "cat /work/app/requirements.txt" });
      ok("pip: the current world is unchanged", r.includes("jinja2>=3.1.2,<3.1.4"), r);
    },
  ),
  project(
    "malware",
    {
      "package.json": JSON.stringify({ name: "x", dependencies: { "event-stream": "3.3.6" } }),
      "package-lock.json": JSON.stringify({
        name: "x",
        lockfileVersion: 3,
        packages: {
          "": { name: "x", dependencies: { "event-stream": "3.3.6" } },
          "node_modules/event-stream": {
            version: "3.3.6",
            resolved: "https://registry.npmjs.org/event-stream/-/event-stream-3.3.6.tgz",
          },
        },
      }),
    },
    async (T) => {
      let r = await T("upgrade", { check: "true" });
      ok("malware: stops before installing", r.startsWith("STOPPED") && r.includes("4.0.0"), r);
      r = await T("run", { command: "ls /work" });
      ok("malware: nothing was installed", !r.includes("node_modules"), r);
      await T("machine", { kind: "small" });
      r = await T("upgrade", {});
      ok(
        "the small machine explains where it runs",
        r.startsWith("ERR") && r.includes("laptop"),
        r,
      );
    },
  ),
]);
process.exit(bad ? 1 : 0);
