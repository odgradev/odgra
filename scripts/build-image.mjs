// Assembles the guest kernel and root file system (Alpine x86 + Python) without Docker.
// Resolves packages from the Alpine index, unpacks them and writes one cpio archive to build/.
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import fs from "node:fs";
const CDN = "https://dl-cdn.alpinelinux.org/alpine/v3.25/";
const MAIN = CDN + "main/x86/";
const REL = CDN + "releases/x86/";
fs.mkdirSync("build", { recursive: true });
const get = async (u) => {
  const r = await fetch(u);
  if (!r.ok) throw Error(u + " " + r.status);
  return Buffer.from(await r.arrayBuffer());
};
function* untar(b) {
  let o = 0,
    pax = {},
    longName;
  const str = (s, l) => {
    const t = b.subarray(o + s, o + s + l);
    const z = t.indexOf(0);
    return t.subarray(0, z < 0 ? l : z).toString();
  };
  while (o + 512 <= b.length) {
    if (b[o] === 0) {
      o += 512;
      continue;
    }
    const size = parseInt(str(124, 12).trim() || "0", 8),
      type = str(156, 1) || "0";
    const data = b.subarray(o + 512, o + 512 + size);
    const pre = str(257, 5) === "ustar" ? str(345, 155) : "";
    const e = {
      name: longName || pax.path || (pre ? pre + "/" : "") + str(0, 100),
      mode: parseInt(str(100, 8), 8),
      type,
      link: pax.linkpath || str(157, 100),
      data,
    };
    o += 512 + Math.ceil(size / 512) * 512;
    if (type === "x" || type === "g") {
      const p = {};
      let i = 0;
      while (i < data.length) {
        const sp = data.indexOf(32, i),
          n = +data.subarray(i, sp);
        if (!n) break;
        const kv = data.subarray(sp + 1, i + n - 1).toString(),
          q = kv.indexOf("=");
        p[kv.slice(0, q)] = kv.slice(q + 1);
        i += n;
      }
      if (type === "x") pax = p;
      continue;
    }
    if (type === "L") {
      longName = data.toString().replace(/\0.*$/s, "");
      continue;
    }
    pax = {};
    longName = undefined;
    yield e;
  }
}
const index = [...untar(gunzipSync(await get(MAIN + "APKINDEX.tar.gz")))];
const idx = index
  .find((e) => e.name === "APKINDEX")
  .data.toString()
  .split("\n\n")
  .map((t) =>
    Object.fromEntries(
      t
        .split("\n")
        .filter(Boolean)
        .map((l) => [l[0], l.slice(2)]),
    ),
  );
const prov = new Map();
for (const p of idx) {
  if (!p.P) continue;
  for (const x of (p.p || "").split(" "))
    if (x && !prov.has(x.split("=")[0])) prov.set(x.split("=")[0], p);
}
for (const p of idx) if (p.P) prov.set(p.P, p);
const want = new Map();
const add = (n) => {
  n = n.split(/[<>=~]/)[0];
  if (!n || n[0] === "!" || n.startsWith("/")) return;
  const p = prov.get(n);
  if (!p) throw Error("dep " + n);
  if (want.has(p.P)) return;
  want.set(p.P, p);
  (p.D || "").split(" ").forEach(add);
};
add("python3");
const files = new Map();
const put = (e) => {
  const n = e.name.replace(/^\.?\//, "").replace(/\/$/, "");
  if (n && n !== ".") files.set(n, e);
};
const yaml = (await get(REL + "latest-releases.yaml")).toString();
const m = yaml.match(/file: (alpine-minirootfs-\S+)[\s\S]*?sha256: (\w+)/);
const root = await get(REL + m[1]);
if (createHash("sha256").update(root).digest("hex") !== m[2])
  throw Error("minirootfs checksum does not match");
for (const e of untar(gunzipSync(root))) put(e);
for (const p of want.values())
  for (const e of untar(gunzipSync(await get(MAIN + `${p.P}-${p.V}.apk`))))
    if (!e.name.startsWith(".")) put(e);
const DROP =
  /^usr\/lib\/python3\.\d+\/(test|idlelib|ensurepip|tkinter|turtledemo|lib2to3|pydoc_data|config-.*)(\/|$)|__pycache__|^usr\/share\/(man|doc)|^(dev|proc|sys)\//;
for (const n of files.keys()) if (DROP.test(n)) files.delete(n);
const INIT = `#!/bin/sh
export PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/root TERM=dumb
mount -t proc proc /proc; mount -t sysfs sys /sys; mount -t devtmpfs dev /dev
mkdir -p /work; cd /work
echo WORLD_INIT_OK
exec setsid sh -c 'exec /bin/sh -i </dev/ttyS0 >/dev/ttyS0 2>&1'
`;
put({ name: "init", mode: 0o755, type: "0", data: Buffer.from(INIT) });
for (const d of ["dev", "proc", "sys", "work"])
  if (!files.has(d)) put({ name: d, mode: 0o755, type: "5", data: Buffer.alloc(0) });
const out = [];
let ino = 1;
const cpio = (name, mode, data, maj = 0, min = 0) => {
  const nb = Buffer.from(name + "\0"),
    h =
      "070701" +
      [ino++, mode, 0, 0, 1, 0, data.length, 0, 0, maj, min, nb.length, 0]
        .map((x) => (x >>> 0).toString(16).padStart(8, "0"))
        .join("");
  const a = Buffer.concat([Buffer.from(h), nb]);
  out.push(
    a,
    Buffer.alloc((4 - (a.length % 4)) % 4),
    data,
    Buffer.alloc((4 - (data.length % 4)) % 4),
  );
};
cpio("dev", 0o40755, Buffer.alloc(0));
cpio("dev/console", 0o20600, Buffer.alloc(0), 5, 1);
let total = 0;
for (const [n, e] of [...files].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
  if (n === "dev") continue;
  const none = Buffer.alloc(0);
  if (e.type === "5") cpio(n, 0o40000 | e.mode, none);
  else if (e.type === "2") cpio(n, 0o120777, Buffer.from(e.link));
  else if (e.type === "1") {
    const t = files.get(e.link.replace(/^\.?\//, ""));
    if (!t) throw Error("hardlink " + n);
    cpio(n, 0o100000 | e.mode, t.data);
  } else if (e.type === "0") {
    cpio(n, 0o100000 | e.mode, e.data);
    total += e.data.length;
  }
}
cpio("TRAILER!!!", 0, Buffer.alloc(0));
fs.writeFileSync("build/initrd.cpio", Buffer.concat(out));
const k = prov.get("linux-virt");
for (const e of untar(gunzipSync(await get(MAIN + `${k.P}-${k.V}.apk`)))) {
  if (/^boot\/vmlinuz/.test(e.name)) fs.writeFileSync("build/vmlinuz", e.data);
}
const plain = (v) => v.replace(/-r\d+$/, "");
fs.writeFileSync(
  "build/versions.json",
  JSON.stringify({ linux: plain(k.V), python: plain(want.get("python3").V) }),
);
console.log("packages:", [...want.keys()].join(" "));
console.log("root file system MB:", (total / 1048576).toFixed(1), "kernel:", k.V);
