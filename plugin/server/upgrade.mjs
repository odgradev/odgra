// Vulnerable packages: find them, try the fixes in separate worlds, and let the project's own tests decide.
import { Advisories, order, line, each } from "./advisories.mjs";

const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`,
  SAFE = /^[@\w][\w./+!~-]*$/, // package names and versions that may enter a command
  tail = (s, n = 700) => (s.length > n ? "..." + s.slice(-n) : s).trim();

// A download that broke off says nothing about the package.
const OFFLINE =
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ERR_SOCKET|network (error|request)|Temporary failure|Connection (broken|reset|aborted)|Read timed out|E50[0234]|EINTEGRITY/;

// ---- npm ----
const nameOf = (at) => at.slice(at.lastIndexOf("node_modules/") + 13);
export function readLock(text, manifest) {
  const { packages } = JSON.parse(text),
    roots = roles(JSON.parse(manifest)),
    list = [];
  let hidden = 0;
  if (!packages) throw Error("package-lock.json is in a very old format");
  for (const [at, e] of Object.entries(packages)) {
    if (!at.includes("node_modules/") || e.link || !e.version) continue;
    // Packages from private registries, git or files stay private: they are not looked up.
    if (!(e.resolved ? e.resolved.startsWith("https://registry.npmjs.org/") : e.inBundle)) {
      hidden++;
      continue;
    }
    const name = e.name || nameOf(at),
      direct = at === "node_modules/" + name && Object.hasOwn(roots, name);
    list.push({ name, version: e.version, at, direct, dev: !!e.dev });
  }
  // The way Node looks a package up: next to the one that asks, then one folder further out.
  const find = (from, name) => {
    for (let d = from; d; d = d.slice(0, Math.max(0, d.lastIndexOf("/node_modules/"))))
      if (packages[`${d}/node_modules/${name}`]) return `${d}/node_modules/${name}`;
    return packages["node_modules/" + name] && "node_modules/" + name;
  };
  // Which direct packages bring each installed package.
  const via = {};
  for (const r of Object.keys(roots)) {
    const seen = new Set(),
      todo = [find("", r)];
    while (todo.length) {
      const at = todo.pop();
      if (!at || seen.has(at)) continue;
      seen.add(at);
      const e = packages[at];
      for (const n of Object.keys({ ...e.dependencies, ...e.optionalDependencies }))
        todo.push(find(at, n));
    }
    for (const at of seen) if (at !== "node_modules/" + r) (via[at] ??= []).push(r);
  }
  for (const p of list) p.via = via[p.at] || [];
  return { list, hidden };
}
const GROUPS = ["dependencies", "devDependencies", "optionalDependencies"];
const roles = (m) => Object.assign({}, ...GROUPS.map((g) => m[g]));
export function editManifest(text, { set = {}, override = {} }) {
  const m = JSON.parse(text);
  for (const g of GROUPS)
    for (const n of Object.keys(m[g] || {}))
      if (set[n] && !/^[a-z+]+:/i.test(m[g][n]))
        m[g][n] = (/^[~^]/.exec(m[g][n])?.[0] ?? (/^[\d=v]/.test(m[g][n]) ? "" : "^")) + set[n];
  if (Object.keys(override).length) m.overrides = { ...m.overrides, ...override };
  const eol = text.includes("\r\n") ? "\r\n" : "\n",
    out = JSON.stringify(m, null, /^[ \t]+/m.exec(text)?.[0] ?? 2).replace(/\n/g, eol);
  return out + (/\n$/.test(text) ? eol : "");
}
const npm = {
  manifests: ["package.json", "package-lock.json"],
  async open(c) {
    const m = await c.read("package.json");
    if (!(await c.read("package-lock.json"))) {
      for (const f of ["pnpm-lock.yaml", "yarn.lock", "bun.lock"])
        if (await c.read(f))
          throw Error(`${f}: only npm projects are supported, not pnpm, yarn or bun`);
      await c.must("npm install --package-lock-only --ignore-scripts --no-audit --no-fund", 200);
    }
    return m;
  },
  async list(c) {
    return readLock(await c.read("package-lock.json"), await c.read("package.json"));
  },
  install: "[ -d node_modules ] || npm ci --no-audit --no-fund",
  async apply(c, change, dry) {
    const flags = `--no-audit --no-fund${dry ? " --package-lock-only --ignore-scripts" : ""}`,
      old = await c.read("package.json"),
      now = editManifest(old, change);
    if (now !== old) {
      await c.write("package.json", now);
      await c.must(`npm install ${flags}`, 240);
    }
    if (change.update?.length)
      await c.must(`npm update ${change.update.map(q).join(" ")} ${flags}`, 240);
  },
  // An empty package in its place: with nothing there, Node would go on to the packages Ubuntu brings itself.
  remove: (c, name, items) =>
    items
      .filter((p) => p.name === name)
      .map(
        (p) =>
          `rm -rf ${q(p.at)} && mkdir ${q(p.at)} && echo '{"exports":{}}' > ${q(p.at + "/package.json")}`,
      )
      .join(" && "),
};

// ---- pip ----
const plain = (n) => n.toLowerCase().replace(/[-_.]+/g, "-");
const REQ = /^(\s*)([A-Za-z0-9][\w.-]*)(\s*\[[^\]]*\])?\s*([^;#@]*?)(\s*(?:;[^#]*?)?)(\s+#.*)?$/;
export function editRequirements(files, set) {
  const out = { ...files },
    left = { ...set };
  for (const [f, text] of Object.entries(files))
    out[f] = text.replace(/[^\r\n]+/g, (l) => {
      const m = REQ.exec(l),
        v = m && set[plain(m[2])];
      if (!v) return l;
      delete left[plain(m[2])];
      return `${m[1]}${m[2]}${m[3] || ""}==${v}${m[5].trimEnd()}${m[6] || ""}`;
    });
  const [first] = Object.keys(files),
    eol = files[first].includes("\r\n") ? "\r\n" : "\n";
  for (const [n, v] of Object.entries(left))
    out[first] += `${/(^|\n)$/.test(out[first]) ? "" : eol}${n}==${v}${eol}`;
  return out;
}
const LIST = `import json
from importlib.metadata import distributions
from pip._vendor.packaging.requirements import Requirement
out = []
for d in distributions():
    needs = []
    for r in d.requires or []:
        try:
            r = Requirement(r)
            if not r.marker or r.marker.evaluate({"extra": ""}):
                needs.append(r.name)
        except Exception:
            pass
    out.append({"name": d.metadata["Name"], "version": d.version, "needs": needs, "own": d.read_text("direct_url.json") is not None})
print("LIST" + json.dumps(out))`;
export function readPip(all, direct) {
  const by = new Map(all.map((d) => [plain(d.name), d])),
    via = {},
    list = [];
  for (const r of direct) {
    const seen = new Set(),
      todo = [r];
    while (todo.length) {
      const n = plain(todo.pop());
      if (seen.has(n) || !by.has(n)) continue;
      seen.add(n);
      todo.push(...by.get(n).needs);
    }
    for (const n of seen) if (n !== r) (via[n] ??= []).push(r);
  }
  for (const [name, d] of by)
    if (!d.own && (direct.includes(name) || via[name]))
      list.push({
        name,
        version: d.version,
        at: name,
        direct: direct.includes(name),
        via: via[name] || [],
      });
  return { list, hidden: all.filter((d) => d.own).length };
}
const pip = {
  manifests: ["requirements.txt"],
  async files(c) {
    const f = { "requirements.txt": await c.read("requirements.txt") };
    for (const [, n] of f["requirements.txt"].matchAll(
      /^\s*(?:-r|--requirement)[ =]+([\w./-]+)/gm,
    )) {
      const t = await c.read(n);
      if (t !== undefined) f[n] = t;
    }
    return f;
  },
  async open(c) {
    const text = Object.values(await pip.files(c)).join("\n");
    if (/--hash[= ]/.test(text)) throw Error("requirements with --hash are not supported yet");
    if (/^\s*(-i|--index-url|--extra-index-url|-f|--find-links)\b/m.test(text))
      throw Error(
        "requirements.txt uses its own package index, so its names may be private. Nothing was looked up",
      );
  },
  // Its own environment, outside /work so that it never mixes with the project.
  install: `if ! python3 -c 'import sys; sys.exit(sys.prefix == sys.base_prefix)'; then python3 -m venv /odgra/venv; export VIRTUAL_ENV=/odgra/venv PATH="/odgra/venv/bin:$PATH"; fi; python3 -m pip install -q --disable-pip-version-check -r requirements.txt`,
  // What would be installed, before any of it is.
  async early(c) {
    const r = await c.must(
      `(python3 -m venv /odgra/look && /odgra/look/bin/pip install -q --disable-pip-version-check --dry-run --report /odgra/report.json -r requirements.txt) >&2 && python3 -c 'import json; print("LIST" + json.dumps([[i["metadata"]["name"], i["metadata"]["version"]] for i in json.load(open("/odgra/report.json"))["install"] if not i["is_direct"]]))'`,
      240,
    );
    return JSON.parse(/LIST(.*)/.exec(r)[1]).map(([n, v]) => [plain(n), v]);
  },
  async list(c) {
    const r = await c.must(`python3 -c ${q(LIST)}`, 60),
      direct = Object.values(await pip.files(c))
        .flatMap((t) => t.split(/\r?\n/))
        .map((l) => REQ.exec(l)?.[2])
        .filter(Boolean)
        .map(plain);
    return readPip(JSON.parse(/LIST(.*)/.exec(r)[1]), [...new Set(direct)]);
  },
  async apply(c, change) {
    const old = await pip.files(c),
      now = editRequirements(old, change.set || {});
    for (const f in now) if (now[f] !== old[f]) await c.write(f, now[f]);
    await c.must("python3 -m pip install -q --disable-pip-version-check -r requirements.txt", 240);
  },
  remove: (c, name) => `python3 -m pip uninstall -q -y ${q(name)}`,
};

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
    box = (w) => {
      const c = {
        async run(cmd, n) {
          return s.exec(
            w,
            `cd ${q(home)} || exit 1\n${cmd}`,
            Math.max(5, Math.min(n, left() + 40)),
          );
        },
        async must(cmd, n) {
          for (let i = 0; ; i++) {
            const r = await c.run(cmd, n);
            if (!r.code) return r.out;
            const net = r.late || OFFLINE.test(r.out);
            if (r.late || !net || i === 2)
              throw Object.assign(Error(r.late ? "installing took too long" : tail(r.out)), {
                net,
              });
          }
        },
        read: (f) => s.text(w, home.slice(6) ? home.slice(6) + "/" + f : f),
        write: (f, body) => w.call("put", { path: `${home}/${f}`, body }),
      };
      return c;
    };
  if (folder && folder !== "." && !s.good(folder)) throw Error(`bad folder name ${folder}`);
  await s.live();
  const start = s.at,
    has = await s.visit(start, async (w) => {
      const c = box(w);
      return { npm: !!(await c.read("package.json")), pip: !!(await c.read("requirements.txt")) };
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
  const first = await s.visit(start, async (w) => {
    const c = box(w);
    await M.open(c);
    if (M.early) return { pairs: await M.early(c) };
    const { list } = await M.list(c);
    return { pairs: list.map((p) => [p.name, p.version]), lock: await c.read("package-lock.json") };
  });
  await A.ask(first.pairs);
  const evil = first.pairs.filter(([n, v]) => A.holes(n, v).some((h) => h.malware));
  if (evil.length) {
    const rows = await each(evil.slice(0, 10), 5, async ([n, v]) => {
      const { steps, best } = await A.ladder(n, v),
        h = A.holes(n, v).find((x) => x.malware);
      return `${n} ${v}: ${h.title} (${h.ids[0]}). ${steps.length && best === 0 ? `Version ${steps[0]} has no known problem.` : "Remove it."}`;
    });
    return `STOPPED before installing anything: this project depends on known malware.\n\n${rows.join("\n")}\n\nTell the user now. If it was ever installed on their computer, passwords and keys there may have been stolen.`;
  }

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
  // One failure may be bad luck, so a failing check runs twice.
  const judge = async (c) => {
    let r = await c.run(check, seconds);
    if (r.late)
      return { ok: false, out: `${tail(r.out)}\nthe check was stopped after ${seconds} s` };
    if (!r.code) return { ok: true, out: r.out, ms: r.ms };
    r = await c.run(check, seconds);
    return r.code ? { ok: false, out: tail(r.out, 1200) } : { ok: true, shaky: true, out: r.out };
  };
  seconds = Math.min(seconds || 120, 240);
  const now = await s.visit(base.id, async (w) => {
    const r = await survey(w);
    if (check && r.bad.length) r.check = await judge(box(w));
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
  if (!items.length)
    return `No known vulnerabilities in ${now.list.length} installed packages (OSV.dev).${hidden} You are in world ${s.at}.`;
  const row = (g) =>
      `${g.name} ${g.versions.join(", ")}${g.direct ? "" : ` (inside ${g.via.slice(0, 3).join(", ") || "another package"})`}${g.dev && kind === "npm" ? " [development only]" : ""}: ${LEVELS[g.level]}, ${g.holes.length} known hole${g.holes.length > 1 ? "s" : ""}${g.odds === null ? "" : `, ${g.odds < 0.001 ? "under 0.1" : (g.odds * 100).toFixed(1)}% chance of attacks within 30 days`}\n  ${[...g.holes].sort(urgent)[0].title} (${[...g.holes].sort(urgent)[0].ids[0]})`,
    table = `${total} known hole${total > 1 ? "s" : ""} in ${items.length} of ${now.list.length} installed packages, most urgent first:\n\n${items.slice(0, 25).map(row).join("\n")}${items.length > 25 ? `\nand ${items.length - 25} more` : ""}${hidden ? "\n" + hidden.trim() : ""}`;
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
  const attempt = async (from, change, label) => {
      made++;
      const n = s.add(from.id, label.slice(0, 80)),
        t = { n, change, ok: false, left: Infinity };
      try {
        await s.visit(from.id, async (w) => {
          const c = box(w);
          await M.apply(c, change);
          const r = await survey(w);
          Object.assign(t, { bad: r.bad, list: r.list, left: weigh(r.bad) }, await judge(c));
          n.out = t.out;
          await s.store(n, w);
        });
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
