// Runs a small real project through the built plugin on the laptop machine. Name projects on the command line to run only those; V=1 shows every answer.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
const only = process.argv.slice(2),
  loud = !!process.env.V;
export let bad = 0;
export const ok = (n, v, x = "") => {
  if (!v) bad++;
  console.log(v ? "ok   " : "FAIL ", n, v && !loud ? "" : "\n" + x);
};
// One project in one plugin process.
export async function project(name, files, work) {
  if (only.length && !only.includes(name)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `og-up-${name}-`)),
    p = spawn("node", [path.resolve("build/plugin/plugins/odgra/server/mcp.mjs")], {
      cwd: os.tmpdir(),
    }),
    wait = new Map();
  let id = 0,
    noise = "";
  for (const [f, b] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), b);
  }
  p.stderr.on("data", (d) => (noise += d));
  createInterface({ input: p.stdout }).on("line", (l) => {
    const m = JSON.parse(l);
    wait.get(m.id)?.((m.result.isError ? "ERR " : "") + m.result.content[0].text);
  });
  const T = (tool, a = {}) =>
    new Promise((r, no) => {
      const i = ++id,
        t = setTimeout(() => no(Error(`no answer: ${tool} ${noise.slice(-300)}`)), 590000);
      wait.set(i, (x) => (clearTimeout(t), r(x)));
      p.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: i,
          method: "tools/call",
          params: { name: tool, arguments: a },
        }) + "\n",
      );
    });
  const t = performance.now();
  try {
    await T("machine", { kind: "laptop" });
    await T("put", { files: ["."], project: dir });
    await work(T, dir);
  } catch (e) {
    ok(name, false, e.stack);
  }
  console.log(`      ${name}: ${((performance.now() - t) / 1000).toFixed(0)} s`);
  p.stdin.end();
  await new Promise((r) => p.on("exit", r));
  fs.rmSync(dir, { recursive: true, force: true });
}
