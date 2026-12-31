// The race board. Every number comes from /api/models; nothing here is computed beyond rates.
const $ = (i) => document.getElementById(i),
  cell = (text, cls) => {
    const e = document.createElement("td");
    e.textContent = text;
    if (cls) e.className = cls;
    return e;
  },
  pct = (a, b) => (b ? `${a} (${Math.round((100 * a) / b)}%)` : String(a));

try {
  const r = await fetch("/api/models"),
    { models = [] } = r.ok ? await r.json() : {},
    races = Math.max(0, ...models.map((m) => m.races));
  $("st").textContent = models.length
    ? `${races} race${races === 1 ? "" : "s"} so far`
    : "No races yet";
  $("rows").replaceChildren(
    ...models.map((m) => {
      const tr = document.createElement("tr"),
        name = cell(m.provider);
      if (m.model) {
        const s = document.createElement("span");
        s.className = "soft";
        s.textContent = " " + m.model;
        name.append(s);
      }
      tr.append(
        name,
        cell(String(m.races)),
        cell(pct(m.answered, m.races)),
        cell(pct(m.passed, m.answered)),
        cell(String(m.wins), m.wins ? "win" : ""),
        cell(m.avgMs === null ? "-" : `${(m.avgMs / 1000).toFixed(1)} s`),
      );
      return tr;
    }),
  );
} catch {
  $("st").textContent = "The board could not be loaded";
}
