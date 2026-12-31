// Flaky tests: the same test command run many times in separate copies of a world, each with its own hash
// seed and time zone. A test that passes in some runs and fails in others is flaky; when all its failures
// share a time zone it depends on the clock rather than on chance. Flaky pytest tests are then run on their
// own, which tells shared state between tests apart from randomness inside one.

// POSIX time zones need no tz database, so they work on busybox too. Kiritimati is a whole day ahead of
// Los Angeles, so "today" differs between them for most of every day.
export const ZONES = [
  ["UTC", "UTC0"],
  ["Los Angeles", "PST8PDT,M3.2.0,M11.1.0"],
  ["Kolkata", "IST-5:30"],
  ["Kiritimati", "LINT-14"],
];

export const conditions = (n) =>
  Array.from({ length: n }, (_, i) => ({
    run: i + 1,
    seed: 1 + ((i * 7919) % 4294967295),
    zone: ZONES[i % ZONES.length][0],
    tz: ZONES[i % ZONES.length][1],
  }));

// Go keeps the results of passing tests and would only repeat them, so each run really runs. Minitest takes
// its order from SEED, which makes a failing run repeatable.
export const env = (c) =>
  `export PYTHONHASHSEED=${c.seed} SEED=${c.seed % 65536} TZ='${c.tz}' PYTEST_ADDOPTS="$PYTEST_ADDOPTS -rA -p no:cacheprovider" GOFLAGS="$GOFLAGS -count=1"\n`;

// Outcome of every test a runner printed: pytest with -rA, unittest with -v, node:test (TAP and spec),
// jest, vitest, go test -v, cargo test, RSpec, Minitest and PHPUnit. Failing wins when one name is printed
// with both outcomes. RSpec, Minitest and PHPUnit name only the failures, so their result is marked
// failuresOnly: a test they do not name in a finished run passed.
export function results(out) {
  const t = new Map(),
    put = (name, ok, why) => {
      name = name.trim();
      if (!name || name.length > 300) return;
      const was = t.get(name);
      if (!was || (was.ok && !ok)) t.set(name, { ok, why: why?.trim().slice(0, 200) || was?.why });
    };
  for (const raw of String(out).split("\n")) {
    const l = raw.replace(/\x1b\[[0-9;]*m/g, "").replace(/\r$/, "");
    let m;
    if ((m = /^(PASSED|FAILED|ERROR|XPASS\(strict\)) (\S+::\S+)(?: - (.*))?$/.exec(l)))
      put(m[2], m[1] === "PASSED", m[3]);
    else if ((m = /^(\S+::\S+) (PASSED|FAILED|ERROR)\b/.exec(l))) put(m[1], m[2] === "PASSED");
    else if ((m = /^(test\w*) \(([\w.]+)\) \.\.\. (ok|FAIL|ERROR)$/.exec(l)))
      put(m[2].endsWith("." + m[1]) ? m[2] : `${m[2]}.${m[1]}`, m[3] === "ok");
    else if ((m = /^ *(not ok|ok) \d+ - (.+?)(?: # (SKIP|TODO).*)?$/.exec(l))) {
      if (!m[3]) put(m[2], m[1] === "ok");
    } else if ((m = /^ *([✓✔√]|[✕✖×]) (.+?)(?: \(\d+(?:\.\d+)? ?m?s\))?$/.exec(l)))
      put(m[2], /[✓✔√]/.test(m[1]));
    else if ((m = /^\s*--- (PASS|FAIL): (\S+) \(/.exec(l))) put(m[2], m[1] === "PASS");
    else if ((m = /^test (\S+) \.\.\. (ok|FAILED)$/.exec(l))) put(m[1], m[2] === "ok");
    else if ((m = /^rspec \.\/\S+:\d+ # (.+)$/.exec(l))) put(m[1], false);
    else if ((m = /^(\S+#\S+) = [\d.]+ s = ([.FE])$/.exec(l))) put(m[1], m[2] === ".");
    else if ((m = /^([A-Z][\w:]*#\w+) \[[^\]]*\]:$/.exec(l))) put(m[1], false);
    else if ((m = /^\d+\) ([A-Za-z_\\][\w\\]*::\w+)/.exec(l))) put(m[1], false);
    else if (
      /^\d+ examples?, \d+ failures?/.test(l) ||
      /^\d+ runs, \d+ assertions, \d+ failures, \d+ errors/.test(l) ||
      /^(OK \(\d+ tests?, |Tests: \d+, Assertions: )/.test(l)
    )
      t.failuresOnly = true;
  }
  return t;
}

const pct = (k, n) => `${k} of ${n}`;

// What the runs say. runs: [{run, seed, zone, tz, code, out, tests: Map, dead}]
export function verdict(runs) {
  const ran = runs.filter((r) => !r.dead && !r.late),
    names = new Set(ran.flatMap((r) => [...r.tests.keys()])),
    flaky = [],
    broken = [];
  for (const name of [...names].sort()) {
    const seen = ran.filter((r) => r.tests.has(name) || r.tests.failuresOnly),
      at = (r) => r.tests.get(name) || { ok: true },
      bad = seen.filter((r) => !at(r).ok);
    if (!bad.length) continue;
    const zones = [...new Set(bad.map((r) => r.zone))],
      clean = zones.filter((z) => seen.every((r) => r.zone !== z || !at(r).ok)),
      x = {
        name,
        failed: bad.length,
        of: seen.length,
        why: bad.map((r) => r.tests.get(name).why).find(Boolean),
        runs: bad.map((r) => r.run),
        first: bad[0],
      };
    if (bad.length === seen.length) broken.push(x);
    else {
      // Every run in these zones failed and every other run passed: the clock, not chance.
      x.zones = clean.length === zones.length && seen.some((r) => at(r).ok) ? zones : null;
      flaky.push(x);
    }
  }
  // Without names from a known runner the exit code is all there is.
  const codes = ran.map((r) => r.code),
    whole = !names.size && codes.some((c) => c) && codes.some((c) => !c);
  return { ran, flaky, broken, whole, names: names.size };
}

export function report(command, runs, v, alone = new Map()) {
  const dead = runs.length - v.ran.length,
    head = `Ran \`${command.split("\n")[0].slice(0, 100)}\` ${runs.length} times in separate copies, each with its own PYTHONHASHSEED and one of ${ZONES.map((z) => z[0]).join(", ")} as time zone.${dead ? ` ${dead} runs did not finish.` : ""}`,
    again = (x) =>
      `PYTHONHASHSEED=${x.first.seed} TZ='${x.first.tz}' ${command.split("\n")[0].slice(0, 160)}`,
    o = [head];
  if (!v.ran.length) return o.concat("No run finished, so nothing can be said.").join("\n");
  if (v.whole)
    o.push(
      `\nThe command itself is flaky: it failed in ${pct(v.ran.filter((r) => r.code).length, v.ran.length)} runs, but its output names no tests Odgra can read (pytest, unittest -v, node --test, jest, vitest, go test -v, cargo test, RSpec, Minitest, PHPUnit).\nOne failing run (run ${v.ran.find((r) => r.code).run}):\n${v.ran.find((r) => r.code).out.slice(-1500)}`,
    );
  else if (!v.names)
    o.push(
      v.ran.every((r) => r.code)
        ? `\nIt failed every time and names no tests Odgra can read. Output of run 1:\n${v.ran[0].out.slice(-1500)}`
        : `\nIt passed every time. Its output names no tests Odgra can read, so only the exit code was compared.`,
    );
  else if (!v.flaky.length)
    o.push(`\nNo flaky test among ${v.names}: every test gave the same result in every run.`);
  for (const x of v.flaky) {
    const a = alone.get(x.name);
    o.push(
      `\nFLAKY ${x.name}: failed in ${pct(x.failed, x.of)} runs${x.why ? `\n  ${x.why}` : ""}\n  ${
        x.zones
          ? `Fails exactly when the time zone is ${x.zones.join(" or ")}: it depends on the local date or time, not on chance.`
          : `Failing runs: ${x.runs.join(", ")}, in no common time zone, so it looks like chance: randomness, ordering of a set or dict, timing or a race.`
      }${
        a
          ? `\n  On its own it failed in ${pct(a.failed, a.of)} runs: ${a.failed ? "the cause is inside the test or the code it calls." : "it fails only together with other tests, so they share state (a global, a file, a database, an environment variable) or depend on their order."}`
          : ""
      }\n  To try it again: ${again(x)}`,
    );
  }
  if (v.broken.length)
    o.push(
      `\nFailed in every run, so broken rather than flaky: ${v.broken
        .slice(0, 15)
        .map((x) => x.name + (x.why ? ` (${x.why.slice(0, 80)})` : ""))
        .join("; ")}${v.broken.length > 15 ? ` and ${v.broken.length - 15} more` : ""}`,
    );
  if (v.names && !v.flaky.length && !v.broken.length)
    o.push(
      `\nFor the README, if you like:\n[![odgra: no flaky tests in ${v.ran.length} runs](https://odgra.dev/api/badge/flaky/${v.ran.length})](https://odgra.dev)`,
    );
  if (v.flaky.length)
    o.push(
      `\nNothing was changed. A fix is done when \`flaky\` with the same command finds none of these again.`,
    );
  return o.join("\n");
}
