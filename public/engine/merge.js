// Joining two worlds: what one changed and what the other changed, both on top of the moment they split.
// Where both changed the same lines there is no right answer in the text, so several answers are built
// and a check decides between them.
import { lines } from "./diff.js";

// Changed ranges of `base`, each with its replacement.
function hunks(base, x) {
  const gone = new Set(),
    added = new Set();
  for (const d of lines(base, x)) (d.op === "-" ? gone : added).add(d.line - 1);
  const X = x.split("\n"),
    n = base.split("\n").length,
    out = [];
  let i = 0,
    j = 0,
    h;
  while (i < n || j < X.length) {
    const del = i < n && gone.has(i),
      ins = j < X.length && added.has(j);
    if (del || ins) {
      if (!h) out.push((h = { from: i, to: i, text: [] }));
      if (del) h.to = ++i;
      else h.text.push(X[j++]);
    } else {
      h = null;
      i++;
      j++;
    }
  }
  return out;
}
// A list of parts: plain lines, or { a, b } where the two sides disagree.
export function merge3(base, a, b) {
  const B = base.split("\n"),
    all = [
      ...hunks(base, a).map((h) => ({ ...h, side: "a" })),
      ...hunks(base, b).map((h) => ({ ...h, side: "b" })),
    ].sort((x, y) => x.from - y.from || x.to - y.to),
    parts = [];
  let at = 0;
  while (all.length) {
    const group = [all.shift()],
      from = group[0].from;
    let to = group[0].to;
    while (all.length && all[0].from <= to) {
      const h = all.shift();
      to = Math.max(to, h.to);
      group.push(h);
    }
    const using = (hs) => {
      const out = [];
      let i = from;
      for (const h of hs) {
        out.push(...B.slice(i, h.from), ...h.text);
        i = h.to;
      }
      return [...out, ...B.slice(i, to)];
    };
    const side = (s) => using(group.filter((h) => h.side === s));
    parts.push(B.slice(at, from));
    const x = side("a"),
      y = side("b"),
      only = group.every((h) => h.side === group[0].side);
    if (only) parts.push(group[0].side === "a" ? x : y);
    else if (x.join("\n") === y.join("\n")) parts.push(x);
    else {
      // Neighbours: the two sides changed lines next to each other, but not the same ones.
      const apart = group.every(
        (h, i) => !i || (h.from >= group[i - 1].to && h.to > group[i - 1].from),
      );
      parts.push({ a: x, b: y, ...(apart && { each: using(group) }) });
    }
    at = to;
  }
  parts.push(B.slice(at));
  return parts;
}
const WAYS = {
  each: (c) => c.each,
  ab: (c) => [...c.a, ...c.b],
  ba: (c) => [...c.b, ...c.a],
  a: (c) => c.a,
  b: (c) => c.b,
};

// Compares three states of a folder. Each is path -> content, where content is a string, null when it
// cannot be read as text, and undefined when the file does not exist. key(side, path) tells equality.
export function plan(paths, key, text) {
  const take = [], // changed only in b
    files = {},
    clashes = [];
  for (const f of paths) {
    const [o, a, b] = ["base", "a", "b"].map((s) => key(s, f));
    if (b === o || a === b) continue;
    if (a === o) {
      take.push(f);
      continue;
    }
    const [O, A, B] = ["base", "a", "b"].map((s) => text(s, f));
    if (
      typeof A !== "string" ||
      typeof B !== "string" ||
      (o !== undefined && typeof O !== "string")
    ) {
      clashes.push({ file: f, ways: ["a", "b"], a: A, b: B });
      continue;
    }
    const parts = merge3(O ?? "", A, B);
    files[f] = parts;
    for (const p of parts)
      if (!Array.isArray(p))
        clashes.push({
          file: f,
          ways: [...(p.each ? ["each"] : []), "ab", "ba", "a", "b"],
          part: p,
          a: p.a.join("\n"),
          b: p.b.join("\n"),
        });
  }
  return { take, files, clashes };
}
// The content of every merged file for one way of settling each clash, plus the files to take whole from b.
export function build({ take, files, clashes }, ways) {
  const way = new Map(clashes.map((c, i) => [c.part || c.file, ways[i]])),
    out = {};
  for (const [f, parts] of Object.entries(files))
    out[f] = parts.flatMap((p) => (Array.isArray(p) ? p : WAYS[way.get(p)](p))).join("\n");
  return {
    files: out,
    take: [
      ...take,
      ...clashes.filter((c) => !c.part && way.get(c.file) === "b").map((c) => c.file),
    ],
  };
}
// Up to `most` different ways to settle all clashes. Ways that treat every clash alike come first.
export function choices(clashes, most = 8) {
  if (!clashes.length) return [[]];
  const out = new Map(),
    add = (w) => out.size < most && out.set(w.join(), w),
    alike = { each: ["each", "ab", "a"], ab: ["ab", "a"], ba: ["ba", "b"], a: ["a"], b: ["b"] };
  for (const w in alike) add(clashes.map((c) => alike[w].find((x) => c.ways.includes(x))));
  const at = clashes.map(() => 0);
  while (out.size < most) {
    add(clashes.map((c, i) => c.ways[at[i]]));
    let i = 0;
    while (i < at.length && ++at[i] === clashes[i].ways.length) at[i++] = 0;
    if (i === at.length) break;
  }
  return [...out.values()];
}
export const WORDS = {
  each: "both, line by line",
  ab: "both, a first",
  ba: "both, b first",
  a: "a",
  b: "b",
};
