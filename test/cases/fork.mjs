export const FORK = {
  // A migration with an unknown number format. Every attempt writes to the same files.
  migration: {
    main: "migrate.py",
    files: {
      "users.csv": "id;name;paid\n1;Ana;1.200,50\n2;Budi;80,00\n3;Citra;2.019,75\n",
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
    want: `tried by the surviving world: ['as_eu']\noriginal still here: True total 3300.25\n`,
  },
  // nested picks: five queens
  queens: {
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
    want: "Q....\n..Q..\n....Q\n.Q...\n...Q.\n",
  },
  // Every world dies, one of them from an error: that one is repaired and goes on.
  repair: {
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
    fix: ['"fast": 4}', '"fast": 4, "turbo": 9}'],
    want: "turbo 9\n",
  },
  // check() without pick() counts as an error, and a repair that removes the check is refused.
  guard: {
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
    fix: ["(len(xs) + 1)", "len(xs)"],
    cheat: ['    check(min(xs) <= a <= max(xs), f"average {a} is outside the data")\n', ""],
    want: "start\n10.0\n",
  },
  hopeless: {
    main: "none.py",
    files: {
      "none.py": `from odgra import pick, check\nx = pick([1, 2, 3])\ncheck(x > 5)\nprint(x)\n`,
    },
    dead: "every world failed its check",
  },
};
