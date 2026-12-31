// look on the laptop machine: three worlds serve a page, two the same and one with a broken layout. The
// screenshots come from the Chrome or Edge on this computer, and only the broken one may differ.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { installed } from "../laptop/machine.mjs";
import { chrome, png } from "../plugin/server/look.mjs";

if (!installed() || !chrome()) {
  console.log("look: skipped, it needs the laptop machine and Chrome or Edge");
  process.exit(0);
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-look-"));
fs.writeFileSync(
  path.join(dir, "server.js"),
  `const css = require("fs").readFileSync(__dirname + "/site.css", "utf8");
require("http").createServer((q, r) => r.end(\`<!doctype html><style>\${css}</style><header>Shop</header><main><div class="card">Plan</div><div class="card">Pro</div></main>\`)).listen(+process.env.PORT, process.env.HOST);
`,
);
fs.writeFileSync(
  path.join(dir, "site.css"),
  "body{margin:0;font:20px sans-serif}header{background:#222;color:#fff;padding:20px}main{display:flex;gap:20px;padding:20px}.card{flex:1;height:300px;background:#4a7}\n",
);
const { LaptopOdgra } = await import("../plugin/server/laptop-engine.mjs"),
  { Session } = await import("../plugin/server/session.mjs"),
  og = new LaptopOdgra(),
  s = new Session({ laptop: og });
try {
  await s.put({ files: ["."], project: dir });
  const a = s.at;
  const { n: same } = await s.step("touch", (w) => s.exec(w, "echo >> server.js"));
  s.at = a;
  const { n: bad } = await s.step("break the layout", (w) =>
    s.exec(w, "sed -i 's/display:flex/display:block/' site.css"),
  );
  for (const w of [a, same.id, bad.id])
    await s.preview({ world: w, command: "node server.js", port: 3000 });
  const r = await s.look({});
  console.log(r.text);
  assert.equal(r.images.length, 3);
  assert.match(r.text, new RegExp(`World ${same.id}: looks exactly the same`));
  const d = +new RegExp(`World ${bad.id}: differs in ([\\d.]+)%`).exec(r.text)?.[1];
  assert.ok(d > 5, "the broken layout differs");
  const p = png(Buffer.from(r.images[0].data, "base64"));
  assert.deepEqual([p.width, p.height], [1280, 800]);
  const phone = await s.look({ worlds: [a], width: 390, height: 844 });
  assert.equal(png(Buffer.from(phone.images[0].data, "base64")).width, 390);
  await assert.rejects(s.look({ worlds: [999] }), /not shown/);
  await assert.rejects(s.look({ path: "javascript:alert(1)" }), /path must/);
  console.log("look: all passed");
} finally {
  await s.closePreviews();
  await og.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
