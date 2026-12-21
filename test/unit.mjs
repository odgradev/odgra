import { parse, prompt, ideas } from "../server/ideas.js";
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
console.log("unit: all passed");
