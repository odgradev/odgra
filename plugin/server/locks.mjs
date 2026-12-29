// Lock files of Rust, Go, Ruby and PHP: which packages changed version between two of them, and the newer
// one with some packages back at their older versions. Each mix also takes the older requirement of a held
// back package from the manifest, so the package manager has no reason to move it forward again.

const sorted = (s) => [...s].sort();
const changes = (a, b) => {
  const list = [];
  for (const [name, to] of b) {
    const from = a.get(name);
    if (from && sorted(from).join() !== sorted(to).join())
      list.push({ name, from: sorted(from), to: sorted(to) });
  }
  return {
    list: list.sort((x, y) => x.name.localeCompare(y.name)),
    added: [...b.keys()].filter((n) => !a.has(n)).length,
    removed: [...a.keys()].filter((n) => !b.has(n)).length,
  };
};
const add = (m, k, v) => (m.get(k) || m.set(k, new Set()).get(k)).add(v);
const eol = (t) => (t.includes("\r\n") ? "\r\n" : "\n");

// Lines of a manifest that name a package, swapped for the older file's line of the same package.
function manifestLines(oldText, newText, held, key) {
  if (!oldText || !newText) return newText;
  const keep = new Set(held),
    old = new Map();
  for (const l of oldText.split(/\r?\n/)) {
    const k = key(l);
    if (k && keep.has(k) && !old.has(k)) old.set(k, l);
  }
  return newText
    .split(/(\r?\n)/)
    .map((l) => {
      const k = key(l);
      return k && old.has(k) ? old.get(k) : l;
    })
    .join("");
}

// ---- Rust: Cargo.lock ----
const blocks = (t) =>
  t.split(/\r?\n(?=\[\[package\]\])/).map((text) => ({
    text,
    name: /^name = "([^"]+)"/m.exec(text)?.[1],
    version: /^version = "([^"]+)"/m.exec(text)?.[1],
    registry: /^source = "registry\+/m.test(text),
  }));
export const cargo = {
  files: ["Cargo.toml", "Cargo.lock"],
  lock: "Cargo.lock",
  changes(before, after) {
    const v = (t) => {
      const m = new Map();
      for (const b of blocks(t)) if (b.registry) add(m, b.name, b.version);
      return m;
    };
    return changes(v(before["Cargo.lock"]), v(after["Cargo.lock"]));
  },
  mix(before, after, held) {
    const keep = new Set(held),
      A = blocks(before["Cargo.lock"]),
      B = blocks(after["Cargo.lock"]),
      out = [],
      swap = new Map();
    for (const b of B) {
      if (!b.name || !keep.has(b.name) || !b.registry) {
        out.push(b.text);
        continue;
      }
      const olds = A.filter((a) => a.name === b.name && a.registry);
      if (!olds.length) out.push(b.text);
      else if (!out.includes(olds[0].text)) {
        for (const o of olds) out.push(o.text);
        if (olds.length === 1) swap.set(`${b.name} ${b.version}`, `${b.name} ${olds[0].version}`);
      }
    }
    // Packages that only the older lock has, which the older versions may need.
    for (const a of A)
      if (
        a.name &&
        a.registry &&
        !B.some((b) => b.name === a.name && b.version === a.version) &&
        !out.includes(a.text)
      )
        out.push(a.text);
    let lock = out.join(eol(after["Cargo.lock"]));
    for (const [n, o] of swap) lock = lock.split(`"${n}"`).join(`"${o}"`);
    return {
      "Cargo.toml": manifestLines(
        before["Cargo.toml"],
        after["Cargo.toml"],
        held,
        (l) => /^\s*([\w-]+)\s*=\s*("|\{)/.exec(l)?.[1],
      ),
      "Cargo.lock": lock,
    };
  },
  install: "cargo fetch -q",
  take: "cargo build",
  page: (n, v) => `https://crates.io/crates/${n}/${v}`,
};

// ---- Go: go.mod and go.sum ----
const requires = (t) => {
  const m = new Map();
  let inside = false;
  for (const l of t.split(/\r?\n/)) {
    if (/^require\s*\($/.test(l.trim())) inside = true;
    else if (inside && l.trim() === ")") inside = false;
    const r = inside ? /^\s*(\S+)\s+(v\S+)/.exec(l) : /^require\s+(\S+)\s+(v\S+)/.exec(l);
    if (r) add(m, r[1], r[2]);
  }
  return m;
};
export const go = {
  files: ["go.mod", "go.sum"],
  lock: "go.mod",
  changes: (before, after) => changes(requires(before["go.mod"]), requires(after["go.mod"])),
  mix(before, after, held) {
    const old = requires(before["go.mod"]),
      keep = new Set(held),
      mod = after["go.mod"]
        .split(/(\r?\n)/)
        .map((l) => {
          const r = /^(\s*(?:require\s+)?)(\S+)(\s+)(v\S+)(.*)$/.exec(l);
          return r && keep.has(r[2]) && old.has(r[2]) && !/^(module|go|toolchain)\b/.test(l.trim())
            ? r[1] + r[2] + r[3] + [...old.get(r[2])][0] + r[5]
            : l;
        })
        .join(""),
      e = eol(after["go.sum"] || "\n"),
      sum = [
        ...new Set([
          ...(before["go.sum"] || "").split(/\r?\n/),
          ...(after["go.sum"] || "").split(/\r?\n/),
        ]),
      ]
        .filter(Boolean)
        .sort()
        .join(e);
    return { "go.mod": mod, "go.sum": sum + e };
  },
  // Go moves a held back module forward again only when another module needs the newer version.
  install: "export GOFLAGS=-mod=mod; go mod download",
  take: "go mod download",
  page: (n, v) => `https://pkg.go.dev/${n}@${v}`,
};

// ---- Ruby: Gemfile.lock ----
const specs = (t) => {
  const m = new Map();
  for (const l of t.split(/\r?\n/)) {
    const r = /^ {4}([\w.-]+) \(([^)]+)\)$/.exec(l);
    if (r) add(m, r[1], r[2]);
  }
  return m;
};
export const bundler = {
  files: ["Gemfile", "Gemfile.lock"],
  lock: "Gemfile.lock",
  changes: (before, after) => changes(specs(before["Gemfile.lock"]), specs(after["Gemfile.lock"])),
  mix(before, after, held) {
    // Spec lines at four spaces and requirement lines under DEPENDENCIES at two.
    const lockKey = (l) => {
      const r = /^( {4}| {2})([\w.-]+)(?: \(|!?$)/.exec(l);
      return r && `${r[1].length}:${r[2]}`;
    };
    return {
      Gemfile: manifestLines(
        before.Gemfile,
        after.Gemfile,
        held,
        (l) => /^\s*gem\s+["']([\w.-]+)["']/.exec(l)?.[1],
      ),
      "Gemfile.lock": manifestLines(
        before["Gemfile.lock"],
        after["Gemfile.lock"],
        held.flatMap((n) => [`4:${n}`, `2:${n}`]),
        lockKey,
      ),
    };
  },
  install: "bundle install --quiet",
  take: "bundle install",
  page: (n, v) => `https://rubygems.org/gems/${n}/versions/${v}`,
};
// ---- PHP: composer.lock ----
const comp = (t) => {
  const j = JSON.parse(t),
    m = new Map();
  for (const k of ["packages", "packages-dev"])
    for (const p of j[k] || []) add(m, p.name, p.version);
  return m;
};
export const composer = {
  files: ["composer.json", "composer.lock"],
  lock: "composer.lock",
  changes: (before, after) => changes(comp(before["composer.lock"]), comp(after["composer.lock"])),
  mix(before, after, held) {
    const keep = new Set(held),
      A = JSON.parse(before["composer.lock"]),
      B = JSON.parse(after["composer.lock"]),
      old = new Map(
        ["packages", "packages-dev"].flatMap((k) => (A[k] || []).map((p) => [p.name, p])),
      );
    for (const k of ["packages", "packages-dev"])
      if (B[k]) B[k] = B[k].map((p) => (keep.has(p.name) && old.has(p.name) ? old.get(p.name) : p));
    const mA = JSON.parse(before["composer.json"] || "{}"),
      mB = JSON.parse(after["composer.json"] || "{}");
    for (const k of ["require", "require-dev"])
      for (const n of keep) if (mA[k]?.[n] && mB[k]?.[n]) mB[k][n] = mA[k][n];
    const json = (o, t) =>
      JSON.stringify(o, null, /^[ \t]+/m.exec(t)?.[0] ?? 4).replace(/\n/g, eol(t)) + eol(t);
    return {
      "composer.json": json(mB, after["composer.json"] || "{}"),
      "composer.lock": json(B, after["composer.lock"]),
    };
  },
  install: "composer install --no-interaction --no-progress -q",
  take: "composer install",
  page: (n, v) => `https://packagist.org/packages/${n}#${v}`,
};
