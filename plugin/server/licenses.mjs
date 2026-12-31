// Licenses of package versions from ClearlyDefined (clearlydefined.io), which reads the declared license
// and the license files of each release. No key. Used by audit and upgrade to point out the licenses
// that change what a project may do: copyleft, source-available and unknown.

const PROVIDER = {
  npm: "npm/npmjs",
  pip: "pypi/pypi",
  cargo: "crate/cratesio",
  bundle: "gem/rubygems",
  composer: "composer/packagist",
  go: "go/golang",
};

// ClearlyDefined coordinates: type/provider/namespace/name/revision, "-" for no namespace.
export function coord(kind, name, version) {
  const p = PROVIDER[kind];
  if (!p || !name || !version) return null;
  const enc = (s) => encodeURIComponent(s).replace(/%40/g, "@");
  let ns = "-",
    n = name;
  if (kind === "npm" && name.startsWith("@")) [ns, n] = name.split("/");
  else if (kind === "composer" || kind === "go") {
    const i = name.lastIndexOf("/");
    if (i > 0) [ns, n] = [name.slice(0, i), name.slice(i + 1)];
  }
  if (kind === "pip") n = name.toLowerCase().replace(/[-_.]+/g, "-");
  return `${p}/${enc(ns)}/${enc(n)}/${kind === "go" && !version.startsWith("v") ? "v" + version : version}`;
}

// What a license expression means for a project that uses the package. With OR the project may pick
// the easiest choice, with AND it gets all of them.
const RANK = [
  "permissive",
  "weak copyleft",
  "unknown",
  "copyleft",
  "source-available",
  "network copyleft",
];
function one(id) {
  if (!id || /^(NOASSERTION|NONE|OTHER)$/i.test(id) || /^LicenseRef/i.test(id)) return "unknown";
  if (/^(AGPL|SSPL)/i.test(id)) return "network copyleft";
  if (/^(BUSL|Elastic|PolyForm|Commons-Clause)/i.test(id)) return "source-available";
  if (/^GPL/i.test(id)) return "copyleft";
  if (/^(LGPL|MPL|EPL|CDDL|EUPL|OSL|CPL)/i.test(id)) return "weak copyleft";
  return "permissive";
}
export function kind(spdx) {
  if (!spdx || !spdx.trim()) return "unknown";
  const worst = (xs) => xs.reduce((a, b) => (RANK.indexOf(b) > RANK.indexOf(a) ? b : a));
  const best = (xs) => xs.reduce((a, b) => (RANK.indexOf(b) < RANK.indexOf(a) ? b : a));
  return best(
    spdx
      .replace(/[()]/g, " ")
      .split(/\s+OR\s+/i)
      .map((alt) =>
        worst(alt.split(/\s+AND\s+/i).map((id) => one(id.trim().split(/\s+WITH\s+/i)[0]))),
      ),
  );
}

// list: [{ name, version }] -> Map "name@version" -> license expression or null
export async function licenses(eco, list, f = fetch) {
  const out = new Map(),
    want = new Map();
  for (const p of list) {
    const c = coord(eco, p.name, p.version);
    if (c) want.set(c, `${p.name}@${p.version}`);
  }
  const all = [...want.keys()];
  for (let i = 0; i < all.length; i += 200) {
    const part = all.slice(i, i + 200),
      r = await f("https://api.clearlydefined.io/definitions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "odgra" },
        body: JSON.stringify(part),
        signal: AbortSignal.timeout(25000),
      });
    if (!r.ok) throw Error(`ClearlyDefined said ${r.status}`);
    const o = await r.json();
    for (const c of part) out.set(want.get(c), o[c]?.licensed?.declared || null);
  }
  return out;
}

const NOTABLE = ["network copyleft", "copyleft", "source-available", "weak copyleft", "unknown"];

// Lines for audit: a count by license, and every package whose license asks for more than attribution.
export async function summary(eco, list, f = fetch) {
  if (!PROVIDER[eco] || !list.length) return "";
  let got;
  try {
    got = await licenses(eco, list.slice(0, 600), f);
  } catch (e) {
    return `Licenses: not looked up (${e.message}).`;
  }
  const count = new Map(),
    flagged = [];
  for (const [k, l] of got) {
    const t = kind(l);
    count.set(l || "unknown", (count.get(l || "unknown") || 0) + 1);
    if (t !== "permissive") flagged.push({ k, l: l || "no license found", t });
  }
  flagged.sort((a, b) => NOTABLE.indexOf(a.t) - NOTABLE.indexOf(b.t));
  const top = [...count].sort((a, b) => b[1] - a[1]),
    head = `Licenses of ${got.size} installed package${got.size > 1 ? "s" : ""} (ClearlyDefined): ${top
      .slice(0, 6)
      .map(([l, n]) => `${l} ${n}`)
      .join(", ")}${top.length > 6 ? `, ${top.length - 6} more` : ""}`;
  if (!flagged.length) return `${head}. All permissive.`;
  return `${head}\n${flagged
    .slice(0, 25)
    .map(
      (x) =>
        `  ${x.t === "network copyleft" || x.t === "copyleft" ? "LICENSE" : "license"}: ${x.k} is ${x.l} (${x.t})`,
    )
    .join("\n")}${flagged.length > 25 ? `\n  and ${flagged.length - 25} more` : ""}`;
}

// Lines for upgrade: versions whose license differs from the version they replace.
export async function changes(eco, moves, f = fetch) {
  const list = moves.flatMap((m) => [
    { name: m.name, version: m.from },
    { name: m.name, version: m.to },
  ]);
  let got;
  try {
    got = await licenses(
      eco,
      list.filter((p) => p.version),
      f,
    );
  } catch {
    return [];
  }
  const lines = [];
  for (const m of moves) {
    const a = got.get(`${m.name}@${m.from}`),
      b = got.get(`${m.name}@${m.to}`);
    if (!b || a === b || (!a && kind(b) === "permissive")) continue;
    const t = kind(b);
    lines.push(
      `${t === "permissive" ? "license" : "LICENSE"}: ${m.name} ${m.to} is ${b} (${t})${a ? `, ${m.from} was ${a}` : ""}`,
    );
  }
  return lines;
}
