// Known holes and malware for exact package versions (OSV.dev), with the odds of attack (EPSS).
// One request asks at most 32 times, which keeps it inside what a Worker may fetch per request.
import { get, digest, join } from "../plugin/server/advisories.mjs";

const OSV = "https://api.osv.dev/v1",
  EPSS = "https://api.first.org/data/v1/epss",
  ECOSYSTEM = { npm: "npm", pip: "PyPI" };

export async function known(kind, list, most = 30) {
  const ecosystem = ECOSYSTEM[kind];
  if (!ecosystem) throw Error("kind must be npm or pip");
  const items = list
    .slice(0, 60)
    .map((p) => ({ name: String(p.name), version: String(p.version) }));
  const r = await get(`${OSV}/querybatch`, {
    queries: items.map((p) => ({ package: { name: p.name, ecosystem }, version: p.version })),
  });
  const ids = items.map((_, i) => (r?.results?.[i]?.vulns || []).map((v) => v.id)),
    all = [...new Set(ids.flat())],
    asked = new Set(),
    details = new Map();
  // Share the reads out: one id of every package in turn, so a long list cannot starve the rest.
  const rounds = Math.max(0, ...ids.map((l) => l.length));
  for (let round = 0; round < rounds && asked.size < most; round++)
    for (const l of ids) if (l[round] && asked.size < most) asked.add(l[round]);
  await Promise.all(
    [...asked].map(async (id) => {
      const v = await get(`${OSV}/vulns/${encodeURIComponent(id)}`).catch(() => null);
      if (v) details.set(id, digest(v));
    }),
  );
  const out = {},
    cves = new Set();
  items.forEach((p, i) => {
    const holes = join(ids[i].map((id) => details.get(id)).filter(Boolean));
    for (const h of holes) h.cves.forEach((c) => cves.add(c));
    out[`${p.name}@${p.version}`] = {
      holes,
      unread: ids[i].filter((id) => !details.has(id)).length,
    };
  });
  // EPSS: how likely each hole is to be attacked in the next 30 days.
  const odds = new Map(),
    list80 = [...cves].slice(0, 80);
  if (list80.length) {
    const e = await get(`${EPSS}?limit=100&cve=${list80.join(",")}`).catch(() => null);
    for (const d of e?.data || []) odds.set(d.cve, Number(d.epss));
  }
  for (const o of Object.values(out))
    for (const h of o.holes) {
      const x = h.cves.map((c) => odds.get(c)).filter((v) => v !== undefined);
      h.odds = x.length ? Math.max(...x) : null;
    }
  return { packages: out, unread: all.length - asked.size, sources: ["osv", "epss"] };
}
