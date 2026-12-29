// Odgra as a GitHub Action. The runner becomes the laptop machine (ODGRA_HOST_ROOT=1: btrfs worlds, network
// namespaces and the keeper as root through sudo), the repository is put into a world, and one task runs:
// flaky, culprit or audit. The report goes to the job summary and the step outputs.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)),
  env = process.env,
  get = (k) => (env["ODGRA_" + k] || "").trim();

const FOUND = {
  flaky: /^FLAKY |The command itself is flaky/m,
  culprit: /enough for the check to pass|must be held back for the check to pass/,
  audit: /^DANGER/m,
};
const TITLE = {
  flaky: "Flaky tests",
  culprit: "Which dependency update broke it",
  audit: "What installing the packages does",
};

const git = (ws, ...a) => spawnSync("git", ["-C", ws, ...a], { encoding: "utf8" });

// The revision with the old packages: the given one, the base of the pull request, or the commit before.
// Checkouts are shallow by default, so the revision is fetched first.
export function before(ws, given, event) {
  if (given) {
    if (git(ws, "rev-parse", "--verify", "--quiet", given + "^{commit}").status)
      git(ws, "fetch", "--no-tags", "--depth=1", "origin", given);
    return given;
  }
  const base = event?.pull_request?.base?.sha;
  if (base) {
    if (git(ws, "cat-file", "-e", base + "^{commit}").status)
      git(ws, "fetch", "--no-tags", "--depth=1", "origin", base);
    return base;
  }
  if (git(ws, "rev-parse", "--verify", "--quiet", "HEAD~1").status)
    git(ws, "fetch", "--no-tags", "--deepen=1", "origin");
  return "HEAD~1";
}

export function summary(task, report) {
  const fence = "````";
  return `## Odgra: ${TITLE[task]}\n\n${fence}text\n${report}\n${fence}\n`;
}

async function main() {
  const task = get("TASK"),
    ws = env.GITHUB_WORKSPACE || process.cwd();
  if (!FOUND[task]) throw Error(`task must be flaky, culprit or audit, not "${task}"`);
  if (task !== "audit" && !get("COMMAND")) throw Error(`${task} needs a command`);
  env.ODGRA_HOST_ROOT = "1";

  const setup = spawnSync(process.execPath, [path.join(here, "../laptop/machine.mjs"), "install"], {
    stdio: "inherit",
  });
  if (setup.status) throw Error("setting up the machine failed");

  const { LaptopOdgra } = await import("../plugin/server/laptop-engine.mjs"),
    { Session } = await import("../plugin/server/session.mjs"),
    og = new LaptopOdgra(),
    s = new Session({ laptop: og }),
    seconds = +get("SECONDS") || undefined,
    folder = get("FOLDER"),
    kind = get("KIND") || undefined;
  let report;
  try {
    console.log(await s.put({ files: ["."], project: ws }));
    if (task === "flaky")
      report = await s.flaky({
        command: (folder ? `cd ${JSON.stringify(folder)} && ` : "") + get("COMMAND"),
        runs: +get("RUNS") || 12,
        seconds,
      });
    else if (task === "culprit") {
      const event = env.GITHUB_EVENT_PATH
        ? JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8"))
        : null;
      report = await s.culprit({
        check: (folder ? `cd ${JSON.stringify(folder)} && ` : "") + get("COMMAND"),
        before: before(ws, get("BEFORE"), event),
        folder,
        kind,
        seconds,
      });
    } else
      report = await s.audit({
        packages: get("PACKAGES").split(/\s+/).filter(Boolean),
        folder,
        kind,
        seconds,
      });
  } finally {
    await og.close();
  }

  const found = FOUND[task].test(report);
  console.log(report);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary(task, report));
  if (env.GITHUB_OUTPUT) {
    const end = "ODGRA_" + randomBytes(8).toString("hex");
    fs.appendFileSync(env.GITHUB_OUTPUT, `report<<${end}\n${report}\n${end}\nfound=${found}\n`);
  }
  if (found && get("FAIL") !== "false") {
    console.log(`::error title=Odgra::${TITLE[task]}: see the job summary`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.log(`::error title=Odgra::${e.message.split("\n")[0]}`);
    console.error(e.message);
    process.exitCode = 1;
  });
