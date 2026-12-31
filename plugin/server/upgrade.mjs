// Vulnerable packages: find them, try the fixes in separate worlds, and let the project's own tests decide.
import { Advisories, order, line, each } from "./advisories.mjs";
import { npm, pip, q, SAFE, tail, bench, judge, Road, preview, malware } from "./packages.mjs";
import { Lookout } from "./lookout.mjs";
import { changes as licenseChanges } from "./licenses.mjs";

// ---- what the security world knows beyond OSV.dev ----
// Socket.dev reads the code of each version. Known malware in OSV.dev stops an upgrade already; this also
// stops it for code that Socket finds hostile before any advisory is written. One call, the direct
// packages first, because its free quota is small.
export async function hostile(L, kind, pairs, direct = []) {
  const first = new Set(direct),
    pick = [...pairs].sort((a, b) => first.has(b[0]) - first.has(a[0])).slice(0, 100),
    r = await L.ask("packages", {
      kind,
      packages: pick.map(([name, version]) => ({ name, version })),
      only: ["socket"],
    }).catch(() => null),
    bad = Object.entries(r?.packages || {}).filter(([, v]) => v.socket?.hostile);
  if (!bad.length) return null;
  return `STOPPED before installing anything: Socket.dev found hostile code in ${bad.length > 1 ? "these packages" : "this package"}:\n\n${bad
    .map(([k, v]) => `${k}: ${v.socket.alerts.filter((x) => !/cve/i.test(x)).join(", ")}`)
    .join(
      "\n",
    )}\n\nTell the user now. If it was ever installed on their computer, passwords and keys there may have been stolen.`;
}
// Attacked in the wild (CISA KEV), public exploit code (Vulners) and severity (NVD), for each hole.
export async function exploited(L, holes) {
  const cves = [...new Set(holes.flatMap((h) => h.cves))];
  if (!cves.length) return [];
  const r = await L.vulns(cves).catch(() => null);
  for (const h of holes) {
    const known = h.cves.map((c) => r?.cves?.[c]).filter(Boolean);
    h.kev = known.some((x) => x.kev);
    h.ransomware = known.some((x) => x.kev?.ransomware);
    h.exploits = Math.max(0, ...known.map((x) => x.vulners?.exploits || 0));
    const s = known.map((x) => x.nvd?.score).filter((x) => typeof x === "number");
    h.cvss = s.length ? Math.max(...s) : null;
  }
  return r?.sources || [];
}
// Which hosts a world talked to since it started. Only the laptop machine can tell.
const heard = (w) => w.call("net").catch(() => null);
// Package registries and code hosts that installs are expected to reach.
const HOME = {
  npm: /(^|\.)(npmjs\.org|npmjs\.com|yarnpkg\.com|github\.com|githubusercontent\.com|nodejs\.org)$/,
  pip: /(^|\.)(pypi\.org|pythonhosted\.org|github\.com|githubusercontent\.com|python\.org)$/,
  cargo: /(^|\.)(crates\.io|rust-lang\.org|github\.com|githubusercontent\.com)$/,
  go: /(^|\.)(proxy\.golang\.org|sum\.golang\.org|golang\.org|go\.dev|storage\.googleapis\.com|github\.com|githubusercontent\.com|gopkg\.in)$/,
  bundler: /(^|\.)(rubygems\.org|ruby-lang\.org|github\.com|githubusercontent\.com)$/,
  composer:
    /(^|\.)(packagist\.org|getcomposer\.org|github\.com|githubusercontent\.com|codeload\.github\.com)$/,
};
// The hosts that installing talked to beyond the registries, and what the security world knows of them.
export async function wires(L, kind, notes) {
  const out = new Map();
  for (const n of notes.filter(Boolean))
    for (const h of n.hosts) {
      const k = h.name || h.ip;
      if (!(HOME[kind] || HOME.npm).test(k))
        out.set(k, [...new Set([...(out.get(k) || []), ...h.ports])]);
    }
  if (!notes.some(Boolean)) return { line: "", alarm: [] };
  if (!out.size)
    return { line: "While installing, the packages reached only their registries.", alarm: [] };
  const r = await L.ask("hosts", { hosts: [...out.keys()].slice(0, 40) }).catch(() => null),
    alarm = Object.entries(r?.hosts || {})
      .filter(([, v]) => v.bad)
      .map(([h, v]) => `installing reached ${h}, known as hostile: ${v.bad.join("; ")}`);
  return {
    line: `While installing, the packages also reached: ${[...out].map(([h, p]) => `${h} (${p.join(", ")})`).join(", ")}${r?.sources?.length ? ` (checked with ${r.sources.join(", ")})` : " (no threat feed could be asked, so they are not checked)"}.`,
    alarm,
  };
}
// Who stands behind the versions an upgrade brings in, and whether anything is wrong with their files.
export async function origins(L, kind, list) {
  const r = await L.packages(
      kind,
      list.map((p) => ({ name: p.name, version: p.version })),
      { deep: true, vt: 4 },
    ).catch(() => null),
    lines = [],
    alarm = [];
  for (const [k, v] of Object.entries(r?.packages || {})) {
    const bits = [];
    if (v.provenance) bits.push(`signed build provenance from ${v.repo || "its repository"}`);
    else if (v.repo) bits.push(`no signed build provenance (source ${v.repo})`);
    if (v.scorecard)
      bits.push(
        `OpenSSF Scorecard ${v.scorecard.score}/10${v.scorecard.weak.length ? ` (weak: ${v.scorecard.weak.join(", ")})` : ""}`,
      );
    const risky = (v.socket?.alerts || []).filter((x) => !/cve/i.test(x));
    if (risky.length) bits.push(`Socket.dev: ${risky.join(", ")}`);
    const scans = v.virustotal || [];
    if (scans.some((x) => x.malicious > 0))
      alarm.push(
        `${k}: ${scans.map((x) => `${x.malicious} of ${x.engines} antivirus engines flag ${x.file}`).join("; ")}`,
      );
    else if (scans.some((x) => x.engines))
      bits.push(
        `files clean on VirusTotal (${Math.max(...scans.map((x) => x.engines || 0))} engines)`,
      );
    if (v.malwarebazaar?.length)
      alarm.push(
        `${k}: MalwareBazaar knows ${v.malwarebazaar.map((x) => x.file).join(", ")} as malware`,
      );
    if (v.socket?.hostile) alarm.push(`${k}: Socket.dev finds hostile code (${risky.join(", ")})`);
    if (bits.length) lines.push(`  ${k}: ${bits.join("; ")}`);
  }
  return { lines, alarm, sources: r?.sources || [], failed: Object.keys(r?.failed || {}) };
}

// ---- the plan ----
export const together = (changes) => {
  const o = { set: {}, update: [], override: {} };
  for (const c of changes) {
    for (const k of ["set", "override"])
      for (const [n, v] of Object.entries(c[k] || {}))
        if (!o[k][n] || order(v, o[k][n]) > 0) o[k][n] = v;
    o.update = [...new Set([...o.update, ...(c.update || [])])];
  }
  return o;
};
const words = (c) =>
  [
    ...Object.entries(c.set || {}).map(([n, v]) => `${n} ${v}`),
    ...(c.update || []).map((n) => `${n} refreshed`),
    ...Object.entries(c.override || {}).map(([n, v]) => `${n} forced to ${v}`),
  ].join(", ");
const NAMES = { "cisa-kev": "CISA KEV", nvd: "NVD", vulners: "Vulners" };
const LEVELS = ["unrated", "low", "moderate", "high", "critical"];
// Attacked in the wild first, then with public exploit code, then by the odds of an attack and severity.
const urgent = (a, b) =>
  !!b.kev - !!a.kev ||
  (b.exploits > 0) - (a.exploits > 0) ||
  (b.odds ?? -1) - (a.odds ?? -1) ||
  b.level - a.level;

// Vulnerable packages grouped by name, the ones most likely to be attacked first.
function group(list, A) {
  const by = new Map();
  for (const p of list) {
    const holes = A.holes(p.name, p.version);
    if (!holes.length) continue;
    const key = p.name + (p.direct ? "" : " inside"),
      g = by.get(key) || {
        key,
        name: p.name,
        direct: p.direct,
        versions: [],
        via: [],
        holes: [],
        dev: true,
      };
    g.versions = [...new Set([...g.versions, p.version])].sort(order);
    g.via = [...new Set([...g.via, ...p.via])];
    g.dev &&= !!p.dev;
    for (const h of holes) if (!g.holes.some((x) => x.ids[0] === h.ids[0])) g.holes.push(h);
    by.set(key, g);
  }
  return [...by.values()];
}
const rank = (g) => {
  const o = g.holes.map((h) => h.odds).filter((x) => x !== null && x !== undefined);
  g.odds = o.length ? Math.max(...o) : null;
  g.level = Math.max(...g.holes.map((h) => h.level));
  g.kev = g.holes.some((h) => h.kev);
  g.cvss = Math.max(0, ...g.holes.map((h) => h.cvss || 0)) || null;
  g.exploits = Math.max(0, ...g.holes.map((h) => h.exploits || 0));
  return g;
};

export async function upgrade(s, { check, folder = "", kind, packages, seconds }) {
  folder = folder.replace(/^\/work(\/|$)/, "").replace(/^\.\/|\/+$/g, "");
  const began = Date.now(),
    left = () => 470 - (Date.now() - began) / 1000,
    home = "/work" + (folder && folder !== "." ? "/" + folder : ""),
    box = bench(s, home, left);
  if (folder && folder !== "." && !s.good(folder)) throw Error(`bad folder name ${folder}`);
  await s.live();
  const start = s.at,
    has = await s.visit(start, async (w) => {
      const c = box(w);
      const r = await c.run(
        "find . -mindepth 2 -maxdepth 4 \\( -name node_modules -o -name '.*' -o -name venv \\) -prune -o \\( -name package-lock.json -o -name requirements.txt \\) -printf '%h\\n' | sort -u | head -20",
        20,
      );
      return {
        npm: !!(await c.read("package.json")),
        pip: !!(await c.read("requirements.txt")),
        more: r.code
          ? []
          : r.out
              .split("\n")
              .filter(Boolean)
              .map((d) => `${home}/${d.slice(2)}`),
      };
    });
  if (!kind && has.npm && has.pip)
    throw Error("this folder has both package.json and requirements.txt. Say which in `kind`");
  kind ??= has.npm ? "npm" : "pip";
  if (!has[kind])
    throw Error(
      `there is no ${kind === "npm" ? "package.json" : "requirements.txt"} in ${home}. Put the project in first, or name its folder`,
    );
  const M = kind === "npm" ? npm : pip,
    A = new Advisories(kind),
    L = (s.lookout ??= new Lookout(s.site));

  // Malware runs while it is being installed, so everything is looked up before anything is installed.
  const first = await s.visit(start, (w) => preview(M, box(w))),
    evil = (await malware(A, first.pairs)) || (await hostile(L, kind, first.pairs, first.direct));
  if (evil) return evil;

  // The project as it is, installed, as a world of its own.
  let talked = null;
  const { n: base } = await s.step("install packages", async (w) => {
    const c = box(w);
    if (first.lock) await c.write("package-lock.json", first.lock);
    await c.must(M.install, 300);
    talked = await heard(w);
  });
  const survey = async (w) => {
      const r = await M.list(box(w));
      await A.ask(r.list.map((p) => [p.name, p.version]));
      return { ...r, bad: group(r.list, A) };
    },
    weigh = (bad) => bad.reduce((a, g) => a + g.holes.length, 0);
  seconds = Math.min(seconds || 120, 240);
  const now = await s.visit(base.id, async (w) => {
    const r = await survey(w);
    if (check && r.bad.length) r.check = await judge(box(w), check, seconds);
    return r;
  });
  // A broken upgrade often makes tests hang. No need to wait much longer than they normally take.
  if (now.check?.ms) seconds = Math.min(seconds, Math.max(30, Math.ceil(now.check.ms / 125)));
  const holes = now.bad.flatMap((g) => g.holes);
  const [, seen] = await Promise.all([A.scores(holes), exploited(L, holes)]);
  let items = now.bad.map(rank).sort(urgent);
  const total = weigh(items),
    hidden = now.hidden
      ? ` ${now.hidden} package${now.hidden > 1 ? "s" : ""} from private sources, git or folders ${now.hidden > 1 ? "were" : "was"} not looked up.`
      : "";
  const count = `${now.list.length} ${kind === "npm" ? "packages in package-lock.json" : "installed packages"}`,
    more = has.more.length
      ? ` Not looked at, because they have packages of their own: ${has.more.join(", ")}. Call upgrade with each as folder.`
      : "";
  if (!items.length)
    return `No known vulnerabilities in ${count} (OSV.dev).${hidden}${more} You are in world ${s.at}.`;
  const row = (g) => {
      const top = [...g.holes].sort(urgent)[0],
        facts = [
          LEVELS[g.level] + (g.cvss ? ` (CVSS ${g.cvss})` : ""),
          `${g.holes.length} known hole${g.holes.length > 1 ? "s" : ""}`,
          g.kev
            ? `ATTACKED IN THE WILD (CISA KEV${g.holes.some((h) => h.ransomware) ? ", used by ransomware" : ""})`
            : "",
          g.exploits ? `${g.exploits} public exploit${g.exploits > 1 ? "s" : ""}` : "",
          g.odds === null
            ? ""
            : `${g.odds < 0.001 ? "under 0.1" : (g.odds * 100).toFixed(1)}% chance of attacks within 30 days`,
        ].filter(Boolean);
      return `${g.name} ${g.versions.join(", ")}${g.direct ? "" : ` (inside ${g.via.slice(0, 3).join(", ") || "another package"})`}${g.dev && kind === "npm" ? " [development only]" : ""}: ${facts.join(", ")}\n  ${top.title} (${top.ids[0]})`;
    },
    table = `${total} known hole${total > 1 ? "s" : ""} in ${items.length} of ${count}, most urgent first (${["OSV.dev", "EPSS", ...seen.map((x) => NAMES[x] || x)].join(", ")}):\n\n${items.slice(0, 25).map(row).join("\n")}${items.length > 25 ? `\nand ${items.length - 25} more` : ""}${hidden || more ? "\n" + (hidden + more).trim() : ""}`;
  if (packages?.length) items = items.filter((g) => packages.includes(g.name));
  if (!items.length) return `${table}\n\nNone of the packages you named has a known hole.`;
  if (!check)
    return `${table}\n\nNothing was changed. Call upgrade again with check, the command that runs the project's tests, and the fixes are tried.`;
  if (!now.check.ok)
    return `${table}\n\nThe check already fails before any change, so it cannot judge an upgrade. You are in world ${s.at}, with the packages installed.\n\n${now.check.out}`;

  // ---- ways to fix each package, the smallest step first ----
  const inner = items.filter((g) => !g.direct);
  let reach = new Set();
  if (kind === "npm" && inner.length)
    reach = await s
      .visit(base.id, async (w) => {
        await M.apply(box(w), { update: inner.map((g) => g.name) }, true);
        const still = new Set((await survey(w)).bad.map((g) => g.key));
        return new Set(inner.filter((g) => !still.has(g.key)).map((g) => g.name));
      })
      .catch(() => new Set());
  await each(items, 6, async (g) => {
    const from = g.versions[0],
      { steps, best } = await A.ladder(g.name, from),
      fine = steps.filter((v) => SAFE.test(v) && order(v, g.versions.at(-1)) >= 0);
    g.best = best === null ? g.holes.length : best;
    if (g.direct) g.ways = fine.map((v) => ({ set: { [g.name]: v } }));
    else {
      g.ways = [];
      if (reach.has(g.name)) g.ways.push({ update: [g.name] });
      else {
        const pin = kind === "pip" && fine.length ? { [g.name]: fine[0] } : {};
        if (pin[g.name]) g.ways.push({ set: pin });
        const up = await each(g.via.slice(0, 4), 4, async (p) => {
          const v = now.list.find((x) => x.direct && x.name === p)?.version;
          return [p, v && (await A.lift(p, v, g.name))];
        });
        if (up.length && g.via.length <= 4 && up.every(([, v]) => v && SAFE.test(v)))
          g.ways.push({ set: { ...pin, ...Object.fromEntries(up) } });
        const own = now.list.some((x) => x.direct && x.name === g.name);
        if (kind === "npm" && fine.length && !own && new Set(g.versions.map(line)).size === 1)
          g.ways.push({ override: { [g.name]: fine[0] } });
      }
    }
  });
  const can = items.filter((g) => g.ways.length),
    cannot = items.filter((g) => !g.ways.length);
  const none = cannot.length
    ? `\n\nNo fix found for: ${cannot.map((g) => g.name + (g.direct ? "" : ` (inside ${g.via.slice(0, 2).join(", ")})`)).join(", ")}. ${cannot.length > 1 ? "They need" : "It needs"} another package or a decision by the user.`
    : "";
  if (!can.length) return `${table}${none}`;

  // ---- worlds ----
  let made = 0;
  const road = new Road();
  const attempt = async (from, change, label) => {
      made++;
      const n = s.add(from.id, label.slice(0, 80)),
        t = { n, change, ok: false, left: Infinity };
      try {
        await s.visit(from.id, (w) =>
          road.share(async () => {
            const c = box(w);
            await M.apply(c, change);
            t.talked = await heard(w);
            const r = await survey(w);
            Object.assign(
              t,
              { bad: r.bad, list: r.list, left: weigh(r.bad) },
              await judge(c, check, seconds, { road, normal: now.check.ms, left }),
            );
            n.out = t.out;
            await s.store(n, w);
          }),
        );
      } catch (e) {
        t.net = !!e.net;
        t.out = "could not be installed: " + e.message;
        n.why = e.message;
      }
      n.status = t.ok ? "passed" : t.bad ? "failed" : "dead";
      return t;
    },
    open = (t, g) => (t.bad.find((x) => x.key === g.key)?.holes.length || 0) > g.best;
  const root = { n: base, ok: true, left: total, bad: now.bad, list: now.list },
    small = together(can.map((g) => g.ways[0])),
    large = together(can.map((g) => g.ways.at(-1))),
    differ = JSON.stringify(small) !== JSON.stringify(large);
  const [low, high] = await Promise.all([
    attempt(base, small, "smallest steps"),
    differ ? attempt(base, large, "newest versions") : null,
  ]);
  let win = [low, high, root].filter((t) => t?.ok).sort((a, b) => a.left - b.left)[0];
  const blamed = [];
  const todo = can.filter((g) => open(win, g));
  let late = false;
  if (todo.length && !(can.length === 1 && !differ)) {
    // Smaller experiments: first the smallest step of each one alone, with all
    // refreshed inner packages as one, then the other ways for those that failed.
    const tries = new Map(todo.map((g) => [g, []])),
      hits = new Map(),
      done = new Map(
        can.length === 1
          ? [low, high].filter(Boolean).map((x) => [JSON.stringify(x.change), x])
          : [],
      ),
      go = async (gs, change) => {
        const key = JSON.stringify(together([change]));
        if (!done.has(key)) {
          if (left() < 60) return void (late = true);
          done.set(key, attempt(win.n, together([change]), words(change)));
        }
        const t = await done.get(key);
        if (t.net) late = true;
        else for (const g of gs) tries.get(g).push({ change, t });
      },
      // The first way that works, in the order of the ways and not of the clock.
      settle = () => {
        for (const g of todo) {
          const works = tries.get(g).filter(({ t }) => t.ok && !open(t, g)),
            at = (x) => (x.change.update ? 0 : 1 + g.ways.indexOf(x.change));
          if (works.length) hits.set(g, { g, ...works.sort((x, y) => at(x) - at(y))[0] });
        }
      },
      fresh = todo.filter((g) => g.ways[0].update),
      rest = (gs, from) =>
        Promise.all(gs.flatMap((g) => g.ways.slice(from).map((change) => go([g], change))));
    await Promise.all([
      fresh.length && go(fresh, { update: fresh.map((g) => g.name) }),
      ...todo.filter((g) => !fresh.includes(g)).map((g) => go([g], g.ways[0])),
    ]);
    settle();
    const missed = todo.filter((g) => !hits.has(g));
    await Promise.all([
      rest(
        missed.filter((g) => !fresh.includes(g) || fresh.length === 1),
        1,
      ),
      fresh.length > 1 &&
        rest(
          missed.filter((g) => fresh.includes(g)),
          0,
        ),
    ]);
    settle();
    for (const g of todo)
      if (!hits.has(g) && tries.get(g).length) blamed.push({ g, tries: tries.get(g) });
      else if (!hits.has(g)) late = true;
    const good = [...hits.values()].filter((x, i, all) => all.findIndex((y) => y.t === x.t) === i);
    if (good.length === 1 || (good.length && left() < 60)) {
      win = good[0].t;
      late ||= good.length > 1;
    } else if (good.length) {
      const all = await attempt(
        win.n,
        together(good.map((x) => x.change)),
        "all fixes that pass alone",
      );
      if (all.ok) win = all;
      else {
        // They pass alone but not together: add them one after the other.
        win = good[0].t;
        for (const x of good.slice(1)) {
          if (left() < 60) {
            late = true;
            break;
          }
          const t = await attempt(win.n, together([x.change]), `and ${words(x.change)}`);
          if (t.ok) win = t;
          else blamed.push({ g: x.g, tries: [{ ...x, t }], pair: true });
        }
      }
    }
  } else if (todo.length)
    for (const g of todo) blamed.push({ g, tries: [{ change: g.ways[0], t: low }] });

  const why = blamed.length
    ? `\n\nThese upgrades break the project:\n\n${blamed
        .map(
          ({ g, tries, pair }) =>
            `${g.name}${pair ? " (passes alone, fails with the others)" : ""}\n${tries
              .map(
                ({ change, t }) =>
                  `  ${words(change)}: ${t.ok ? "the check passes, but the hole stays" : t.bad ? `check fails (world ${t.n.id})` : "not installable"}`,
              )
              .join("\n")}\n${tail(tries.at(-1).t.out || "", 600)}`,
        )
        .join("\n\n")}`
    : "";
  const stuck = blamed
      .map(({ tries }) => tries.findLast(({ t }) => t.bad && !t.ok && !t.net)?.t.n.id)
      .filter((x) => x !== undefined),
    next = (won) =>
      stuck.length
        ? `\n\n${stuck.length > 1 ? `Worlds ${stuck.join(", ")} each have` : `World ${stuck[0]} has`} a broken upgrade installed. To take it, the code must change: call keep with that world and no save, edit the code there until the check passes${won ? `, then call merge with b ${won} and the same check, so that the other fixes are in it too` : ""}.`
        : "";
  const cost = `Tried ${made} world${made > 1 ? "s" : ""} in ${Math.round((Date.now() - began) / 1000)} s.${late ? " Not everything could be tried in time. Call upgrade again from the world below to go on." : ""}`;
  if (win === root)
    return `${table}\n\nNo upgrade passes the check. ${cost} You are still in world ${s.at}.${why}${next()}${none}`;

  // A test that never touches a package says nothing about it. So: take the package away and see.
  const before = new Map(now.list.map((p) => [p.at, p.version])),
    moved = win.list.filter((p) => before.get(p.at) !== p.version),
    mine = moved.filter((p) => p.direct || can.some((g) => g.name === p.name)),
    blind = [];
  let asked = 0;
  await Promise.all(
    [...new Set(mine.map((p) => p.name))].slice(0, 10).map(async (name) => {
      if (left() < 45) return;
      await s
        .visit(win.n.id, async (w) => {
          const c = box(w);
          await c.must(M.remove(c, name, win.list), 60);
          const r = await c.run(check, seconds);
          asked++;
          if (!r.code) blind.push(name);
        })
        .catch(() => {});
    }),
  );
  const direct = moved
      .filter((p) => p.direct)
      .map(
        (p) =>
          `${p.name} ${before.get(p.at) || "(new)"} -> ${p.version}${now.list.some((x) => x.direct && x.name === p.name) ? "" : " (new line, to raise it inside another package)"}`,
      ),
    names = await s.visit(win.n.id, async (w) => {
      const c = box(w),
        files = kind === "npm" ? M.manifests : Object.keys(await pip.files(c)),
        was = await s.visit(start, async (v) => {
          const o = {};
          for (const f of files) o[f] = await box(v).read(f);
          return o;
        }),
        out = [];
      for (const f of files) if ((await c.read(f)) !== was[f]) out.push((home + "/" + f).slice(6));
      return out;
    }),
    forced = Object.entries(
      JSON.parse(
        (kind === "npm" && (await s.visit(win.n.id, (w) => box(w).read("package.json")))) || "{}",
      ).overrides || {},
    );
  const fresh = [...new Map(mine.map((p) => [p.name + "@" + p.version, p])).values()].slice(0, 20),
    supply =
      fresh.length && left() > 30
        ? await origins(L, kind, fresh)
        : { lines: [], alarm: [], sources: [], failed: [] };
  const wire = await wires(L, kind, [talked, win.talked]);
  // a new version under another license, from ClearlyDefined
  const lic =
    left() > 15
      ? await licenseChanges(
          kind,
          moved.map((p) => ({ name: p.name, from: before.get(p.at), to: p.version })),
        )
      : [];
  const lines = [
    ...supply.alarm.map((x) => `DANGER: ${x}`),
    ...wire.alarm.map((x) => `DANGER: ${x}`),
    `World ${win.n.id} passes the check with ${win.left} of ${total} known holes left.`,
    direct.length ? `Changed: ${direct.join(", ")}` : "",
    moved.length > direct.length
      ? `and ${moved.length - direct.length} package${moved.length - direct.length > 1 ? "s" : ""} inside them`
      : "",
    forced.length && kind === "npm"
      ? `package.json now forces versions through overrides: ${forced.map(([n, v]) => `${n} ${typeof v === "string" ? v : "..."}`).join(", ")}`
      : "",
    win.shaky ? "The check failed once and passed the second time, so it is not steady." : "",
    win === low && high?.ok ? `World ${high.n.id}, with the newest versions, passes too.` : "",
    blind.length
      ? `WARNING: the check also passes when ${blind.join(", ")} ${blind.length > 1 ? "are" : "is"} deleted completely. It does not test ${blind.length > 1 ? "them" : "it"}, so passing proves nothing there.`
      : asked && asked === new Set(mine.map((p) => p.name)).size
        ? "The check does use every upgraded package: it fails when one is deleted."
        : "",
    wire.line,
    ...lic,
    supply.lines.length
      ? `Where the new versions come from (${supply.sources.join(", ")}${supply.failed.length ? `; not answering: ${supply.failed.join(", ")}` : ""}):\n${supply.lines.join("\n")}`
      : "",
  ].filter(Boolean);
  return `${table}\n\n${lines.join("\n")}\n${cost}${why}${next(win.n.id)}${none}\n\nYou are still in world ${s.at}. ${supply.alarm.length || wire.alarm.length ? "Do not keep it before the user has seen the DANGER lines. " : ""}To take the result, call keep with world ${win.n.id} and save ${JSON.stringify(names)}. Then the user runs ${kind === "npm" ? "npm install" : "pip install -r requirements.txt"} in the real project.`;
}
