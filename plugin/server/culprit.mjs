// Which dependency update broke it. The lock file before an update and after it are compared package by
// package; then worlds install the new set with some packages held back at their old versions, many at
// once, and the project's check decides. Delta debugging (ddmin) narrows the set down, so a break that
// needs two updates together is found as well as one that needs one.
import { spawnSync } from "node:child_process";
import { Advisories } from "./advisories.mjs";
import { readLock, REQ, plain, tail, bench, judge, malware } from "./packages.mjs";
import * as locks from "./locks.mjs";

const NPM_FILES = ["package.json", "package-lock.json"],
  GROUPS = ["dependencies", "devDependencies", "optionalDependencies"],
  nameOf = (at, e) => e?.name || at.slice(at.lastIndexOf("node_modules/") + 13);

// ---- what changed ----
// npm: every installed copy of a package, by its place in node_modules.
export function npmChanges(before, after) {
  const A = JSON.parse(before["package-lock.json"]).packages || {},
    B = JSON.parse(after["package-lock.json"]).packages || {},
    versions = (P) => {
      const m = new Map();
      for (const [at, e] of Object.entries(P))
        if (at.includes("node_modules/") && !e.link && e.version) {
          const n = nameOf(at, e);
          (m.get(n) || m.set(n, new Set()).get(n)).add(e.version);
        }
      return m;
    },
    a = versions(A),
    b = versions(B),
    list = [];
  for (const [name, to] of b) {
    const from = a.get(name);
    if (!from) continue;
    const f = [...from].sort(),
      t = [...to].sort();
    if (f.join() !== t.join()) list.push({ name, from: f, to: t });
  }
  return {
    list: list.sort((x, y) => x.name.localeCompare(y.name)),
    added: [...b.keys()].filter((n) => !a.has(n)).length,
    removed: [...a.keys()].filter((n) => !b.has(n)).length,
  };
}

// The new lock with the named packages back at their old versions. Copies only the old lock has are kept,
// since an old version may need them; the manifest takes the old ranges of held back direct packages.
export function npmMix(before, after, held) {
  const A = JSON.parse(before["package-lock.json"]),
    B = JSON.parse(after["package-lock.json"]),
    mA = JSON.parse(before["package.json"]),
    mB = JSON.parse(after["package.json"]),
    pk = structuredClone(B.packages),
    keep = new Set(held);
  for (const [at, e] of Object.entries(A.packages)) if (!(at in pk)) pk[at] = e;
  for (const [at, e] of Object.entries(pk)) {
    if (!at.includes("node_modules/") || e.link) continue;
    const n = nameOf(at, e);
    if (!keep.has(n)) continue;
    pk[at] =
      A.packages[at] ||
      Object.entries(A.packages).find(
        ([x, y]) => x.includes("node_modules/") && nameOf(x, y) === n,
      )?.[1] ||
      e;
  }
  const root = (pk[""] = structuredClone(B.packages[""] || {}));
  for (const g of GROUPS)
    for (const n of keep) {
      if (mA[g]?.[n] !== undefined && mB[g]?.[n] !== undefined) mB[g][n] = mA[g][n];
      if (A.packages[""]?.[g]?.[n] !== undefined && root[g]?.[n] !== undefined)
        root[g][n] = A.packages[""][g][n];
    }
  const eol = (t) => (t.includes("\r\n") ? "\r\n" : "\n"),
    out = (o, t) =>
      JSON.stringify(o, null, /^[ \t]+/m.exec(t)?.[0] ?? 2).replace(/\n/g, eol(t)) + eol(t);
  return {
    "package.json": out(mB, after["package.json"]),
    "package-lock.json": out({ ...B, packages: pk }, after["package-lock.json"]),
  };
}

// pip: the pinned lines of requirements.txt.
const pins = (text) => {
  const m = new Map();
  for (const l of text.split(/\r?\n/)) {
    const r = REQ.exec(l);
    if (r?.[2] && !/^\s*-/.test(l)) m.set(plain(r[2]), { line: l, spec: r[4].trim() });
  }
  return m;
};
const pinned = (spec) => /^===?\s*([\w.!+-]+)$/.exec(spec)?.[1] || spec || "any";
export function pipChanges(before, after) {
  const a = pins(before["requirements.txt"]),
    b = pins(after["requirements.txt"]),
    list = [];
  for (const [name, x] of b) {
    const y = a.get(name);
    if (y && y.spec !== x.spec) list.push({ name, from: [pinned(y.spec)], to: [pinned(x.spec)] });
  }
  return {
    list: list.sort((x, y) => x.name.localeCompare(y.name)),
    added: [...b.keys()].filter((n) => !a.has(n)).length,
    removed: [...a.keys()].filter((n) => !b.has(n)).length,
  };
}
export function pipMix(before, after, held) {
  const a = pins(before["requirements.txt"]),
    keep = new Set(held),
    t = after["requirements.txt"];
  return {
    "requirements.txt": t
      .split(/(\r?\n)/)
      .map((l) => {
        const r = REQ.exec(l),
          n = r?.[2] && plain(r[2]);
        return n && keep.has(n) && a.has(n) && !/^\s*-/.test(l) ? a.get(n).line : l;
      })
      .join(""),
  };
}

// ---- narrowing down ----
// pass(held) is true when the check passes with those packages held back. Starts from all of them held
// back, which passes; ends with a set that cannot lose one package and still pass, or the smallest set
// found before the time is up. Each round tests its parts side by side.
export async function ddmin(all, pass, { width = 2, left = () => 999 } = {}) {
  let c = all,
    n = Math.max(2, Math.min(width, c.length)),
    rounds = 0;
  const split = (x, k) =>
    Array.from({ length: k }, (_, i) =>
      x.slice(Math.floor((i * x.length) / k), Math.floor(((i + 1) * x.length) / k)),
    );
  while (c.length > 1 && left() > 0) {
    rounds++;
    const parts = split(c, Math.min(n, c.length));
    let i = (await Promise.all(parts.map((p) => pass(p)))).indexOf(true);
    if (i >= 0) {
      c = parts[i];
      n = Math.max(2, Math.min(width, c.length));
      continue;
    }
    if (parts.length > 2 && left() > 0) {
      const rest = parts.map((_, j) => parts.filter((_, k) => k !== j).flat());
      i = (await Promise.all(rest.map((p) => pass(p)))).indexOf(true);
      if (i >= 0) {
        c = rest[i];
        n = Math.max(n - 1, 2);
        continue;
      }
    }
    if (n >= c.length) break;
    n = Math.min(c.length, n * 2);
  }
  return { held: c, rounds, done: c.length <= 1 || left() > 0 };
}

// ---- the old files ----
function fromGit(root, ref, folder, files) {
  const o = {};
  for (const f of files) {
    const r = spawnSync("git", ["-C", root, "show", `${ref}:./${folder ? folder + "/" : ""}${f}`], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
      windowsHide: true,
    });
    if (r.status) {
      if (/not a git repository/i.test(r.stderr))
        throw Error(
          "the project is not a git repository. Give the world with the old packages in `before`",
        );
      if (/unknown revision|bad revision|invalid object name/i.test(r.stderr))
        throw Error(`git does not know ${ref}`);
      return null;
    }
    o[f] = r.stdout;
  }
  return o;
}

// Every package manager Odgra can bisect: its files, the file that pins the versions, how to install and
// how the user takes the result.
export const KINDS = {
  npm: {
    files: NPM_FILES,
    lock: "package-lock.json",
    changes: npmChanges,
    mix: npmMix,
    install: "npm ci --prefer-offline --no-audit --no-fund || { rm -rf node_modules; false; }",
    take: "npm ci",
    page: (n, v) => `https://www.npmjs.com/package/${n}/v/${v}`,
  },
  pip: {
    files: ["requirements.txt"],
    lock: "requirements.txt",
    changes: pipChanges,
    mix: pipMix,
    install: `if [ -z "$VIRTUAL_ENV" ]; then [ -d /odgra/venv ] || python3 -m venv /odgra/venv; export VIRTUAL_ENV=/odgra/venv PATH="/odgra/venv/bin:$PATH"; fi; python3 -m pip install -q --disable-pip-version-check -r requirements.txt`,
    take: "pip install -r requirements.txt",
    page: (n, v) => `https://pypi.org/project/${n}/${v}/`,
  },
  ...locks,
};
const LOCKS = Object.entries(KINDS)
  .map(([k, x]) => `${x.lock} (${k})`)
  .join(", ");
const show = (c) => `${c.name} ${c.from.join(", ")} -> ${c.to.join(", ")}`;

export async function culprit(s, { check, before = "HEAD", folder = "", kind, seconds }) {
  folder = folder.replace(/^\/work(\/|$)/, "").replace(/^\.\/|\/+$/g, "");
  if (folder === ".") folder = "";
  if (folder && !s.good(folder)) throw Error(`bad folder name ${folder}`);
  const began = Date.now(),
    left = () => 480 - (Date.now() - began) / 1000,
    home = "/work" + (folder ? "/" + folder : ""),
    box = bench(s, home, left);
  await s.live();
  const start = s.at,
    now = await s.visit(start, async (w) => {
      const c = box(w),
        o = {};
      for (const f of new Set(Object.values(KINDS).flatMap((k) => k.files))) o[f] = await c.read(f);
      return o;
    });
  if (kind && !KINDS[kind]) throw Error(`kind must be one of ${Object.keys(KINDS).join(", ")}`);
  const has = Object.keys(KINDS).filter((k) => now[KINDS[k].lock] !== undefined);
  if (kind && !has.includes(kind)) throw Error(`there is no ${KINDS[kind].lock} in ${home}`);
  if (!kind && has.length > 1)
    throw Error(
      `this folder has ${has.map((k) => KINDS[k].lock).join(" and ")}. Say which in \`kind\``,
    );
  kind ??= has[0];
  if (!kind)
    throw Error(
      `no lock file in ${home}: one of ${LOCKS}. Put the project in first, or name its folder`,
    );
  const K = KINDS[kind],
    files = K.files,
    after = Object.fromEntries(files.map((f) => [f, now[f]])),
    missing = files.filter((f) => after[f] === undefined);
  if (missing.length) throw Error(`no ${missing.join(" or ")} in ${home}`);

  // The files from before the update: a world, or a git revision of the real project.
  let old, from;
  if (typeof before === "number" || /^\d+$/.test(String(before))) {
    const id = +before;
    s.node(id);
    old = await s.visit(id, async (w) => {
      const c = box(w),
        o = {};
      for (const f of files) o[f] = await c.read(f);
      return files.every((f) => o[f] !== undefined) ? o : null;
    });
    from = `world ${id}`;
  } else {
    if (!/^[\w./~^@{}-]+$/.test(before))
      throw Error("before must be a world number or a git revision");
    old = fromGit(s.project(), before, folder, files);
    from = `git ${before}`;
  }
  if (!old)
    throw Error(`${from} has no ${files.join(" and ")} in ${folder || "the project folder"}`);

  const diff = K.changes(old, after),
    mix = (held) => K.mix(old, after, held),
    head = `${diff.list.length} packages changed version between ${from} and world ${start}${diff.added || diff.removed ? ` (${diff.added} added, ${diff.removed} gone)` : ""}.`;
  if (!diff.list.length)
    return `${head} ${kind === "pip" ? "The pinned requirements" : "The lock files"} list the same versions, so the break is not in a version change. Try blame with the same check.`;

  // Known malware among the versions about to be installed stops it before anything is installed.
  const evil = await malware(
    new Advisories(kind),
    diff.list.flatMap((c) => [...c.from, ...c.to].map((v) => [c.name, v])),
  );
  if (evil) return evil;

  const install = K.install,
    put = async (c, set) => {
      for (const [f, b] of Object.entries(set)) await c.write(f, b);
    },
    t = (n) => Math.max(5, Math.min(seconds || 120, left() + 30));

  // One world with both sets installed, so that every later install finds the packages in its cache.
  const free = await s.og.slot(),
    base = s.add(start, `packages of ${from} and of world ${start}`);
  let was, is;
  try {
    const w = await s.og.fork(s.node(start).snap),
      c = box(w);
    try {
      await put(c, old);
      await c.must(install, 300);
      was = await judge(c, check, t());
      await put(c, after);
      await c.must(install, 300);
      is = await judge(c, check, t());
      await s.store(base, w);
      base.status = is.ok ? "passed" : "failed";
    } finally {
      w.kill();
    }
  } catch (e) {
    base.status = "dead";
    throw Error(`installing the packages failed: ${e.message}`);
  } finally {
    free();
  }
  if (is.ok)
    return `${head}\nThe check passes with the new packages too (world ${base.id}), so no update is to blame here.${is.shaky ? " It failed once and passed when run again: try flaky with it." : ""}`;
  if (!was.ok)
    return `${head}\nThe check fails with the old packages as well, so the update did not break it:\n${tail(was.out, 900)}\n\nTry blame with the same check to find the step that did.`;

  // Narrowing down, each try in a copy of that world.
  const seen = new Map(),
    worlds = new Map(),
    pass = async (held) => {
      const key = [...held].sort().join(" ");
      if (!seen.has(key))
        seen.set(
          key,
          s
            .visit(base.id, async (w) => {
              const c = box(w);
              await put(c, mix(held));
              try {
                await c.must(install, 240);
              } catch {
                return false;
              }
              return (await judge(c, check, t(), { left })).ok;
            })
            .catch(() => false),
        );
      return seen.get(key);
    },
    names = diff.list.map((c) => c.name);
  if (!(await pass(names)))
    return `${head}\nThe check fails even with every changed package back at its old version on top of the new lock, so the break comes from packages that were added or removed with the update, or the mix of the two lock files does not install. Compare world ${base.id} with ${from}, or try blame.`;
  const r = await ddmin(names, pass, {
      width: Math.max(2, s.og.maxLive || 2),
      left: () => left() - 60,
    }),
    guilty = diff.list.filter((c) => r.held.includes(c.name));

  // The fix as a world of its own: everything new except the culprits. And the culprits alone, new.
  const keepWorld = async (label, held) => {
    const go = await s.og.slot(),
      n = s.add(base.id, label);
    try {
      const w = await s.og.fork(base.snap),
        c = box(w);
      try {
        await put(c, mix(held));
        await c.must(install, 240);
        const j = await judge(c, check, t());
        n.code = j.ok ? 0 : 1;
        n.out = j.out;
        await s.store(n, w);
        n.status = j.ok ? "passed" : "failed";
        return { n, ok: j.ok, out: j.out };
      } finally {
        w.kill();
      }
    } catch (e) {
      n.status = "dead";
      n.why = e.message;
      return { n, ok: null };
    } finally {
      go();
    }
  };
  const [fix, alone] = await Promise.all([
    keepWorld(`all updates except ${r.held.join(", ")}`, r.held),
    names.length > r.held.length
      ? keepWorld(
          `only ${r.held.join(", ")} updated`,
          names.filter((n) => !r.held.includes(n)),
        )
      : null,
  ]);
  const vias = new Map();
  if (kind === "npm") {
    try {
      for (const p of readLock(after["package-lock.json"], after["package.json"]).list)
        vias.set(
          p.name,
          p.direct ? "direct" : "inside, via " + (p.via.slice(0, 3).join(", ") || "?"),
        );
    } catch {}
  } else if (kind === "pip") for (const c of guilty) vias.set(c.name, "pinned in requirements.txt");

  const lines = [
    head,
    `With the old packages (${from}) the check passes; with the new ones (world ${base.id}) it fails:\n${tail(is.out, 900)}`,
    `\n${guilty.length === 1 ? "Holding back this update is enough for the check to pass" : `All ${guilty.length} of these updates must be held back for the check to pass`}${r.done ? "" : " (time ran out, so the set may still be larger than needed)"}:`,
    ...guilty.map(
      (c) =>
        `  ${show(c)}${vias.get(c.name) ? ` (${vias.get(c.name)})` : ""}\n    ${K.page(c.name, c.to[0])}`,
    ),
    `\nFound in ${r.rounds} rounds, ${seen.size} installs in all.`,
  ];
  if (fix.ok)
    lines.push(
      `World ${fix.n.id} has every other update and the check passes there. To take it, call keep with world ${fix.n.id} and save ${JSON.stringify(files.map((f) => (folder ? folder + "/" : "") + f))}, then run ${K.take} in the real project.`,
    );
  else
    lines.push(
      `Holding ${r.held.join(", ")} back did not pass when tried again (world ${fix.n.id}): the check may be flaky.`,
    );
  if (alone)
    lines.push(
      alone.ok === false
        ? `With only ${r.held.join(", ")} updated and the rest old, the check fails too (world ${alone.n.id}): the cause is in ${guilty.length === 1 ? "this package" : "these packages"}.`
        : alone.ok
          ? `With only ${r.held.join(", ")} updated and the rest old, the check passes (world ${alone.n.id}): it breaks only together with other updates.`
          : "",
    );
  lines.push(
    `\nTo keep the new version instead, adapt the code in world ${base.id} until the check passes. You are still in world ${s.at}.`,
  );
  return lines.filter(Boolean).join("\n");
}
