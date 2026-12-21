// The page that runs a program on its worst day.
import { Odgra } from "/engine/odgra.js";
import { storm, DAYS, ORDER } from "/engine/storm.js";
import { EX } from "/storm-examples.js";
import { el } from "/terminal.js";
const $ = (i) => document.getElementById(i),
  st = (s) => ($("st").textContent = s),
  og = new Odgra(),
  FATE = {
    damaged: ["loses data", "hurt"],
    silent: ["wrong, but says it worked", "hurt"],
    hangs: ["never finishes", "hurt"],
    crashes: ["crashes", "hurt"],
    changed: ["different result", ""],
    stops: ["stops safely", "survived"],
    fine: ["fine", "survived"],
    skipped: ["not tried", ""],
  };
for (const k in EX) $("ex").append(new Option(k, k));
const pick = () => {
  const x = EX[$("ex").value];
  $("command").value = x.command;
  $("files").replaceChildren(
    ...Object.entries(x.files).map(([name, text], i) => {
      const d = el("div"),
        l = el("label", name),
        t = el("textarea", undefined, i ? "short" : "");
      l.htmlFor = t.id = "file" + i;
      t.dataset.name = name;
      t.spellcheck = false;
      t.value = text;
      d.append(l, t);
      return d;
    }),
  );
  $("sum").replaceChildren();
  $("days").replaceChildren(
    el("p", "Each day runs in its own copy of the computer and appears here.", "empty"),
  );
};
$("ex").onchange = pick;
pick();
og.load((p) => st(`Downloading Linux ${Math.round(p * 100)}%`))
  .then(() => st("Ready"))
  .catch((e) => st("Could not start: " + e.message));

$("run").onclick = async () => {
  $("run").disabled = $("ex").disabled = true;
  $("sum").replaceChildren();
  const rows = {};
  $("days").replaceChildren(
    ...ORDER.map((id) => {
      const d = el("details", undefined, "n"),
        s = el("summary", DAYS[id]);
      s.append(el("b", "waiting"));
      d.append(s);
      return (rows[id] = d);
    }),
  );
  const mark = (id, t) => (rows[id].querySelector("b").textContent = t),
    from = performance.now(),
    tick = setInterval(() => st(`${now}, ${Math.round((performance.now() - from) / 1000)} s`), 500);
  let now = "Running it on a quiet day first",
    done = 0;
  try {
    const files = Object.fromEntries(
        [...$("files").querySelectorAll("textarea")].map((t) => [t.dataset.name, t.value]),
      ),
      r = await storm(og, { files, command: $("command").value }, (what, v) => {
        if (what === "calm") now = "Going through the bad days";
        else if (what === "start") mark(v, "running");
        else {
          const [label, look] = FATE[v.fate],
            d = rows[v.id];
          d.className = "n " + look;
          mark(v.id, label);
          d.append(el("p", v.text));
          if (v.out && v.fate !== "fine") d.append(el("pre", v.out));
          d.open = v.bad || v.fate === "changed";
          now = `${++done} of ${ORDER.length} days done`;
        }
      }),
      b = el("div", undefined, "box " + (r.calm.code !== 0 ? "q" : r.bad ? "m" : "p"));
    if (r.calm.code !== 0) {
      $("days").replaceChildren();
      b.append(
        el(
          "b",
          `It ${r.calm.late ? "does not finish" : "already fails"} on a quiet day, so nothing was tested`,
        ),
        el("pre", r.calm.out),
      );
    } else {
      b.append(
        el("b", r.bad ? `${r.bad} of ${r.days.length} bad days hurt it` : "No bad day hurt it"),
        el(
          "p",
          r.bad
            ? "Open a day to see what happened."
            : "This is evidence, not proof. Other kinds of trouble exist.",
        ),
      );
      if (r.calm.shaky.length)
        b.append(
          el("p", `Not compared, because it changes on every run: ${r.calm.shaky.join(", ")}`),
        );
    }
    $("sum").append(b);
    clearInterval(tick);
    st(`Done in ${Math.round(r.ms / 1000)} s`);
  } catch (e) {
    clearInterval(tick);
    st("Error: " + e.message);
  } finally {
    clearInterval(tick);
    $("run").disabled = $("ex").disabled = false;
  }
};
