// The cloud machine on Modal through the packaged plugin: copy in, run, fork, rewind and preview, then
// nothing may be left running. Needs MODAL_TOKEN_ID and MODAL_TOKEN_SECRET and the modal package in
// ~/.odgra/extras. Spends a few cents of Modal credit.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { plugin, key, ok, failed } from "./live-plugin.mjs";
import { need } from "../plugin/server/extras.mjs";

if (!key("MODAL_TOKEN_ID")) {
  console.log("skipped: no MODAL_TOKEN_ID");
  process.exit(0);
}
const env = {
  MODAL_TOKEN_ID: key("MODAL_TOKEN_ID"),
  MODAL_TOKEN_SECRET: key("MODAL_TOKEN_SECRET"),
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-cloud-"));
fs.writeFileSync(
  path.join(dir, "server.js"),
  'const v = require("./version.js");\nrequire("http").createServer((q, r) => r.end("version " + v + "\\n")).listen(+process.env.PORT || 8080, process.env.HOST);\n',
);
fs.writeFileSync(path.join(dir, "version.js"), 'module.exports = "a";\n');
const T = plugin(env),
  t0 = performance.now(),
  s = () => `${((performance.now() - t0) / 1000).toFixed(0)} s`;
try {
  let r = await T("machine", { kind: "cloud" });
  ok("switch to the cloud machine", r.includes("cloud"), r);
  r = await T("put", { files: ["."], project: dir });
  ok("put", r.includes("World 1"), r);
  r = await T("run", { command: "node -v && python3 -V && cat version.js" });
  ok("run", r.includes("v22") && r.includes("Python 3") && r.includes('"a"'), r);
  console.log("      ready after", s());
  r = await T("fork", {
    tries: [
      { name: "b", command: "echo 'module.exports = \"b\";' > version.js" },
      { name: "c", command: "echo 'module.exports = \"c\";' > version.js" },
    ],
    check: 'node -e \'process.exit(require("./version.js") === "c" ? 0 : 1)\'',
  });
  const b = +/World (\d+) "b"/.exec(r)?.[1],
    c = +/World (\d+) "c"/.exec(r)?.[1];
  ok("fork: the check tells the copies apart", /"b": failed/.test(r) && /"c": passed/.test(r), r);
  console.log("      forked after", s());
  r = await T("rewind", { world: b });
  r = await T("run", { command: "cat version.js" });
  ok("rewind", r.includes('"b"'), r);
  r = await T("preview", { world: c, command: "node server.js", port: 8080 });
  const url = /(https:\/\/\S+modal\.host)/.exec(r)?.[1];
  const page = url ? await (await fetch(url)).text() : "";
  ok("preview: a public address of world c", page.trim() === "version c", r + "\n" + page);
  r = await T("preview", { world: c, stop: true });
  ok("preview stop", r.includes("no longer shown"), r);
  console.log("      done after", s());
} finally {
  ok("the process exits by itself", (await T.end()) === 0);
  fs.rmSync(dir, { recursive: true, force: true });
}
// Nothing of this test may keep running, and costing.
Object.assign(process.env, env);
const { ModalClient } = need("modal", "this test"),
  modal = new ModalClient(),
  app = await modal.apps.fromName("odgra"),
  left = [];
for await (const sb of modal.sandboxes.list({ appId: app.appId })) left.push(sb.sandboxId);
ok("no sandbox is left running", left.length === 0, left.join(", "));
modal.close?.();
process.exit(failed() ? 1 : 0);
