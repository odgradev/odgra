// The packaged plugin used the way an agent uses it: a separate process speaking MCP.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { CHECK } from "./cases/check.mjs";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-proj-")),
  home = fs.mkdtempSync(path.join(os.tmpdir(), "og-home-")),
  ADD = (op) => `def add(a, b):\n    return a ${op} b\n`,
  calc = () => fs.readFileSync(dir + "/calc.py", "utf8");
fs.writeFileSync(dir + "/calc.py", ADD("-"));
fs.writeFileSync(dir + "/.env", "KEY=1");
fs.writeFileSync(dir + "/work.py", CHECK.calendar.bad);
const env = { ODGRA_URL: "http://localhost:8787", ...process.env, USERPROFILE: home, HOME: home };
delete env.CLAUDE_PROJECT_DIR;
const p = spawn("node", [path.resolve("build/plugin/plugins/odgra/server/mcp.mjs")], {
    cwd: os.tmpdir(),
    env,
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
const rpc = (method, params) =>
  new Promise((r, no) => {
    const i = ++id,
      t = setTimeout(
        () =>
          no(
            Error(
              "no answer: " +
                method +
                " " +
                JSON.stringify(params).slice(0, 100) +
                noise.slice(-300),
            ),
          ),
        240000,
      );
    wait.set(i, (m) => {
      clearTimeout(t);
      r(m);
    });
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n");
  });
const T = async (name, a) => {
    const r = (await rpc("tools/call", { name, arguments: a })).result;
    return (r.isError ? "ERR " : "") + r.content[0].text;
  },
  err = (r) => r.startsWith("ERR");
const ok = (n, v, x = "") => {
  if (!v) bad++;
  console.log(
    v ? "OK   " : "FAIL ",
    n,
    String(x)
      .replace(/\n/g, " / ")
      .slice(0, v ? 150 : 900),
  );
};
try {
  const i = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "t", version: "1" },
  });
  ok("initialize", i.result.protocolVersion === "2025-06-18");
  ok("tool list", (await rpc("tools/list", {})).result.tools.length === 23);
  let r = await T("put", { files: ["calc.py"] });
  ok("asks for the project folder", err(r) && r.includes("project"), r);
  r = await T("put", { files: [".env"], project: dir });
  ok(".env is refused", err(r), r);
  r = await T("put", { files: ["../x"], project: dir });
  ok("leaving the project is refused", err(r), r);
  r = await T("put", { files: ["calc.py"], project: dir });
  ok("put", r.startsWith("World 1"), r);
  r = await T("run", { command: "mkdir -p sub; cd sub; export X=7; echo hi" });
  ok("run", r.includes("exit 0") && r.endsWith("hi"), r);
  r = await T("run", { command: "pwd; echo $X; exit 3" });
  ok(
    "folder, variables and exit code carry over",
    r.includes("exit 3") && r.includes("/work/sub\n7"),
    r,
  );
  r = await T("run", { command: "rm -rf /work/*; sleep 30", seconds: 2 });
  ok("a slow command is cancelled", err(r), r);
  r = await T("run", { command: "ls /work; echo 'x" });
  ok("a syntax error breaks nothing", !err(r), r);
  r = await T("run", { command: "ls /work" });
  ok("files survive a cancelled command", r.includes("calc.py"), r);
  await T("run", { command: "rm /work/calc.py" });
  r = await T("rewind", {});
  ok("rewind", r.includes("you are here"), r);
  r = await T("run", { command: "cat /work/calc.py; seq 1 20000" });
  ok(
    "files are back, long output is cut",
    r.includes("a - b") && r.includes("middle cut") && r.length < 26000,
  );
  const t = performance.now();
  r = await T("fork", {
    tries: [
      { name: "plus", files: { "calc.py": ADD("+") } },
      { name: "times", files: { "calc.py": ADD("*") } },
      { name: "sed", command: "sed -i 's/-/+/' /work/calc.py" },
      { name: "loop", command: "sleep 50" },
    ],
    check: "cd /work && python3 -c 'from calc import add; assert add(2, 3) == 5'",
    seconds: 20,
  });
  ok(
    "fork",
    r.includes("2 passed") && /"times": failed/.test(r) && /"loop": dead/.test(r),
    Math.round(performance.now() - t) + " ms " + r,
  );
  const from = +/Split world (\d+)/.exec(r)[1],
    win = +/World (\d+) "plus"/.exec(r)[1];
  r = await T("compare", { a: win, b: win + 1 });
  ok("compare", r.includes("a + b") && r.includes("a * b"), r);
  r = await T("compare", { a: from, b: win });
  ok("compare with the parent", r.includes("a - b"), r);
  fs.writeFileSync(dir + "/b.py", "x = 1\n");
  r = await T("fork", { tries: [{ name: "b", files: { "b.py": "x = 2\n" } }] });
  r = await T("keep", { world: +/World (\d+) "b"/.exec(r)[1], save: ["b.py"] });
  ok(
    "a file never read is not overwritten",
    err(r) && r.includes("Call put") && fs.readFileSync(dir + "/b.py", "utf8") === "x = 1\n",
    r,
  );
  fs.appendFileSync(dir + "/calc.py", "# mine\n");
  r = await T("keep", { world: win, save: ["calc.py"] });
  ok("the user's changes are not overwritten", err(r) && calc().includes("# mine"), r);
  fs.writeFileSync(dir + "/calc.py", ADD("-"));
  r = await T("keep", { world: win, save: ["calc.py"] });
  ok("keep writes to the project", calc() === ADD("+"), r);
  const R = JSON.parse(fs.readFileSync("test/fixtures/rivals-1.json")).calendar;
  r = await T("check", {
    file: "work.py",
    calls: R.calls,
    rivals: R.rivals.map((x) => ({ code: x.code })),
  });
  ok("check", r.startsWith("Verdict: problems") && r.includes("days_in_month(1900, 2)"), r);
  r = await T("share", { title: "from agent" });
  const m = /(http\S+)/.exec(r)?.[1];
  ok("share", m, r.replace(/#\S+/, "#..."));
  if (m) {
    const { chrome } = await import("../scripts/browser.mjs"),
      c = await chrome(m),
      see = (x) =>
        c.page.waitForFunction(
          (x) => document.querySelector("#tty .term")?.textContent.includes(x),
          { timeout: 60000 },
          x,
        );
    await see("/work #");
    await c.page.type("#cmd", "cat calc.py");
    await c.page.keyboard.press("Enter");
    await see("a + b");
    await c.close();
    ok("the agent's link opens in a browser", true);
    r = await T("unshare", { id: /id (\w+)/.exec(r)[1] });
    ok("unshare", !err(r), r);
  }
  // running ahead: the second "change the file, run the check" is already done when it is asked for
  const say = 'python3 -c "import calc; print(calc.add(2, 3))"';
  fs.writeFileSync(dir + "/calc.py", ADD("*"));
  await T("put", { files: ["calc.py"] });
  await T("run", { command: say });
  fs.writeFileSync(dir + "/calc.py", ADD("+"));
  await T("put", { files: ["calc.py"] });
  r = await T("run", { command: say });
  ok(
    "the next command ran ahead, with the new file",
    r.includes("ran ahead") && r.endsWith("5"),
    r,
  );
  await T("put", { files: ["calc.py"] });
  r = await T("run", { command: "cat calc.py; echo other" });
  ok("a wrong guess leaves no trace", !r.includes("ran ahead") && r.endsWith("other"), r);
  await T("run", { command: "echo fine > log.txt" });
  await T("run", { command: "sed -i 's/+/-/' /work/calc.py" });
  await T("run", { command: "echo more >> log.txt" });
  r = await T("blame", { check: "cd /work && " + say + " | grep -qx 5" });
  ok("blame", /"sed -i .* broke it/.test(r) && r.includes("a - b"), r);
  r = await T("blame", { check: "true" });
  ok("blame with nothing broken", r.startsWith("No culprit"), r);
  fs.writeFileSync(
    dir + "/save.py",
    'd = open("d.txt").read()\nopen("d.txt", "w").write(d + "x")\n',
  );
  fs.writeFileSync(dir + "/d.txt", "abc");
  await T("put", { files: ["save.py", "d.txt"] });
  r = await T("storm", { command: "python3 save.py" });
  ok("storm", r.includes("[PROBLEM] Killed halfway") && r.includes("d.txt had 3 bytes"), r);
  r = await T("run", { command: "cat /work/d.txt" });
  ok("the storm left the world alone", r.endsWith("abc"), r);
  // joining: each try is right about one thing
  fs.writeFileSync(dir + "/shop.py", "def tax(x):\n    return x\n\n\ndef name(s):\n    return s\n");
  await T("put", { files: ["shop.py"] });
  r = await T("fork", {
    tries: [
      {
        name: "tax",
        command: "cd /work && sed -i 's/return x/return x * 2/' shop.py && echo a >> notes.txt",
      },
      {
        name: "name",
        command:
          "cd /work && sed -i 's/return s/return s.upper()/' shop.py && echo b >> notes.txt && echo '#!/bin/sh' > go.sh && chmod +x go.sh",
      },
    ],
  });
  const [x, y] = [...r.matchAll(/World (\d+) "/g)].map((m) => +m[1]);
  r = await T("merge", { a: x, b: y });
  ok(
    "a conflict without a check joins nothing",
    r.includes("disagree in 1 place") && r.includes("notes.txt"),
    r,
  );
  r = await T("merge", {
    a: x,
    b: y,
    check:
      "cd /work && test -x go.sh && python3 -c \"from shop import *; assert tax(2) == 4 and name('a') == 'A'; assert open('notes.txt').read() == 'b\\na\\n'\"",
  });
  ok(
    "merge: the check picks the one right way",
    r.includes("You are now in world") && r.includes("only this one passed"),
    r,
  );
  r = await T("run", { command: "cat /work/notes.txt" });
  ok("the joined world is the current one", r.endsWith("b\na"), r);
  r = await T("merge", {
    a: x,
    b: y,
    resolve: { "notes.txt": "mine\n" },
    check: "grep -q mine /work/notes.txt",
  });
  ok("merge with a written answer", r.includes("You are now in world"), r);
  r = await T("merge", { a: x, b: y, check: "false" });
  ok("merge says when nothing works", r.includes("None of the 4 ways"), r);
  await T("run", { command: "export K=ghp_" + "a1B2".repeat(9) });
  r = await T("share", {});
  ok("share stops at a secret", r.startsWith("NOT shared"), r);
  r = await T("run", { command: 5 });
  ok("bad input is refused", err(r), r);
  if (noise) console.log("stderr:", noise.slice(0, 300));
} catch (e) {
  bad++;
  console.log("FAIL ", e.message);
}
p.stdin.end();
const code = await new Promise((r) => {
  p.on("exit", r);
  setTimeout(() => {
    p.kill();
    r("stuck");
  }, 5000);
});
ok("the process exits by itself", code === 0, code);
fs.rmSync(dir, { recursive: true, force: true });
fs.rmSync(home, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
