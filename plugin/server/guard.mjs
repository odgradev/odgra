// What the registries and advisory databases say about exact package versions, before anything is installed:
//   malware     OSV.dev (OpenSSF Malicious Packages) and the malware advisories of GitHub
//   advisories  reviewed GitHub security advisories that name the version
//   provenance  whether the version was built and signed by its own CI (npm provenance, PyPI attestations),
//               and whether an earlier version was while this one is not, the trace a hijacked account leaves
//   scripts     npm install scripts, which run code on every computer that installs the package
//   age         days since it was published; hijacked versions are usually found within days
// Only public package names and versions are sent. One module for both sides: the Worker calls it with a
// GitHub token, the plugin through the Worker.
import { digest, join } from "./advisories.mjs";

const OSV = "https://api.osv.dev/v1",
  ECO = { npm: "npm", pip: "PyPI" },
  GH_ECO = { npm: "npm", pip: "pip" },
  DAY = 864e5,
  FRESH = 3,
  MOST = 30;

const plain = (n) => n.toLowerCase().replace(/[-_.]+/g, "-");
async function call(f, url, init = {}) {
  const r = await f(url, { ...init, signal: AbortSignal.timeout(20000) });
  if (r.status === 404) return null;
  if (!r.ok) throw Error(`${new URL(url).host} ${r.status}`);
  return r.json();
}
async function each(list, n, f) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, list.length) }, async () => {
      while (i < list.length) await f(list[i++]);
    }),
  );
}

// npm: one document per version has the install scripts; provenance is its own endpoint.
async function npmFacts(f, name, version) {
  const enc = name.replace("/", "%2F"),
    [doc, att, pub] = await Promise.all([
      call(f, `https://registry.npmjs.org/${enc}/${encodeURIComponent(version)}`),
      call(
        f,
        `https://registry.npmjs.org/-/npm/v1/attestations/${enc}@${encodeURIComponent(version)}`,
      ),
      call(
        f,
        `https://api.deps.dev/v3/systems/npm/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}`,
      ).catch(() => null),
    ]);
  if (!doc) return { missing: true };
  const s = doc.scripts || {};
  return {
    provenance: !!att?.attestations?.some((a) => /slsa\.dev\/provenance/.test(a.predicateType)),
    scripts: ["preinstall", "install", "postinstall"]
      .filter((k) => s[k])
      .map((k) => `${k}: ${String(s[k]).slice(0, 120)}`),
    published: pub?.publishedAt || null,
  };
}
// PyPI: the files of a version, and for each the attestations of its Trusted Publisher.
async function pipFacts(f, name, version) {
  const doc = await call(
    f,
    `https://pypi.org/pypi/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`,
  );
  if (!doc) return { missing: true };
  const urls = doc.urls || [],
    first = urls[0];
  let provenance = false;
  if (first)
    provenance = !!(await call(
      f,
      `https://pypi.org/integrity/${encodeURIComponent(plain(name))}/${encodeURIComponent(version)}/${encodeURIComponent(first.filename)}/provenance`,
      { headers: { Accept: "application/vnd.pypi.integrity.v1+json" } },
    ).catch(() => null));
  return {
    provenance,
    // a source archive only: its setup.py runs on install
    scripts:
      urls.length && urls.every((u) => u.packagetype === "sdist")
        ? ["setup.py: built from source on install"]
        : [],
    published: first?.upload_time_iso_8601 || null,
  };
}

// list: [{ name, version, from? }]; from is the version it replaces, when known.
export async function guard(kind, list, { fetch: f = fetch, token, now = Date.now() } = {}) {
  if (!ECO[kind]) throw Error("kind must be npm or pip");
  f = (
    (g) => (url, init) =>
      g(url, init)
  )(f); // Workers refuse fetch called as a method
  const items = list.slice(0, MOST).map((p) => ({
      name: String(p.name),
      version: String(p.version),
      from: p.from ? String(p.from) : null,
    })),
    out = {},
    failed = {},
    used = new Set();
  for (const p of items) out[`${p.name}@${p.version}`] = { holes: [], advisories: [] };

  // OSV: known holes and malware of each version.
  try {
    const r = await call(f, `${OSV}/querybatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        queries: items.map((p) => ({
          package: { name: p.name, ecosystem: ECO[kind] },
          version: p.version,
        })),
      }),
    });
    const ids = items.map((_, i) => (r?.results?.[i]?.vulns || []).map((v) => v.id)),
      want = [...new Set(ids.flat())].slice(0, MOST),
      details = new Map();
    await each(want, 8, async (id) => {
      const v = await call(f, `${OSV}/vulns/${encodeURIComponent(id)}`).catch(() => null);
      const d = v && digest(v);
      if (d) details.set(id, d);
    });
    items.forEach((p, i) => {
      out[`${p.name}@${p.version}`].holes = join(
        ids[i].map((id) => details.get(id)).filter(Boolean),
      );
    });
    used.add("osv");
  } catch (e) {
    failed.osv = e.message;
  }

  // GitHub Advisory Database: reviewed advisories and malware reports for each version.
  const gh = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "odgra",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  await each(items, 4, async (p) => {
    if (failed.github) return;
    const o = out[`${p.name}@${p.version}`];
    try {
      for (const type of ["reviewed", "malware"]) {
        const a = await call(
          f,
          `https://api.github.com/advisories?ecosystem=${GH_ECO[kind]}&type=${type}&per_page=20&affects=${encodeURIComponent(`${p.name}@${p.version}`)}`,
          { headers: gh },
        );
        for (const x of a || [])
          o.advisories.push({
            id: x.ghsa_id,
            severity: x.severity || null,
            title: String(x.summary || "").slice(0, 140),
            malware: type === "malware",
          });
      }
      used.add("github");
    } catch (e) {
      failed.github = e.message;
    }
  });

  // The registry: provenance, install scripts, age; and provenance of the version it replaces.
  const facts = kind === "npm" ? npmFacts : pipFacts;
  await each(items, 6, async (p) => {
    const o = out[`${p.name}@${p.version}`];
    try {
      const [now_, was] = await Promise.all([
        facts(f, p.name, p.version),
        p.from && p.from !== p.version ? facts(f, p.name, p.from).catch(() => null) : null,
      ]);
      Object.assign(o, now_);
      if (was && !was.missing) {
        o.was = { version: p.from, provenance: was.provenance, scripts: was.scripts };
      }
      used.add(kind === "npm" ? "npm" : "pypi");
    } catch (e) {
      failed[kind === "npm" ? "npm" : "pypi"] = e.message;
    }
  });

  for (const [k, o] of Object.entries(out)) Object.assign(o, rate(o, now));
  return { packages: out, sources: [...used].sort(), failed };
}

// block: known malware. warn: a reason to look before merging. note: worth knowing.
export function rate(o, now = Date.now()) {
  const block = [],
    warn = [],
    note = [];
  const mal = [
    ...o.holes.filter((h) => h.malware).map((h) => `${h.ids[0]}: ${h.title}`),
    ...o.advisories.filter((a) => a.malware).map((a) => `${a.id}: ${a.title}`),
  ];
  if (mal.length) block.push(`known malware (${[...new Set(mal)].slice(0, 3).join("; ")})`);
  else if (o.missing) warn.push("this version is not on the registry");
  // OSV mirrors the GitHub advisories, so each is counted once
  const bad = new Set(
      mal.length ? o.holes.flatMap((h) => h.ids).concat(o.advisories.map((a) => a.id)) : [],
    ),
    seen = new Set(bad),
    serious = [];
  for (const a of o.advisories)
    if (!seen.has(a.id) && /critical|high/.test(a.severity || "")) {
      seen.add(a.id);
      serious.push(`${a.id} ${a.severity}`);
    }
  const rest = o.holes.filter((h) => !h.malware && !h.ids.some((x) => seen.has(x)));
  for (const h of rest.filter((h) => h.level >= 3))
    serious.push(h.ids.find((x) => x.startsWith("GHSA")) || h.ids[0]);
  if (serious.length) warn.push(`serious advisories: ${serious.slice(0, 4).join(", ")}`);
  const minor =
    o.advisories.filter((a) => !seen.has(a.id) && !a.malware).length +
    rest.filter((h) => h.level < 3 && !o.advisories.some((a) => h.ids.includes(a.id))).length;
  if (minor) note.push(`${minor} lesser advisor${minor > 1 ? "ies" : "y"}`);
  if (o.was?.provenance && o.provenance === false)
    warn.push(
      `${o.was.version} was signed by its own CI, this version is not: the way hijacked releases look`,
    );
  else if (o.provenance) note.push("signed by its own CI");
  if (o.scripts?.length) {
    const fresh = !o.was || !o.was.scripts?.length;
    (fresh && o.was ? warn : note).push(
      `${fresh && o.was ? "new install script" : "install script"}: ${o.scripts[0]}`,
    );
  }
  if (o.published) {
    const days = Math.floor((now - Date.parse(o.published)) / DAY);
    if (days >= 0 && days < FRESH)
      warn.push(`published ${days ? days + (days > 1 ? " days" : " day") : "today"} ago`);
  }
  return { block, warn, note, level: block.length ? "block" : warn.length ? "warn" : "ok" };
}

// The result as lines for a person.
export function lines(g) {
  const rows = Object.entries(g.packages).sort(
    ([, a], [, b]) => "bwo".indexOf(a.level[0]) - "bwo".indexOf(b.level[0]),
  );
  return rows.map(([k, o]) => {
    const tag = o.level === "block" ? "MALWARE" : o.level === "warn" ? "look" : "ok";
    const why = [...o.block, ...o.warn, ...o.note];
    return `${tag.padEnd(7)} ${k}${o.was ? ` (was ${o.was.version})` : ""}${why.length ? ": " + why.join("; ") : ""}`;
  });
}
