// The parts of Odgra Bot that need no Worker: webhook signatures, the packages a pull request changes,
// and the comment that sums them up.
import { lines } from "../plugin/server/guard.mjs";

const enc = new TextEncoder();
export const MARK = "<!-- odgra-bot:packages -->";

// GitHub signs each webhook with the secret of the app: HMAC-SHA256 of the body.
export async function signed(secret, body, header) {
  if (!secret || !/^sha256=[0-9a-f]{64}$/.test(header || "")) return false;
  const k = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const sig = Uint8Array.from(header.slice(7).match(/../g), (h) => parseInt(h, 16));
  return crypto.subtle.verify("HMAC", k, sig, enc.encode(body));
}

export function npmLock(text) {
  try {
    const j = JSON.parse(text),
      o = {};
    for (const [k, v] of Object.entries(j.packages || {}))
      if (k.includes("node_modules/") && v?.version && !v.link)
        o[k.slice(k.lastIndexOf("node_modules/") + 13)] = v.version;
    for (const [k, v] of Object.entries(j.dependencies || {}))
      if (v?.version && !(k in o)) o[k] = v.version;
    return o;
  } catch {
    return {};
  }
}
// package.json says ranges; the lowest version a range allows is the best guess without a lock file.
export function npmManifest(text) {
  try {
    const j = JSON.parse(text),
      o = {};
    for (const d of [j.dependencies, j.devDependencies, j.optionalDependencies])
      for (const [k, v] of Object.entries(d || {})) {
        const m = /^[\^~>=v ]*(\d+\.\d+\.\d+(?:-[\w.]+)?)/.exec(String(v));
        if (m) o[k] = m[1];
      }
    return o;
  } catch {
    return {};
  }
}
export function pipReqs(text) {
  const o = {};
  for (const l of String(text).split("\n")) {
    const m = /^\s*([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*==\s*([\w.!+-]+)/.exec(l);
    if (m) o[m[1].toLowerCase()] = m[2];
  }
  return o;
}
export function changed(before, after) {
  return Object.entries(after)
    .filter(([k, v]) => before[k] !== v)
    .map(([name, version]) => ({ name, version, from: before[name] || null }));
}
export const MANIFESTS = [
  { kind: "npm", test: (f) => /(^|\/)package-lock\.json$/.test(f), read: npmLock, rank: 0 },
  { kind: "npm", test: (f) => /(^|\/)package\.json$/.test(f), read: npmManifest, rank: 1 },
  { kind: "pip", test: (f) => /(^|\/)requirements[\w.-]*\.txt$/.test(f), read: pipReqs, rank: 0 },
];

export function packagesComment(found) {
  const all = found.flatMap((x) => Object.values(x.result.packages)),
    block = all.filter((o) => o.level === "block").length,
    warn = all.filter((o) => o.level === "warn").length;
  const head = block
    ? `**Odgra found known malware in the packages this pull request adds.** Do not install or merge it until it is removed.`
    : warn
      ? `Odgra checked the packages this pull request adds or changes: ${warn} worth a look before merging.`
      : `Odgra checked the packages this pull request adds or changes: nothing known against them.`;
  const parts = found.map(
    (x) =>
      `**${x.file}** (${x.kind}${x.guess ? ", versions as written in the manifest" : ""})\n\`\`\`\n${lines(x.result).join("\n")}\n\`\`\``,
  );
  const sources = [...new Set(found.flatMap((x) => x.result.sources))].join(", ");
  return `${MARK}\n${head}\n\n${parts.join("\n\n")}\n\n<sub>Sources: ${sources || "none answered"}. Malware: OSV.dev and GitHub malware advisories. Signed by its own CI: npm provenance or PyPI attestations. To watch what installing does, run \`npx @odgra/odgra audit\`. [Odgra](https://odgra.dev)</sub>`;
}
