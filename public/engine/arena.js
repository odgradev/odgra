// Races code against independent versions that were written from the task alone, then judges the disagreements.
const bad = (k) => k.startsWith("raises") || k === "timeout",
  mid = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
export function parseCall(c, module) {
  const m = /^\s*(?:([\w.]+)\.)?(\w+)\s*\(([\s\S]*)\)\s*$/.exec(c);
  if (!m) return null;
  const a = m[3].trim().replace(/,$/, "");
  return { module: m[1] || module, fn: m[2], args: a ? `(${a},)` : "()" };
}
export function judge(o) {
  const [me, ...all] = o.results,
    R = all.filter((r) => !r.err),
    problems = [],
    unclear = [],
    notes = [],
    seen = {};
  if (me.err)
    return {
      verdict: "problems",
      problems: [{ kind: "does not load", why: me.err }],
      unclear,
      notes,
      scores: [],
      inputs: 0,
      rivals: R.length,
      bad: o.bad,
    };
  const say = (list, kind, i, x) => {
    const [module, fn, args, given] = o.inputs[i],
      k = kind + fn + (x.group || "");
    (seen[k] ??= []).push({
      list,
      kind,
      call: fn + args.replace(/,\)$/, ")"),
      given,
      ...x,
      group: undefined,
    });
  };
  o.inputs.forEach((q, i) => {
    const [mine, key] = me.a[i],
      ks = R.map((r) => r.a[i]),
      one = ks.length > 1 && ks.every((k) => k[1] === ks[0][1]) ? ks[0] : null,
      given = q[3];
    if (!ks.length) {
      if (given && bad(key))
        say(problems, key === "timeout" ? "hangs" : "crashes", i, { got: mine });
      return;
    }
    if (ks.length === 1) {
      if (ks[0][1] !== key && !(bad(key) && bad(ks[0][1])))
        say(unclear, "one rival disagrees", i, { got: mine, others: [ks[0][0]] });
      return;
    }
    if (one) {
      if (one[1] === key || (bad(one[1]) && bad(key))) return;
      const x = { got: mine, expected: one[0] };
      if (key === "timeout") say(problems, "hangs", i, x);
      else if (bad(key)) say(problems, "crashes", i, x);
      else if (!bad(one[1])) say(problems, "wrong answer", i, x);
      else if (given) say(problems, "accepts bad input", i, x);
      else say(notes, "accepts unusual input the rivals reject", i, x);
    } else if ((!ks.some((k) => bad(k[1])) && !bad(key)) || given)
      say(unclear, "the task can be read in more than one way", i, {
        got: mine,
        others: [...new Set(ks.map((k) => k[0]))],
      });
  });
  const alone = (f) => R.length && R.every((r) => !r[f].length);
  if (me.mutated.length && (alone("mutated") || !R.length))
    say(R.length ? problems : notes, "changes the caller's data", me.mutated[0], {});
  if (me.unstable.length && (alone("unstable") || !R.length))
    say(problems, "answer depends on earlier calls", me.unstable[0][0], {
      got: me.a[me.unstable[0][0]][0],
      later: me.unstable[0][1],
    });
  for (const l of Object.values(seen)) {
    l.sort((a, b) => b.given - a.given || a.call.length - b.call.length);
    for (const { list, ...x } of l.slice(0, 3)) list.push({ ...x, count: l.length });
  }
  const slow = [];
  for (const f in me.timings) {
    const t = R.map((r) => r.timings[f]).filter((x) => x),
      m = t.length && mid(t);
    if (m && me.timings[f] > 50 && me.timings[f] > m * 20)
      slow.push({
        kind: "slow on large input",
        call: f,
        why: `${me.timings[f]} ms, the rivals need about ${m} ms`,
      });
  }
  notes.push(...slow);
  const scores = [me, ...R].map((r) => ({
    id: r.id,
    ms: Object.values(r.timings).reduce((s, x) => s + (x || 0), 0),
    crashes: r.a.filter((k, i) => o.inputs[i][3] && bad(k[1])).length,
  }));
  return {
    verdict: problems.length
      ? "problems"
      : R.length < 2
        ? "not enough versions"
        : unclear.length
          ? "unclear"
          : "nothing found",
    problems,
    unclear,
    notes,
    scores,
    inputs: o.inputs.length,
    rivals: R.length,
    bad: o.bad,
  };
}
// files: the code under test, with any support files. rivals: [{ name, code }], each a full replacement for `file`.
export async function check(og, { file, files, rivals = [], calls }) {
  const module = file.replace(/\.py$/, "").replace(/\//g, "."),
    cs = calls.map((c) => parseCall(c, module)).filter(Boolean);
  if (!cs.length) throw Error("no usable example calls");
  const free = await og.slot(),
    variants = [
      { id: "yours", files },
      ...rivals
        .slice(0, 5)
        .map((r, i) => ({ id: r.name || "rival " + (i + 1), files: { ...files, [file]: r.code } })),
    ];
  let w;
  try {
    w = await og.fork();
    const r = await w.call("test", { variants, calls: cs, total: 90 }),
      a = r.tests.find((t) => t.arena)?.arena;
    if (!a)
      throw Error(r.timeout ? "the check took too long" : r.crash || "the check did not finish");
    const v = judge(a);
    v.scores.forEach((s) => {
      const c = variants.find((x) => x.id === s.id).files[file];
      s.lines = c.split("\n").filter((l) => l.trim() && !l.trim().startsWith("#")).length;
    });
    v.ms = r.ms;
    return v;
  } finally {
    w?.kill();
    free();
  }
}
// Plain text summary for a coding agent.
export function report(v) {
  const l = [`Verdict: ${v.verdict} (${v.inputs} inputs, ${v.rivals} independent versions)`],
    f = (t, a) => {
      if (a.length) {
        l.push("", t);
        for (const x of a)
          l.push(
            `- ${x.kind}: ${x.call || ""}${x.got !== undefined ? `\n    your code: ${x.got}` : ""}${x.expected !== undefined ? `\n    all rivals: ${x.expected}` : ""}${x.others ? `\n    rivals: ${x.others.join("  OR  ")}` : ""}${x.later ? `\n    called again later: ${x.later}` : ""}${x.why ? " " + x.why : ""}${x.count > 1 ? `  (${x.count} such inputs)` : ""}`,
          );
      }
    };
  f("PROBLEMS", v.problems);
  f("UNCLEAR, ask the user which is right", v.unclear);
  f("NOTES", v.notes);
  if (v.scores.length > 1) {
    l.push("", "RACE (time on large input, crashes on the given examples, code lines)");
    for (const s of v.scores)
      l.push(`- ${s.id}: ${s.ms.toFixed(1)} ms, ${s.crashes} crashes, ${s.lines} lines`);
  }
  if (v.bad?.length) l.push("", "Skipped calls that are not plain literals: " + v.bad.join("; "));
  if (v.verdict === "nothing found")
    l.push("", "No disagreement was found. This is evidence, not proof.");
  if (v.verdict === "not enough versions")
    l.push(
      "",
      "Fewer than two independent versions could be loaded, so wrong answers cannot be found. Fix them and call check again.",
    );
  return l.join("\n");
}
