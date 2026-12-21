const rows = (bad) =>
  Array.from({ length: 1000 }, (_, i) => `u${i};${bad[i] ?? ((i * 37) % 500) + ".5"}`).join("\n") +
  "\n";
const W = "    w = 0\n    for k in range(250):\n        w = (w * 31 + k) % 1009\n";
export const LIFE = {
  // error inside a small function: continues in place, nothing is run twice
  function: {
    main: "report.py",
    files: {
      "data.csv": rows({ 990: "1,250.75" }),
      "report.py": `import hashlib\n\ndef amount(line):\n    return float(line.split(";")[1])\n\ndef weigh(name):\n${W}    return w\n\ndef main():\n    total = 0.0\n    seen = []\n    for line in open("data.csv").read().splitlines():\n        seen.append(line.split(";")[0])\n        total += amount(line) + weigh(line) * 0\n    print("rows", len(seen), "unique", len(set(seen)))\n    print("total", total)\n\nmain()\n`,
    },
    good: [
      ['return float(line.split(";")[1])', 'return float(line.split(";")[1].replace(",", ""))'],
    ],
    fixes: [
      ["strip commas", [['line.split(";")[1])', 'line.split(";")[1].replace(",", ""))']]],
      [
        "comma as separator, joined",
        [
          [
            'return float(line.split(";")[1])',
            'return float("".join(line.split(";")[1].split(",")))',
          ],
        ],
      ],
      [
        "wrong: other error",
        [['return float(line.split(";")[1])', 'return float(int(line.split(";")[1]))']],
      ],
      [
        "wrong: rewrites the past",
        [
          [
            'return float(line.split(";")[1])',
            'return float(line.split(";")[1].replace(",", "").replace(".", ""))',
          ],
        ],
      ],
      ["wrong: restarts main", [["total = 0.0", "total = 0"]]],
      [
        "swallow as zero",
        [
          [
            '    return float(line.split(";")[1])',
            '    try:\n        return float(line.split(";")[1])\n    except ValueError:\n        return 0.0',
          ],
        ],
      ],
    ],
  },
  // error in a loop body after data already changed: must rewind, and must not count a row twice
  loop: {
    main: "ledger.py",
    files: {
      "data.csv": rows({ 990: "" }),
      "ledger.py": `import random\nrandom.seed(4)\n\ndef main():\n    n = 0\n    seen = []\n    book = {}\n    noise = 0\n    for line in open("data.csv"):\n        n += 1\n        name, raw = line.strip().split(";")\n        seen.append(name)\n        noise += random.randint(1, 9)\n${W.replace(/^ {4}/gm, "        ")}        value = float(raw)\n        if value < 1:\n            continue\n        book[n % 7] = book.get(n % 7, 0) + value\n    print("n", n, "seen", len(seen), "unique", len(set(seen)), "noise", noise)\n    print(sorted(book.items()))\n\nmain()\n`,
    },
    good: [["value = float(raw)", "value = float(raw or 0)"]],
    fixes: [
      ["empty means zero", [["value = float(raw)", "value = float(raw or 0)"]]],
      [
        "skip empty rows",
        [
          [
            "        value = float(raw)",
            "        if not raw:\n            continue\n        value = float(raw)",
          ],
        ],
      ],
      [
        "stop early",
        [
          [
            "        value = float(raw)",
            "        if not raw:\n            break\n        value = float(raw)",
          ],
        ],
      ],
    ],
  },
  // flat script, an error the program handles itself, and two crashes in a row
  script: {
    main: "flat.py",
    files: {
      "data.csv": rows({ 100: "skip", 990: "n/a", 995: "12$" }),
      "flat.py": `total = 0\ncount = 0\nskipped = 0\nfor line in open("data.csv"):\n    raw = line.strip().split(";")[1]\n    try:\n        if raw == "skip":\n            raise KeyError(raw)\n    except KeyError:\n        skipped += 1\n        continue\n    for k in range(200):\n        x = k * k % 7\n    total += float(raw)\n    count += 1\nprint(count, skipped, total)\n`,
    },
    good: [["total += float(raw)", 'total += float(raw.strip("$") if raw != "n/a" else 0)']],
    fixes: [
      ["n/a is zero", [["total += float(raw)", 'total += float(raw if raw != "n/a" else 0)']]],
      [
        "strip dollar",
        [['float(raw if raw != "n/a" else 0)', 'float(raw.strip("$") if raw != "n/a" else 0)']],
      ],
    ],
  },
};
export const patch = (files, main, edits) => {
  const f = { ...files };
  for (const [a, b] of edits) {
    if (f[main].split(a).length !== 2) return null;
    f[main] = f[main].replace(a, () => b);
  }
  return f;
};
