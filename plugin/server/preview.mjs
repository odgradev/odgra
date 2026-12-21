// Shows web servers running in worlds. All worlds share one address: /?odgra_world=N picks a world and a
// cookie keeps it, so two versions of a site can be opened side by side. With NGROK_AUTHTOKEN the address
// is also public through ngrok, whose free plan has one address per account.
import http from "node:http";
import net from "node:net";
import { need } from "./extras.mjs";

const PICK = "odgra_world";

// The world a request is for: the query first, then the cookie, then the newest.
export function choose(req, worlds) {
  const u = new URL(req.url, "http://x"),
    q = u.searchParams.get(PICK),
    c = /(?:^|;\s*)odgra_world=(\d+)/.exec(req.headers.cookie || "")?.[1],
    ids = [...worlds.keys()];
  const id = [q, c].map(Number).find((x) => worlds.has(x)) ?? ids.at(-1);
  if (q !== null) {
    u.searchParams.delete(PICK);
    return { id, redirect: u.pathname + (u.search || "") };
  }
  return { id };
}

export class Router {
  constructor() {
    this.worlds = new Map(); // world id -> http://127.0.0.1:port
    this.server = null;
    this.public = null;
  }
  async start() {
    if (this.server) return;
    this.server = http.createServer((req, res) => {
      const { id, redirect } = choose(req, this.worlds);
      if (id === undefined) return res.writeHead(404).end("no world is shown\n");
      if (redirect)
        return res
          .writeHead(302, {
            Location: redirect,
            "Set-Cookie": `${PICK}=${id}; Path=/; SameSite=Lax`,
          })
          .end();
      const to = new URL(this.worlds.get(id)),
        up = http.request(
          {
            host: to.hostname,
            port: to.port,
            method: req.method,
            path: req.url,
            headers: { ...req.headers, host: `localhost:${to.port}` },
          },
          (r) => {
            res.writeHead(r.statusCode, r.headers);
            r.pipe(res);
          },
        );
      up.on("error", (e) => res.writeHead(502).end(`world ${id} does not answer: ${e.message}\n`));
      req.pipe(up);
    });
    // Websockets, for the live reload of dev servers.
    this.server.on("upgrade", (req, sock, head) => {
      const { id } = choose(req, this.worlds);
      if (id === undefined) return sock.destroy();
      const to = new URL(this.worlds.get(id)),
        up = net.connect(+to.port, to.hostname, () => {
          up.write(
            `${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers)
              .map(([k, v]) => `${k}: ${k === "host" ? `localhost:${to.port}` : v}`)
              .join("\r\n")}\r\n\r\n`,
          );
          up.write(head);
          sock.pipe(up).pipe(sock);
        });
      up.on("error", () => sock.destroy());
      sock.on("error", () => up.destroy());
    });
    await new Promise((r) => this.server.listen(0, "127.0.0.1", r));
    this.local = `http://127.0.0.1:${this.server.address().port}`;
  }
  // The public address, once. Null without a token.
  async publish(token = process.env.NGROK_AUTHTOKEN) {
    if (this.public || !token) return this.public;
    const ngrok = need("@ngrok/ngrok", "A public preview");
    this.listener = await ngrok.forward({ addr: this.server.address().port, authtoken: token });
    return (this.public = this.listener.url());
  }
  add(id, url) {
    this.worlds.set(id, url);
  }
  remove(id) {
    this.worlds.delete(id);
  }
  async close() {
    await this.listener?.close?.().catch(() => {});
    this.server?.closeAllConnections?.();
    await new Promise((r) => (this.server ? this.server.close(r) : r()));
    this.server = null;
  }
}
