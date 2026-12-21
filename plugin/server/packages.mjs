// npm and pip projects inside a world: what is installed, how to change it, and whether the project still works.
import { each } from "./advisories.mjs";

export const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`,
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
export const npm = {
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
  // A broken download leaves half a folder behind, which must not pass for a finished one.
  install: "[ -d node_modules ] || npm ci --no-audit --no-fund || { rm -rf node_modules; false; }",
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
export const plain = (n) => n.toLowerCase().replace(/[-_.]+/g, "-");
export const REQ =
  /^(\s*)([A-Za-z0-9][\w.-]*)(\s*\[[^\]]*\])?\s*([^;#@]*?)(\s*(?:;[^#]*?)?)(\s+#.*)?$/;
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
export const pip = {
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

// ---- working in a world ----
// Commands and files of one project folder. left() is how many seconds the whole call still has.
export const bench = (s, home, left) => (w) => {
  const c = {
    async run(cmd, n) {
      return s.exec(w, `cd ${q(home)} || exit 1\n${cmd}`, Math.max(5, Math.min(n, left() + 40)));
    },
    async must(cmd, n) {
      for (let i = 0; ; i++) {
        const r = await c.run(cmd, n);
        if (!r.code) return r.out;
        const net = r.late || OFFLINE.test(r.out);
        if (r.late || !net || i === 2)
          throw Object.assign(Error(r.late ? "installing took too long" : tail(r.out)), { net });
      }
    },
    read: (f) => s.text(w, home.slice(6) ? home.slice(6) + "/" + f : f),
    write: (f, body) => w.call("put", { path: `${home}/${f}`, body }),
  };
  return c;
};
// Many worlds share the road at once, or one has it alone. First come, first served.
export class Road {
  busy = 0;
  taken = false;
  line = [];
  next() {
    while (this.line.length) {
      const { alone, go } = this.line[0];
      if (this.taken || (alone && this.busy)) return;
      this.line.shift();
      if (alone) this.taken = true;
      else this.busy++;
      go();
    }
  }
  enter(alone = false) {
    return new Promise((go) => {
      this.line.push({ alone, go });
      this.next();
    });
  }
  leave(alone = false) {
    if (alone) this.taken = false;
    else this.busy--;
    this.next();
  }
  async share(f) {
    await this.enter();
    try {
      return await f();
    } finally {
      this.leave();
    }
  }
  // For one that already shares the road: the others finish first, then f runs with nothing beside it.
  async alone(f) {
    this.leave();
    await this.enter(true);
    try {
      return await f();
    } finally {
      this.leave(true);
      await this.enter();
    }
  }
}
// A busy computer makes good tests fail, so a failing check runs again with nothing beside it. If it is
// also much slower than `normal` ms, something outside slows it down, and it gets one more chance.
export async function judge(c, check, seconds, { road, normal, left = () => 999 } = {}) {
  let r = await c.run(check, seconds);
  if (r.late) return { ok: false, out: `${tail(r.out)}\nthe check was stopped after ${seconds} s` };
  if (!r.code) return { ok: true, out: r.out, ms: r.ms };
  const again = async () => {
    r = await c.run(check, seconds);
    if (r.code && !r.late && normal && r.ms > 4 * normal + 3000 && left() > 90) {
      await new Promise((ok) => setTimeout(ok, 3000));
      r = await c.run(check, seconds);
    }
  };
  await (road && left() > 90 ? road.alone(again) : again());
  return r.code ? { ok: false, out: tail(r.out, 1200) } : { ok: true, shaky: true, out: r.out };
}
// The packages that an install would bring, before any of them is installed.
export async function preview(M, c) {
  await M.open(c);
  if (M.early) return { pairs: await M.early(c) };
  const { list } = await M.list(c);
  return {
    pairs: list.map((p) => [p.name, p.version]),
    direct: list.filter((p) => p.direct).map((p) => p.name),
    lock: await c.read("package-lock.json"),
  };
}
// What to tell the agent if any of them is known malware, or null.
export async function malware(A, pairs) {
  await A.ask(pairs);
  const evil = pairs.filter(([n, v]) => A.holes(n, v).some((h) => h.malware));
  if (!evil.length) return null;
  const rows = await each(evil.slice(0, 10), 5, async ([n, v]) => {
    const { steps, best } = await A.ladder(n, v),
      h = A.holes(n, v).find((x) => x.malware);
    return `${n} ${v}: ${h.title} (${h.ids[0]}). ${steps.length && best === 0 ? `Version ${steps[0]} has no known problem.` : "Remove it."}`;
  });
  return `STOPPED before installing anything: this project depends on known malware.\n\n${rows.join("\n")}\n\nTell the user now. If it was ever installed on their computer, passwords and keys there may have been stolen.`;
}
