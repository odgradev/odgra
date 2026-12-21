// The cloud machine: worlds are Modal sandboxes, and a fork is a new sandbox from a snapshot of the disk.
// Same interface as the laptop machine: load, fork, slot, and worlds with call, unpack and kill.
// Needs a Modal account: MODAL_TOKEN_ID and MODAL_TOKEN_SECRET, or a profile made by `modal token set`.
import { need } from "./extras.mjs";

const SETUP =
  "RUN apt-get update -q && apt-get install -yq --no-install-recommends python3-venv python3-pip && rm -rf /var/lib/apt/lists/* && mkdir -p /work /odgra";
const LIFE = 40 * 60000; // a world that is forgotten stops by itself, and stops costing
export const PORTS = [3000, 5173, 8000, 8080]; // ports that can be previewed from outside

export class CloudOdgra {
  constructor({ cpu = 2, memory = 4096 } = {}) {
    this.maxLive = 4;
    this.live = 0;
    this.queue = [];
    this.size = { cpu, memoryMiB: memory };
    this.worlds = new Set();
  }
  load() {
    return (this.loading ??= this.open());
  }
  async open() {
    const { ModalClient } = need("modal", "The cloud machine");
    this.modal = new ModalClient();
    try {
      this.app = await this.modal.apps.fromName("odgra", { createIfMissing: true });
    } catch (e) {
      this.loading = null;
      throw Error(
        `Modal refused: ${e.message}. Ask the user to set MODAL_TOKEN_ID and MODAL_TOKEN_SECRET, or run modal token set`,
      );
    }
    this.base = this.modal.images.fromRegistry("node:22-bookworm").dockerfileCommands([SETUP]);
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
    const image = snap ? await this.modal.images.fromId(snap) : this.base,
      sb = await this.modal.sandboxes.create(this.app, image, {
        ...this.size,
        timeoutMs: LIFE,
        workdir: "/work",
        encryptedPorts: PORTS,
      }),
      gone = (e) => {
        if (/terminated|not found|finished/i.test(e.message)) world.dead = true;
        throw e;
      };
    this.worlds.add(sb);
    const run = async (cmd, ms, stdin) => {
      const p = await sb.exec(["sh", "-c", "exec 2>&1\n" + cmd], {
        workdir: "/work",
        mode: "text",
      });
      if (stdin) await p.stdin.writeText(stdin);
      await p.closeStdin();
      let late;
      const out = p.stdout.readText(),
        timer = new Promise((_, no) => {
          late = setTimeout(() => no(Error("world timeout")), ms);
        });
      try {
        return { out: (await Promise.race([out, timer])).replace(/\n$/, ""), code: await p.wait() };
      } catch (e) {
        if (e.message === "world timeout") world.kill();
        throw e;
      } finally {
        clearTimeout(late);
      }
    };
    const world = {
      dead: false,
      call: async (op, a = {}) => {
        if (world.dead) throw Error("world is gone");
        const t = performance.now();
        if (op === "sh")
          return run(a.cmd, a.ms ?? 60000, a.stdin)
            .then((r) => ({ ...r, ms: performance.now() - t }))
            .catch(gone);
        if (op === "save") {
          const img = await sb.snapshotFilesystem().catch(gone);
          return { snap: img.imageId, bytes: 0, ms: performance.now() - t };
        }
        if (op === "put") {
          if (!/^\/(work|odgra)\/[^'\0\n]+$/.test(a.path)) throw Error("bad path");
          const r = await run(
            `mkdir -p "$(dirname '${a.path}')" && cat > '${a.path}'`,
            60000,
            a.body,
          ).catch(gone);
          if (r.code) throw Error(`write ${a.path}: ${r.out.slice(-200)}`);
          return;
        }
        if (op === "expose") {
          if (!PORTS.includes(a.port))
            throw Error(`the cloud machine can show ports ${PORTS.join(", ")} only`);
          const t = await sb.tunnels(20000).catch(gone);
          return { url: t[a.port].url, local: false };
        }
        throw Error(`the cloud machine cannot do "${op}"`);
      },
      // Unpacks a tar stream into /work.
      unpack: async (stream) => {
        // The whole archive is read before it is sent: written while it still arrives, it came out
        // damaged. It goes as base64 text, in pieces.
        const parts = [];
        let size = 0;
        for await (const c of stream) {
          if ((size += c.length) > 300 << 20)
            throw Error(
              "too large for the cloud machine: at most 300 MB. Name the folders that are needed",
            );
          parts.push(c);
        }
        const all = Buffer.concat(parts),
          p = await sb.exec(["sh", "-c", "base64 -d | tar -x --no-same-owner -C /work -f - 2>&1"], {
            mode: "text",
          });
        for (let i = 0; i < all.length; i += 3 << 20)
          await p.stdin.writeText(all.subarray(i, i + (3 << 20)).toString("base64"));
        await p.closeStdin();
        const out = await p.stdout.readText();
        if (await p.wait()) throw Error("unpacking failed: " + out.slice(-300));
      },
      kill: () => {
        if (world.dead) return;
        world.dead = true;
        this.worlds.delete(sb);
        sb.terminate().catch(() => {});
      },
    };
    return world;
  }
  async close() {
    await Promise.all([...this.worlds].map((sb) => sb.terminate().catch(() => {})));
    this.worlds.clear();
    this.modal?.close?.();
  }
}
