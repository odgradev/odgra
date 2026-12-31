// A real pull request on a sandbox repository through the packaged plugin, then closed and its branch
// deleted. Needs GITHUB_TOKEN (in the environment or .dev.vars) with Contents and Pull requests write
// access to SANDBOX, default odgradev/odgra-sandbox.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { GitHub } from "../plugin/server/github.mjs";

const vars = fs.existsSync(".dev.vars")
  ? Object.fromEntries(
      fs
        .readFileSync(".dev.vars", "utf8")
        .split(/\r?\n/)
        .filter((l) => /^[A-Z_]+=/.test(l))
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]),
    )
  : {};
const TOKEN = process.env.GITHUB_TOKEN || vars.GITHUB_TOKEN,
  SANDBOX = process.env.SANDBOX || "odgradev/odgra-sandbox";
if (!TOKEN) {
  console.log("skipped: no GITHUB_TOKEN");
  process.exit(0);
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-pr-"));
fs.writeFileSync(path.join(dir, "calc.py"), "def add(a, b):\n    return a - b\n");
execFileSync("git", ["-C", dir, "init", "-q"]);
execFileSync("git", ["-C", dir, "remote", "add", "origin", `https://github.com/${SANDBOX}.git`]);

const p = spawn("node", [path.resolve("build/plugin/plugins/odgra/server/mcp.mjs")], {
    cwd: os.tmpdir(),
    env: { ODGRA_URL: "http://localhost:8787", ...process.env, GITHUB_TOKEN: TOKEN },
  }),
  wait = new Map();
let id = 0,
  bad = 0;
createInterface({ input: p.stdout }).on("line", (l) => {
  const m = JSON.parse(l);
  wait.get(m.id)?.((m.result.isError ? "ERR " : "") + m.result.content[0].text);
});
const T = (name, a = {}) =>
    new Promise((r) => {
      const i = ++id;
      wait.set(i, r);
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
    console.log(v ? "OK   " : "FAIL ", n, v ? "" : "\n" + x);
  };
const gh = new GitHub(TOKEN);
try {
  await T("put", { files: ["calc.py"], project: dir });
  let r = await T("run", {
    command:
      "sed -i 's/a - b/a + b/' calc.py && python3 -c 'from calc import add; assert add(2, 3) == 5; print(\"add works\")'",
  });
  const world = +/World (\d+)/.exec(r)[1];
  ok("the fix passes in its world", r.includes("add works"), r);

  r = await T("run", {
    command: `printf 'KEY = "AKIA%s"\\n' QX7RZ2M4KD9WPL3T > leak.py`,
  });
  const leaky = +/World (\d+)/.exec(r)[1];
  r = await T("pr", { world: leaky, files: ["calc.py", "leak.py"], title: "Leak" });
  ok(
    "refuses a file with a key",
    r.startsWith("ERR") && r.includes("leak.py line 1: AWS access key"),
    r,
  );

  r = await T("pr", { world, files: [".env"], title: "x" });
  ok("refuses secret files", r.startsWith("ERR"), r);

  r = await T("pr", {
    world,
    files: ["calc.py"],
    title: "Fix add",
    body: "add subtracted instead of adding.",
  });
  const n = +/#(\d+)/.exec(r)?.[1],
    branch = /Branch (\S+)/.exec(r)?.[1];
  ok("opens a pull request", n > 0 && r.includes(`github.com/${SANDBOX}/pull/${n}`), r);
  if (n) {
    const pr = await gh.api("GET", `/repos/${SANDBOX}/pulls/${n}`),
      files = await gh.api("GET", `/repos/${SANDBOX}/pulls/${n}/files`);
    ok(
      "the pull request holds the change and its evidence",
      files.length === 1 &&
        files[0].filename === "calc.py" &&
        files[0].patch.includes("+    return a + b") &&
        pr.body.includes("How this was made") &&
        pr.body.includes("add works"),
      JSON.stringify({ body: pr.body, files: files.map((f) => f.patch) }),
    );
    await gh.api("PATCH", `/repos/${SANDBOX}/pulls/${n}`, { state: "closed" });
    await gh.api("DELETE", `/repos/${SANDBOX}/git/refs/heads/${branch}`).catch(() => {});
  }
  ok(
    "the project was not changed",
    fs.readFileSync(path.join(dir, "calc.py"), "utf8").includes("a - b"),
  );
} finally {
  p.stdin.end();
  await new Promise((r) => p.on("exit", r));
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
