// Assembles the installable plugin for Claude Code and Codex in build/plugin. Uploads nothing.
import fs from "node:fs";
const OUT = "build/plugin/";
const PLUGIN = OUT + "plugins/odgra/";
const ENGINE = [
  "snapshot",
  "world",
  "odgra",
  "mutate",
  "diff",
  "share",
  "arena",
  "storm",
  "blame",
  "files",
  "merge",
];
const EMULATOR = ["libv86.mjs", "v86.wasm", "seabios.bin", "vgabios.bin", "LICENSE-v86.txt"];
const { version } = JSON.parse(fs.readFileSync("package.json", "utf8"));
const description =
  "A private Linux computer your agent can split, rewind and compare. It also checks finished Python code.";

const json = (file, value) => {
  fs.mkdirSync(file.replace(/[^/]*$/, ""), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
};
fs.rmSync(OUT, { recursive: true, force: true });

// Claude Code
json(OUT + ".claude-plugin/marketplace.json", {
  name: "odgra",
  owner: { name: "Odgra" },
  description,
  plugins: [{ name: "odgra", source: "./plugins/odgra", description }],
});
json(PLUGIN + ".claude-plugin/plugin.json", {
  name: "odgra",
  version,
  description,
  author: { name: "Odgra" },
});
json(PLUGIN + ".mcp.json", {
  mcpServers: {
    odgra: {
      command: "node",
      args: ["${CLAUDE_PLUGIN_ROOT}/server/mcp.mjs"],
      timeout: 600000,
    },
  },
});

// Codex
json(OUT + ".agents/plugins/marketplace.json", {
  name: "odgra",
  interface: { displayName: "Odgra" },
  plugins: [
    {
      name: "odgra",
      source: { source: "local", path: "./plugins/odgra" },
      policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
      category: "Developer Tools",
    },
  ],
});
json(PLUGIN + ".codex-plugin/plugin.json", {
  name: "odgra",
  version,
  description,
  skills: "./skills/",
  mcpServers: "./codex.mcp.json",
});
json(PLUGIN + "codex.mcp.json", {
  mcpServers: {
    odgra: {
      type: "stdio",
      command: "node",
      args: ["./server/mcp.mjs"],
      cwd: ".",
      startup_timeout_sec: 20,
      tool_timeout_sec: 600,
    },
  },
});

// Shared by both
const copy = (from, to) => {
  fs.mkdirSync((PLUGIN + to).replace(/[^/]*$/, ""), { recursive: true });
  fs.copyFileSync(from, PLUGIN + to);
};
copy("LICENSE", "LICENSE");
copy("plugin/README.md", "README.md");
copy("plugin/SKILL.md", "skills/odgra/SKILL.md");
fs.cpSync("plugin/server", PLUGIN + "server", { recursive: true });
for (const f of ["keeper.py", "setup.sh", "machine.mjs"]) copy("laptop/" + f, "laptop/" + f);
json(PLUGIN + "engine-root/package.json", { type: "module" });
for (const f of ENGINE) copy(`public/engine/${f}.js`, `engine-root/engine/${f}.js`);
const base = JSON.parse(fs.readFileSync("public/vm/base.json", "utf8"));
for (const f of ["base.json", `base-${base.id}.json`, ...base.parts, ...EMULATOR])
  copy("public/vm/" + f, "engine-root/vm/" + f);
console.log("plugin ready in", OUT, "with VM", base.id);
