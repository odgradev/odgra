#!/usr/bin/env node
// Dependency-free MCP server over stdio. stdout belongs to the protocol.
import { createInterface } from "node:readline";
console.log = console.info = console.debug = (...a) => console.error(...a);
import { T, valid, version } from "./tools.mjs";
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n"),
  VERS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const sessions = {};
let kind = "small",
  chain = Promise.resolve();
async function call({ name, arguments: a = {} }) {
  try {
    if (!Object.hasOwn(T, name)) throw Error(`unknown tool ${name}`);
    valid(T[name][1], a);
    const { Session } = await import("./session.mjs");
    sessions.small ??= new Session();
    if (name === "machine") {
      if (a.kind === "cloud" && !sessions.cloud) {
        const { CloudOdgra } = await import("./cloud-engine.mjs"),
          cloud = new CloudOdgra();
        await cloud.load();
        sessions.cloud = new Session({ laptop: cloud, shared: sessions.small.shared });
      }
      if (a.kind === "laptop" && !sessions.laptop) {
        const { LaptopOdgra } = await import("./laptop-engine.mjs"),
          laptop = new LaptopOdgra();
        await laptop.load();
        sessions.laptop = new Session({ laptop, shared: sessions.small.shared });
      }
      kind = a.kind;
      sessions.small.forget();
      await sessions[kind].ready();
      return {
        content: [
          {
            type: "text",
            text: `The tools now use the ${kind} machine.\n\n${sessions[kind].tree()}`,
          },
        ],
      };
    }
    // The code checker always runs in the emulator.
    const session = name === "check" ? sessions.small : sessions[kind];
    if (name !== "run") session.forget();
    const out = await session[name](a);
    if (typeof out === "string") return { content: [{ type: "text", text: out }] };
    // text with pictures, from look
    return {
      content: [
        { type: "text", text: out.text },
        ...out.images.map(({ data, mimeType }) => ({ type: "image", data, mimeType })),
      ],
    };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: "Error: " + e.message }] };
  }
}
createInterface({ input: process.stdin })
  .on("line", (l) => {
    let m;
    try {
      m = JSON.parse(l);
    } catch {
      return send({ id: null, error: { code: -32700, message: "parse error" } });
    }
    if (m?.id === undefined || !m.method) return;
    const ok = (result) => send({ id: m.id, result });
    if (m.method === "initialize")
      ok({
        protocolVersion: VERS.includes(m.params?.protocolVersion)
          ? m.params.protocolVersion
          : VERS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "odgra", version: version() },
        instructions:
          "Odgra is a private Linux computer that can be split, rewound, compared and joined again. Nothing in it touches the real project until keep is called with save.",
      });
    else if (m.method === "ping") ok({});
    else if (m.method === "tools/list")
      ok({
        tools: Object.entries(T).map(([name, [description, inputSchema, annotations]]) => ({
          name,
          description,
          inputSchema,
          annotations,
        })),
      });
    else if (m.method === "tools/call")
      // one at a time: there is a single current computer
      chain = chain.then(() => call(m.params || {})).then(ok);
    else send({ id: m.id, error: { code: -32601, message: "method not found" } });
  })
  .on("close", () =>
    chain.finally(async () => {
      for (const s of [sessions.laptop, sessions.cloud]) {
        await s?.closePreviews().catch(() => {});
        await s?.og.close();
      }
      process.exit(0);
    }),
  );
