// The page that repairs a failing test by trying many fixes at once.
import { Odgra } from "/engine/odgra.js";
import { host } from "/engine/client.js";
import { EX } from "/fix-examples.js";
import { el } from "/terminal.js";
const $ = (i) => document.getElementById(i);
const og = new Odgra(),
  st = (s) => ($("st").textContent = s);
let tick,
  run,
  room,
  sel,
  busy = false,
  world,
  N = {};
for (const k in EX) $("ex").append(new Option(k, k));
const pickEx = () => {
  const e = EX[$("ex").value];
  N = { s: Object.keys(e.files)[0], t: Object.keys(e.test)[0] };
  $("sn").textContent = N.s;
  $("tn").textContent = N.t;
  $("src").value = e.files[N.s];
  $("tst").value = e.test[N.t];
};
$("ex").onchange = pickEx;
pickEx();
og.load((p) => st(`Downloading Linux ${Math.round(p * 100)}%`))
  .then((m) => {
    st(`Ready. Linux ${m.linux}, Python ${m.python}, up to ${og.maxLive} live worlds`);
  })
  .catch((e) => st("Could not start: " + e.message));
const lock = (b) => {
  busy = b;
  $("run").disabled = b;
  $("stop").disabled = !b;
  if (run && sel !== undefined) show(sel);
};
const guard = async (f) => {
  if (busy) return;
  lock(true);
  try {
    await f();
  } catch (e) {
    st("Error: " + e.message);
  } finally {
    clearInterval(tick);
    lock(false);
  }
};
const closeTty = () => {
  world?.kill();
  world = null;
  $("tty").replaceChildren();
};
function tree() {
  const kids = {};
  for (const n of run.nodes.values()) (kids[n.parent] ??= []).push(n);
  const out = [];
  const go = (n) => {
    const b = el("button", `#${n.id} ${n.title}`, `n ${n.status} ${n.id === sel ? "sel" : ""}`);
    b.style.marginLeft = n.depth * 22 + "px";
    b.style.width = `calc(100% - ${n.depth * 22}px)`;
    b.append(el("b", n.total ? `${n.passed}/${n.total} ${n.status}` : n.status));
    b.onclick = () => show(n.id);
    out.push(b);
    (kids[n.id] || []).forEach(go);
  };
  (kids[null] || []).forEach(go);
  $("tree").replaceChildren(...out);
}
function show(id) {
  sel = id;
  tree();
  const n = run.nodes.get(id),
    b = el("div", undefined, "box");
  b.append(el("b", `World #${id}: ${n.title}`));
  if (n.why) b.append(el("p", n.why));
  if (n.killedBy) b.append(el("p", "Killed: " + n.killedBy));
  if (n.snapBytes)
    b.append(
      el(
        "p",
        `Checkpoint ${(n.snapBytes / 1048576).toFixed(1)} MB, tested in ${(n.ms / 1000).toFixed(1)} s`,
      ),
    );
  for (const [f, d] of Object.entries(n.diff || {})) {
    b.append(el("b", f));
    for (const x of d) b.append(el("pre", `${x.op} ${x.text}`, x.op === "+" ? "p" : "m"));
  }
  for (const t of n.tests || []) {
    const r = el("details");
    r.append(el("summary", `${t.ok ? "pass" : "FAIL"} ${t.name}`));
    if (t.err || t.out) r.append(el("pre", [t.err, t.out].filter(Boolean).join("\n")));
    b.append(r);
  }
  if (n.tests) {
    const o = el("button", "Rewind here and open terminal");
    o.disabled = busy;
    o.onclick = () => guard(() => openTty(id));
    b.append(o);
  }
  $("info").replaceChildren(b);
}
async function openTty(id) {
  closeTty();
  st("Rewinding");
  const t = performance.now(),
    w = (world = await run.open(id));
  st(`World #${id} is live again after ${Math.round(performance.now() - t)} ms`);
  const s = el("div", "", "term"),
    i = el("input"),
    save = el("button", "Test my changes as a new world"),
    x = el("button", "Close");
  i.id = "cmd";
  i.placeholder = "Type a command, for example: ls, or python3";
  i.setAttribute("aria-label", "Terminal input");
  w.ontty = (d) => {
    s.textContent = (s.textContent + d.replace(/\r|\x1b\[[0-9;?]*[A-Za-z]/g, "")).slice(-20000);
    s.scrollTop = s.scrollHeight;
  };
  await w.call("tty", { on: true });
  i.onkeydown = (e) => {
    if (e.key === "Enter") {
      w.call("input", { data: i.value + "\n" });
      i.value = "";
    } else if (e.ctrlKey && e.key === "c" && i.selectionStart === i.selectionEnd)
      w.call("input", { data: "\x03" });
  };
  save.onclick = () =>
    guard(async () => {
      const n = await run.adopt(w, id);
      closeTty();
      show(n.id);
      st(`Your world passes ${n.passed}/${n.total}`);
    });
  x.onclick = closeTty;
  $("tty").replaceChildren(s, i, save, x);
  i.focus();
}
function ask(q) {
  $("ask").replaceChildren();
  if (!q?.length) return;
  const b = el("div", undefined, "box"),
    x = q[0];
  b.append(
    el("b", "These worlds pass every test but disagree. What is right?"),
    el("pre", `${x.fn}${x.args}`),
  );
  for (const a of x.answers) {
    const k = el("button", `${a.value}  (worlds ${a.nodes.map((i) => "#" + i).join(", ")})`);
    k.onclick = () =>
      guard(async () => {
        await run.answer(x, a.value);
      });
    b.append(k, " ");
  }
  $("ask").replaceChildren(b);
}
$("run").onclick = () =>
  guard(async () => {
    closeTty();
    $("ask").replaceChildren();
    $("info").replaceChildren();
    sel = undefined;
    room?.close();
    const f = { files: { [N.s]: $("src").value }, test: { [N.t]: $("tst").value } },
      mode = $("mode").value;
    room = await host({ ...f, title: $("ex").value });
    run = og.run({ ...f, propose: room.propose });
    const t = performance.now();
    run.addEventListener("event", ({ detail: e }) => {
      room.send(e);
      if (e.type === "node") tree();
      clearInterval(tick);
      if (e.type === "think") {
        const t1 = performance.now(),
          f = () => st(`Claude is thinking, ${Math.round((performance.now() - t1) / 1000)} s`);
        f();
        tick = setInterval(f, 1000);
      }
      if (e.type === "idea") st(`Idea ${e.n} is being tested while Claude writes the next one`);
      if (e.type === "ideas") st(`${e.count} ideas, testing each in its own world`);
      if (e.type === "screen")
        st(`Screened ${e.screened} small edits, ${e.promising} look promising`);
      if (e.type === "duel") st("Several fixes pass, looking for an input where they disagree");
      if (e.type === "log") st(e.text);
      if (e.type === "end") {
        ask(e.contested ? e.questions : null);
        st(
          e.winner === null
            ? `No winner: ${e.reason}`
            : `World #${e.winner} ${e.contested ? "leads, but the survivors disagree" : "wins"} after ${((performance.now() - t) / 1000).toFixed(1)} s`,
        );
        if (e.winner !== null) show(e.winner);
      }
    });
    st("Booting the first world");
    await run.start();
    await run.evolve({ mode, width: 6 });
  });
$("stop").onclick = () => run?.stop();
