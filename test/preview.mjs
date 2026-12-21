// Previews on the laptop machine through the packaged plugin: two worlds side by side behind one address,
// a server that listens on localhost only, and a public address through ngrok when NGROK_AUTHTOKEN is set.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { plugin, key, ok, failed } from "./live-plugin.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-preview-"));
fs.writeFileSync(
  path.join(dir, "server.js"),
  'const v = require("fs").readFileSync(__dirname + "/version.txt", "utf8").trim();\nrequire("http").createServer((q, r) => r.end("version " + v + "\\n")).listen(+process.env.PORT, process.argv[2] || process.env.HOST);\n',
);
fs.writeFileSync(path.join(dir, "version.txt"), "a\n");
const token = key("NGROK_AUTHTOKEN"),
  T = plugin(token ? { NGROK_AUTHTOKEN: token } : {});
const get = async (url, cookie) => {
  const r = await fetch(url, { redirect: "manual", headers: cookie ? { cookie } : {} });
  return { status: r.status, text: (await r.text()).trim(), cookie: r.headers.get("set-cookie") };
};
try {
  await T("machine", { kind: "laptop" });
  await T("put", { files: ["."], project: dir });
  let r = await T("run", { command: "echo b > version.txt" });
  const b = +/World (\d+)/.exec(r)[1];
  r = await T("run", { command: "echo c > version.txt" });
  const c = +/World (\d+)/.exec(r)[1];
  r = await T("preview", { world: b, command: "node server.js", port: 3000 });
  const local = /(http:\/\/127\.0\.0\.1:\d+)/.exec(r)?.[1];
  const first = local ? await get(local + "/") : {};
  ok("preview on this computer", first.text === "version b", r + "\n" + JSON.stringify(first));
  // listening on 127.0.0.1 inside the world, which only works when the relay connects from inside
  r = await T("preview", { world: c, command: "node server.js 127.0.0.1", port: 3000 });
  ok("a second world, listening on localhost only", r.includes(`?odgra_world=${c}`), r);
  const pick = await get(`${local}/?odgra_world=${b}`);
  ok(
    "?odgra_world picks a world and a cookie keeps it",
    pick.status === 302 &&
      (await get(local + "/", pick.cookie.split(";")[0])).text === "version b" &&
      (await get(local + "/", `odgra_world=${c}`)).text === "version c",
    JSON.stringify(pick),
  );
  if (token) {
    r = await T("preview", { world: c, command: "node server.js", port: 3000, share: true });
    const pub = /Public address: (https:\/\/\S+?)\/\?odgra_world/.exec(r)?.[1];
    const page = pub
      ? await get(`${pub}/`, `odgra_world=${c}`).catch((e) => ({ text: e.message }))
      : {};
    ok(
      "a public address through ngrok",
      page.text === "version c",
      r + "\n" + JSON.stringify(page),
    );
  } else console.log("      no NGROK_AUTHTOKEN: public address not tried");
  r = await T("preview", { world: b, stop: true });
  ok(
    "stop",
    r.includes("no longer shown") && (await get(`${local}/?odgra_world=${b}`)).status === 302,
    r,
  );
  r = await T("preview", { command: "sh -c 'echo broken; exit 3'", port: 3000 });
  ok("a server that does not start is reported", r.startsWith("ERR") && r.includes("broken"), r);
} finally {
  ok("the process exits by itself", (await T.end()) === 0);
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed() ? 1 : 0);
