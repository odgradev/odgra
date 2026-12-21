// Repair search without AI: change one token on the most suspicious lines, ranked by the Ochiai formula.
// mask() blanks out strings and comments and keeps every position.
const mask = (src) => {
  return src.replace(/("""|''')[\s\S]*?\1|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|#[^\n]*/g, (m) =>
    m.replace(/[^\n]/g, " "),
  );
};
export function suspects(tests) {
  const bad = tests.filter((t) => !t.ok && t.lines),
    good = tests.filter((t) => t.ok && t.lines),
    S = new Map();
  for (const [set, k] of [
    [bad, 0],
    [good, 1],
  ])
    for (const t of set)
      for (const [f, ls] of Object.entries(t.lines))
        for (const l of ls) {
          const key = f + ":" + l,
            v = S.get(key) || [0, 0];
          v[k]++;
          S.set(key, v);
        }
  return [...S]
    .map(([k, [ef, ep]]) => {
      const i = k.lastIndexOf(":");
      return {
        file: k.slice(0, i),
        line: +k.slice(i + 1),
        score: ef ? ef / Math.sqrt(bad.length * (ef + ep)) : 0,
      };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.line - b.line);
}
const R = [
  [/(?<![<>=!])<=/g, ["<", ">="]],
  [/(?<![<>=!-])>=/g, [">", "<="]],
  [/(?<![<>=!])<(?![<=])/g, ["<=", ">"]],
  [/(?<![<>=!-])>(?![>=])/g, [">=", "<"]],
  [/(?<![<>=!])==/g, ["!=", "<=", ">="]],
  [/!=/g, ["=="]],
  [/\band\b/g, ["or"]],
  [/\bor\b/g, ["and"]],
  [/\bnot /g, [""]],
  [/\bTrue\b/g, ["False"]],
  [/\bFalse\b/g, ["True"]],
  [/\bmin\b(?=\()/g, ["max"]],
  [/\bmax\b(?=\()/g, ["min"]],
  [/\bany\b(?=\()/g, ["all"]],
  [/\ball\b(?=\()/g, ["any"]],
  [/\bbreak\b/g, ["continue"]],
  [/\bcontinue\b/g, ["break"]],
  [/\s[+-] 1\b/g, [""]],
  [/(?<=[\w)\]] )\+(?= )/g, ["-", "*"]],
  [/(?<=[\w)\]] )-(?= )/g, ["+"]],
  [/(?<=[\w)\]] )\*(?= )/g, ["//", "+"]],
  [/(?<=[\w)\]] )\/\/(?= )/g, ["/", "*"]],
  [/(?<=[\w)\]] )\/(?= )/g, ["//", "*"]],
  [/(?<=[\w)\]] )%(?= )/g, ["//"]],
  [/\+=/g, ["-=", "="]],
  [/-=/g, ["+="]],
  [/(?<![\w.])\d+(?![\w.])/g, (m) => [String(+m + 1), ...(+m > 0 ? [String(+m - 1)] : [])]],
  [/\brange\(([^()]*(?:\([^()]*\))?[^()]*)\)/g, (m, a) => [`range(${a} + 1)`, `range(${a} - 1)`]],
  [/(?<=\bin )([a-z_]\w*)(?=:)/g, (m) => [`sorted(${m})`, `reversed(${m})`]],
  [/(?<=\breturn )([^\n]+?)(?=\s*$)/gm, (m) => [`not (${m})`]],
];
export function* mutants(files, tests) {
  const seen = new Set(),
    where = suspects(tests),
    cache = {};
  for (const { file, line, score } of where) {
    const src = files[file];
    if (src === undefined) continue;
    const L = src.split("\n"),
      M = (cache[file] ??= mask(src).split("\n")),
      orig = L[line - 1],
      m = M[line - 1];
    if (orig === undefined) continue;
    for (const [re, alt] of R)
      for (const x of m.matchAll(re)) {
        const raw = orig.slice(x.index, x.index + x[0].length);
        for (const a of typeof alt === "function"
          ? alt(raw, orig.slice(x.index + 6, x.index + x[0].length - 1))
          : alt) {
          const nl = orig.slice(0, x.index) + a + orig.slice(x.index + x[0].length),
            key = file + line + nl;
          if (seen.has(key)) continue;
          seen.add(key);
          const c = [...L];
          c[line - 1] = nl;
          yield {
            title: `${raw.trim() || raw} → ${a.trim() || "removed"}`,
            why: `${file}:${line} is suspicious (${score.toFixed(2)})`,
            source: "mutation",
            files: { ...files, [file]: c.join("\n") },
          };
        }
      }
  }
}
