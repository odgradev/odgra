// The laptop machine with the same interface as the emulator: load, fork, slot, and worlds with call and kill.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url)),
  dir = [path.join(here, "../laptop"), path.join(here, "../../laptop")].find((d) =>
    fs.existsSync(path.join(d, "keeper.py")),
  );
const { NAME, HOST, installed, supported } = await import(
  "file://" + path.join(dir, "machine.mjs").replace(/\\/g, "/")
);
export { supported };
const reach = (port) =>
  new Promise((r) => {
    const c = net.connect(port, "127.0.0.1", () => (c.destroy(), r(true)));
    c.on("error", () => r(false));
  });
// A root shell in the machine: its WSL system on Windows, or this Linux computer through sudo.
const wsl = (cmd, ...args) =>
  HOST
    ? spawn("sudo", ["-n", "sh", "-c", cmd, "sh", ...args])
    : spawn("wsl.exe", ["-d", NAME, "-u", "root", "--exec", "sh", "-c", cmd, "sh", ...args], {
        windowsHide: true,
        env: { ...process.env, WSL_UTF8: "1" },
      });

export class LaptopOdgra {
  constructor() {
    this.maxLive = Math.max(2, Math.min(8, os.availableParallelism() >> 1));
    this.live = 0;
    this.queue = [];
    this.wait = new Map();
    this.n = 0;
  }
  load() {
    return (this.loading ??= this.open());
  }
  async open() {
    if (!installed())
      throw Error(
        `the laptop machine is not installed. Ask the user to run: node "${path.join(dir, "machine.mjs")}" install`,
      );
    // The keeper always matches this version of the plugin.
    await new Promise((ok, no) => {
      const p = wsl(
        "tr -d '\\r' > /opt/odgra/keeper.$1 && mv /opt/odgra/keeper.$1 /opt/odgra/keeper.py",
        String(process.pid),
      );
      p.on("close", (c) => (c ? no(Error("the laptop machine does not start")) : ok()));
      p.stdin.end(fs.readFileSync(path.join(dir, "keeper.py")));
    });
    const p = (this.p = wsl("exec python3 /opt/odgra/keeper.py"));
    let noise = "";
    p.stderr.on("data", (d) => (noise = (noise + d).slice(-500)));
    p.stdin.on("error", () => {});
    p.on("close", () => {
      this.gone = Error("the laptop machine stopped. " + noise.trim());
      for (const w of this.wait.values()) w.no(this.gone);
      this.wait.clear();
    });
    const ready = new Promise((ok, no) => this.wait.set(0, { ok, no }));
    createInterface({ input: p.stdout }).on("line", (l) => {
      const { id, r, e } = JSON.parse(l),
        w = this.wait.get(id);
      this.wait.delete(id);
      if (e === undefined) w?.ok(r);
      else w?.no(Error(e));
    });
    await ready;
  }
  ask(op, args) {
    if (this.gone) return Promise.reject(this.gone);
    return new Promise((ok, no) => {
      const id = ++this.n;
      this.wait.set(id, { ok, no });
      this.p.stdin.write(JSON.stringify({ id, op, args }) + "\n");
    });
  }
  async slot() {
    if (this.live >= this.maxLive) await new Promise((r) => this.queue.push(r));
    this.live++;
    let done;
    return () => {
      if (done) return;
      done = true;
      this.live--;
      this.queue.shift()?.();
    };
  }
  async fork(snap = null) {
    await this.load();
    const { w } = await this.ask("fork", { snap }),
      world = {
        dead: false,
        call: async (op, a = {}) => {
          if (world.dead) throw Error("world is gone");
          if (op === "sh") return this.ask("sh", { w, cmd: a.cmd, ms: a.ms ?? 60000 });
          if (op === "save") return this.ask("save", { w });
          if (op === "net") return this.ask("net", { w, clear: !!a.clear });
          if (op === "expose") {
            const { port } = await this.ask("expose", { w, port: a.port });
            // Windows forwards a new port of the Linux machine after a moment; Linux has it at once.
            for (let i = 0; i < 40 && !(await reach(port)); i++)
              await new Promise((r) => setTimeout(r, 250));
            return { url: `http://127.0.0.1:${port}`, local: true };
          }
          if (op === "put") {
            if (!/^\/(work|odgra)\/[^'\0\n]+$/.test(a.path)) throw Error("bad path");
            const r = await this.ask("sh", {
              w,
              cmd: `mkdir -p "$(dirname '${a.path}')" && cat > '${a.path}'`,
              stdin: a.body,
            });
            if (r.code) throw Error(`write ${a.path}: ${r.out.slice(-200)}`);
            return;
          }
          throw Error(`the laptop machine cannot do "${op}"`);
        },
        // Unpacks a tar stream into /work.
        unpack: async (stream) => {
          // Every message waits for its answer, so small pieces are collected first.
          let some = [],
            size = 0;
          const send = async () => {
            if (size) await this.ask("feed", { w, data: Buffer.concat(some).toString("base64") });
            some = [];
            size = 0;
          };
          for await (const c of stream) {
            some.push(c);
            if ((size += c.length) >= 1 << 20) await send();
          }
          await send();
          await this.ask("feed", { w });
        },
        kill: () => {
          if (world.dead) return;
          world.dead = true;
          this.ask("kill", { w }).catch(() => {});
        },
      };
    return world;
  }
  // Ends the keeper, which removes all worlds of this session.
  async close() {
    if (!this.p || this.gone) return;
    const end = new Promise((r) => this.p.on("close", r));
    this.p.stdin.end();
    await end;
  }
}
