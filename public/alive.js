// The page for a program that keeps going after a crash.
import { Odgra } from "/engine/odgra.js";
import { Life } from "/engine/life.js";
import { host } from "/engine/client.js";
import { EX } from "/alive-examples.js";
import { terminal, shareBox, el } from "/terminal.js";
import { fetchLink } from "/engine/share.js";
const $ = (i) => document.getElementById(i),
  st = (s) => ($("st").textContent = s),
  og = new Odgra();
let life,
  room,
  tick,
  cards,
  busy = false,
  M,
  DN,
  link,
  term;
for (const k in EX) $("ex").append(new Option(k, k));
const pick = () => {
    if (link) {
      link = null;
      history.replaceState(null, "", "/alive");
      $("log").replaceChildren();
      $("run").textContent = "Run the program";
      lock(false);
    }
    fill(EX[$("ex").value]);
  },
  lock = (b) => {
    $("src").readOnly = $("dat").readOnly = b;
  },
  fill = (e) => {
    M = e.main;
    DN = Object.keys(e.files).find((f) => f !== M);
    $("sn").textContent = M;
    $("src").value = e.files[M];
    $("dbox").hidden = !DN;
    $("dn").textContent = DN || "";
    $("dat").value = DN ? e.files[DN] : "";
  };
$("ex").onchange = pick;
pick();
const loading = (p) => st(`Downloading Linux ${Math.round(p * 100)}%`);
(async () => {
  if (location.hash.length > 1) {
    st("Opening the link");
    link = await fetchLink(location.hash);
    if (link.meta.kind !== "crash") return location.replace("/computer" + location.hash);
    fill(link.meta);
    lock(true);
    $("run").textContent = "Fix it and continue";
    crashBox(link.meta.crash);
    $("log").append(open("Look inside this computer", { snap: link.snaps[0] }));
    $("out").textContent = link.meta.crash.out || "";
  }
  await og.load(loading, link?.base);
  st(link ? "This program is frozen at its crash. You can continue it." : "Ready");
})().catch((e) => st("Could not start: " + e.message));
window.addEventListener("hashchange", () => location.reload());
const guard = async (f) => {
  if (busy) return;
  busy = true;
  $("run").disabled = true;
  $("stop").disabled = false;
  try {
    await f();
  } catch (e) {
    st("Error: " + e.message);
  } finally {
    busy = false;
    clearInterval(tick);
    if (life && !$("after").childNodes.length) after();
    $("run").disabled = false;
    $("stop").disabled = true;
  }
};
const open = (text, o) => {
  const b = el("button", text);
  b.onclick = () => {
    if (busy) return;
    term?.close();
    term = terminal($("tty"), og, o, st);
    $("tty").scrollIntoView({ block: "nearest" });
  };
  return b;
};
const crashBox = (e) => {
  const b = el("div", undefined, "box m");
  b.append(
    el("b", `Crashed at step ${e.tick.toLocaleString("en")}. The machine is frozen.`),
    el("pre", e.err.trim().split("\n").slice(-6).join("\n")),
  );
  $("log").append(b);
};
const worlds = (b) => {
  const id = "b" + b.id;
  let c = cards.get(id);
  if (!c) {
    c = el("details", undefined, "n");
    cards.set(id, c);
    (cards.get("b" + b.parent)?.kids || $("log")).append(c);
    c.kids = el("div");
    c.kids.style.marginLeft = "18px";
    c.after(c.kids);
  }
  c.className = `n box ${b.status === "split" ? "" : b.status === "skipped" ? "dead" : b.status}`;
  const s = el("summary", `World ${b.id}: ${b.label}`);
  s.append(el("b", b.status === "skipped" ? "not needed" : b.status));
  c.replaceChildren(s);
  if (b.reason) c.append(el("p", b.reason));
  if (b.out) c.append(el("pre", b.out));
  const n = life.branches[b.id - 1];
  if (n.snap && ["dead", "won"].includes(b.status))
    c.append(open("Look inside this world", { snap: n.snap }));
};
const card = (n) => {
  let c = cards.get(n.id);
  if (!c) {
    c = el("details", undefined, "n");
    cards.set(n.id, c);
    $("log").append(c);
  }
  c.className = `n box ${n.status}`;
  const s = el("summary", `World ${n.id}: ${n.title}`);
  s.append(el("b", n.status));
  c.replaceChildren(s);
  if (n.why) c.append(el("p", n.why));
  if (n.reason) c.append(el("p", n.reason));
  if (n.mode)
    c.append(
      el(
        "p",
        n.mode === "in place"
          ? "Continued in place"
          : "Rewound to just before the failure, then continued",
      ),
    );
  if (n.value) c.append(el("p", "Now gives: " + n.value));
  for (const d of Object.values(n.diff || {}))
    for (const x of d) c.append(el("pre", `${x.op} ${x.text}`, x.op === "+" ? "p" : "m"));
  if (n.out) c.append(el("pre", n.out));
};
function on({ detail: e }) {
  room?.send(e);
  if (e.out !== undefined && e.type !== "node") {
    $("out").textContent = e.out;
    $("out").scrollTop = 1e9;
  }
  clearInterval(tick);
  if (e.type === "beat" || e.type === "checkpoint")
    st(`Running, step ${e.tick.toLocaleString("en")}`);
  if (e.type === "node") card(e.node);
  if (e.type === "branch") {
    worlds(e.branch);
    st(`Splitting, ${life.branches.length} worlds so far`);
  }
  if (e.type === "picked")
    $("log").append(
      el(
        "p",
        e.winner
          ? `World ${e.winner} survived. pick() chose: ${e.choices.join(", ")}. ${e.worlds} worlds in ${(e.ms / 1000).toFixed(1)} s.`
          : `None of ${e.worlds} worlds survived.`,
      ),
    );
  if (e.type === "crash") {
    crashBox(e);
    st("Crashed and frozen");
  }
  if (e.type === "think") {
    const t = performance.now();
    tick = setInterval(
      () => st(`Frozen. Claude is looking at it, ${Math.round((performance.now() - t) / 1000)} s`),
      500,
    );
  }
  if (e.type === "idea") st(`Idea ${e.n} is being tested while Claude writes the next one`);
  if (e.type === "ideas") st(`${e.count} repairs, each in its own future`);
  if (e.type === "healed" || e.type === "chosen")
    st(`World ${e.winner} survived, the program continues`);
  if (e.type === "healed" || e.type === "chosen") {
    const n = life.nodes[e.winner - 1],
      b = el("div", undefined, "box healed");
    b.append(
      el(
        "b",
        n.mode === "in place"
          ? "Continued in place. No earlier row was run again."
          : `Rewound and repeated ${n.redone.toLocaleString("en")} of ${n.plan.tick.toLocaleString("en")} steps, then continued.`,
      ),
    );
    $("log").append(b);
  }
  if (e.type === "end") {
    st(
      e.code === 0
        ? `Finished. ${e.heals ? `${e.heals} crash${e.heals > 1 ? "es" : ""} survived` : "No crash"}`
        : `Stopped: ${(e.err || "exit " + e.code).trim().split("\n").at(-1)}`,
    );
    ask();
    after();
  }
}
function after() {
  const b = el("div", undefined, "box");
  if (life.heals.length)
    b.append(
      shareBox(
        "Share this crash as a link",
        () => {
          const x = life.crashLink();
          x.meta.title = M + ": " + x.meta.crash.err.trim().split("\n").at(-1).slice(0, 60);
          return x;
        },
        og,
        "/alive",
      ),
    );
  if (life.final) b.append(" ", open("Open the computer it ran on", { snap: life.final }));
  $("after").replaceChildren(...(b.childNodes.length ? [b] : []));
}
function ask() {
  $("ask").replaceChildren();
  const h = life.heals.findLast((h) => h.contested && h.groups?.length > 1);
  if (!h) return;
  const b = el("div", undefined, "box");
  b.append(el("b", "The surviving worlds ended differently. Which future is right?"));
  for (const g of h.groups) {
    const n = g.nodes.includes(h.winner) ? h.winner : g.nodes[0],
      p = el("div");
    p.style.marginTop = "8px";
    const k = el("button", n === h.winner ? `Keep world ${n}` : `Switch to world ${n}`);
    k.onclick = () =>
      n === h.winner
        ? $("ask").replaceChildren()
        : guard(async () => {
            $("ask").replaceChildren();
            st(`Reopening world ${n}`);
            await life.choose(n);
          });
    p.append(
      el(
        "div",
        `${life.nodes[n - 1].title}${g.value && g.value.length < 60 ? " (gives " + g.value + ")" : ""}`,
      ),
      el("pre", g.out || ""),
      k,
    );
    b.append(p);
  }
  $("ask").append(b);
}
$("run").onclick = () =>
  guard(async () => {
    cards = new Map();
    $("log").replaceChildren();
    $("ask").replaceChildren();
    $("out").textContent = "";
    $("after").replaceChildren();
    term?.close();
    room?.close();
    const files = link
      ? link.meta.files
      : { [M]: $("src").value, ...(DN ? { [DN]: $("dat").value } : {}) };
    room = await host({ files, main: M, title: M });
    life = link
      ? Life.fromLink(og, link, { propose: room.propose, width: 6 })
      : new Life(og, { files, main: M, propose: room.propose, width: 6 });
    life.addEventListener("event", on);
    st("Starting");
    await life.run();
  });
$("stop").onclick = () => life?.stop();
