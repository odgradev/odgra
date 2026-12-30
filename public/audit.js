// The audit page: packages, hosts or leaked keys, checked by every security source the server can reach.
import { el } from "/terminal.js";
const $ = (i) => document.getElementById(i),
  st = (s) => ($("st").textContent = s);

const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
  made = (n, set) =>
    Array.from(crypto.getRandomValues(new Uint32Array(n)), (x) => set[x % set.length]).join("");
const EX = {
  packages: {
    "npm, a few years old": JSON.stringify(
      {
        dependencies: {
          lodash: "4.17.15",
          minimist: "1.2.0",
          axios: "0.21.0",
          "node-fetch": "2.6.0",
          express: "4.17.1",
        },
      },
      null,
      2,
    ),
    "npm, a hijacked release": "event-stream@3.3.6\nflatmap-stream@0.1.1\nua-parser-js@0.7.29",
    "pip, a few years old":
      "requests==2.19.0\nurllib3==1.24.1\npyyaml==5.3\ndjango==2.2.0\njinja2==2.10",
  },
  hosts: {
    "Hosts a build talked to": "registry.npmjs.org\npypi.org\ngithub.com\n1.1.1.1",
  },
  secrets: {
    // Made up on every visit, so no real or reusable key is ever written in this file.
    "A config file with made-up keys": [
      "# settings.py",
      "DEBUG = False",
      `DATABASE_URL = "postgres://shop:${made(18, ALNUM)}@db.internal.shop:5432/orders"`,
      `PAYMENTS_API_KEY = "${made(40, "0123456789abcdef")}"`,
      'TIME_ZONE = "UTC"',
    ].join("\n"),
  },
};
const LABEL = {
  packages: "package.json, package-lock.json, requirements.txt, or one name@version per line",
  hosts: "Domains or IP addresses, one per line",
  secrets:
    "A file that might hold keys. Only the kind of key and its line come back, never the value.",
};
const LEVEL = ["", "low", "moderate", "high", "critical"];

const fill = () => {
  const m = $("mode").value;
  $("ex").replaceChildren(...Object.keys(EX[m]).map((k) => new Option(k, k)));
  $("sn").textContent = LABEL[m];
  pick();
};
const pick = () => {
  $("src").value = EX[$("mode").value][$("ex").value];
  $("note").textContent = "";
  $("sum").replaceChildren();
  $("out").replaceChildren(el("p", "What the sources know appears here, worst first.", "empty"));
  $("srcs").textContent = "";
};
$("mode").onchange = fill;
$("ex").onchange = pick;
fill();
st("Ready");

// Exact versions from whatever was pasted. Ranges give their lowest version, and say so.
export function parse(text) {
  const notes = [],
    out = new Map(),
    add = (kind, name, version) => {
      if (name && version) out.set(`${kind} ${name}@${version}`, { kind, name, version });
    };
  const t = text.trim();
  if (t.startsWith("{")) {
    let j;
    try {
      j = JSON.parse(t);
    } catch {
      throw Error("This JSON does not parse");
    }
    if (j.packages && typeof j.packages === "object") {
      for (const [k, v] of Object.entries(j.packages))
        if (k.startsWith("node_modules/") && v?.version)
          add("npm", k.slice(k.lastIndexOf("node_modules/") + 13), v.version);
    } else {
      let ranged = 0;
      for (const part of ["dependencies", "devDependencies", "optionalDependencies"])
        for (const [name, want] of Object.entries(j[part] || {})) {
          const v = String(want).match(/\d+\.\d+\.\d+(?:-[\w.]+)?/)?.[0];
          if (!v) {
            notes.push(`${name}: "${want}" names no version, skipped`);
            continue;
          }
          if (v !== String(want).trim()) ranged++;
          add("npm", name, v);
        }
      if (ranged)
        notes.push(
          `${ranged} ranges were read as their lowest version. A package-lock.json gives the exact ones.`,
        );
    }
    return { list: [...out.values()], notes };
  }
  for (const raw of t.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) continue;
    let m = line.match(/^([A-Za-z0-9_.\-\[\],]+?)\s*===?\s*([\w.!+-]+)$/);
    if (m) {
      add("pip", m[1].replace(/\[.*\]/, ""), m[2]);
      continue;
    }
    m = line.match(/^(@?[\w.\-]+(?:\/[\w.\-]+)?)@(\d[\w.+-]*)$/);
    if (m) {
      add("npm", m[1], m[2]);
      continue;
    }
    notes.push(`"${line}" has no exact version, skipped`);
  }
  return { list: [...out.values()], notes };
}

const ask = async (kind, body) => {
  const r = await fetch("/api/intel/" + kind, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    j = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(j.error || `status ${r.status}`);
  return j;
};
const chunks = (list, n) =>
  Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

const used = new Set(),
  failed = {};
const note = (j) => {
  for (const s of j.sources || []) used.add(s);
  Object.assign(failed, j.failed || {});
};

async function packages(text) {
  const { list, notes } = parse(text);
  $("note").textContent = notes.join(". ");
  if (!list.length) throw Error("No package with an exact version found");
  const report = new Map(list.map((p) => [`${p.name}@${p.version}`, { ...p }])),
    kinds = [...new Set(list.map((p) => p.kind))];
  for (const kind of kinds) {
    const mine = list.filter((p) => p.kind === kind).slice(0, 60);
    const k = { packages: {} };
    for (const [i, part] of chunks(mine, 6).entries()) {
      st(`Known holes for ${mine.length} ${kind} packages, part ${i + 1}`);
      const o = await ask("osv", { kind, packages: part });
      note(o);
      Object.assign(k.packages, o.packages);
    }
    for (const [key, v] of Object.entries(k.packages)) Object.assign(report.get(key), v);
    const cves = [
      ...new Set(Object.values(k.packages).flatMap((v) => v.holes.flatMap((h) => h.cves))),
    ].slice(0, 36);
    const facts = {};
    for (const [i, part] of chunks(cves, 6).entries()) {
      st(`Attacks and exploits for ${cves.length} CVEs, part ${i + 1}`);
      const v = await ask("vulns", { ids: part }).catch((e) => ({ failed: { vulns: e.message } }));
      note(v);
      Object.assign(facts, v.cves || {});
    }
    for (const r of report.values())
      for (const h of r.holes || []) h.facts = h.cves.map((c) => facts[c]).filter(Boolean);
    for (const [i, part] of chunks(mine.slice(0, 24), 3).entries()) {
      st(`Code, origin and files of ${Math.min(24, mine.length)} packages, part ${i + 1}`);
      const v = await ask("packages", {
        kind,
        packages: part.map(({ name, version }) => ({ name, version })),
        deep: true,
        vt: 1,
      }).catch((e) => ({ failed: { packages: e.message } }));
      note(v);
      for (const [key, x] of Object.entries(v.packages || {}))
        if (report.has(key)) Object.assign(report.get(key), x);
    }
  }
  draw([...report.values()]);
}

// How bad one package is, for sorting and for its label.
function judge(p) {
  const holes = p.holes || [],
    malware =
      holes.some((h) => h.malware) ||
      p.socket?.hostile ||
      !!p.malwarebazaar?.length ||
      (p.virustotal || []).some((v) => v.malicious > 0),
    attacked = holes.filter((h) => h.facts?.some((f) => f.kev)),
    exploits = holes.reduce(
      (s, h) => s + (h.facts || []).reduce((t, f) => t + (f.vulners?.exploits || 0), 0),
      0,
    ),
    top = Math.max(0, ...holes.map((h) => h.level));
  const rank = malware
    ? 9
    : attacked.length
      ? 7
      : exploits
        ? 6
        : top + (holes.length || p.unread ? 1 : 0);
  return { malware, attacked, exploits, top, rank };
}
function draw(list) {
  const rows = list.map((p) => ({ p, j: judge(p) })).sort((a, b) => b.j.rank - a.j.rank),
    bad = rows.filter((r) => r.j.rank > 0);
  const sum = el("div", undefined, "box " + (bad.length ? "m" : "p"));
  sum.append(
    el(
      "b",
      bad.length
        ? `${bad.length} of ${rows.length} packages need attention`
        : `Nothing known against these ${rows.length} packages`,
    ),
  );
  const m = rows.filter((r) => r.j.malware).length,
    a = rows.filter((r) => r.j.attacked.length).length,
    e = rows.filter((r) => r.j.exploits).length;
  const parts = [
    m && `${m} malware`,
    a && `${a} attacked in the wild`,
    e && `${e} with public exploit code`,
  ].filter(Boolean);
  if (parts.length) sum.append(el("p", parts.join(" · ")));
  $("sum").replaceChildren(sum);
  $("out").replaceChildren(...rows.map(({ p, j }) => card(p, j)));
  sources();
}
function card(p, j) {
  const d = el("details", undefined, "n" + (j.rank >= 6 ? " hurt" : j.rank ? "" : " survived"));
  d.open = j.rank >= 6;
  const s = el("summary");
  s.append(el("b", `${p.name}@${p.version}`));
  s.append(
    el(
      "span",
      j.malware
        ? "malware"
        : j.attacked.length
          ? "attacked in the wild"
          : j.exploits
            ? `${j.exploits} public exploits`
            : (p.holes || []).length
              ? `${p.holes.length} known holes, worst ${LEVEL[j.top] || "unrated"}`
              : p.unread
                ? `${p.unread} known holes, not read in this pass`
                : "nothing known",
    ),
  );
  d.append(s);
  const l = [];
  const weight = (h) =>
    (h.malware ? 1e4 : 0) +
    ((h.facts || []).some((f) => f.kev) ? 1e3 : 0) +
    ((h.facts || []).some((f) => f.vulners?.exploits) ? 100 : 0) +
    h.level * 10 +
    (h.odds || 0);
  const holes = [...(p.holes || [])].sort((a, b) => weight(b) - weight(a));
  for (const h of holes.slice(0, 8)) {
    const f = h.facts || [],
      bits = [
        h.malware ? "MALWARE" : LEVEL[h.level] || "",
        f.some((x) => x.kev) ? "attacked (CISA)" : "",
        f.find((x) => x.nvd?.score)?.nvd.score
          ? `CVSS ${f.find((x) => x.nvd?.score).nvd.score}`
          : "",
        h.odds != null ? `EPSS ${(h.odds * 100).toFixed(1)}%` : "",
        f.some((x) => x.vulners?.exploits) ? "exploit code public" : "",
      ].filter(Boolean);
    l.push(`${h.cves[0] || h.ids[0]}  ${bits.join(" · ")}\n  ${h.title}`);
  }
  if ((p.holes || []).length > 8) l.push(`and ${p.holes.length - 8} more`);
  if (p.unread) l.push(`${p.unread} more ids were not read in this pass`);
  if (p.socket)
    l.push(
      `Socket: score ${Math.round((p.socket.score ?? 0) * 100)}` +
        (p.socket.alerts?.length ? `, ${p.socket.alerts.join(", ")}` : ""),
    );
  if (p.scorecard) l.push(`Scorecard of ${p.repo}: ${p.scorecard.score}/10`);
  else if (p.repo) l.push(`Source: ${p.repo}`);
  if (p.provenance) l.push("Signed build provenance: yes");
  for (const v of p.virustotal || [])
    if (v.engines) l.push(`VirusTotal: ${v.malicious} of ${v.engines} engines flag ${v.file}`);
  for (const v of p.malwarebazaar || []) l.push(`MalwareBazaar knows ${v.file}: ${v.signature}`);
  d.append(el("pre", l.join("\n") || "No source reports anything about this version."));
  return d;
}
function sources() {
  const f = Object.entries(failed).map(([k, v]) => `${k} (${v})`);
  $("srcs").textContent =
    `Answered: ${[...used].sort().join(", ") || "none"}.` +
    (f.length ? ` Did not answer: ${f.join(", ")}.` : "");
}

async function hosts(text) {
  const list = [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean),
    ),
  ].slice(0, 40);
  if (!list.length) throw Error("No host given");
  const all = {};
  for (const [i, part] of chunks(list, 4).entries()) {
    st(`Asking about ${list.length} hosts, part ${i + 1}`);
    const j = await ask("hosts", { hosts: part });
    note(j);
    Object.assign(all, j.hosts || {});
  }
  const rows = Object.entries(all).map(([h, o]) => {
    const why = o.bad || [],
      facts = [
        o.otx &&
          `OTX: ${o.otx.pulses ?? 0} threat reports${o.otx.allowed ? ", listed as a known good host" : ""}`,
        o.abuseipdb && `AbuseIPDB: ${o.abuseipdb.score}% abuse confidence`,
        o.urlscan &&
          `urlscan.io: ${o.urlscan.scans} recent scans${o.urlscan.ageDays != null ? `, domain ${o.urlscan.ageDays} days old` : ""}`,
        o.urlhaus && `URLhaus: ${o.urlhaus.online || 0} malware URLs online`,
      ].filter(Boolean);
    const d = el("details", undefined, "n" + (why.length ? " hurt" : " survived"));
    d.open = !!why.length;
    const s = el("summary");
    s.append(el("b", h), el("span", why.length ? "reported" : "nothing against it"));
    d.append(
      s,
      el("pre", [...why, ...facts].join("\n") || "No source holds a report against this host."),
    );
    return d;
  });
  const bad = Object.values(all).filter((o) => o.bad?.length).length;
  const sum = el("div", undefined, "box " + (bad ? "m" : "p"));
  sum.append(
    el(
      "b",
      bad
        ? `${bad} of ${rows.length} hosts are reported`
        : `No reports against these ${rows.length} hosts`,
    ),
  );
  $("sum").replaceChildren(sum);
  $("out").replaceChildren(...rows);
  sources();
}

async function secrets(text) {
  if (!text.trim()) throw Error("Nothing to scan");
  st("Scanning for keys");
  const j = await ask("secrets", { files: [{ filename: "pasted.txt", document: text }] });
  note(j);
  if (j.found === null) throw Error("The key scanner did not answer");
  const sum = el("div", undefined, "box " + (j.found.length ? "m" : "p"));
  sum.append(el("b", j.found.length ? `${j.found.length} keys found` : "No keys found"));
  $("sum").replaceChildren(sum);
  $("out").replaceChildren(
    ...j.found.map((f) => {
      const d = el("div", undefined, "n hurt");
      d.append(el("b", f.kind), el("span", f.line ? `line ${f.line}` : ""));
      return d;
    }),
  );
  sources();
}

$("run").onclick = async () => {
  $("run").disabled = true;
  used.clear();
  for (const k in failed) delete failed[k];
  $("sum").replaceChildren();
  $("out").replaceChildren();
  $("srcs").textContent = "";
  const t = performance.now();
  try {
    await { packages, hosts, secrets }[$("mode").value]($("src").value);
    st(`Done in ${Math.round((performance.now() - t) / 1000)} s`);
  } catch (e) {
    st("Could not check: " + e.message);
  } finally {
    $("run").disabled = false;
  }
};
