// What is publicly known about packages. Three public services, no account:
//   OSV.dev   which versions have known vulnerabilities or are malware
//   deps.dev  which versions exist, when they came out, what they pull in
//   EPSS      how likely a vulnerability is to be attacked in the next 30 days
// Only names and versions of public packages are sent.
const OSV = "https://api.osv.dev/v1",
  DEPS = "https://api.deps.dev/v3",
  EPSS = "https://api.first.org/data/v1/epss";
const LEVEL = { CRITICAL: 4, HIGH: 3, MODERATE: 2, MEDIUM: 2, LOW: 1 };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export async function get(url, body) {
  for (let i = 0; ; i++) {
    let why;
    try {
      const r = await fetch(url, {
        method: body ? "POST" : "GET",
        body: body && JSON.stringify(body),
        headers: body && { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(20000),
      });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
      why = `status ${r.status}`;
      if (r.status !== 429 && r.status < 500) i = 9;
    } catch (e) {
      why = e.cause?.code || e.message;
    }
    if (i >= 3) throw Error(`${new URL(url).host} did not answer (${why})`);
    await pause(400 * 3 ** i);
  }
}
export async function each(list, n, f) {
  const out = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, list.length) }, async () => {
      while (i < list.length) {
        const k = i++;
        out[k] = await f(list[k], k);
      }
    }),
  );
  return out;
}

// ---- versions ----
export function parts(v) {
  const s = String(v)
      .trim()
      .replace(/^(v|\d+!)/, "")
      .replace(/\+.*$/, ""),
    m = /^\d+(\.\d+)*/.exec(s),
    rest = m ? s.slice(m[0].length) : s;
  return {
    nums: m ? m[0].split(".").map(Number) : [0],
    pre: !m || /^-|^[._]?(a|b|c|rc|alpha|beta|pre|preview|dev)[._-]?\d*/i.test(rest) ? rest : "",
    post: Number(/post\.?(\d+)/.exec(rest)?.[1] ?? -1),
  };
}
export function order(a, b) {
  const x = parts(a),
    y = parts(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return d;
  }
  if (!x.pre !== !y.pre) return x.pre ? -1 : 1;
  return x.pre.localeCompare(y.pre, "en", { numeric: true }) || x.post - y.post;
}
// Versions with the same line promise not to break each other: 4.x, but 0.3.x.
export const line = (v) => {
  const { nums } = parts(v);
  return nums[0] ? `${nums[0]}` : `0.${nums[1] || 0}`;
};

// ---- the services ----
export class Advisories {
  constructor(kind) {
    this.kind = kind; // npm, pip, cargo, go, bundler or composer
    this.osv = {
      npm: "npm",
      pip: "PyPI",
      cargo: "crates.io",
      go: "Go",
      bundler: "RubyGems",
      composer: "Packagist",
    }[kind];
    this.sys = { npm: "npm", pip: "pypi", cargo: "cargo", go: "go" }[kind] || null;
    this.ids = new Map(); // "name version" -> ids
    this.known = new Map(); // id -> details
    this.lists = new Map();
  }
  // Ids of everything known about these [name, version] pairs.
  async ask(pairs) {
    let todo = [...new Set(pairs.map((p) => p.join(" ")))]
      .filter((k) => !this.ids.has(k))
      .map((k) => ({ k, ids: [] }));
    while (todo.length) {
      const next = [];
      for (let i = 0; i < todo.length; i += 500) {
        const part = todo.slice(i, i + 500),
          r = await get(`${OSV}/querybatch`, {
            queries: part.map(({ k, page }) => ({
              package: { name: k.split(" ")[0], ecosystem: this.osv },
              version: k.split(" ")[1],
              ...(page && { page_token: page }),
            })),
          });
        if (r?.results?.length !== part.length) throw Error("OSV.dev sent an incomplete answer");
        part.forEach((q, j) => {
          q.ids.push(...(r.results[j].vulns || []).map((v) => v.id));
          q.page = r.results[j].next_page_token;
          if (q.page) next.push(q);
          else this.ids.set(q.k, q.ids);
        });
      }
      todo = next;
    }
    const ids = [...new Set(pairs.flatMap((p) => this.ids.get(p.join(" "))))].filter(
      (id) => !this.known.has(id),
    );
    await each(ids, 24, async (id) => {
      const v = await get(`${OSV}/vulns/${encodeURIComponent(id)}`);
      this.known.set(id, v && digest(v));
    });
  }
  // The same hole often has several ids. Each hole counts once.
  holes(name, version) {
    return join(
      (this.ids.get(`${name} ${version}`) || []).map((id) => this.known.get(id)).filter(Boolean),
    );
  }
  async scores(holes) {
    const cves = [...new Set(holes.flatMap((h) => h.cves))],
      odds = new Map();
    for (let i = 0; i < cves.length; i += 80) {
      const r = await get(`${EPSS}?limit=100&cve=${cves.slice(i, i + 80).join(",")}`);
      for (const d of r?.data || []) odds.set(d.cve, Number(d.epss));
    }
    for (const h of holes) {
      const o = h.cves.map((c) => odds.get(c)).filter((x) => x !== undefined);
      h.odds = o.length ? Math.max(...o) : null;
    }
  }
  versions(name) {
    if (!this.lists.has(name))
      this.lists.set(
        name,
        get(`${DEPS}/systems/${this.sys}/packages/${encodeURIComponent(name)}`).then((r) =>
          (r?.versions || [])
            .map((v) => ({
              version: v.versionKey.version,
              at: Date.parse(v.publishedAt) || 0,
              old: !!v.isDeprecated,
            }))
            .sort((a, b) => order(a.version, b.version)),
        ),
      );
    return this.lists.get(name);
  }
  // Newer versions with the fewest known holes, as a ladder: the smallest step, the smallest step that
  // leaves this line of versions, the newest one.
  async ladder(name, version, now = Date.now()) {
    const all = usable(await this.versions(name), version, now);
    if (!all.length) return { steps: [], best: null };
    await this.ask([[name, version], ...all.map((v) => [name, v.version])]);
    const count = (v) => this.holes(name, v).length,
      best = Math.min(...all.map((v) => count(v.version)));
    if (best >= count(version)) return { steps: [], best };
    return {
      best,
      steps: climb(
        all.filter((v) => count(v.version) === best).map((v) => v.version),
        version,
      ),
    };
  }
  // What a version pulls in, as deps.dev resolved it.
  async pulls(name, version) {
    const r = await get(
      `${DEPS}/systems/${this.sys}/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}:dependencies`,
    );
    return r?.nodes?.length && !r.error
      ? r.nodes.map((n) => [n.versionKey.name, n.versionKey.version])
      : null;
  }
  // The lowest version of a direct package that no longer brings a vulnerable `inner`.
  async lift(name, version, inner, now = Date.now()) {
    const all = usable(await this.versions(name), version, now),
      last = new Map();
    for (const v of all) {
      const { nums } = parts(v.version);
      last.set(line(v.version) === line(version) ? nums.slice(0, 2).join(".") : line(v.version), v);
    }
    const some = [...last.values()].map((v) => v.version).slice(0, 14),
      graphs = await each(some, 7, (v) => this.pulls(name, v).catch(() => null));
    await this.ask(graphs.flatMap((g) => g || []).filter(([n]) => n === inner || n === name));
    return some.find(
      (v, i) =>
        graphs[i] &&
        graphs[i].every(([n, x]) => (n !== inner && n !== name) || !this.holes(n, x).length),
    );
  }
}

const WEEK = 7 * 864e5;
// Fresh releases are where hijacked packages are found first, so they are used only if nothing else helps.
export function usable(all, version, now) {
  const up = all.filter(
      (v) =>
        order(v.version, version) > 0 && !v.old && (!parts(v.version).pre || parts(version).pre),
    ),
    aged = up.filter((v) => now - v.at > WEEK);
  return aged.length ? aged : up;
}
export function climb(clean, version) {
  const s = [...clean].sort(order);
  return [
    ...new Set([
      s.find((v) => line(v) === line(version)) ?? s[0],
      s.find((v) => line(v) !== line(version)) ?? s[0],
      s.at(-1),
    ]),
  ].sort(order);
}
export function digest(v) {
  if (v.withdrawn) return null;
  const names = [v.id, ...(v.aliases || [])];
  return {
    ids: names,
    cves: names.filter((x) => /^CVE-\d+-\d+$/.test(x)),
    title: v.summary || (v.details || "").split("\n")[0].slice(0, 120),
    level: LEVEL[String(v.database_specific?.severity).toUpperCase()] || 0,
    malware: v.id.startsWith("MAL-") || !!v.database_specific?.cwe_ids?.includes("CWE-506"),
  };
}
export function join(list) {
  const out = [];
  for (const v of list) {
    let h = { ...v, ids: [...v.ids], cves: [...v.cves] };
    for (let i = out.length - 1; i >= 0; i--) {
      if (!out[i].ids.some((x) => h.ids.includes(x))) continue;
      const [o] = out.splice(i, 1);
      h = {
        ids: [...new Set([...o.ids, ...h.ids])],
        cves: [...new Set([...o.cves, ...h.cves])],
        title: o.level >= h.level ? o.title || h.title : h.title || o.title,
        level: Math.max(o.level, h.level),
        malware: o.malware || h.malware,
      };
    }
    out.push(h);
  }
  return out;
}
