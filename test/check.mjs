// How good is the arena? Every task has a buggy and a correct solution: count bugs found and correct code blamed.
// Rival versions written by the model are stored in test/fixtures. --fresh asks the model again (needs a server and a key).
import fs from "node:fs";
import { NodeOdgra, load } from "../plugin/server/node-engine.mjs";
import * as C from "./cases/check.mjs";
const second = process.argv.includes("--second"),
  CHECK = second ? C.CHECK2 : C.CHECK;
const { check } = await load("arena.js"),
  F = `test/fixtures/rivals-${second ? 2 : 1}.json`,
  R = !process.argv.includes("--fresh") && fs.existsSync(F) ? JSON.parse(fs.readFileSync(F)) : {},
  og = new NodeOdgra();
await og.load();
const K = Object.keys(CHECK),
  missing = K.filter((k) => !R[k]);
await Promise.all(
  missing.map(async (k) => {
    const r = await fetch("http://localhost:8787/api/rivals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ task: CHECK[k].task, file: "work.py", code: CHECK[k].bad }),
      }),
      j = await r.json();
    if (!r.ok) throw Error(k + ": " + j.error);
    R[k] = j;
  }),
);
// written only when the model was asked, so that runs leave the stored file alone
if (missing.length) fs.writeFileSync(F, JSON.stringify(R, null, 2) + "\n");
let found = 0,
  blamed = 0,
  unclear = 0;
const one = async (k, w) =>
  check(og, {
    file: "work.py",
    files: { "work.py": CHECK[k][w] },
    rivals: R[k].rivals.map((r) => ({ code: r.code })),
    calls: R[k].calls,
  });
for (let i = 0; i < K.length; i += 2)
  for (const [k, b, g] of await Promise.all(
    K.slice(i, i + 2).map(async (k) => [k, await one(k, "bad"), await one(k, "good")]),
  )) {
    found += b.verdict === "problems";
    blamed += g.verdict === "problems";
    unclear += g.verdict === "unclear";
    const s = (v) =>
      `${v.verdict} ${v.rivals} rivals ${v.inputs} inputs ${v.ms}ms ` +
      [...v.problems, ...v.unclear]
        .slice(0, 2)
        .map((x) => `[${x.kind}: ${x.call} -> ${x.got} | ${x.expected ?? x.others ?? x.later}]`)
        .join(" ");
    console.log(
      `${b.verdict === "problems" && g.verdict !== "problems" ? "OK   " : "FAIL "} ${k}\n   buggy: ${s(b)}\n   correct: ${s(g)}`.slice(
        0,
        900,
      ),
    );
  }
console.log(
  `bugs found ${found}/${K.length}, correct code blamed ${blamed}/${K.length}, unclear ${unclear}/${K.length}, model cost $${K.reduce((s, k) => s + R[k].usd, 0).toFixed(3)}, rivals written in ${Math.round(K.reduce((s, k) => s + R[k].ms, 0) / K.length / 1000)} s on average`,
);
process.exit(found === K.length && !blamed ? 0 : 1);
