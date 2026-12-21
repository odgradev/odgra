// The worst day of a program: the same command, from the same moment, in eight worlds that each go wrong differently.
export const DAYS = {
  killed: "Killed halfway, then started again",
  full: "The disk fills up",
  readonly: "The folder is read-only",
  missing: "A data file is missing",
  cut: "A data file is cut in half",
  windows: "A data file was saved by a Windows editor",
  leap: "It is 29 February",
  2038: "It is after 19 January 2038",
};
// Object keys that look like numbers come first in JavaScript, so the order is written down.
export const ORDER = ["killed", "full", "readonly", "missing", "cut", "windows", "leap", "2038"];
const BAD = ["damaged", "silent", "hangs", "crashes"];
const size = (n) => (n === null ? "deleted" : n === 1 ? "1 byte" : `${n} bytes`),
  lost = (d) =>
    `${d.file} had ${size(d.was)} and ${d.now === null ? "is deleted" : "now has " + size(d.now)}`,
  VERBS = {
    empty: "emptied",
    write: "wrote to",
    create: "created",
    delete: "deleted",
    truncate: "shortened",
    rename: "renamed",
    link: "linked",
    "make folder": "created",
  };

// One sentence about what happened, for people and agents alike.
export function describe(id, v) {
  const m = v.moment && `${VERBS[v.moment.what] || "changed"} ${v.moment.file}`,
    when =
      id === "killed" && m
        ? `Killed right after it ${m} (file change ${v.moment.step}). `
        : id === "full" && m
          ? `No space left from file change ${v.moment.step} on (${v.moment.file}). `
          : v.input
            ? `With ${v.input}: `
            : "",
    files = v.lost?.length ? ` Different: ${v.lost.join(", ")}.` : "";
  const text = {
    damaged: () => `${v.files.map(lost).join("; ")}. That is neither the old nor the new content.`,
    silent: () =>
      v.again
        ? `Running it again reports success, but the result is wrong.${files}`
        : `It reports success, but the result is not the same as on a quiet day.${files}`,
    crashes: () =>
      v.again
        ? "Running it again fails."
        : `It fails: ${v.out.trim().split("\n").at(-1).slice(0, 200)}`,
    hangs: () => "It never finishes.",
    changed: () =>
      v.twice
        ? "It had already saved its result, so starting it again does the work a second time. Check that this is what you want."
        : `It finishes without a warning, but the result differs.${files} Check that this is what you want.`,
    stops: () => "It stops with an error and leaves your files as they were.",
    fine: () =>
      id === "killed"
        ? `Stopped at ${v.tried} different moments. Starting it again always gives the right result.`
        : "Same result as on a quiet day.",
    skipped: () => `Not tried: ${v.why}.`,
  }[v.fate]();
  return when + text + (v.left?.length ? ` It leaves ${v.left[0]} behind.` : "");
}

// from: a snapshot to start in. files: extra files to write into /work first.
export async function storm(og, { from = null, files, command, seconds = 20 }, on = () => {}) {
  const ask = async (w, kind) => {
    const r = await w.call("test", { storm: kind, command, seconds, total: 240 }),
      v = r.tests.find((t) => t.storm)?.storm;
    if (!v) throw Error(r.crash || (r.timeout ? "it took too long" : "the run did not finish"));
    return v;
  };
  const inWorld = async (snap, f) => {
    const free = await og.slot();
    let w;
    try {
      w = await og.fork(snap);
      return await f(w);
    } finally {
      w?.kill();
      free();
    }
  };
  const t = performance.now(),
    { calm, snap } = await inWorld(from, async (w) => {
      if (files) await w.call("write", { files });
      const calm = await ask(w, "calm");
      return { calm, snap: calm.code === 0 && (await w.call("save")).snap };
    });
  on("calm", calm);
  if (calm.code !== 0) return { calm, days: [], bad: 0, ms: performance.now() - t };
  const days = await Promise.all(
    ORDER.map(async (id) => {
      let v;
      try {
        v = await inWorld(snap, (w) => {
          on("start", id);
          return ask(w, id);
        });
      } catch (e) {
        v = { fate: "skipped", why: e.message };
      }
      v = { id, title: DAYS[id], ...v, bad: BAD.includes(v.fate) };
      v.text = describe(id, v);
      on("day", v);
      return v;
    }),
  );
  return { calm, days, bad: days.filter((d) => d.bad).length, ms: performance.now() - t };
}

export function report({ calm, days, bad }) {
  if (calm.code !== 0)
    return `${calm.late ? "The command does not finish on a quiet day" : `The command already fails on a quiet day (exit ${calm.code ?? "none"})`}, so nothing was tested.\n${calm.out}`;
  const order = [...days].sort((a, b) => b.bad - a.bad);
  return [
    `${bad} of ${days.length} bad days hurt this program. On a quiet day it takes ${calm.ms} ms and makes ${calm.changes} file changes.`,
    ...order.map((d) => `- [${d.bad ? "PROBLEM" : d.fate}] ${d.title}. ${d.text}`),
    ...(calm.shaky.length || !calm.steady
      ? [
          `Not compared, because it varies between quiet runs: ${[...calm.shaky, ...(calm.steady ? [] : ["the printed output"])].join(", ")}`,
        ]
      : []),
  ].join("\n");
}
