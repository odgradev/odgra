// The laptop machine through the packaged plugin, on a real Node project. Needs `npm run machine`.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-big-")),
  put = (f, b) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), b);
  };
put(
  "package.json",
  JSON.stringify({ name: "shop", type: "module", scripts: { test: "node --test" } }),
);
put("src/[id]/cart.js", "export const total = (xs) => xs.reduce((a, x) => a + x.price, 0);\n");
put(
  "test/cart.test.js",
  'import test from "node:test";\nimport assert from "node:assert";\nimport { total } from "../src/[id]/cart.js";\ntest("total", () => assert.equal(total([{ price: 2, n: 3 }]), 6));\n',
);
put("logo.bin", Buffer.from([0, 1, 2, 255, 0]));
put(".env", "SECRET=1");
put(".gitignore", "junk/\n");
put("junk/big.txt", "x");
for (let i = 0; i < 3000; i++) put(`data/${i % 30}/${i}.txt`, "row " + i);
execFileSync("git", ["-C", dir, "init", "-q"]);
const p = spawn("node", [path.resolve("build/plugin/plugins/odgra/server/mcp.mjs")], {
    cwd: os.tmpdir(),
  }),
  wait = new Map();
let id = 0,
  bad = 0,
  noise = "";
p.stderr.on("data", (d) => (noise += d));
createInterface({ input: p.stdout }).on("line", (l) => {
  const m = JSON.parse(l);
  wait.get(m.id)?.(m);
});
const T = (name, a) =>
    new Promise((r, no) => {
      const i = ++id,
        t = setTimeout(() => no(Error("no answer: " + name + noise.slice(-300))), 200000);
      wait.set(i, ({ result }) => {
        clearTimeout(t);
        r((result.isError ? "ERR " : "") + result.content[0].text);
      });
      p.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: i,
          method: "tools/call",
          params: { name, arguments: a },
        }) + "\n",
      );
    }),
  ok = (n, v, x = "") => {
    if (!v) bad++;
    console.log(
      v ? "OK   " : "FAIL ",
      n,
      String(x)
        .replace(/\n/g, " / ")
        .slice(0, v ? 170 : 1500),
    );
  },
  timed = async (f) => {
    const t = performance.now();
    return [await f(), Math.round(performance.now() - t)];
  };
try {
  let r = await T("machine", { kind: "laptop" });
  ok("switch to the laptop machine", r.includes("laptop"), r);
  let ms;
  [r, ms] = await timed(() => T("put", { files: ["."], project: dir }));
  ok(
    "the whole project goes in, without secrets and ignored files",
    r.includes("copied 3005 files") && r.includes(".env"),
    `${ms} ms ${r}`,
  );
  r = await T("run", {
    command:
      "ls -a /work | tr '\\n' ' '; ls /work/junk; cat /work/data/7/7.txt; wc -c < /work/logo.bin",
  });
  ok(
    "contents arrive intact",
    !r.includes("junk/") && !r.includes(" .env") && r.includes("row 7") && r.trim().endsWith("5"),
    r,
  );
  r = await T("run", { command: "cd /work && npm install express 2>&1 | tail -6", seconds: 200 });
  ok("npm install", r.includes("exit 0") && r.includes("added"), r);
  r = await T("run", { command: "npm test 2>&1 | grep -E '^. (pass|fail)'" });
  ok("the project's own tests run and find the bug", r.includes("fail 1"), r);
  const cart = "src/[id]/cart.js";
  [r, ms] = await timed(() =>
    T("fork", {
      tries: [
        { name: "wrong", command: `cd /work && sed -i 's/x.price/x.price + x.n/' '${cart}'` },
        { name: "right", command: `cd /work && sed -i 's/x.price/x.price * x.n/' '${cart}'` },
        { name: "wipe", command: "rm -rf /work/* /usr" },
        {
          name: "port 1",
          command:
            "cd /work && (python3 -m http.server 8080 >/dev/null 2>&1 &) ; sleep 1; curl -sf localhost:8080/package.json >/dev/null",
        },
        {
          name: "port 2",
          command:
            "cd /work && (python3 -m http.server 8080 >/dev/null 2>&1 &) ; sleep 1; curl -sf localhost:8080/package.json >/dev/null",
        },
      ],
      check: "cd /work && npm test",
    }),
  );
  ok(
    "five copies at once, one is right",
    r.includes("1 passed") && /"right": passed/.test(r),
    `${ms} ms ${r}`,
  );
  const right = +/World (\d+) "right"/.exec(r)[1],
    from = +/Split world (\d+)/.exec(r)[1];
  r = await T("fork", {
    tries: [
      {
        name: "feature",
        command: `cd /work && echo 'export const count = (xs) => xs.length;' >> '${cart}' && npm install is-odd 2>&1 | tail -1 && rm data/0/0.txt`,
      },
    ],
  });
  const feature = +/World (\d+) "feature"/.exec(r)[1];
  [r, ms] = await timed(() =>
    T("merge", {
      a: right,
      b: feature,
      check: `cd /work && npm test && node -e 'import("./src/[id]/cart.js").then(async (m) => { if (m.count([1]) !== 1 || !(await import("is-odd")).default(3)) process.exit(1) })' && test ! -e data/0/0.txt`,
    }),
  );
  ok(
    "a fix and a feature with a new package are joined",
    r.includes("You are now in world"),
    `${ms} ms ${r}`,
  );
  r = await T("compare", { a: from, b: right });
  ok(
    "compare skips the 1,000s of equal files",
    r.includes("x.price * x.n") && !r.includes("data/"),
    r,
  );
  r = await T("run", {
    command: "cat /mnt/c/Windows/win.ini; ls /mnt; mount -t tmpfs x /mnt; unshare -Ur true",
  });
  ok(
    "Windows is out of reach",
    !r.includes("fonts") && r.includes("permission denied") && r.includes("not permitted"),
    r,
  );
  r = await T("run", { command: ":(){ :|:& };:" });
  r = await T("run", { command: "bash -c 'f(){ f|f& };f'; sleep 60", seconds: 4 });
  ok("a fork bomb is undone", r.startsWith("ERR"), r);
  r = await T("blame", { check: "cd /work && npm test" });
  ok("the world before it is still fine", r.includes("passes now"), r);
  r = await T("keep", {
    world: +/world (\d+)/i.exec(await T("rewind", { world: right }))[1],
    save: [cart],
  });
  ok("keep", fs.readFileSync(path.join(dir, cart), "utf8").includes("x.price * x.n"), r);
  r = await T("storm", { command: "true" });
  ok("storm explains where it runs", r.startsWith("ERR") && r.includes("small"), r);
  r = await T("machine", { kind: "small" });
  ok("back to the small machine", r.includes("small"), r);
  r = await T("run", { command: "uname -m" });
  ok("the small one is really another computer", r.endsWith("i686"), r);
} catch (e) {
  bad++;
  console.log("FAIL ", e.message);
}
p.stdin.end();
const code = await new Promise((r) => {
  p.on("exit", r);
  setTimeout(() => (p.kill(), r("stuck")), 15000);
});
ok("the process exits by itself", code === 0, code);
const left = execFileSync(
  "wsl.exe",
  [
    "-d",
    "odgra",
    "-u",
    "root",
    "--exec",
    "sh",
    "-c",
    "ls /w/s /run/odgra/net | grep -v : ; ls -d /sys/fs/cgroup/odgra-* 2>/dev/null; iptables -w -t nat -S PREROUTING | grep DNAT; true",
  ],
  { encoding: "utf8" },
).trim();
ok("nothing is left behind", left === "", left);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
