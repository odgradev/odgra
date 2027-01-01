// A failed GitHub Actions run, read back: which job and step failed, the shell script that step ran,
// and the error it printed. session.ci then runs that script again in a world.

const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z ?/,
  ANSI = /\x1b\[[0-9;]*m/g;

// "123", "https://github.com/o/r/actions/runs/123" or ".../runs/123/job/456"
export function runOf(s) {
  const m = /(?:actions\/runs\/)?(\d{5,})(?:\/job\/(\d+))?\/?$/.exec(String(s).trim());
  return m ? { run: m[1], job: m[2] || null } : null;
}

// The log of one job, cut into steps. Script steps start with "##[group]Run <first line>"; when the script
// has more lines, they follow in cyan and end before "shell:". Action steps (uses:) show "Run owner/name@ref".
export function steps(log) {
  const out = [];
  let cur = null,
    head = false;
  for (const raw of String(log).split(/\r?\n/)) {
    const line = raw.replace(STAMP, "");
    const g = /^##\[group\]Run (.*)$/.exec(line);
    if (g) {
      cur = { first: g[1].trim(), script: [], lines: [], error: null, upto: null };
      out.push(cur);
      head = true;
      continue;
    }
    if (!cur) continue;
    if (head) {
      if (line.startsWith("##[endgroup]")) {
        head = false;
        continue;
      }
      if (/^\x1b\[36;1m/.test(line)) cur.script.push(line.replace(ANSI, ""));
      continue;
    }
    const e = /^##\[error\](.*)$/.exec(line);
    if (e && cur.error === null) {
      cur.error = e[1].replace(ANSI, "").trim();
      cur.upto = cur.lines.length;
    } else if (!line.startsWith("##[")) cur.lines.push(line.replace(ANSI, ""));
  }
  for (const s of out) {
    s.action = !s.script.length && /^[\w.-]+\/[\w./-]+@[\w./-]+$/.test(s.first);
    s.command = s.action ? null : (s.script.length ? s.script : [s.first]).join("\n").trim();
  }
  return out;
}

// The step that failed: the first with an error, or the last script step.
export function failed(log) {
  const all = steps(log),
    bad = all.find((s) => s.error) || all.filter((s) => !s.action).at(-1);
  if (!bad) return null;
  // what the step printed around its first error, without the clean-up of the job that follows
  const at = bad.upto ?? bad.lines.length,
    after = [];
  for (const l of bad.lines.slice(at, at + 15)) {
    if (/^(Post job cleanup|Cleaning up orphan processes|\[command\]\/usr\/bin\/git )/.test(l))
      break;
    after.push(l);
  }
  const tail = [
    ...bad.lines
      .slice(0, at)
      .filter((l) => l.trim())
      .slice(-30),
    ...after.filter((l) => l.trim()),
  ];
  // the script steps before it, which usually install and build what it needs
  const before = all.slice(0, all.indexOf(bad)).filter((x) => !x.action && x.command);
  return { ...bad, tail, before };
}

// Expressions are filled in by GitHub before the script runs; they cannot be run here.
export const runnable = (cmd) => !!cmd && !/\$\{\{/.test(cmd);

// Files of the project an error output points at, most mentioned first: "src/a.ts:12:3",
// 'File "pkg/m.py", line 4', "at f (/work/lib/x.js:3:9)", "tests/test_x.py::test_y".
const SKIP = /(^|\/)(node_modules|\.git|dist|build|target|\.venv|venv|site-packages|__pycache__)\//;
const SOURCE =
  /\.(m?[jt]sx?|c[jt]s|py|pyi|rb|go|rs|java|kts?|scala|php|cs|fs|c|cc|cpp|h|hpp|swift|dart|ex|exs|erl|clj|lua|r|jl|sh|vue|svelte|astro|json|ya?ml|toml|ini|cfg|xml|html|css|scss|sql|gradle|proto|tf)$/i;
export function named(text, max = 8) {
  const seen = new Map();
  for (const m of String(text)
    .replace(ANSI, "")
    // the checkout on a GitHub runner, so its absolute paths read as project paths
    .replace(/(?:file:\/\/)?(?:\/home\/runner\/work|\/__w)\/[^/\s]+\/[^/\s]+\//g, "")
    .replace(/[A-Z]:\\a\\[^\\\s]+\\[^\\\s]+\\(\S*)/g, (_, p) => p.replace(/\\/g, "/"))
    .matchAll(
      /(?:^|[\s("'`=])(?:\.\/|\/work\/)?((?:[\w.@+-]+\/)*[\w@+-][\w.@+-]*\.[A-Za-z]{1,6})(?=[:"'),\s]|$)/gm,
    )) {
    const f = m[1];
    if (SKIP.test(f) || /^\d|^https?$/.test(f) || /\.(lock|log|min\.js|map)$/.test(f)) continue;
    // a bare word.word is a file only with an extension that source files have, not Test.run or os.path
    if (!f.includes("/") && !SOURCE.test(f)) continue;
    seen.set(f, (seen.get(f) || 0) + 1);
  }
  return [...seen.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([f]) => f)
    .slice(0, max);
}

// Project files that a file imports by relative path, so a failing test brings the code it tests:
// require("./a"), import x from "../b.js", from .c import d, from pkg.mod import e (Python, from the root).
export function linked(file, text) {
  const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/") + 1) : "",
    out = new Set(),
    norm = (p) => {
      const a = [];
      for (const s of p.split("/"))
        if (s === "..") a.pop();
        else if (s && s !== ".") a.push(s);
      return a.join("/");
    };
  if (/\.(m?[jt]sx?|cjs|cts|mts)$/.test(file))
    for (const m of String(text).matchAll(
      /(?:require\(|import\(|from\s+|import\s+)["'](\.{1,2}\/[^"']+)["']/g,
    )) {
      const p = norm(dir + m[1]);
      out.add(
        (/\.[a-z]{1,4}$/i.test(p)
          ? [""]
          : [".js", ".ts", ".mjs", ".cjs", ".tsx", ".jsx", "/index.js", "/index.ts"]
        )
          .map((x) => p + x)
          .join("|"),
      );
    }
  if (file.endsWith(".py"))
    for (const m of String(text).matchAll(
      /^\s*(?:from\s+(\.*)([\w.]*)\s+import|import\s+([\w.]+))/gm,
    )) {
      const dots = m[1] || "",
        mod = (m[2] || m[3] || "").replace(/\./g, "/");
      if (!mod) continue;
      const base = dots ? norm(dir + "../".repeat(dots.length - 1) + mod) : mod;
      out.add(`${base}.py|${base}/__init__.py`);
    }
  // each entry is a list of candidates, the first that exists is taken
  return [...out].map((x) => x.split("|"));
}

// The changed middle of a file, as - and + lines: enough to read a small fix, not a full diff.
export function sketch(file, a = "", b = "") {
  const x = a.split("\n"),
    y = b.split("\n");
  let i = 0,
    j = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  while (j < x.length - i && j < y.length - i && x[x.length - 1 - j] === y[y.length - 1 - j]) j++;
  const gone = x.slice(i, x.length - j),
    came = y.slice(i, y.length - j),
    body = [...gone.map((l) => "- " + l), ...came.map((l) => "+ " + l)];
  return `  ${file}, line ${i + 1}:\n${body
    .slice(0, 30)
    .map((l) => "    " + l)
    .join("\n")}${body.length > 30 ? `\n    (${body.length - 30} more lines)` : ""}`;
}
