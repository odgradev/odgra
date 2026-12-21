// Example programs for the page that keeps a program running through its crashes.

// A thousand rows of "name;amount", with the given rows broken.
const rows = (broken) =>
  Array.from({ length: 1000 }, (_, i) => `u${i};${broken[i] ?? ((i * 37) % 500) + ".5"}\n`).join(
    "",
  );

export const EX = {
  "Sales report, bad number at row 991": {
    main: "report.py",
    files: {
      "data.csv": rows({ 990: "1,250.75" }),
      "report.py": `import hashlib

def amount(line):
    return float(line.split(";")[1])

def weigh(name):
    w = 0
    for k in range(250):
        w = (w * 31 + k) % 1009
    return w

def main():
    total = 0.0
    seen = []
    for line in open("data.csv").read().splitlines():
        seen.append(line.split(";")[0])
        total += amount(line) + weigh(line) * 0
    print("rows", len(seen), "unique", len(set(seen)))
    print("total", total)

main()
`,
    },
  },
  "Ledger, empty value inside the loop": {
    main: "ledger.py",
    files: {
      "data.csv": rows({ 990: "" }),
      "ledger.py": `import random
random.seed(4)

def main():
    n = 0
    seen = []
    book = {}
    noise = 0
    for line in open("data.csv"):
        n += 1
        name, raw = line.strip().split(";")
        seen.append(name)
        noise += random.randint(1, 9)
        w = 0
        for k in range(250):
            w = (w * 31 + k) % 1009
        value = float(raw)
        if value < 1:
            continue
        book[n % 7] = book.get(n % 7, 0) + value
    print("n", n, "seen", len(seen), "unique", len(set(seen)), "noise", noise)
    print(sorted(book.items()))

main()
`,
    },
  },
  "Flat script, two crashes": {
    main: "flat.py",
    files: {
      "data.csv": rows({ 100: "skip", 990: "n/a", 995: "12$" }),
      "flat.py": `total = 0
count = 0
skipped = 0
for line in open("data.csv"):
    raw = line.strip().split(";")[1]
    try:
        if raw == "skip":
            raise KeyError(raw)
    except KeyError:
        skipped += 1
        continue
    for k in range(200):
        x = k * k % 7
    total += float(raw)
    count += 1
print(count, skipped, total)
`,
    },
  },
  "pick(): risky migration, 3 worlds": {
    main: "migrate.py",
    files: {
      "users.csv": `id;name;paid
1;Ana;1.200,50
2;Budi;80,00
3;Citra;2.019,75
`,
      "migrate.py": `import json, os, shutil
from odgra import pick, check

def as_us(s): return float(s.replace(",", ""))
def as_eu(s): return float(s.replace(".", "").replace(",", "."))
def as_int(s): return float(s.split(",")[0])

os.mkdir("db")
rows = [l.split(";") for l in open("users.csv").read().splitlines()[1:]]
read = pick([as_us, as_int, as_eu])      # the computer splits here
with open("db/log.txt", "a") as f:
    f.write(read.__name__ + "\\n")
if read is as_us:
    os.remove("users.csv")               # a bad world can even destroy your data
json.dump([[i, n, read(p)] for i, n, p in rows], open("db/users.json", "w"))
total = sum(r[2] for r in json.load(open("db/users.json")))
check(abs(total - 3300.25) < 0.001, f"total is {total}, the bank says 3300.25")
print("tried by the surviving world:", open("db/log.txt").read().split())
print("original still here:", os.path.exists("users.csv"), "total", total)
`,
    },
  },
  "pick(): five queens, nested": {
    main: "queens.py",
    files: {
      "queens.py": `from odgra import pick, check

SIZE = 5
queens = []
for row in range(SIZE):
    col = pick(range(SIZE))
    check(all(col != c and abs(col - c) != row - r for r, c in enumerate(queens)), f"row {row}: column {col} is attacked")
    queens.append(col)
for c in queens:
    print("." * c + "Q" + "." * (SIZE - c - 1))
`,
    },
  },
  "pick(): every world dies, one is repaired": {
    main: "rate.py",
    files: {
      "rate.py": `from odgra import pick, check

def rate(name):
    table = {"slow": 1, "fast": 4}
    return table[name]

plan = pick(["slow", "turbo"])
speed = rate(plan)
check(speed >= 9, f"{plan} is too slow")
print(plan, speed)
`,
    },
  },
  "check(): a wrong average": {
    main: "avg.py",
    files: {
      "avg.py": `from odgra import check

def average(xs):
    a = sum(xs) / (len(xs) + 1)
    check(min(xs) <= a <= max(xs), f"average {a} is outside the data")
    return a

print("start")
print(average([10, 10, 10]))
`,
    },
  },
};
