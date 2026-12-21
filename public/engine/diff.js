// Small line diff (longest common subsequence) for comparing two worlds.
export function lines(a, b) {
  const A = a.split("\n"),
    B = b.split("\n");
  let s = 0,
    e = 0;
  while (s < A.length && s < B.length && A[s] === B[s]) s++;
  while (e < A.length - s && e < B.length - s && A[A.length - 1 - e] === B[B.length - 1 - e]) e++;
  const x = A.slice(s, A.length - e),
    y = B.slice(s, B.length - e),
    out = [];
  if (x.length * y.length > 4e6)
    return [
      ...x.map((t, i) => ({ op: "-", line: s + i + 1, text: t })),
      ...y.map((t, i) => ({ op: "+", line: s + i + 1, text: t })),
    ];
  const D = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      D[i][j] = x[i] === y[j] ? D[i + 1][j + 1] + 1 : Math.max(D[i + 1][j], D[i][j + 1]);
  let i = 0,
    j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      i++;
      j++;
    } else if (i < x.length && (j >= y.length || D[i + 1][j] >= D[i][j + 1]))
      out.push({ op: "-", line: s + i + 1, text: x[i++] });
    else out.push({ op: "+", line: s + j + 1, text: y[j++] });
  }
  return out;
}
export const diffFiles = (a, b) =>
  Object.fromEntries(
    [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .map((f) => [f, lines(a[f] ?? "", b[f] ?? "")])
      .filter(([, d]) => d.length),
  );
