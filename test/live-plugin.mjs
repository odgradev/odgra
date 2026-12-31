// Talks to the packaged plugin over MCP, for the tests that need keys from .dev.vars.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

export const vars = fs.existsSync(".dev.vars")
  ? Object.fromEntries(
      fs
        .readFileSync(".dev.vars", "utf8")
        .split(/\r?\n/)
        .filter((l) => /^[A-Z_]+=/.test(l))
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]),
    )
  : {};
export const key = (k) => process.env[k] || vars[k];

export function plugin(env = {}) {
  const p = spawn("node", [path.resolve("build/plugin/plugins/odgra/server/mcp.mjs")], {
      cwd: os.tmpdir(),
      env: { ODGRA_URL: "http://localhost:8787", ...process.env, ...env },
    }),
    wait = new Map();
  let id = 0,
    noise = "";
  p.stderr.on("data", (d) => (noise = (noise + d).slice(-2000)));
  createInterface({ input: p.stdout }).on("line", (l) => {
    const m = JSON.parse(l);
    wait.get(m.id)?.((m.result.isError ? "ERR " : "") + m.result.content[0].text);
  });
  const T = (name, a = {}) =>
    new Promise((r, no) => {
      const i = ++id,
        t = setTimeout(() => no(Error(`no answer: ${name} ${noise.slice(-300)}`)), 620000);
      wait.set(i, (x) => (clearTimeout(t), r(x)));
      p.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: i,
          method: "tools/call",
          params: { name, arguments: a },
        }) + "\n",
      );
    });
  T.end = async () => {
    p.stdin.end();
    return new Promise((r) => {
      const t = setTimeout(() => (p.kill(), r("stuck")), 30000);
      p.on("exit", (c) => (clearTimeout(t), r(c)));
    });
  };
  return T;
}

let bad = 0;
export const ok = (n, v, x = "") => {
  if (!v) bad++;
  console.log(v ? "OK   " : "FAIL ", n, v ? "" : "\n" + x);
};
export const failed = () => bad;
