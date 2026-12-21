// Where a project names its Node or Python version, and how long that version is supported.
//   endoflife.date   when each release came out and when its security support ends
//   Docker Hub       whether an official image tag exists
// Nothing about the project is sent, only "nodejs" or "python" and tags of official images.
import { get, order } from "./advisories.mjs";

// The first release with each of these names; `lts/*` and `node` follow the newest and need no change.
const NAMES = {
  dubnium: 10,
  erbium: 12,
  fermium: 14,
  gallium: 16,
  hydrogen: 18,
  iron: 20,
  jod: 22,
  krypton: 24,
};
const VER = "v?\\d[\\w.*]*";
const image = (n) =>
  new RegExp(
    `^((?:[ \\t]*FROM[ \\t]+(?:--platform=\\S+[ \\t]+)?|[ \\t]*(?:-[ \\t]+)?(?:image|name):[ \\t]*["']?)(?:docker\\.io/)?(?:library/)?${n}:)(\\d[\\d.]*)((?:-[\\w.-]+)?(?:@sha256:\\w+)?)`,
    "gmi",
  );
// Each rule: which files, and a pattern with what comes before, the version, and what comes after.
const RULES = {
  node: [
    [/^\.(nvmrc|node-version)$/, new RegExp(`^(\\s*)(${VER}|lts/\\w+)()`, "g")],
    [/^\.tool-versions$/, new RegExp(`^(node(?:js)?[ \\t]+)(${VER})()`, "gm")],
    [/^(.*\.)?dockerfile(\..*)?$|\.ya?ml$/i, image("node"), "image"],
    [
      /\.ya?ml$/,
      new RegExp(
        `^([ \\t]*(?:-[ \\t]+)?node-version:[ \\t]*)(["']?${VER}["']?)([ \\t]*(?:#.*)?)$`,
        "gm",
      ),
      "yaml",
    ],
    [/^netlify\.toml$/, new RegExp(`^([ \\t]*NODE_VERSION[ \\t]*=[ \\t]*["'])(${VER})()`, "gm")],
    [/^package\.json$/, /("engines"\s*:\s*\{[^}]*?"node"\s*:\s*")([^"]+)()/g, "range"],
  ],
  python: [
    [/^\.python-version$/, new RegExp(`^(\\s*)(${VER})()`, "g")],
    [/^runtime\.txt$/, new RegExp(`^(\\s*python-)(${VER})()`, "g")],
    [/^\.tool-versions$/, new RegExp(`^(python[ \\t]+)(${VER})()`, "gm")],
    [/^(.*\.)?dockerfile(\..*)?$|\.ya?ml$/i, image("python"), "image"],
    [
      /\.ya?ml$/,
      new RegExp(
        `^([ \\t]*(?:-[ \\t]+)?python-version:[ \\t]*)(["']?${VER}["']?)([ \\t]*(?:#.*)?)$`,
        "gm",
      ),
      "yaml",
    ],
    [/^netlify\.toml$/, new RegExp(`^([ \\t]*PYTHON_VERSION[ \\t]*=[ \\t]*["'])(${VER})()`, "gm")],
    [/^pyproject\.toml$/, /^([ \t]*requires-python[ \t]*=[ \t]*["'])([^"']+)()/gm, "range"],
    [/^pyproject\.toml$/, /^([ \t]*python[ \t]*=[ \t]*["'])([^"']+)()/gm, "range"],
  ],
};
const last = (f) => f.slice(f.lastIndexOf("/") + 1),
  bare = (v) => v.replace(/["']/g, "").replace(/^v/, "");

// 18.17.0 belongs to release 18, 3.11.2 to release 3.11.
export function release(kind, v) {
  v = bare(v);
  if (/^lts\//.test(v)) return NAMES[v.slice(4).toLowerCase()]?.toString() ?? null;
  const m = (kind === "node" ? /^\d+/ : /^\d+\.\d+/).exec(v);
  return m && m[0];
}
// Does this range accept this version? null when it is written in a way we do not read.
export function allows(range, version) {
  const n = version.split(".").map(Number),
    one = (t) => {
      const m = /^(>=|<=|===?|!=|~=|>|<|\^|~)?\s*v?(\d+(?:\.\d+)*)(?:\.[x*])*$/i.exec(t);
      if (!m) return /^[x*]$/i.test(t) ? true : null;
      const v = m[2].split(".").map(Number),
        same = (k) => v.slice(0, k).every((d, i) => d === n[i]),
        c = order(version, m[2]);
      switch (m[1]) {
        case ">=":
          return c >= 0;
        case ">":
          return c > 0 && !same(v.length);
        case "<":
          return c < 0;
        case "<=":
          return c <= 0 || same(v.length);
        case "^":
          return c >= 0 && same(1);
        case "~":
          return c >= 0 && same(Math.min(2, v.length));
        case "~=":
          return c >= 0 && same(v.length - 1);
        case "!=":
          return !same(v.length);
        default:
          return same(v.length);
      }
    },
    alts = range.split("||").map((a) => {
      if (/\s-\s/.test(a)) return null;
      const r = a
        .trim()
        .replace(/([<>=~^!])\s+/g, "$1")
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(one);
      return r.includes(false) ? false : r.includes(null) ? null : true;
    });
  return alts.includes(true) ? true : alts.includes(null) ? null : false;
}
// The oldest release a range starts at.
const floor = (kind, range) =>
  range
    .split("||")
    .map((a) => /(?:^|[^<\d.!])\s*(\d+(?:\.\d+)*)/.exec(a.replace(/[<!]=?\s*v?[\d.]+/g, ""))?.[1])
    .map((v) => v && release(kind, v))
    .filter(Boolean)
    .sort(order)[0];

export const watched = (kind, f) => RULES[kind].some(([name]) => name.test(last(f)));
// Every place in these files that names a version.
export function places(kind, files) {
  const out = [];
  for (const [file, text] of Object.entries(files)) {
    for (const [name, re, how = "pin"] of RULES[kind]) {
      if (!name.test(last(file))) continue;
      for (const m of text.matchAll(re)) {
        const value = bare(m[2]),
          at = how === "range" ? floor(kind, value) : release(kind, value);
        if (at) out.push({ file, how, value, release: at });
      }
    }
    // A list of versions to test on is a choice, so it is only mentioned.
    if (/\.ya?ml$/.test(file))
      for (const m of text.matchAll(
        new RegExp(`${kind}(?:-version)?s?:[ \\t]*\\[([^\\]]+)\\]`, "g"),
      ))
        out.push({ file, how: "list", value: m[1].trim() });
  }
  return out;
}
// The same precision as before: 18 becomes 24, 18.x 24.x and 18.17.0 24.24.0.
export function restyle(kind, old, full) {
  if (/^lts\//.test(bare(old))) return release(kind, full);
  const v = full.split(".");
  return bare(old)
    .split(".")
    .slice(0, 3)
    .map((p, i) => (/^\d/.test(p) ? v[i] : p))
    .join(".");
}
// Moves every place from release `from` to version `full`. `tag` answers whether an image tag exists.
export async function move(kind, files, from, full, tag) {
  const out = {},
    notes = [];
  for (const [file, text] of Object.entries(files)) {
    let now = text;
    for (const [name, re, how = "pin"] of RULES[kind]) {
      if (!name.test(last(file))) continue;
      const swaps = [];
      for (const m of now.matchAll(re)) {
        const [all, before, old, after] = m;
        let v;
        if (how === "range") {
          if (allows(old, full) === true) continue;
          const one = /^\s*(\^|~|==?)?\s*v?\d[\d.]*(\.[x*])*\s*$/i.exec(old);
          if (!one || floor(kind, old) !== from) {
            notes.push(
              `${file} says ${old}, which does not clearly allow ${full}. Change it by hand`,
            );
            continue;
          }
          v = old.replace(/\d[\d.]*(\.[x*])*/, (x) => restyle(kind, x, full));
        } else {
          if (release(kind, old) !== from) continue;
          v = restyle(kind, old, full);
          if (how === "yaml") {
            // Unquoted 3.10 would be read as the number 3.1.
            const quote = /["']/.exec(old)?.[0] ?? (/^\d+\.\d+$/.test(v) ? '"' : "");
            v = quote + v + quote;
          } else if (/^v/.test(old)) v = "v" + v;
        }
        let tail = after;
        if (how === "image") {
          if (after.includes("@")) {
            notes.push(
              `${file} pins ${kind}:${old}${after.split("@")[0]} by digest. Change it by hand`,
            );
            continue;
          }
          // Old system names such as -buster are not built for new releases.
          const family = /^-(slim|alpine)/.exec(after)?.[0] ?? "",
            choices = [...new Set([after, family])];
          tail = undefined;
          for (const c of choices)
            if (tail === undefined && (await tag(kind, v + c).catch(() => false))) tail = c;
          if (tail === undefined) {
            notes.push(
              `${file}: no official image ${kind}:${v}${after} was found. Change it by hand`,
            );
            continue;
          }
          if (tail !== after)
            notes.push(
              `${file}: ${kind}:${v}${after} does not exist, so it is now ${kind}:${v}${tail}`,
            );
        }
        swaps.push([m.index, all.length, before + v + tail]);
      }
      for (const [i, n, s] of swaps.reverse()) now = now.slice(0, i) + s + now.slice(i + n);
    }
    if (now !== text) out[file] = now;
  }
  for (const p of places(kind, files))
    if (p.how === "list")
      notes.push(`${p.file} tests on a list of versions: ${p.value}. Decide which to add or drop`);
  return { files: out, notes: [...new Set(notes)] };
}

// ---- the services ----
export async function calendar(kind) {
  const r = await get(
    `https://endoflife.date/api/v1/products/${kind === "node" ? "nodejs" : kind}/`,
  );
  if (!r?.result?.releases?.length) throw Error("endoflife.date has no data for " + kind);
  return r.result.releases
    .filter((x) => /^\d+(\.\d+)?$/.test(x.name) && /^\d+(\.\d+)+$/.test(x.latest?.name || ""))
    .map((x) => ({
      name: x.name,
      latest: x.latest.name,
      born: x.releaseDate,
      ends: x.eolFrom,
      lts: x.ltsFrom,
    }));
}
// Releases worth moving to, oldest first: still supported, and for Node only those with long-term support.
export const newer = (kind, all, from, today) =>
  all
    .filter(
      (x) =>
        order(x.name, from) > 0 &&
        x.born <= today &&
        x.ends > today &&
        (kind !== "node" || (x.lts && x.lts <= today)),
    )
    .sort((a, b) => order(a.name, b.name));
export const tag = async (image, t) =>
  !!(await get(
    `https://hub.docker.com/v2/repositories/library/${image}/tags/${encodeURIComponent(t)}`,
  ));
