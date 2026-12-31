// The list of shared computers their owners chose to show. Titles come from users, so they are set as text only.
const $ = (i) => document.getElementById(i),
  el = (tag, text, cls) => {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  },
  when = (t) => new Date(t).toLocaleDateString("en", { day: "numeric", month: "short" });

try {
  const r = await fetch("/api/gallery"),
    { runs = [] } = r.ok ? await r.json() : {};
  $("st").textContent = runs.length
    ? `${runs.length} shared computer${runs.length > 1 ? "s" : ""}`
    : "Nothing shared yet";
  $("runs").replaceChildren(
    ...runs.map((x) => {
      const a = el("a", undefined, "run");
      a.href = `${x.page}#${x.id}.${x.key}`;
      a.append(
        el("b", x.title),
        el(
          "span",
          `${x.page === "/alive" ? "a crash, frozen" : "a computer"} · shared ${when(x.at)} · until ${when(x.until)}`,
        ),
        el("span", "open a copy", "open"),
      );
      return a;
    }),
    ...(runs.length
      ? []
      : [el("p", "Shared computers appear here once their owners list them.", "empty")]),
  );
} catch {
  $("st").textContent = "The list could not be loaded";
}
