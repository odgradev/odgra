// What the security world knows about packages, vulnerabilities, hosts and leaked secrets.
// One module for both sides: the Worker calls it with its keys, the plugin calls it without
// keys when the Worker cannot be reached. A source without a key is skipped, never guessed.
//
//   keyless   CISA KEV, deps.dev (OpenSSF Scorecard, SLSA provenance), npm and PyPI registries
//   keyed     Socket, NVD, Vulners, VirusTotal, abuse.ch (MalwareBazaar, ThreatFox, URLhaus),
//             AlienVault OTX, AbuseIPDB, urlscan.io, GitGuardian
//
// Every function returns plain data and the list of sources that answered. Secret values never
// leave secrets(): only their kind and place do.

const DEPS = "https://api.deps.dev/v3",
  KEV = [
    "https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json",
    "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
  ],
  UA = "odgra (+https://github.com/odgradev/odgra)";
const HOUR = 3600e3;
// Every source, and the setting that holds its key. The ones without a key need no account.
export const SOURCES = [
  { id: "cisa-kev" },
  { id: "deps.dev" },
  { id: "scorecard" },
  { id: "registry" },
  { id: "socket", key: "SOCKET_API_KEY" },
  { id: "nvd", key: "NVD_API_KEY" },
  { id: "vulners", key: "VULNERS_API_KEY" },
  { id: "virustotal", key: "VIRUSTOTAL_API_KEY" },
  { id: "abuse.ch", key: "ABUSECH_AUTH_KEY" },
  { id: "otx", key: "OTX_API_KEY" },
  { id: "abuseipdb", key: "ABUSEIPDB_API_KEY" },
  { id: "urlscan", key: "URLSCAN_API_KEY" },
  { id: "gitguardian", key: "GITGUARDIAN_API_KEY" },
];
// Kinds of Vulners references that are working exploit code, not advisories.
const EXPLOITS = new Set([
  "githubexploit",
  "exploitdb",
  "zdt",
  "packetstorm",
  "metasploit",
  "seebug",
  "exploitpack",
  "canvas",
  "d2",
  "saint",
  "dsquare",
  "sploithound",
]);
// Socket alerts that mean the package itself is hostile or hijacked, not merely risky.
const HOSTILE = new Set(["malware", "gptMalware", "troll", "protestware", "obfuscatedFile"]);
const IP = /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]+:[0-9a-f:]*$/i;

export const memory = () => {
  const m = new Map();
  return {
    async get(k) {
      const e = m.get(k);
      return e && e.until > Date.now() ? e.v : undefined;
    },
    async put(k, v, ms) {
      if (m.size > 5000) m.delete(m.keys().next().value);
      m.set(k, { v, until: Date.now() + ms });
    },
  };
};
const local = memory();

// One request with a time limit. null for "nothing known", an Error for "could not ask".
async function call(f, url, init = {}, ms = 20000) {
  const r = await f(url, { ...init, signal: AbortSignal.timeout(ms) });
  if (r.status === 404) return null;
  if (!r.ok) throw Object.assign(Error(`${new URL(url).host} ${r.status}`), { status: r.status });
  return r.json();
}
const json = (body, headers = {}) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body),
});
const form = (body, headers = {}) => ({
  method: "POST",
  headers,
  body: new URLSearchParams(body),
});

class Ask {
  constructor(env = {}, { fetch: f = fetch, cache = local, allow } = {}) {
    this.env = env;
    this.f = (url, init) => f(url, init); // Workers refuse fetch called as a method of another object
    this.cache = cache;
    this.allow = allow; // (source) => may this source be asked once more today
    this.used = new Set();
    this.failed = {};
  }
  has(key) {
    return typeof this.env[key] === "string" && this.env[key].length > 0;
  }
  // A cached answer per source and item. A source that fails is named once and skipped.
  async once(source, item, ms, get) {
    const k = `intel:${source}:${item}`,
      hit = await this.cache.get(k);
    if (hit !== undefined) {
      this.used.add(source);
      return hit;
    }
    if (this.failed[source]) return undefined;
    if (!(await this.spend(source))) return undefined;
    try {
      const v = await get();
      await this.cache.put(k, v, ms);
      this.used.add(source);
      return v;
    } catch (e) {
      this.failed[source] = e.message;
      return undefined;
    }
  }
  async spend(source) {
    if (!this.allow || (await this.allow(source))) return true;
    this.failed[source] = "daily quota used up";
    return false;
  }
  report(extra) {
    return { ...extra, sources: [...this.used].sort(), failed: this.failed };
  }
}
async function each(list, n, f) {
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

// ---- vulnerabilities ----
async function kev(a) {
  return a.once("cisa-kev", "all", 6 * HOUR, async () => {
    // CISA's own site refuses many automated clients; its official mirror on GitHub does not.
    let r;
    for (const url of KEV)
      try {
        r = await call(a.f, url, { headers: { "User-Agent": UA } }, 30000);
        if (r?.vulnerabilities) break;
      } catch (e) {
        if (url === KEV.at(-1)) throw e;
      }
    const o = {};
    for (const v of r?.vulnerabilities || [])
      o[v.cveID] = {
        added: v.dateAdded,
        due: v.dueDate,
        ransomware: v.knownRansomwareCampaignUse === "Known",
        name: v.vulnerabilityName,
      };
    return o;
  });
}
// For each CVE: attacked in the wild (CISA), public exploit code (Vulners), severity and kind (NVD).
export async function vulns(env, ids, opts) {
  const a = new Ask(env, opts),
    cves = [...new Set(ids.filter((x) => /^CVE-\d{4}-\d{4,}$/.test(x)))].slice(0, 60),
    out = Object.fromEntries(cves.map((c) => [c, {}])),
    known = await kev(a);
  for (const c of cves) if (known?.[c]) out[c].kev = known[c];
  await Promise.all([
    a.has("NVD_API_KEY") || cves.length <= 5
      ? each(cves.slice(0, 30), 4, async (c) => {
          const v = await a.once("nvd", c, 24 * HOUR, async () => {
            const r = await call(
              a.f,
              `https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${c}`,
              a.has("NVD_API_KEY") ? { headers: { apiKey: a.env.NVD_API_KEY } } : {},
            );
            const d = r?.vulnerabilities?.[0]?.cve;
            if (!d) return null;
            const m =
              d.metrics?.cvssMetricV40?.[0] ||
              d.metrics?.cvssMetricV31?.[0] ||
              d.metrics?.cvssMetricV30?.[0];
            return {
              score: m?.cvssData?.baseScore ?? null,
              severity: m?.cvssData?.baseSeverity ?? null,
              vector: m?.cvssData?.vectorString ?? null,
              cwe: [
                ...new Set(
                  (d.weaknesses || [])
                    .flatMap((w) => w.description || [])
                    .map((x) => x.value)
                    .filter((x) => /^CWE-\d+$/.test(x)),
                ),
              ],
            };
          });
          if (v) out[c].nvd = v;
        })
      : null,
    a.has("VULNERS_API_KEY")
      ? each(cves, 4, async (c) => {
          const v = await a.once("vulners", c, 12 * HOUR, async () => {
            const r = await call(
              a.f,
              "https://vulners.com/api/v3/search/id/",
              json({ id: c, references: true }, { "X-Api-Key": a.env.VULNERS_API_KEY }),
            );
            const doc = r?.data?.documents?.[c],
              refs = r?.data?.references?.[c] || {};
            if (!doc) return null;
            const exploits = Object.entries(refs)
              .filter(([k]) => EXPLOITS.has(k))
              .reduce((s, [, l]) => s + l.length, 0);
            return {
              exploits,
              wild: (doc.enchantments?.exploitation?.wildExploitedSources || []).map((x) => x.type),
            };
          });
          if (v) out[c].vulners = v;
        })
      : null,
  ]);
  return a.report({ cves: out });
}

// ---- packages ----
const SYS = { npm: "npm", pip: "pypi", pypi: "pypi" };
const purl = (sys, name, version) =>
  sys === "npm"
    ? `pkg:npm/${name.startsWith("@") ? "%40" + name.slice(1) : name}@${version}`
    : `pkg:pypi/${name.toLowerCase().replace(/[-_.]+/g, "-")}@${version}`;
async function files(a, sys, name, version) {
  return a.once("registry", `${sys}:${name}@${version}`, 7 * 24 * HOUR, async () => {
    if (sys === "npm") {
      const r = await call(
        a.f,
        `https://registry.npmjs.org/${name.replace("/", "%2F")}/${encodeURIComponent(version)}`,
      );
      return r?.dist?.shasum ? [{ name: `${name}-${version}.tgz`, sha1: r.dist.shasum }] : [];
    }
    const r = await call(
      a.f,
      `https://pypi.org/pypi/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`,
    );
    return (r?.urls || [])
      .filter((u) => u.digests?.sha256)
      .slice(0, 3)
      .map((u) => ({ name: u.filename, sha256: u.digests.sha256 }));
  });
}
// Who stands behind a version (Scorecard of its source repository, signed provenance), what Socket sees
// in its code, and whether antivirus engines or MalwareBazaar know its files. `deep` also looks up file
// hashes, which costs more quota: use it for versions that are about to be installed. `only` names the parts
// wanted, of origin (deps.dev, Scorecard), socket and files; the default is origin and socket.
export async function packages(env, kind, list, opts = {}) {
  const a = new Ask(env, opts),
    sys = SYS[kind],
    want = new Set(
      opts.only?.length ? opts.only : ["origin", "socket", ...(opts.deep ? ["files"] : [])],
    );
  if (!sys) throw Error("kind must be npm or pip");
  const items = list.slice(0, 200).map(({ name, version }) => ({
      name: String(name),
      version: String(version),
    })),
    out = {};
  for (const p of items) out[`${p.name}@${p.version}`] = {};
  // deps.dev: source repository, its OpenSSF Scorecard, verified SLSA provenance.
  await each(want.has("origin") ? items : [], 8, async (p) => {
    const o = out[`${p.name}@${p.version}`],
      v = await a.once("deps.dev", `${sys}:${p.name}@${p.version}`, 24 * HOUR, async () => {
        const r = await call(
          a.f,
          `${DEPS}/systems/${sys}/packages/${encodeURIComponent(p.name)}/versions/${encodeURIComponent(p.version)}`,
        );
        if (!r) return null;
        const repo = (r.relatedProjects || []).find((x) => x.relationType === "SOURCE_REPO")
          ?.projectKey?.id;
        return {
          repo: repo || null,
          provenance: [...(r.slsaProvenances || []), ...(r.attestations || [])].some(
            (x) => x.verified,
          ),
          published: r.publishedAt || null,
        };
      });
    if (!v) return;
    Object.assign(o, v);
    if (v.repo) {
      const s = await a.once("scorecard", v.repo, 24 * HOUR, async () => {
        const r = await call(a.f, `${DEPS}/projects/${encodeURIComponent(v.repo)}`);
        const sc = r?.scorecard;
        return sc
          ? {
              score: sc.overallScore,
              date: sc.date,
              weak: (sc.checks || [])
                .filter((c) => c.score >= 0 && c.score <= 3)
                .map((c) => c.name)
                .slice(0, 6),
            }
          : null;
      });
      if (s) o.scorecard = s;
    }
  });
  // Socket: what the code of each version does.
  if (want.has("socket") && a.has("SOCKET_API_KEY"))
    for (let i = 0; i < items.length; i += 100) {
      const part = items.slice(i, i + 100),
        key = part.map((p) => `${p.name}@${p.version}`).join(","),
        got = await a.once("socket", `${sys}:${key}`, 12 * HOUR, async () => {
          const r = await a.f("https://api.socket.dev/v0/purl?alerts=true", {
            ...json({ components: part.map((p) => ({ purl: purl(sys, p.name, p.version) })) }),
            headers: {
              "Content-Type": "application/json",
              Authorization: "Basic " + btoa(a.env.SOCKET_API_KEY + ":"),
            },
            signal: AbortSignal.timeout(30000),
          });
          if (!r.ok) throw Error(`api.socket.dev ${r.status}`);
          const o = {};
          for (const l of (await r.text()).split("\n")) {
            let x;
            try {
              x = JSON.parse(l);
            } catch {
              continue;
            }
            if (!x?.name || !x.version) continue;
            const alerts = (x.alerts || []).filter((y) =>
              ["critical", "high", "middle"].includes(y.severity),
            );
            o[`${x.namespace ? `@${x.namespace.replace(/^@/, "")}/` : ""}${x.name}@${x.version}`] =
              {
                score: x.score?.overall ?? null,
                supplyChain: x.score?.supplyChain ?? null,
                hostile: alerts.some((y) => HOSTILE.has(y.type) && y.severity !== "middle"),
                alerts: [...new Set(alerts.map((y) => `${y.type}:${y.severity}`))].slice(0, 12),
              };
          }
          return o;
        });
      for (const [k, v] of Object.entries(got || {}))
        if (out[k]) out[k].socket = v;
        else {
          const m = Object.keys(out).find((x) => x.toLowerCase() === k.toLowerCase());
          if (m) out[m].socket = v;
        }
    }
  // File hashes against MalwareBazaar and VirusTotal, only when asked.
  if (want.has("files")) {
    const vt = a.has("VIRUSTOTAL_API_KEY") ? { left: opts.vt ?? 4 } : null;
    await each(items.slice(0, 20), 4, async (p) => {
      const o = out[`${p.name}@${p.version}`],
        fs = (await files(a, sys, p.name, p.version)) || [];
      for (const file of fs) {
        const h = file.sha256 || file.sha1;
        if (a.has("ABUSECH_AUTH_KEY")) {
          const m = await a.once("malwarebazaar", h, 24 * HOUR, async () => {
            const r = await call(
              a.f,
              "https://mb-api.abuse.ch/api/v1/",
              form({ query: "get_info", hash: h }, { "Auth-Key": a.env.ABUSECH_AUTH_KEY }),
            );
            return r?.query_status === "ok"
              ? { known: true, signature: r.data?.[0]?.signature || null }
              : { known: false };
          });
          if (m?.known) (o.malwarebazaar ??= []).push({ file: file.name, ...m });
        }
        if (vt && vt.left > 0) {
          vt.left--;
          const v = await a.once("virustotal", h, 24 * HOUR, async () => {
            const r = await call(a.f, `https://www.virustotal.com/api/v3/files/${h}`, {
              headers: { "x-apikey": a.env.VIRUSTOTAL_API_KEY },
            });
            const s = r?.data?.attributes?.last_analysis_stats;
            return s
              ? {
                  malicious: s.malicious,
                  suspicious: s.suspicious,
                  engines: Object.values(s).reduce((x, y) => x + y, 0),
                }
              : { seen: false };
          });
          if (v) (o.virustotal ??= []).push({ file: file.name, ...v });
        }
      }
    });
  }
  return a.report({ packages: out });
}

// ---- hosts a program talked to ----
// For each domain or IP: threat reports (OTX), abuse reports (AbuseIPDB), known malware
// infrastructure (ThreatFox, URLhaus) and malicious scans (urlscan.io).
export async function hosts(env, list, opts) {
  const a = new Ask(env, opts),
    items = [...new Set(list.map((h) => String(h).toLowerCase().replace(/\.$/, "")))]
      .filter((h) => IP.test(h) || /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h))
      .slice(0, 40),
    out = Object.fromEntries(items.map((h) => [h, {}]));
  const ab = a.has("ABUSECH_AUTH_KEY") && { "Auth-Key": a.env.ABUSECH_AUTH_KEY };
  await each(items, 4, async (h) => {
    const o = out[h],
      ip = IP.test(h);
    await Promise.all([
      a.has("OTX_API_KEY") &&
        a
          .once("otx", h, 12 * HOUR, async () => {
            const r = await call(
              a.f,
              `https://otx.alienvault.com/api/v1/indicators/${ip ? (h.includes(":") ? "IPv6" : "IPv4") : "hostname"}/${h}/general`,
              { headers: { "X-OTX-API-KEY": a.env.OTX_API_KEY } },
            );
            return r
              ? {
                  pulses: r.pulse_info?.count || 0,
                  allowed: (r.validation || []).some((v) =>
                    /whitelist|allow/i.test(v.source || v.name || ""),
                  ),
                }
              : null;
          })
          .then((v) => v && (o.otx = v)),
      ip &&
        a.has("ABUSEIPDB_API_KEY") &&
        a
          .once("abuseipdb", h, 12 * HOUR, async () => {
            const r = await call(
              a.f,
              `https://api.abuseipdb.com/api/v2/check?ipAddress=${encodeURIComponent(h)}&maxAgeInDays=90`,
              { headers: { Key: a.env.ABUSEIPDB_API_KEY, Accept: "application/json" } },
            );
            const d = r?.data;
            return d
              ? {
                  score: d.abuseConfidenceScore,
                  reports: d.totalReports,
                  tor: !!d.isTor,
                  owner: d.isp || null,
                }
              : null;
          })
          .then((v) => v && (o.abuseipdb = v)),
      ab &&
        a
          .once("threatfox", h, 6 * HOUR, async () => {
            const r = await call(
              a.f,
              "https://threatfox-api.abuse.ch/api/v1/",
              json({ query: "search_ioc", search_term: h, exact_match: true }, ab),
            );
            return r?.query_status === "ok"
              ? [...new Set((r.data || []).map((x) => x.malware_printable))].slice(0, 5)
              : [];
          })
          .then((v) => v?.length && (o.threatfox = v)),
      ab &&
        a
          .once("urlhaus", h, 6 * HOUR, async () => {
            const r = await call(
              a.f,
              "https://urlhaus-api.abuse.ch/v1/host/",
              form({ host: h }, ab),
            );
            return r?.query_status === "ok"
              ? {
                  urls: Number(r.url_count) || 0,
                  online: (r.urls || []).filter((u) => u.url_status === "online").length,
                }
              : null;
          })
          .then((v) => v && (o.urlhaus = v)),
      !ip &&
        a.has("URLSCAN_API_KEY") &&
        a
          .once("urlscan", h, 12 * HOUR, async () => {
            // The free plan cannot search by verdict, so the newest scans are read instead.
            const q = encodeURIComponent(`task.domain:"${h}"`);
            const r = await call(a.f, `https://urlscan.io/api/v1/search/?q=${q}&size=10`, {
              headers: { "API-Key": a.env.URLSCAN_API_KEY },
            });
            const res = (r?.results || []).filter((x) => x.task?.domain === h),
              labels = [...new Set(res.flatMap((x) => x.labels || []).map(String))],
              page = res.find((x) => x.page?.domainAgeDays !== undefined)?.page;
            return res.length
              ? {
                  scans: res.length,
                  labels: labels.slice(0, 6),
                  ageDays: page?.apexDomainAgeDays ?? page?.domainAgeDays ?? null,
                  rank: page?.umbrellaRank ?? null,
                }
              : null;
          })
          .then((v) => v && (o.urlscan = v)),
    ]);
    o.bad = verdict(o);
  });
  return a.report({ hosts: out });
}
// Bad means someone with evidence says so, not that it is merely mentioned somewhere.
// Large hosting platforms (GitHub, npm, PyPI) carry malware of strangers, so reports about what they host
// do not count against them when OTX lists them as allowed.
export function verdict(o) {
  const why = [],
    host = o.otx?.allowed;
  if (o.threatfox?.length) why.push(`ThreatFox: ${o.threatfox.join(", ")}`);
  if (o.urlhaus?.online && !host) why.push(`URLhaus: ${o.urlhaus.online} malware URLs online`);
  if (o.abuseipdb?.score >= 75) why.push(`AbuseIPDB: ${o.abuseipdb.score}% abuse confidence`);
  const bad = (o.urlscan?.labels || []).filter((l) => /malicious|phish|malware|scam/i.test(l));
  if (bad.length && !host) why.push(`urlscan.io: ${bad.join(", ")}`);
  if (o.urlscan?.ageDays !== null && o.urlscan?.ageDays < 30 && !host)
    why.push(`urlscan.io: domain registered ${o.urlscan.ageDays} days ago`);
  if (o.otx?.pulses >= 3 && !host) why.push(`OTX: ${o.otx.pulses} threat reports`);
  return why.length ? why : null;
}

// ---- secrets ----
// Finds keys, tokens and passwords in files with GitGuardian's detectors. Returns where they are and what
// kind, never the value.
export async function secrets(env, docs, opts) {
  const a = new Ask(env, opts);
  if (!a.has("GITGUARDIAN_API_KEY") || !(await a.spend("gitguardian")))
    return a.report({ found: null });
  const list = docs
      .filter((d) => typeof d.document === "string" && d.document.length && d.document.length < 1e6)
      .slice(0, 100),
    found = [];
  for (let i = 0; i < list.length; i += 20) {
    const part = list.slice(i, i + 20),
      r = await call(
        a.f,
        "https://api.gitguardian.com/v1/multiscan",
        json(
          part.map((d) => ({ filename: String(d.filename).slice(-256), document: d.document })),
          { Authorization: "Token " + a.env.GITGUARDIAN_API_KEY },
        ),
        30000,
      ).catch((e) => {
        a.failed.gitguardian = e.message;
        return null;
      });
    if (!r) return a.report({ found: null });
    a.used.add("gitguardian");
    r.forEach((res, j) => {
      for (const b of res.policy_breaks || [])
        found.push({
          file: part[j].filename,
          kind: b.type,
          line:
            (b.matches || [])
              .map((m) => m.line_start)
              .filter(Boolean)
              .sort((x, y) => x - y)[0] ?? null,
          valid: b.validity === "valid" ? true : b.validity === "invalid" ? false : null,
        });
    });
  }
  return a.report({ found });
}
