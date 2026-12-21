import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import puppeteer from "puppeteer-core";
const T = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".html": "text/html",
  ".wasm": "application/wasm",
  ".json": "application/json",
};
// Static server for building the VM and testing the engine. `extra` maps more paths to local files.
export async function serve(extra = {}) {
  const s = http.createServer((q, r) => {
    const u = q.url.split("?")[0],
      f = extra[u] || path.join("public", path.normalize(u));
    const H = {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    };
    if (u === "/favicon.ico") return r.writeHead(204, H).end();
    if (u === "/blank.html")
      return r.writeHead(200, { ...H, "Content-Type": "text/html" }).end("<!doctype html>");
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) return r.writeHead(404, H).end();
    r.writeHead(200, { ...H, "Content-Type": T[path.extname(f)] || "application/octet-stream" });
    fs.createReadStream(f).pipe(r);
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${s.address().port}`, close: () => s.close() };
}
export async function chrome(url) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-"));
  const b = await puppeteer.launch({
    executablePath: process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe",
    headless: true,
    userDataDir: dir,
    protocolTimeout: 170000,
  });
  const page = await b.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));
  page.on("console", (m) => m.type() === "error" && console.log("console", m.text()));
  await page.goto(url);
  return {
    page,
    browser: b,
    close: async () => {
      await b.close();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    },
  };
}
