// The page that races AI-written code against independent versions.
import { Odgra } from "/engine/odgra.js";
import { check } from "/engine/arena.js";
import { EX } from "/check-examples.js";
import { el } from "/terminal.js";
const $ = (i) => document.getElementById(i),
  st = (s) => ($("st").textContent = s),
  og = new Odgra();
let tick;
for (const k in EX) $("ex").append(new Option(k, k));
const pick = () => {
  $("task").value = EX[$("ex").value].task;
  $("code").value = EX[$("ex").value].code;
  $("out").replaceChildren();
};
$("ex").onchange = pick;
pick();
og.load((p) => st(`Downloading Linux ${Math.round(p * 100)}%`))
  .then(() => st("Ready"))
  .catch((e) => st("Could not start: " + e.message));
const wait = (text) => {
  const t = performance.now(),
    f = () => st(`${text}, ${Math.round((performance.now() - t) / 1000)} s`);
  clearInterval(tick);
  f();
  tick = setInterval(f, 500);
};
const item = (x, c) => {
  const b = el("div", undefined, "box " + c);
  b.append(el("b", x.kind));
  const l = [];
  if (x.call) l.push(x.call);
  if (x.got !== undefined) l.push("your code:  " + x.got);
  if (x.expected !== undefined) l.push("all rivals: " + x.expected);
  if (x.others) l.push("rivals:     " + x.others.join("  or  "));
  if (x.later) l.push("called again later: " + x.later);
  if (x.why) l.push(x.why);
  b.append(el("pre", l.join("\n")));
  if (x.count > 1) b.append(el("div", `${x.count} inputs show this`));
  return b;
};
$("run").onclick = async () => {
  $("run").disabled = true;
  $("out").replaceChildren();
  try {
    const file = "work.py",
      code = $("code").value;
    wait("Claude is writing three rivals without seeing your code");
    const r = await fetch("/api/rivals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ task: $("task").value, file, code }),
      }),
      j = await r.json();
    if (!r.ok) throw Error(j.error);
    wait("Racing on hundreds of inputs");
    const v = await check(og, {
      file,
      files: { [file]: code },
      rivals: j.rivals.map((x) => ({ name: x.approach.slice(0, 70), code: x.code })),
      calls: j.calls,
    });
    const h = {
        problems: ["Problems found", "m"],
        unclear: ["Your task can be read in more than one way", "q"],
        "nothing found": ["No problem found", "p"],
        "not enough versions": ["Not checked: the rival versions did not run, try again", "q"],
      }[v.verdict],
      b = el("div", undefined, "box " + h[1]);
    b.append(
      el("b", h[0]),
      el(
        "p",
        `${v.inputs} inputs, ${v.rivals} independent versions.${v.verdict === "nothing found" ? " This is evidence, not proof." : ""}`,
      ),
    );
    $("out").append(
      b,
      ...v.problems.map((x) => item(x, "m")),
      ...v.unclear.map((x) => item(x, "q")),
      ...v.notes.map((x) => item(x, "")),
    );
    if (v.scores.length) {
      const t = el("table"),
        row = (a, h) => {
          const r = el("tr");
          r.append(...a.map((x) => el(h ? "th" : "td", x)));
          t.append(r);
        };
      row(["Version", "Large input", "Crashes", "Lines"], true);
      for (const s of v.scores)
        row([s.id, s.ms.toFixed(1) + " ms", String(s.crashes), String(s.lines)]);
      const x = el("div", undefined, "box");
      x.append(t);
      $("out").append(x);
    }
    st("Done");
  } catch (e) {
    st("Error: " + e.message);
  } finally {
    clearInterval(tick);
    $("run").disabled = false;
  }
};
