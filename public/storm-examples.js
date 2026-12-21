// Example programs for the worst day page. The first three have real weaknesses, the last one is careful.
const ORDERS =
  "id,customer,amount\n1,Ana,120.50\n2,Budi,80.00\n3,Ana,19.75\n4,Citra,240.00\n5,Budi,15.25\n6,Ana,60.00\n";

export const EX = {
  "Balance file": {
    command: "python3 bank.py",
    files: {
      "bank.py": `import csv, json

balances = json.load(open("balances.json"))
for row in csv.DictReader(open("orders.csv")):
    name = row["customer"]
    balances[name] = balances.get(name, 0) + float(row["amount"])

with open("balances.json", "w") as f:
    json.dump(balances, f)
print("saved", len(balances), "customers")
`,
      "orders.csv": ORDERS,
      "balances.json": '{"Ana": 1000.0, "Budi": 250.5, "Citra": 75.25}',
    },
  },
  "Yearly renewal": {
    command: "python3 renew.py",
    files: {
      "renew.py": `from datetime import date
import struct, time

today = date.today()
until = today.replace(year=today.year + 1)
with open("license.bin", "wb") as f:
    f.write(struct.pack("<i", int(time.time())))
print("renewed for", (until - today).days // 365, "year")
`,
    },
  },
  "Backup that hides errors": {
    command: "python3 backup.py",
    files: {
      "backup.py": `import shutil

for name in ["orders.csv", "notes.txt"]:
    try:
        shutil.copy(name, name + ".bak")
    except OSError:
        pass
print("backup complete")
`,
      "orders.csv": ORDERS,
      "notes.txt": "call Citra on Monday\norder paper\n",
    },
  },
  "Careful version": {
    command: "python3 total.py",
    files: {
      "total.py": `import csv, json, os

with open("orders.csv", newline="", encoding="utf-8-sig") as f:
    rows = list(csv.DictReader(f))
expected = json.load(open("expected.json", encoding="utf-8-sig"))["rows"]
if len(rows) != expected:
    raise SystemExit(f"orders.csv has {len(rows)} rows, expected {expected}")

total = sum(float(r["amount"]) for r in rows)
with open("total.json.new", "w") as f:
    json.dump({"total": total}, f)
    f.flush()
    os.fsync(f.fileno())
os.replace("total.json.new", "total.json")
print("total", total)
`,
      "orders.csv": ORDERS,
      "expected.json": '{"rows": 6}',
      "total.json": '{"total": 0}',
    },
  },
};
