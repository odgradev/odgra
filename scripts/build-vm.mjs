// Boots Linux once, warms up Python and saves the base snapshot every world is forked from.
// Run build-image first. --keep leaves older base snapshots in place.
import { serve, chrome } from "./browser.mjs";
import fs from "node:fs";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
const versions = JSON.parse(fs.readFileSync("build/versions.json", "utf8"));
const s = await serve({
    "/k": "build/vmlinuz",
    "/i": "build/initrd.cpio",
    "/runner.py": "guest/runner.py",
    "/life.py": "guest/life.py",
  }),
  c = await chrome(s.url + "/blank.html");
try {
  const chunks = [];
  await c.page.exposeFunction("sink", (b64) => {
    chunks.push(Buffer.from(b64, "base64"));
  });
  const info = await c.page.evaluate(async () => {
    const w = new Worker("/engine/world.js", { type: "module" }),
      p = new Map();
    let n = 0;
    w.onmessage = ({ data: d }) => {
      const q = p.get(d.id);
      if (!q) return;
      p.delete(d.id);
      d.e ? q.no(Error(d.e)) : q.ok(d.r);
    };
    const call = (op, args) =>
        new Promise((ok, no) => {
          p.set(++n, { ok, no });
          w.postMessage({ id: n, op, args });
        }),
      sh = (cmd) => call("sh", { cmd });
    await call("boot", {
      kernel: "/k",
      initrd: "/i",
      cmdline:
        "console=ttyS0 quiet mitigations=off tsc=reliable random.trust_cpu=on rootfstype=ramfs",
    });
    await sh(
      "mkdir -p /odgra; mkfifo /odgra/in /odgra/out /odgra/lctl; python3 -c 'import traceback,unittest,json,dataclasses,tokenize,ast'",
    );
    const src = await (await fetch("/runner.py")).text(),
      b = btoa(unescape(encodeURIComponent(src)))
        .match(/.{1,1000}/g)
        .join("\n");
    await sh(`base64 -d > /odgra/runner.py <<'XX'\n${b}\nXX`);
    await sh("(setsid python3 /odgra/runner.py >/odgra/err 2>&1 &)");
    const ls = btoa(unescape(encodeURIComponent(await (await fetch("/life.py")).text())))
      .match(/.{1,1000}/g)
      .join("\n");
    await sh(`base64 -d > /odgra/life.py <<'XX'\n${ls}\nXX`);
    await sh("(setsid python3 /odgra/life.py >/odgra/lerr 2>&1 &)");
    await sh("sleep 4; test -s /odgra/life.pid");
    await call("write", {
      files: {
        "t.py":
          "import pytest\ndef test_a(): assert 1 + 1 == 2\ndef test_b(): assert [1, 2] == [2, 1]\ndef test_c():\n    with pytest.raises(ValueError): int('x')\n",
      },
    });
    const r = [];
    for (let i = 0; i < 3; i++) r.push(await call("test", { test: "t.py" }));
    const err = await sh("cat /odgra/err /odgra/lerr; ps | grep -c 'life.p[y]'");
    await sh(
      "rm -rf /work/* /odgra/log /odgra/load; sync; echo 3 > /proc/sys/vm/drop_caches; dd if=/dev/zero of=/z bs=1M count=42 2>/dev/null; rm -f /z",
    );
    await sh("true");
    const free = await sh("free -m | sed -n 2p"),
      st = new Uint8Array(await call("raw"));
    for (let i = 0; i < st.length; i += 4 << 20) {
      const u = st.subarray(i, i + (4 << 20));
      let t = "";
      for (let k = 0; k < u.length; k += 32768)
        t += String.fromCharCode(...u.subarray(k, k + 32768));
      await sink(btoa(t));
    }
    w.terminate();
    return {
      r: r.map((x) => ({ wall: Math.round(x.wall), t: x.tests.map((y) => [y.name, y.ok, y.ms]) })),
      err: err.out,
      free: free.out,
      len: st.length,
    };
  });
  const raw = Buffer.concat(chunks);
  if (raw.length !== info.len) throw Error("snapshot was cut short");
  const gz = gzipSync(raw, { level: 9 }),
    id = createHash("sha256").update(raw).digest("hex").slice(0, 12),
    PART = 20 << 20,
    parts = [];
  // Shared links only open on the base snapshot they were made with, so use --keep once links exist.
  if (!process.argv.includes("--keep"))
    for (const f of fs.readdirSync("public/vm")) if (/^base-/.test(f)) fs.rmSync("public/vm/" + f);
  for (let i = 0; i * PART < gz.length; i++) {
    const f = `base-${id}.${i}.bin`;
    fs.writeFileSync("public/vm/" + f, gz.subarray(i * PART, (i + 1) * PART));
    parts.push(f);
  }
  for (const f of ["base.json", `base-${id}.json`])
    fs.writeFileSync(
      "public/vm/" + f,
      JSON.stringify({
        id,
        bytes: raw.length,
        gz: gz.length,
        parts,
        ...versions,
      }),
    );
  console.log(JSON.stringify(info));
  console.log(
    "snapshot MB",
    (raw.length / 1048576).toFixed(1),
    "gz MB",
    (gz.length / 1048576).toFixed(1),
    parts,
  );
} finally {
  await c.close();
  s.close();
}
