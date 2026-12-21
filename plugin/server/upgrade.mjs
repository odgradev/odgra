// Vulnerable packages: find them, try the fixes in separate worlds, and let the project's own tests decide.
import { Advisories, order, line, each } from "./advisories.mjs";
import { npm, pip, q, SAFE, tail, bench, judge, Road, preview, malware } from "./packages.mjs";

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
const LEVELS = ["unrated", "low", "moderate", "high", "critical"];
const urgent = (a, b) => (b.odds ?? -1) - (a.odds ?? -1) || b.level - a.level;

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
    A = new Advisories(kind);

  // Malware runs while it is being installed, so everything is looked up before anything is installed.
  const first = await s.visit(start, (w) => preview(M, box(w))),
    evil = await malware(A, first.pairs);
  if (evil) return evil;

  // The project as it is, installed, as a world of its own.
  const { n: base } = await s.step("install packages", async (w) => {
    const c = box(w);
    if (first.lock) await c.write("package-lock.json", first.lock);
    await c.must(M.install, 300);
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
  await A.scores(now.bad.flatMap((g) => g.holes));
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
  const row = (g) =>
      `${g.name} ${g.versions.join(", ")}${g.direct ? "" : ` (inside ${g.via.slice(0, 3).join(", ") || "another package"})`}${g.dev && kind === "npm" ? " [development only]" : ""}: ${LEVELS[g.level]}, ${g.holes.length} known hole${g.holes.length > 1 ? "s" : ""}${g.odds === null ? "" : `, ${g.odds < 0.001 ? "under 0.1" : (g.odds * 100).toFixed(1)}% chance of attacks within 30 days`}\n  ${[...g.holes].sort(urgent)[0].title} (${[...g.holes].sort(urgent)[0].ids[0]})`,
    table = `${total} known hole${total > 1 ? "s" : ""} in ${items.length} of ${count}, most urgent first:\n\n${items.slice(0, 25).map(row).join("\n")}${items.length > 25 ? `\nand ${items.length - 25} more` : ""}${hidden || more ? "\n" + (hidden + more).trim() : ""}`;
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
  const lines = [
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
  ].filter(Boolean);
  return `${table}\n\n${lines.join("\n")}\n${cost}${why}${next(win.n.id)}${none}\n\nYou are still in world ${s.at}. To take the result, call keep with world ${win.n.id} and save ${JSON.stringify(names)}. Then the user runs ${kind === "npm" ? "npm install" : "pip install -r requirements.txt"} in the real project.`;
}
