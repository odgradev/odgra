// The browser engine on Node: VM files come from disk and worlds run in worker_threads.
import { Worker as Thread } from "node:worker_threads";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url)),
  root = [path.join(here, "../engine-root"), path.join(here, "../../public")].find((d) =>
    fs.existsSync(path.join(d, "vm/base.json")),
  );
if (!root) throw Error("Odgra VM files are missing");
const vm = path.join(root, "vm") + path.sep,
  url = (f) => pathToFileURL(path.join(root, "engine", f)).href;
globalThis.Worker = class {
  constructor() {
    this.t = new Thread(new URL("./world-node.mjs", import.meta.url), {
      workerData: { vm, world: url("world.js") },
      stdout: true,
      stderr: true,
    });
    this.t.on("message", (d) => this.onmessage?.({ data: d }));
    this.t.on("error", (e) => this.onerror?.(e));
    this.t.on("exit", (c) => c && this.onerror?.(Error("world stopped")));
  }
  postMessage(d, t) {
    this.t.postMessage(d, t);
  }
  terminate() {
    this.t.terminate();
  }
};
const { Odgra } = await import(url("odgra.js"));
export const load = (f) => import(url(f));
export class NodeOdgra extends Odgra {
  constructor() {
    super({
      maxLive: Math.max(
        1,
        Math.min(
          8,
          Math.floor(os.availableParallelism() / 2),
          Math.floor(os.freemem() / (700 << 20)),
        ),
      ),
    });
  }
  async get(f) {
    if (!/^[\w.-]+$/.test(f)) throw Error("bad file");
    try {
      return new Response(await fs.promises.readFile(path.join(vm, f)));
    } catch {
      return new Response("", { status: 404 });
    }
  }
}
