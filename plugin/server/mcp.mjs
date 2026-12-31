#!/usr/bin/env node
// Dependency-free MCP server over stdio. stdout belongs to the protocol.
import { createInterface } from "node:readline";
console.log = console.info = console.debug = (...a) => console.error(...a);
const str = (description) => ({ type: "string", description }),
  num = (description) => ({ type: "integer", description }),
  yes = (description) => ({ type: "boolean", description });
const arr = (items, description, x) => ({ type: "array", items, description, ...x }),
  obj = (properties, required = []) => ({
    type: "object",
    properties,
    required,
    additionalProperties: false,
  });
const project = str("Absolute path of the project folder. Codex must pass it the first time.");
const safe = { destructiveHint: false, openWorldHint: false };
const T = {
  machine: [
    "Choose the computer that the other tools use. small (default): an emulator with Python 3.14 and busybox, no internet, programs and memory can be rewound. laptop: full speed Ubuntu with internet, git, Node 22, npm, Python 3.14 with pip, and a C compiler, for whole projects and real test suites. Its copies include the whole disk but not running programs. cloud: the same kind of computer on Modal, for when this one is busy or has no WSL: Debian with Node 22, Python 3.11, git and a compiler, copies in under a second after a few seconds of saving; it needs the user's Modal account (MODAL_TOKEN_ID and MODAL_TOKEN_SECRET) and the project is uploaded there. Each keeps its own worlds, and switching loses nothing.",
    obj(
      {
        kind: {
          type: "string",
          enum: ["small", "laptop", "cloud"],
          description: "small, laptop or cloud",
        },
      },
      ["kind"],
    ),
    safe,
  ],
  put: [
    "Copy project files or folders into /work of the Odgra computer, a small private Linux machine with Python 3.14 and busybox. It has no internet, git, node or pip packages; for those choose the laptop machine first, where . copies the whole project except what git ignores. Secret files such as .env are never copied.",
    obj(
      {
        files: arr(str("Path relative to the project"), "Files or folders", { minItems: 1 }),
        project,
      },
      ["files"],
    ),
    { readOnlyHint: true },
  ],
  run: [
    "Run a shell command in the Odgra computer. It cannot touch the real machine. Every command becomes a numbered world you can rewind to. Working folder and exported variables carry over.",
    obj(
      {
        command: str("Shell command"),
        seconds: num("Time limit, default 60, at most 240, or 540 on the laptop machine"),
      },
      ["command"],
    ),
    safe,
  ],
  fork: [
    "Split the computer into up to 8 copies and try a different approach in each at the same time, then run the same check in all. Use it when several fixes, algorithms or settings are plausible, or before a destructive command.",
    obj(
      {
        tries: arr(
          obj(
            {
              name: str("Short name"),
              command: str("Shell command for this copy"),
              files: {
                type: "object",
                additionalProperties: { type: "string" },
                description: "Files to write in this copy: path under /work to full content",
              },
            },
            ["name"],
          ),
          "One entry per copy",
          { minItems: 1, maxItems: 8 },
        ),
        check: str("Shell command run in every copy afterwards. Exit code 0 means it passed."),
        seconds: num("Time limit per command, default 60"),
      },
      ["tries"],
    ),
    safe,
  ],
  rewind: [
    "Go back to an earlier world: files, processes and memory return to that moment. Without a number it undoes the last step. Also shows the tree of worlds.",
    obj({ world: num("World number") }),
    safe,
  ],
  compare: [
    "Show how the files and output of two worlds differ.",
    obj({ a: num("World number"), b: num("World number") }, ["a", "b"]),
    { readOnlyHint: true },
  ],
  merge: [
    "Join two worlds that split earlier: the file changes of both, on top of each other. If both changed the same lines, every way to settle it (both in either order, or one of them) is built in its own copy and your check decides. Use it when two tries are each right about something different.",
    obj(
      {
        a: num(
          "World to continue from, default the current one. Its running programs are kept on the small computer",
        ),
        b: num("World whose file changes are added"),
        check: str(
          "Shell command that exits with 0 only when the joined result is right. Strongly recommended",
        ),
        resolve: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Your own full content for files that conflict: path under /work to content",
        },
        seconds: num("Time limit for the check, default 60"),
      },
      ["b"],
    ),
    safe,
  ],
  keep: [
    "Continue in the chosen world. With `save`, also write those files from /work back into the real project. It refuses if a project file changed since it was copied in.",
    obj(
      {
        world: num("World number"),
        save: arr(str("Path relative to /work and the project"), "Files to write into the project"),
        overwrite: yes("Only when the user agreed to overwrite newer changes"),
        project,
      },
      ["world"],
    ),
    { destructiveHint: true, openWorldHint: false },
  ],
  check: [
    "Check finished Python code by racing it against independent versions of the same functions on hundreds of generated inputs. Finds wrong answers, crashes, hangs, changed arguments, answers that depend on earlier calls, and slowness. The independent versions must be written from the task description alone, without seeing the code. No tests needed.",
    obj(
      {
        file: str("Python file to check, relative to the project"),
        calls: arr(
          str('Call with literal arguments, for example total([1, 2], "eur")'),
          "10 to 20 valid example calls of public top-level functions, without expected results",
          { minItems: 1, maxItems: 40 },
        ),
        rivals: arr(
          obj({ name: str("Short name"), code: str("Complete replacement for the file") }, [
            "code",
          ]),
          "2 to 5 complete versions you or subagents wrote from the task alone, each with a different method. Required: without them wrong answers cannot be found.",
          { minItems: 2, maxItems: 5 },
        ),
        support: arr(str("Path"), "Other project files it imports"),
        project,
      },
      ["file", "calls", "rivals"],
    ),
    { readOnlyHint: true },
  ],
  storm: [
    "Run a command on its worst day: killed after each file change and restarted, disk full, read-only folder, missing, cut or Windows-edited data file, 29 February, after 2038. Every day is a separate copy of the current world. Reports lost data, false success and crashes. Use it before relying on a script that writes files or handles dates. It runs the command dozens of times, so keep the data small.",
    obj(
      {
        command: str("Shell command, run in /work"),
        seconds: num("Time limit for one run, default 20"),
      },
      ["command"],
    ),
    safe,
  ],
  blame: [
    "Find which earlier step broke something. Runs a check in copies of earlier worlds and names the first step where it fails, with the changed files. Use it when something worked before and does not now.",
    obj(
      {
        check: str("Shell command that exits with 0 only when things are right"),
        seconds: num("Time limit per run, default 60"),
      },
      ["check"],
    ),
    safe,
  ],
  flaky: [
    "Find flaky tests. Runs the test command many times at once in separate copies of the current world, each with its own PYTHONHASHSEED and time zone, and names the tests that pass in some runs and fail in others, with their error and how to repeat a failing run. Tells tests that depend on the time zone apart from those that fail by chance, and runs flaky pytest tests on their own to tell shared state from randomness. Reads pytest, unittest -v, node --test, jest and vitest; for other runners it compares exit codes. Changes nothing.",
    obj(
      {
        command: str("Shell command that runs the tests, e.g. python3 -m pytest -q"),
        runs: num("How many times, 4 to 40, default 12"),
        seconds: num("Time limit per run, default 60"),
      },
      ["command"],
    ),
    safe,
  ],
  audit: [
    "Watch what installing packages does, before they reach the real computer. Installs the project's packages (npm, pip, Cargo, Go modules, Bundler or Composer), or the packages named, in a throwaway copy with fake secrets planted (SSH, cloud and registry keys, tokens, wallets, a browser's saved logins, a .env file), and reports every planted secret that was opened, files written where code runs on its own (shell startup files, cron, PATH folders), programs that download or open shells, hosts reached beyond the registries and checked against threat feeds, and every install script, build script, native extension or plugin. The package manager must be installed in the world (apt-get for cargo, golang-go, ruby-bundler or composer). Needs the laptop or cloud machine; hosts are seen on the laptop machine only. Changes no world.",
    obj(
      {
        packages: arr(
          str(
            "A package with its version, e.g. left-pad@1.3.0, six==1.16.0, serde@1.0.200, github.com/google/uuid@v1.6.0, rack@3.1.0 or monolog/monolog@3.7.0",
          ),
          "Packages to try instead of the project's own",
        ),
        kind: {
          type: "string",
          enum: ["npm", "pip", "cargo", "go", "bundler", "composer"],
          description:
            "The package manager, when the folder has several or the packages are not npm ones",
        },
        folder: str("Folder of the project inside /work, if not the top"),
        seconds: num("Time limit for the install, default 300"),
      },
      [],
    ),
    safe,
  ],
  culprit: [
    "Find which dependency update broke the project. Compares the lock file of the current world (package-lock.json, pinned requirements.txt, Cargo.lock, go.mod, Gemfile.lock or composer.lock) with an earlier version (a git revision of the project, HEAD by default, or a world), then installs the new set with some packages held back at their old versions in many worlds at once and lets the check decide, until the update or the few updates that break it together are named. Leaves a world with every other update, ready to keep. Needs the laptop or cloud machine.",
    obj(
      {
        check: str("Shell command that exits with 0 only when the project works, e.g. npm test"),
        before: str(
          "Where the old packages are: a git revision of the project such as HEAD or main~1, or a world number. Default HEAD",
        ),
        folder: str("Folder of the project inside /work, if not the top"),
        kind: {
          type: "string",
          enum: ["npm", "pip", "cargo", "go", "bundler", "composer"],
          description: "The package manager, when the folder has several lock files",
        },
        seconds: num("Time limit per check, default 120"),
      },
      ["check"],
    ),
    safe,
  ],
  pr: [
    "Open a GitHub pull request with files of a world, on a new branch, with the steps that led to the world as evidence. The project on this computer and its git history are not touched. Refuses when the files hold what looks like keys or passwords: they are checked by key shapes here and sent to GitGuardian through the Odgra server (ODGRA_URL) first. Uses GITHUB_TOKEN, or the token of gh. Only when the user asked for a pull request.",
    obj(
      {
        world: num("World number"),
        files: arr(str("Path relative to /work and the repository"), "Files to propose", {
          minItems: 1,
          maxItems: 100,
        }),
        title: str("Title of the pull request and of its commit"),
        body: str("What changed and why, in a few sentences"),
        repo: str("owner/name, default the GitHub remote origin of the project"),
        base: str("Branch to merge into, default the default branch"),
        draft: yes("Open it as a draft"),
        project,
      },
      ["world", "files", "title"],
    ),
    { destructiveHint: false, openWorldHint: true },
  ],
  incident: [
    "Turn a crash reported to Sentry into a test that fails the same way: reads the latest event of the issue, finds the function of the project that raised, and writes test_sentry_<issue>.py calling it with the arguments Sentry recorded, then runs it in a new world. Python only. Put the project in first. Reads from Sentry with SENTRY_AUTH_TOKEN; without an issue, takes the latest unresolved one of SENTRY_ORG and SENTRY_PROJECT.",
    obj({
      issue: str("Link to the Sentry issue, or its number"),
      seconds: num("Time limit for the test, default 60"),
    }),
    { destructiveHint: false, openWorldHint: true },
  ],
  preview: [
    "Start a web server in a copy of a world and give an address to open it in the browser, so the user can look at a version before keeping it. Several worlds can be shown at once and compared. On the laptop machine the address works on this computer only, unless share is set and NGROK_AUTHTOKEN is set, which makes it public through ngrok. On the cloud machine the address is always public but hard to guess.",
    obj(
      {
        world: num("World number, default the current one"),
        command: str(
          "Command that starts the server, for example npm run dev. HOST and PORT are set for it",
        ),
        port: num("Port the server listens on"),
        share: yes(
          "Also make it public through ngrok. Only when the user asked for a link for others",
        ),
        stop: yes("Stop showing this world"),
      },
      [],
    ),
    { destructiveHint: false, openWorldHint: true },
  ],
  upgrade: [
    "Find installed npm or pip packages with known vulnerabilities, try the fixes in separate worlds, and keep only versions that pass the project's own tests. Names the upgrade that breaks the project, and says when the tests never touch an upgraded package. Ranks holes attacked in the wild (CISA KEV) and with public exploits first, stops before installing known malware or code Socket finds hostile, and traces the new versions to their source (signed provenance, OpenSSF Scorecard, VirusTotal). Needs the laptop machine and the project in /work. Sends names and versions of public packages and CVE ids to OSV.dev, deps.dev, FIRST.org and the Odgra server (ODGRA_URL), which asks CISA, NVD, Vulners, Socket, VirusTotal and MalwareBazaar; without the server they are asked directly.",
    obj({
      check: str(
        "Shell command that runs the project's tests, started in the folder. Exit code 0 means they pass. Without it the vulnerabilities are only listed",
      ),
      folder: str("Folder under /work with package.json or requirements.txt, default /work"),
      kind: { type: "string", enum: ["npm", "pip"], description: "Only if the folder has both" },
      packages: arr(str("Package name"), "Fix only these packages"),
      seconds: num("Time limit for one run of the check, default 120, at most 240"),
    }),
    { destructiveHint: false, openWorldHint: true },
  ],
  runtime: [
    "Move a project to a newer Node or Python. Tells when the version it uses loses security support, runs the project's own tests on that version and every newer supported one in separate worlds, names the newest that works, and updates the files that name the version (.nvmrc, .python-version, Dockerfile, workflows and others). Needs the laptop machine and the project in /work. Downloads official builds and looks up public package names on OSV.dev.",
    obj({
      check: str(
        "Shell command that runs the project's tests, started in the folder. Exit code 0 means they pass. Without it only the support dates are given",
      ),
      folder: str("Folder under /work with the project, default /work"),
      kind: {
        type: "string",
        enum: ["node", "python"],
        description: "Only if the folder has both",
      },
      from: str("Version in use now, if no file names it, for example 18 or 3.9"),
      to: str("Try only this version, for example 24 or 3.13"),
      seconds: num("Time limit for one run of the check, default 120, at most 240"),
    }),
    { destructiveHint: false, openWorldHint: true },
  ],
  share: [
    "Upload the current computer as an encrypted link that opens it in a browser, still running. This publishes it: call it only when the user asked for a link. It stops if it finds secrets.",
    obj({
      title: str("Title"),
      allow_secrets: yes(
        "Only when the user explicitly agreed to share the secrets that were found",
      ),
    }),
    { destructiveHint: false, openWorldHint: true },
  ],
  unshare: [
    "Delete a link created with share.",
    obj({ id: str("Link id") }, ["id"]),
    { destructiveHint: true, openWorldHint: true },
  ],
};
function valid(s, v, p = "input") {
  if (s.type === "object") {
    if (!v || typeof v !== "object" || Array.isArray(v)) throw Error(`${p} must be an object`);
    for (const k of s.required || []) if (v[k] === undefined) throw Error(`${p}.${k} is required`);
    for (const k in v) {
      const q = Object.hasOwn(s.properties || {}, k) ? s.properties[k] : s.additionalProperties;
      if (!q) throw Error(`${p}.${k} is not known`);
      valid(q, v[k], `${p}.${k}`);
    }
  } else if (s.type === "array") {
    const a = s.minItems || 0,
      b = s.maxItems || 200;
    if (!Array.isArray(v) || v.length < a || v.length > b)
      throw Error(`${p} must be a list of ${a} to ${b} items`);
    v.forEach((x, i) => valid(s.items, x, `${p}[${i}]`));
  } else if (s.enum) {
    if (!s.enum.includes(v)) throw Error(`${p} must be ${s.enum.join(" or ")}`);
  } else if (s.type === "integer" ? !Number.isInteger(v) || v < 0 : typeof v !== s.type)
    throw Error(`${p} must be ${s.type}`);
}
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
    return { content: [{ type: "text", text: await session[name](a) }] };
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
        serverInfo: { name: "odgra", version: "0.1.1" },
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
