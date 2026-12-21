// The worst day: every example must show exactly the weaknesses it was written with.
import { NodeOdgra, load } from "../plugin/server/node-engine.mjs";
import { EX } from "../public/storm-examples.js";
const { storm, report } = await load("storm.js"),
  og = new NodeOdgra();
let bad = 0;
// Programs that are only here to test the judge.
const temp = (f) =>
    f.replace(
      'with open("balances.json", "w") as f:\n    json.dump(balances, f)',
      'import os, tempfile\nfd, name = tempfile.mkstemp(dir=".")\nwith os.fdopen(fd, "w") as f:\n    json.dump(balances, f)\nos.replace(name, "balances.json")',
    ),
  bank = EX["Balance file"];
Object.assign(EX, {
  "Swaps in a new file": {
    ...bank,
    files: { ...bank.files, "bank.py": temp(bank.files["bank.py"]) },
  },
  "Never gives up": {
    command: "python3 stubborn.py",
    seconds: 3,
    files: {
      "stubborn.py":
        'import time\nwhile True:\n    try:\n        open("a.txt", "w").write("x")\n        break\n    except OSError:\n        time.sleep(0.1)\n',
    },
  },
});
const WANT = {
  // killed after saving: a second start adds the orders twice. A leftover file alone is no fault.
  "Swaps in a new file": { killed: "changed", full: "stops", readonly: "stops" },
  "Never gives up": { killed: "fine", full: "hangs", readonly: "hangs" },
  "Balance file": {
    killed: "damaged",
    full: "damaged",
    readonly: "stops",
    missing: "stops",
    cut: "changed",
  },
  "Yearly renewal": { leap: "crashes", 2038: "crashes", missing: "skipped" },
  "Backup that hides errors": {
    full: "silent",
    readonly: "silent",
    missing: "changed",
    cut: "fine",
    windows: "fine",
  },
  "Careful version": {
    killed: "fine",
    full: "stops",
    readonly: "stops",
    missing: "stops",
    cut: "stops",
    windows: "fine",
    leap: "fine",
    2038: "fine",
  },
};
for (const name of process.argv[2] ? [process.argv[2]] : Object.keys(EX)) {
  const t = performance.now(),
    r = await storm(og, EX[name]),
    got = Object.fromEntries(r.days.map((d) => [d.id, d.fate])),
    wrong = Object.entries(WANT[name]).filter(([k, v]) => got[k] !== v);
  if (wrong.length || og.live) bad++;
  console.log(
    `${wrong.length || og.live ? "FAIL " : "OK   "} ${name} ${Math.round(performance.now() - t)} ms ${JSON.stringify(wrong)}`,
  );
  console.log(report(r).replace(/^/gm, "   "));
}
process.exit(bad ? 1 : 0);
