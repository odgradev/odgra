#!/usr/bin/env node
// The command line: `odgra mcp` starts the MCP server for any editor, the other commands run one task
// on the project in the current folder and print the report. Arguments follow the tool schemas in tools.mjs.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { T, valid, FOUND, version } from "./tools.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// For each command: the argument the first word fills, and the machine it runs on unless --machine says otherwise.
const TASKS = {
  flaky: { first: "command", on: "laptop", project: true },
  culprit: { first: "check", on: "laptop", project: true },
  audit: { first: "packages", on: "laptop", project: true },
  upgrade: { first: "check", on: "laptop", project: true },
  runtime: { first: "check", on: "laptop", project: true },
  ci: { first: "run", on: "laptop", project: true },
  race: { first: "check", on: "laptop", project: true },
  run: { first: "command", on: "small" },
};
const HELP = `odgra: computers that fork

  odgra mcp                       start the MCP server, for Cursor, VS Code, Claude Desktop and other editors
  odgra flaky "npm test"          run the tests many times at once and name the tests that pass only sometimes
  odgra culprit "npm test"        find the dependency update that broke the project (--before <git revision>)
  odgra audit [package ...]       install packages in a throwaway copy and report what the install touched
  odgra upgrade ["npm test"]      fix vulnerable and outdated packages, judged by your own tests
  odgra runtime ["npm test"]      try the project on newer Node or Python versions
  odgra ci [run link]             replay the latest failed GitHub Actions run of this branch in a world
  odgra ci --fix [--pr]           ... then try fixes in worlds and keep the one that passes (draft PR with --pr)
  odgra race "npm test"           ask every model for a fix at once, run each in its own world; the check picks the winner
  odgra run "uname -a"            run one command in the small emulated Linux machine
  odgra machine install|remove|status   set up the full-speed laptop machine (Windows with WSL 2, or Linux as root)

Options are the tool arguments: --runs 16, --seconds 300, --folder app, --packages a,b, --machine laptop|cloud|small.
Project commands copy the current folder into a private world first; your files are never changed.
Reference: https://odgra.dev/docs`;

export function parse(name, argv) {
  const t = TASKS[name],
    props = T[name][1].properties,
    a = {};
  let machine = t.on;
  const set = (k, v) => {
    const s = props[k];
    if (!s) throw Error(`--${k} is not an option of ${name}`);
    if (s.type === "integer") {
      if (!/^\d+$/.test(v)) throw Error(`--${k} must be a whole number`);
      a[k] = +v;
    } else if (s.type === "boolean") a[k] = v !== "false";
    else if (s.type === "array") a[k] = [...(a[k] || []), ...v.split(",").filter(Boolean)];
    else a[k] = v;
  };
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([a-z_]+)(?:=(.*))?$/);
    if (!m) {
      words.push(argv[i]);
      continue;
    }
    const k = m[1],
      v = m[2] ?? (props[k]?.type === "boolean" ? "true" : argv[++i]);
    if (v === undefined) throw Error(`--${k} needs a value`);
    if (k === "machine") {
      if (!["small", "laptop", "cloud"].includes(v))
        throw Error("--machine must be small, laptop or cloud");
      machine = v;
    } else set(k, v);
  }
  if (words.length) {
    if (props[t.first].type === "array") a[t.first] = [...(a[t.first] || []), ...words];
    else a[t.first] = words.join(" ");
  }
  for (const k of T[name][1].required || [])
    if (a[k] === undefined)
      throw Error(`${name} needs ${k === t.first ? "a " + k : "--" + k}. Run odgra help`);
  valid(T[name][1], a);
  return { args: a, machine };
}

async function task(name, argv) {
  const { args, machine } = parse(name, argv);
  const { Session } = await import("./session.mjs");
  let engine = null,
    s;
  if (machine === "small") s = new Session();
  else {
    const { LaptopOdgra } = await import("./laptop-engine.mjs"),
      { CloudOdgra } = await import("./cloud-engine.mjs");
    engine = machine === "cloud" ? new CloudOdgra() : new LaptopOdgra();
    await engine.load();
    s = new Session({ laptop: engine });
  }
  try {
    if (TASKS[name].project) console.error(await s.put({ files: ["."], project: process.cwd() }));
    const report = await s[name](args);
    console.log(report);
    if (FOUND[name]?.test(report)) process.exitCode = 1;
  } finally {
    await s.closePreviews?.().catch(() => {});
    await engine?.close();
  }
}

async function main(argv) {
  const [name, ...rest] = argv;
  if (!name || name === "help" || name === "--help" || name === "-h") return console.log(HELP);
  if (name === "--version" || name === "-v") return console.log(version());
  if (name === "mcp") return import("./mcp.mjs");
  if (name === "machine") {
    const r = spawnSync(process.execPath, [path.join(here, "../laptop/machine.mjs"), ...rest], {
      stdio: "inherit",
    });
    process.exitCode = r.status ?? 1;
    return;
  }
  if (!TASKS[name]) throw Error(`unknown command "${name}". Run odgra help`);
  await task(name, rest);
  // The emulator keeps worker threads alive: leave once the report is written.
  await new Promise((ok) => process.stdout.write("", ok));
  process.exit(process.exitCode ?? 0);
}

// npm links the command to this file, so compare real paths
if (
  process.argv[1] &&
  fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1])
)
  main(process.argv.slice(2)).catch((e) => {
    console.error("odgra: " + e.message);
    process.exitCode = 1;
  });
