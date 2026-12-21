// Vulnerable packages on the laptop machine, with real packages and the live services. Needs `npm run machine`.
import fs from "node:fs";
import path from "node:path";
import { ok, project, bad } from "./project.mjs";
const world = (r) => +/World (\d+) passes the check/.exec(r)?.[1];

await Promise.all([
  project(
    "npm",
    {
      "package.json":
        JSON.stringify(
          {
            name: "blog",
            scripts: {
              test: "node --test",
              // a host beyond the registry, which the report must name
              postinstall: "curl -s -m 5 -o /dev/null https://example.com || true",
            },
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
      "tools/requirements.txt": "",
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
          r.includes("Nothing was changed") &&
          r.includes("Not looked at, because they have packages of their own: /work/tools."),
        r,
      );
      r = await T("upgrade", { check: "npm test" });
      ok("npm: finds a world that passes", world(r) > 0, r);
      ok(
        "npm: names the hosts installing reached",
        /While installing, the packages also reached: example\.com \(tcp\/443\)/.test(r),
        r,
      );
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
    "broken",
    {
      "package.json": JSON.stringify({
        name: "x",
        dependencies: { "left-pad": "1.3.0", minimist: "1.2.0" },
      }),
      "t.js": 'require("left-pad");\nrequire("minimist");\n',
    },
    async (T) => {
      // The first installation loses its connection halfway.
      await T("run", {
        command:
          'cat > /usr/local/bin/npm <<"X"\n#!/bin/sh\nif [ "$1" = ci ] && [ ! -e /odgra/once ]; then touch /odgra/once; mkdir -p node_modules/left-pad; echo ECONNRESET; exit 1; fi\nexec /usr/bin/npm "$@"\nX\nchmod +x /usr/local/bin/npm',
      });
      const r = await T("upgrade", { check: "node t.js" });
      ok("broken download: installed again from nothing", world(r) > 0, r);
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
