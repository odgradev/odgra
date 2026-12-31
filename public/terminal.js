// Shared page parts: the terminal with steps you can go back to, and the share box.
import { Computer } from "/engine/computer.js";
import { WORDS } from "/engine/merge.js";
import { publish, unpublish, showcase, secrets } from "/engine/share.js";
export const el = (t, x, c) => {
  const e = document.createElement(t);
  if (x !== undefined) e.textContent = x;
  if (c) e.className = c;
  return e;
};
export function terminal(box, og, o, st = () => {}) {
  const c = new Computer(og),
    s = el("div", "", "term"),
    i = el("input"),
    undo = el("button", "Undo last command"),
    stop = el("button", "Ctrl+C"),
    x = el("button", "Close"),
    list = el("div"),
    bar = el("div"),
    hist = [];
  let h = 0;
  i.id = "cmd";
  i.placeholder = "Type a command, for example: ls, or python3";
  i.autocomplete = "off";
  i.spellcheck = false;
  i.setAttribute("aria-label", "Terminal input");
  bar.className = "controls";
  list.className = "steps";
  const safe = (p) => p.catch((e) => st("Error: " + e.message)),
    back = (p) =>
      safe(
        p.then((ms) => {
          if (ms) st(`Went back in ${ms} ms`);
          i.focus();
        }),
      );
  c.addEventListener("screen", () => {
    s.textContent = c.screen;
    s.scrollTop = s.scrollHeight;
  });
  c.addEventListener("change", () => {
    s.textContent = c.screen;
    s.scrollTop = s.scrollHeight;
    undo.disabled = !c.at;
    join.hidden = !c.others().length;
    const depth = (n) => {
      let d = 0;
      while (n && n.parent !== null) {
        const p = c.step(n.parent);
        if (c.steps.filter((k) => k.parent === p.id)[0] !== n) d++;
        n = p;
      }
      return d;
    };
    list.replaceChildren(
      el("b", "Every command is a step. Click one to go back to just after it."),
      ...c.steps.map((n) => {
        const b = el("button", `${n.id}. ${n.label}`, "n" + (n.id === c.at ? " alive" : ""));
        b.style.marginLeft = depth(n) * 18 + "px";
        b.style.width = `calc(100% - ${depth(n) * 18}px)`;
        b.append(el("b", n.id === c.at ? "you are here" : n.gone ? "no longer stored" : ""));
        b.disabled = !!n.gone;
        b.onclick = () => back(c.go(n.id));
        return b;
      }),
    );
  });
  i.onkeydown = (e) => {
    if (e.key === "Enter") {
      const v = i.value;
      i.value = "";
      if (v) hist.push(v);
      h = hist.length;
      safe(c.exec(v));
    } else if (e.key === "ArrowUp" && h) {
      i.value = hist[--h];
      e.preventDefault();
    } else if (e.key === "ArrowDown" && h < hist.length) i.value = hist[++h] || "";
    else if (e.ctrlKey && e.key === "c" && i.selectionStart === i.selectionEnd) c.key("\x03");
    else if (e.ctrlKey && e.key === "d") {
      c.key("\x04");
      e.preventDefault();
    } else if (e.ctrlKey && e.key === "z") {
      if (!i.value) {
        back(c.undo());
        e.preventDefault();
      }
    }
  };
  undo.onclick = () => back(c.undo());
  undo.disabled = true;
  stop.onclick = () => {
    c.key("\x03");
    i.focus();
  };
  const find = el("button", "Find what broke it"),
    found = el("div");
  find.onclick = () => {
    const b = el("div", undefined, "box"),
      l = el("label", "A command that only works when everything is right"),
      q = el("input", undefined, "url"),
      go = el("button", "Search the steps", "go"),
      no = el("button", "Cancel"),
      say = el("div");
    q.id = "check";
    l.htmlFor = "check";
    q.placeholder = "test -f a.txt";
    q.autocomplete = "off";
    q.spellcheck = false;
    b.append(l, q, go, " ", no, say);
    found.replaceChildren(b);
    q.focus();
    no.onclick = () => found.replaceChildren();
    q.onkeydown = (e) => {
      if (e.key === "Enter") go.click();
    };
    go.onclick = async () => {
      if (!q.value.trim()) return;
      go.disabled = true;
      say.replaceChildren(el("p", "Trying it in copies of earlier steps"));
      try {
        const r = await c.blame(q.value);
        if (!r.bad) say.replaceChildren(el("p", `Nothing found: ${r.reason}.`));
        else {
          const back1 = el("button", `Go back to just before it`);
          back1.onclick = () => back(c.go(r.good.id));
          say.replaceChildren(
            el("p", `Step ${r.bad.id} broke it:`),
            el("pre", r.bad.label || "(empty line)", "m"),
            el(
              "p",
              r.between.length
                ? `It works in step ${r.good.id}. The steps in between could not be tested, so they are suspects too: ${r.between.map((s) => `${s.id}. ${s.label}`).join(", ")}`
                : `It works in step ${r.good.id} and fails from step ${r.bad.id} on. Tested ${r.tested} of ${c.steps.length} steps.`,
            ),
            back1,
          );
        }
      } catch (e) {
        say.replaceChildren(el("p", "Error: " + e.message));
      }
      go.disabled = false;
    };
  };
  const join = el("button", "Join two branches");
  join.hidden = true;
  join.onclick = () => {
    const b = el("div", undefined, "box"),
      l = el("label", "Add the file changes of this step to where you are now"),
      from = el("select"),
      lc = el("label", "A command that only works when the result is right (optional)"),
      q = el("input", undefined, "url"),
      go = el("button", "Join", "go"),
      no = el("button", "Cancel"),
      say = el("div");
    for (const s of c.others().reverse()) from.append(new Option(`${s.id}. ${s.label}`, s.id));
    from.id = "from";
    l.htmlFor = "from";
    q.id = "joincheck";
    lc.htmlFor = "joincheck";
    q.autocomplete = "off";
    q.spellcheck = false;
    b.append(l, from, lc, q, go, " ", no, say);
    found.replaceChildren(b);
    from.focus();
    no.onclick = () => found.replaceChildren();
    const run = async (ways) => {
      go.disabled = true;
      say.replaceChildren(el("p", "Joining in a copy"));
      try {
        const r = await c.merge(+from.value, { check: q.value.trim() || undefined, ways });
        if (r.joined) {
          found.replaceChildren(
            el(
              "p",
              r.joined.length > 1
                ? `${r.joined.length} of ${r.tried} ways to join pass your check. You are in the first one, the others are in the list.`
                : `Joined. ${r.files.length} changed file${r.files.length > 1 ? "s" : ""} came over: ${r.files.slice(0, 8).join(", ")}.${q.value.trim() ? " Your check passes." : " Nothing was tested."}`,
              "box",
            ),
          );
          i.focus();
        } else if (r.reason) say.replaceChildren(el("p", `Nothing to join: ${r.reason}.`));
        else {
          const picks = r.clashes.map((x) => {
              const d = el("div"),
                s = el("select");
              s.setAttribute("aria-label", `What to keep in ${x.file}`);
              for (const w of x.ways)
                s.append(
                  new Option(
                    {
                      a: "what is here now",
                      b: "the other branch",
                      ab: "both, this one first",
                      ba: "both, the other first",
                      each: WORDS.each,
                    }[w],
                    w,
                  ),
                );
              d.append(el("b", x.file));
              if (x.part)
                d.append(
                  el("div", "Here now"),
                  el("pre", x.a || "(removed)", "p"),
                  el("div", "Other branch"),
                  el("pre", x.b || "(removed)", "m"),
                );
              d.append(s);
              return [d, s];
            }),
            use = el("button", "Join with these choices", "go");
          use.onclick = () => run(picks.map(([, s]) => s.value));
          say.replaceChildren(
            el(
              "p",
              r.failed
                ? `None of the ${r.failed} ways to join them passes your check.`
                : "Both branches changed the same place. Choose what to keep, or give a command above and every way is tried.",
            ),
            ...picks.map(([d]) => d),
            ...(r.clashes.length ? [use] : []),
          );
        }
      } catch (e) {
        say.replaceChildren(el("p", "Error: " + e.message));
      }
      go.disabled = false;
    };
    go.onclick = () => run();
  };
  const split = el("button", "Split into 3");
  split.onclick = () => {
    const b = el("div", undefined, "box"),
      ways = [
        "rm -rf /work/* && ls -la /work",
        "echo kept > /work/note.txt && cat /work/note.txt",
        "python3 -c 'import sys; print(sys.version)'",
      ].map((v, n) => {
        const q = el("input", undefined, "url");
        q.value = v;
        q.autocomplete = "off";
        q.spellcheck = false;
        q.setAttribute("aria-label", `Command for copy ${n + 1}`);
        return q;
      }),
      go = el("button", "Run all three at once", "go"),
      no = el("button", "Cancel"),
      say = el("div");
    b.append(
      el("b", "Three copies of this exact moment, one command each"),
      ...ways,
      go,
      " ",
      no,
      say,
    );
    found.replaceChildren(b);
    ways[0].focus();
    no.onclick = () => found.replaceChildren();
    go.onclick = async () => {
      go.disabled = true;
      const t = performance.now();
      say.replaceChildren(el("p", "Splitting the computer"));
      try {
        const cmds = ways.map((q) => q.value.trim()).filter(Boolean),
          r = await c.split(cmds),
          ms = Math.round(performance.now() - t);
        say.replaceChildren(
          el(
            "p",
            `${r.length} copies ran side by side in ${ms} ms. Your computer was not touched.`,
          ),
          ...r.map((x) => {
            const d = el("div", undefined, "n" + (x.error || x.code ? "" : " survived"));
            d.style.display = "block";
            const top = el("div");
            top.append(
              el("b", x.cmd),
              el("span", x.error ? " could not run" : `  exit ${x.code}, ${x.ms} ms`),
            );
            const keep = el("button", "Run this one in my computer");
            keep.onclick = () => {
              found.replaceChildren();
              safe(c.exec(x.cmd));
              i.focus();
            };
            d.append(top, el("pre", (x.error || x.out || "(no output)").trim().slice(-1200)));
            if (!x.error) d.append(keep);
            return d;
          }),
        );
      } catch (e) {
        say.replaceChildren(el("p", "Error: " + e.message));
      }
      go.disabled = false;
    };
  };
  const close = () => {
    c.close();
    box.replaceChildren();
  };
  x.onclick = close;
  bar.append(
    undo,
    stop,
    split,
    find,
    join,
    ...(o.fixed ? [] : [x]),
    shareBox(
      "Share this computer as a link",
      async () => {
        const f = await c.freeze();
        f.meta.title = (c.steps.at(-1).label || "computer").slice(0, 60);
        return f;
      },
      og,
      "/computer",
    ),
  );
  box.replaceChildren(s, i, bar, found, list);
  s.textContent = "Starting";
  safe(c.open(o).then(() => i.focus()));
  return { close, computer: c };
}
export function shareBox(text, freeze, og, page) {
  const w = el("span"),
    b = el("button", text),
    out = el("div");
  w.append(b, out);
  b.onclick = async () => {
    b.disabled = true;
    out.replaceChildren(el("p", "Checking for secrets"));
    try {
      const f = await freeze(),
        bad = secrets(f),
        go = el("button", bad.length ? "Create the link anyway" : "Create the link", "go"),
        no = el("button", "Cancel"),
        p = el("div", undefined, "box");
      p.append(
        el(
          "b",
          bad.length
            ? `Stop: this looks like it contains ${bad.length} secret${bad.length > 1 ? "s" : ""}`
            : "No known secret found",
        ),
        ...bad.map((x) => el("div", `${x.kind}: ${x.hint}`)),
        el(
          "p",
          "The whole computer goes into the link: files, typed commands and everything in memory, even deleted files. Anyone with the link can open it. The check only knows common key formats.",
        ),
        go,
        " ",
        no,
      );
      if (bad.length) p.classList.add("m");
      out.replaceChildren(p);
      no.onclick = () => out.replaceChildren();
      go.onclick = async () => {
        go.disabled = true;
        try {
          const l = await publish({ ...f, base: og.meta.id, page });
          p.classList.remove("m");
          p.replaceChildren(...linkRow(l, () => out.replaceChildren(el("p", "Link deleted"))));
        } catch (e) {
          out.replaceChildren(el("p", "Error: " + e.message));
        }
      };
    } catch (e) {
      out.replaceChildren(el("p", "Error: " + e.message));
    }
    b.disabled = false;
  };
  return w;
}
export function linkRow(l, gone) {
  const u = el("input"),
    c = el("button", "Copy"),
    d = el("button", "Delete this link");
  u.readOnly = true;
  u.value = l.url;
  u.setAttribute("aria-label", "Link");
  u.className = "url";
  u.onfocus = () => u.select();
  c.onclick = async () => {
    try {
      await navigator.clipboard.writeText(l.url);
      c.textContent = "Copied";
    } catch {
      u.focus();
    }
  };
  d.onclick = async () => {
    d.disabled = true;
    try {
      await unpublish(l.id);
      gone();
    } catch (e) {
      d.textContent = e.message;
    }
  };
  return [
    el("b", l.title),
    el(
      "div",
      `${(l.bytes / 1048576).toFixed(1)} MB, encrypted. Expires ${new Date(l.until).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" })}.`,
    ),
    u,
    c,
    " ",
    show(l),
    " ",
    d,
  ];
}
// A button that lists the link on /runs, where anyone can open it, or takes it off.
function show(l) {
  const b = el("button", l.listed ? "Remove from /runs" : "Show on /runs");
  b.title = "Listed links can be opened by anyone from odgra.dev/runs";
  b.onclick = async () => {
    b.disabled = true;
    try {
      await showcase(l.id, !l.listed);
      l.listed = !l.listed;
      b.textContent = l.listed ? "Remove from /runs" : "Show on /runs";
    } catch (e) {
      b.textContent = e.message;
    }
    b.disabled = false;
  };
  return b;
}
