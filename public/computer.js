// The page with a Linux computer that has undo. It also opens shared links.
import { Odgra } from "/engine/odgra.js";
import { fetchLink, myLinks } from "/engine/share.js";
import { terminal, linkRow, el } from "/terminal.js";
const $ = (i) => document.getElementById(i),
  st = (s) => ($("st").textContent = s),
  og = new Odgra();
window.addEventListener("hashchange", () => location.reload());
const links = () =>
  $("links").replaceChildren(
    ...myLinks().map((l) => {
      const b = el("div", undefined, "box");
      b.append(...linkRow(l, links));
      return b;
    }),
    ...(myLinks().length ? [] : [el("p", "Links you create in this browser appear here.")]),
  );
links();
$("again").onclick = links;
try {
  let L;
  if (location.hash.length > 1) {
    st("Opening the link");
    L = await fetchLink(location.hash);
  }
  await og.load((p) => st(`Downloading Linux ${Math.round(p * 100)}%`), L?.base);
  const m = L?.meta;
  if (m?.kind === "crash") {
    const b = el("div", undefined, "box m"),
      a = el("a", "Let Claude fix it and continue the program");
    a.href = "/alive" + location.hash;
    b.append(
      el("b", "This computer is frozen at a crash"),
      el("pre", m.crash.err.trim().split("\n").slice(-6).join("\n")),
      a,
    );
    $("crash").append(b);
  }
  window.term = terminal(
    $("tty"),
    og,
    { fixed: true, snap: L?.snaps[0] ?? null, tty: !!m?.tty, screen: m?.screen || "" },
    st,
  );
  st(L ? "This is a copy of the shared computer, running where it was left" : "Ready");
} catch (e) {
  st("Could not start: " + e.message);
}
