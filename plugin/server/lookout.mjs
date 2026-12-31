// Asks the Odgra server what the security world knows, so that its keys stay there. When the server cannot
// be reached, the same lookups run here with the keys in this process's environment, if any: the sources
// without a key (CISA KEV, deps.dev, OpenSSF Scorecard, the registries) always work.
import * as intel from "./intel.mjs";
import { guard } from "./guard.mjs";

const cache = intel.memory(),
  direct = {
    vulns: (b) => intel.vulns(process.env, b.ids, { cache }),
    packages: (b) =>
      intel.packages(process.env, b.kind, b.packages, {
        cache,
        deep: b.deep,
        vt: b.vt,
        only: b.only,
      }),
    hosts: (b) => intel.hosts(process.env, b.hosts, { cache }),
    secrets: (b) => intel.secrets(process.env, b.files, { cache }),
    guard: (b) => guard(b.kind, b.packages, { token: process.env.GITHUB_TOKEN }),
  };

export class Lookout {
  constructor(site, f = fetch) {
    this.site = site.replace(/\/+$/, "");
    this.f = f;
    this.away = 0; // until when the server is taken as down
  }
  async ask(kind, body) {
    if (!(kind in direct)) throw Error(`no intel kind ${kind}`);
    if (Date.now() >= this.away)
      try {
        const r = await this.f(`${this.site}/api/intel/${kind}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(kind === "packages" && body.deep ? 150000 : 90000),
        });
        if (r.ok) return { ...(await r.json()), via: "server" };
        if (r.status !== 429) this.away = Date.now() + 60000;
      } catch {
        this.away = Date.now() + 5 * 60000;
      }
    return { ...(await direct[kind](body)), via: "here" };
  }
  // Large lists in the sizes the server takes, joined again.
  async packages(kind, list, opts = {}) {
    const out = { packages: {}, sources: new Set(), failed: {} };
    for (let i = 0; i < list.length; i += 200) {
      const r = await this.ask("packages", { kind, packages: list.slice(i, i + 200), ...opts });
      Object.assign(out.packages, r.packages);
      r.sources.forEach((x) => out.sources.add(x));
      Object.assign(out.failed, r.failed);
    }
    return { ...out, sources: [...out.sources].sort() };
  }
  async vulns(ids) {
    const out = { cves: {}, sources: new Set(), failed: {} },
      all = [...new Set(ids)];
    for (let i = 0; i < all.length; i += 60) {
      const r = await this.ask("vulns", { ids: all.slice(i, i + 60) });
      Object.assign(out.cves, r.cves);
      r.sources.forEach((x) => out.sources.add(x));
      Object.assign(out.failed, r.failed);
    }
    return { ...out, sources: [...out.sources].sort() };
  }
}
