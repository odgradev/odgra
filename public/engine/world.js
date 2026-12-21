// One worker is one world: a complete Linux computer.
import { V86 } from "../vm/libv86.mjs";
import { encode, decode } from "./snapshot.js";
const MB = 160,
  VM = globalThis.ODGRA_VM || "/vm/"; // a folder when running in Node
let emu,
  base,
  buf = "",
  waiter,
  tap = false,
  pend = "";
const flush = () => {
  if (pend) postMessage({ tty: pend });
  pend = "";
};
const check = () => {
  if (!waiter) return;
  const i = buf.search(waiter.re);
  if (i < 0) return;
  const m = buf.slice(i).match(waiter.re),
    w = waiter;
  waiter = null;
  clearTimeout(w.t);
  const out = buf.slice(0, i);
  buf = buf.slice(i + m[0].length);
  w.ok({ out, m });
};
const until = (re, ms) =>
  new Promise((ok, no) => {
    waiter = {
      re,
      ok,
      t: setTimeout(() => {
        waiter = null;
        no(Error("world timeout"));
      }, ms),
    };
    check();
  });
const make = (extra) =>
  new Promise((ok) => {
    emu = new V86({
      wasm_path: VM + "v86.wasm",
      memory_size: MB << 20,
      vga_memory_size: 1 << 20,
      bios: { url: VM + "seabios.bin" },
      vga_bios: { url: VM + "vgabios.bin" },
      disable_keyboard: true,
      disable_mouse: true,
      disable_speaker: true,
      net_device: { type: "none" },
      autostart: false,
      ...extra,
    });
    emu.add_listener("serial0-output-byte", (b) => {
      const c = String.fromCharCode(b);
      buf += c;
      if (buf.length > 4e6) buf = buf.slice(-2e6);
      if (tap) {
        if (!pend) setTimeout(flush, 16);
        pend += c;
      }
      if (b === 10) {
        const i = buf.indexOf("\x01OG"),
          j = buf.indexOf("\x02", i);
        if (i >= 0 && j > i) {
          const t = buf.slice(i + 3, j);
          buf = buf.slice(0, i) + buf.slice(j + 1).replace(/^\r?\n/, "");
          try {
            postMessage({ ev: JSON.parse(t) });
          } catch {}
        }
        check();
      }
    });
    emu.add_listener("emulator-ready", ok);
  });
let seq = 0;
const utf8 = (s) => {
  const b = new TextEncoder().encode(s);
  let r = "";
  for (let i = 0; i < b.length; i += 8192) r += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(r);
};
const text = (s) => new TextDecoder().decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));
const sh = async (cmd, ms = 60000) => {
  const id = `E${Math.random().toString(36).slice(2, 8)}${seq++}`,
    t = performance.now();
  emu.serial0_send(`${cmd}\necho "${id}""_$?_"\n`);
  const r = await until(new RegExp(id + "_(\\d+)_\\r?\\n"), ms);
  return {
    out: text(r.out).replace(/\r/g, "").trimEnd(),
    code: +r.m[1],
    ms: performance.now() - t,
  };
};
const write = async (path, body) => {
  if (!/^\/[^\x00-\x1f'"\\]+$/.test(path) || /(^|\/)\.\.(\/|$)/.test(path)) throw Error("bad path");
  const dir = path.split("/").slice(0, -1).join("/"),
    lines = utf8(body).match(/.{1,1000}/g) || [];
  const r = await sh(
    `${dir ? `mkdir -p '${dir}'; ` : ""}base64 -d > '${path}' <<'ODGRAEOF'\n${lines.join("\n")}\nODGRAEOF`,
  );
  if (r.code) throw Error(`write ${path}: ${r.out.slice(-200)}`);
};
const api = {
  async boot({ cmdline, kernel, initrd }) {
    await make({ bzimage: { url: kernel }, initrd: { url: initrd }, cmdline });
    emu.run();
    await until(/WORLD_INIT_OK/, 100000);
    await new Promise((r) => setTimeout(r, 400));
    await sh("stty -echo; PS1=; PS2=");
  },
  async raw() {
    await emu.stop();
    const s = await emu.save_state();
    emu.run();
    return s;
  },
  async fork({ base: b, snap, raw }) {
    // raw: a program owns the screen, so type nothing
    const t = performance.now();
    base = b;
    await make({});
    const a = performance.now();
    await emu.restore_state(snap ? decode(snap, base) : new Uint8Array(base.sab).slice().buffer);
    if (raw) tap = true;
    emu.run();
    if (!raw) await sh("cd /work");
    return { init: a - t, ms: performance.now() - t };
  },
  // Keystrokes Linux has not read yet are not part of a snapshot, so wait until they are gone.
  async save() {
    const t = performance.now(),
      u = emu.v86.cpu.devices.uart0;
    for (;;) {
      while (u.lsr & 1 && performance.now() - t < 4000) await new Promise((r) => setTimeout(r, 1));
      await emu.stop();
      if (!(u.lsr & 1) || performance.now() - t >= 4000) break;
      emu.run();
    }
    flush();
    const s = await emu.save_state();
    emu.run();
    const a = performance.now(),
      snap = encode(s, base);
    return {
      snap,
      full: s.byteLength,
      bytes: snap.own.byteLength + snap.refs.byteLength,
      freeze: a - t,
      ms: performance.now() - t,
    };
  },
  async write({ files }) {
    for (const [p, b] of Object.entries(files)) await write("/work/" + p, b);
  },
  async test({ timeout = 4, total = 40, ...o0 }) {
    await write("/odgra/req", JSON.stringify({ timeout, total, ...o0 }));
    const r = await sh("echo go > /odgra/in; cat /odgra/out", total * 1000 + 30000),
      o = JSON.parse(r.out.trim().split("\n").at(-1));
    return { ...o, wall: r.ms };
  },
  put: ({ path, body }) => write(path, body),
  sh: ({ cmd, ms }) => sh(cmd, ms),
  ctl: ({ data }) => write("/odgra/lctl", JSON.stringify(data)), // only while the program is held
  pause: () => sh("kill -USR2 $(cat /odgra/life.pid)"),
  async tty({ on, resume }) {
    tap = on;
    if (resume) return;
    if (on) emu.serial0_send("export PYTHON_BASIC_REPL=1; stty echo; PS1='/work # '\n");
    else await sh("stty -echo; PS1=");
  },
  input: ({ data }) =>
    emu.serial0_send(String.fromCharCode(...new TextEncoder().encode(data.slice(0, 4000)))),
};
onmessage = async ({ data: { id, op, args } }) => {
  try {
    const r = await api[op](args || {});
    postMessage({ id, r }, r instanceof ArrayBuffer ? [r] : []);
  } catch (e) {
    postMessage({ id, e: String(e?.message || e) });
  }
};
