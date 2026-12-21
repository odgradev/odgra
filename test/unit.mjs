import { parse, live, prompt, ideas, PROVIDERS } from "../server/ideas.js";
import { rivals } from "../server/rivals.js";
import { merge3, plan, build, choices } from "../public/engine/merge.js";
import { blame } from "../public/engine/blame.js";
import { mutants, suspects } from "../public/engine/mutate.js";
import { lines } from "../public/engine/diff.js";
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
  ["gemini", "cerebras", "openrouter", "nvidia", "groq"],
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
assert.deepEqual(hosts, ["generativelanguage.googleapis.com", "api.cerebras.ai", "openrouter.ai"]);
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
console.log("unit: all passed");
