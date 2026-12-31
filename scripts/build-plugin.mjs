// Assembles the installable plugin for Claude Code and Codex in build/plugin. Uploads nothing.
// npm run plugin:release also zips it and updates .claude-plugin/marketplace.json.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
  "A private Linux computer your agent can split, rewind and compare. It checks finished code, finds flaky tests and the update that broke a build, and watches what package installs do.";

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

// The npm package: the same server, engine and machine, with the command line as its bin.
// Published by hand from build/npm.
const NPM = "build/npm/";
fs.rmSync(NPM, { recursive: true, force: true });
for (const d of ["server", "engine-root", "laptop", "skills"])
  fs.cpSync(PLUGIN + d, NPM + d, { recursive: true });
fs.copyFileSync("LICENSE", NPM + "LICENSE");
fs.copyFileSync("NOTICE.md", NPM + "NOTICE.md");
fs.copyFileSync("plugin/NPM.md", NPM + "README.md");
json(NPM + "package.json", {
  name: "@odgra/odgra",
  version,
  description:
    "Computers that fork: a private Linux computer your coding agent can split, rewind and compare. MCP server and command line.",
  keywords: [
    "mcp",
    "mcp-server",
    "sandbox",
    "coding-agent",
    "linux",
    "fork",
    "flaky-tests",
    "supply-chain",
  ],
  homepage: "https://odgra.dev",
  repository: { type: "git", url: "git+https://github.com/odgradev/odgra.git" },
  bugs: "https://github.com/odgradev/odgra/issues",
  license: "MIT",
  type: "module",
  bin: { odgra: "server/cli.mjs" },
  publishConfig: { access: "public" },
  engines: { node: ">=22" },
});
console.log("npm package ready in", NPM);

// With --release: zip the plugin for a GitHub release, and point the marketplace at the
// repository root to it, so `claude plugin marketplace add odgradev/odgra` installs it.
if (process.argv.includes("--release")) {
  const zip = path.resolve(`build/odgra-plugin-${version}.zip`),
    names = fs.readdirSync(PLUGIN);
  fs.rmSync(zip, { force: true });
  const made =
    process.platform === "linux"
      ? spawnSync("zip", ["-qrX", zip, ...names], { cwd: PLUGIN, stdio: "inherit" })
      : // bsdtar writes zip files; on Windows the one in System32, not one from Git or MSYS.
        spawnSync(
          process.platform === "win32" ? `${process.env.SystemRoot}\\System32\\tar.exe` : "tar",
          ["-a", "-cf", path.relative(PLUGIN, zip), ...names],
          { cwd: PLUGIN, stdio: "inherit" },
        );
  if (made.status !== 0) throw Error("could not make " + zip);
  const sha256 = createHash("sha256").update(fs.readFileSync(zip)).digest("hex"),
    url = `https://github.com/odgradev/odgra/releases/download/v${version}/odgra-plugin-${version}.zip`;
  json(".claude-plugin/marketplace.json", {
    name: "odgra",
    owner: { name: "Odgra" },
    description,
    plugins: [{ name: "odgra", description, version, source: { source: "archive", url, sha256 } }],
  });
  console.log(`${zip}: ${(fs.statSync(zip).size / 2 ** 20).toFixed(1)} MB, sha256 ${sha256}`);
  console.log(`upload it as an asset of the release v${version}`);
}
