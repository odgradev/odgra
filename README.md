<p align="center"><img src="public/icon.svg" width="88" alt=""></p>
<h1 align="center">Odgra</h1>
<p align="center"><b>Computers that fork.</b><br>A Linux machine in a browser tab, or inside Node, that can be split, rewound and shared as a link.</p>

<p align="center">
  <a href="https://odgra.dev"><b>odgra.dev</b></a> &nbsp;·&nbsp;
  <a href="https://odgra.dev/docs">docs</a> &nbsp;·&nbsp;
  <a href="https://odgra.dev/faq">faq</a> &nbsp;·&nbsp;
  <a href="https://x.com/odgradev">x @odgradev</a>
</p>

<p align="center">
  <a href="https://github.com/odgradev/odgra/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/odgradev/odgra?style=flat-square&label=release&labelColor=171718&color=c9ccd1"></a>
  <a href="https://www.npmjs.com/package/@odgra/odgra"><img alt="npm" src="https://img.shields.io/npm/v/@odgra/odgra?style=flat-square&label=npm&labelColor=171718&color=c9ccd1"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-c9ccd1?style=flat-square&labelColor=171718"></a>
  <img alt="Node 22 or newer" src="https://img.shields.io/badge/node-%E2%89%A522-c9ccd1?style=flat-square&labelColor=171718">
  <a href="#use-it-from-a-coding-agent"><img alt="Claude Code and Codex plugin" src="https://img.shields.io/badge/plugin-Claude%20Code%20%C2%B7%20Codex-c9ccd1?style=flat-square&labelColor=171718"></a>
</p>

<p align="center"><img src="public/demo.svg" width="780" alt="A recorded Odgra plugin session: files removed, one step rewound, then the computer split into three worlds and only one passes the check."></p>
<p align="center"><sub>Recorded from a real run of the plugin. The agent deletes the wrong files, goes back one step, then splits the computer to try three number formats at once.</sub></p>

## Start

In the browser, nothing to install: open [odgra.dev/computer](https://odgra.dev/computer), run a command, press <kbd>Split into 3</kbd>.

In Claude Code:

```sh
claude plugin marketplace add odgradev/odgra
claude plugin install odgra@odgra
```

The agent then gets a private Linux computer it can `run`, `fork`, `rewind` and `compare`, and nothing reaches your project until it calls `keep`.

## The idea

```python
from odgra import pick, check

read = pick([as_us, as_int, as_eu])   # the whole computer splits here
if read is as_us:
    os.remove("users.csv")            # breaks only this copy

total = sum(read(p) for p in paid)
check(abs(total - 3300.25) < 0.001, f"total is {total}")
```

`pick()` gives every option its own copy of the running machine: files, processes and memory. A world whose `check()` fails is thrown away together with everything it damaged. The program goes on in the first world that survives, and never learns that the others existed.

## What you can do with it

| Page        | What happens                                                                                                                                                                                                                                                                                                                      |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/computer` | A terminal where every command is a step. Going back restores files, running programs and memory, so a live Python session gets its old variables back. Split into 3 runs three commands at once in copies of the same moment.                                                                                                    |
| `/alive`    | A Python program crashes. The machine freezes at the error, repairs compete in copies of that moment, and the program continues without starting over.                                                                                                                                                                            |
| `/check`    | Python code races three versions written from the task alone. You get the exact input on which they disagree.                                                                                                                                                                                                                     |
| `/storm`    | A program runs on its worst day: killed after each file change, full disk, missing or cut file, 29 February, after 2038. You see which days lose data or report false success.                                                                                                                                                    |
| `/fix`      | Many repairs for a failing test run at once, each in its own machine. If two pass every test but behave differently, Odgra finds an input that shows it and asks you.                                                                                                                                                             |
| `/audit`    | Packages, hosts or a file that may hold keys, checked by every security source at once: known holes (OSV), attacks in the wild (CISA), public exploits (Vulners), attack odds (EPSS), what the code does (Socket), origin (deps.dev, Scorecard), malware (VirusTotal, MalwareBazaar), host reports and leaked keys (GitGuardian). |

Any computer, or any crash, can be shared as a link that opens it still running.

## How it works

```mermaid
flowchart LR
  subgraph Host["Browser tab or Node"]
    E["engine<br>tree of worlds"] -->|fork, save, kill| W1["worker<br>x86 emulator"]
    E --> W2["worker<br>x86 emulator"]
    E --> W3["..."]
    B[("base snapshot<br>shared memory")] --- W1
    B --- W2
  end
  W1 -->|serial line| G["Linux + Python<br>runner.py, life.py"]
  E <-->|runs, ideas, encrypted links| S["Cloudflare Worker<br>Durable Objects"]
```

**Forking a machine.** Every world is a complete x86 computer in its own worker thread, emulated by [v86](https://github.com/copy/v86). Linux is booted once, at build time, and saved with Python already warm. A checkpoint hashes each 4 KB page of the machine and stores only the pages that are not in that base snapshot. A 91 MB machine becomes a few megabytes, and restoring one is a memory copy. See [`snapshot.js`](public/engine/snapshot.js) and [`world.js`](public/engine/world.js).

**Continuing after a crash.** [`life.py`](guest/life.py) rewrites the program's syntax tree so that every function call and loop iteration is a numbered unit. When one raises, the program is held there with its whole stack alive. For each proposed repair Odgra works out the smallest unit it touches. If only local variables can have changed since that unit began, the new code is swapped into the live program and the unit is retried in place. Otherwise the machine rewinds to an earlier checkpoint and replays to just before the failure, so that no row is counted twice. Repairs that change answers the program already gave rank below those that don't, and a repair that weakens a `check()` is refused.

**Checking code without tests.** The rivals see the task and the function signatures, never the code. [`runner.py`](guest/runner.py) learns the shape of the example inputs, derives a few hundred more, and runs every version on all of them. It reports wrong answers, crashes, hangs, modified arguments, answers that depend on earlier calls, and code that is far slower than its rivals. Where the rivals disagree with each other, the task itself is unclear, and it says so instead of guessing.

**The worst day.** [`odgra_storm.py`](guest/odgra_storm.py) runs a command under `ptrace` with a seccomp filter that stops only at system calls that change files. The changes are numbered on a quiet run, so "killed halfway" is not a random moment: the program is stopped right after change 1, 2, 3 and so on, then started again, and the files are compared with the quiet run. A full disk is the same trick, with the call replaced by an error. Long programs are sampled rather than stopped at every change.

**Finding the culprit.** Every step has a real checkpoint, so `blame` replays nothing. It runs a check in copies of earlier moments and halves the range until one step is left.

**Running ahead.** Agents repeat themselves: change a file, run the tests, change a file, run the tests. After each step the plugin starts the likely next command in a spare copy. If the agent then asks for exactly that, the copy becomes the current computer. If not, it is dropped. Set `ODGRA_GUESS=0` to turn it off.

**Joining two worlds.** Every world knows the moment it split from another, so [`merge.js`](public/engine/merge.js) can put the file changes of both on top of that moment. Where both changed the same lines, the text alone has no right answer. Odgra then builds each way to settle it in its own copy, up to eight, and a check decides. Memory and running programs are not joined: they come from the world you continue from.

**The laptop machine.** Emulation is too slow for a real project with packages, so agents can switch to full-speed Ubuntu with internet, git, Node, Python and a compiler. It lives in its own WSL 2 system, next to nothing else. [`keeper.py`](laptop/keeper.py) keeps every world as a btrfs snapshot, which is why copying a whole disk takes about 0.1 s whatever its size. A world has its own processes and network, no access to Windows drives, a short list of capabilities and a seccomp filter. That is container isolation, weaker than the emulator. Its checkpoints hold the disk, not running programs. Windows only for now.

**Upgrades that are tried, not guessed.** Scanners list vulnerable packages and suggest a version. [`upgrade.mjs`](plugin/server/upgrade.mjs) goes on from there. Known holes come from [OSV.dev](https://osv.dev), versions and what they pull in from [deps.dev](https://deps.dev), and the order from [EPSS](https://www.first.org/epss/), the estimated chance of an attack within 30 days. Everything is looked up before anything is installed, because malware runs during installation. Then the smallest and the newest set of fixes are installed in two copies and judged by the project's own tests. If they fail, every fix is tried alone, which names the one that breaks the project, and the rest are put together. Releases younger than a week are used only when nothing else helps. Last, each upgraded package is deleted in a copy of its own: if the tests still pass, they never used it, and you are told so. npm and `requirements.txt` projects, on the laptop machine.

**What the security world knows, in one place.** [`intel.mjs`](plugin/server/intel.mjs) asks thirteen sources and keeps only evidence. Holes that [CISA](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) has seen attacked, or that have public exploit code on [Vulners](https://vulners.com), go to the top of the list, with their [NVD](https://nvd.nist.gov) score. Before anything is installed, [Socket](https://socket.dev) reads the code of the packages and stops the upgrade if it is hostile, even before an advisory exists. The versions an upgrade brings in are traced to their source: signed build provenance and the [OpenSSF Scorecard](https://scorecard.dev) of their repository through deps.dev, and their files against [VirusTotal](https://www.virustotal.com) and [MalwareBazaar](https://bazaar.abuse.ch). Hosts are judged by [ThreatFox](https://threatfox.abuse.ch), [URLhaus](https://urlhaus.abuse.ch), [AlienVault OTX](https://otx.alienvault.com), [AbuseIPDB](https://www.abuseipdb.com) and [urlscan.io](https://urlscan.io); code hosts that carry malware of strangers are not blamed for it. On the laptop machine, every host an installation reaches is noted from outside the world: names from a small DNS relay of the keeper, connections from the kernel connection table, so nothing inside can hide them. Hosts beyond the package registries are checked as above. Leaked keys are found with [GitGuardian](https://www.gitguardian.com), which reports their kind and line, never their value. The plugin asks the server at `/api/intel`, so the keys stay there, with a daily cap per source; without the server it asks the sources itself, and those that need no key always answer.

**A newer Node or Python, tried first.** [`runtime.mjs`](plugin/server/runtime.mjs) reads which version a project names in `.nvmrc`, `.python-version`, Dockerfiles, workflows and similar files, and [endoflife.date](https://endoflife.date) tells when its security fixes stop. The project's tests then run on that version and on every newer supported one at the same time, each in its own copy with an official build. If old packages do not install or work on the new version, newer ones from the same major version are tried. The result is the newest version that works, the error from the ones that do not, and the version files already updated in the winning copy. New image tags are looked up on Docker Hub before they are written. Last, Node or Python is broken on purpose: if the tests still pass, they never ran it, and you are told so.

**Sharing.** A computer is compressed and encrypted with AES-GCM before upload. The key is the part of the link after `#`, which browsers do not send to servers. Before that, the full memory is scanned for common key formats, and you are warned if something is found.

## Measured

One Windows 11 laptop, with headless Chrome and Node 22 or newer. Your numbers will differ.

|                                           |                                                 |
| ----------------------------------------- | ----------------------------------------------- |
| Going back one step                       | about 0.2 s                                     |
| Checkpoint                                | 2 to 6 MB for a 91 MB machine                   |
| First visit                               | 33 MB download                                  |
| Five queens with nested `pick()`          | 85 worlds, 5.1 s                                |
| Code checker, 18 tasks with a planted bug | 18 bugs found, 0 of 18 correct solutions blamed |

The checker result comes from the small tasks in [`test/cases/check.mjs`](test/cases/check.mjs), written for this project. It is not a public benchmark.

## Run it

Node 22 or newer. Building the VM also needs Chrome; set `CHROME` to its path if it is not in the default Windows location.

```sh
npm install
npm run setup   # downloads Alpine packages, boots Linux once, saves the snapshot, builds the plugin
npm run dev     # http://localhost:8787
```

The computer and undo work without any key. Repairs and rival versions come from a model: copy `.dev.vars.example` to `.dev.vars` and add at least one key. Claude is asked first; Mistral (Codestral), Gemini, Cerebras, OpenRouter, NVIDIA and Groq follow in that order when it is missing, refuses or gives no usable answer, and last Workers AI through the `AI` binding of the worker, which needs no key (`WORKERS_AI_MODEL` picks another model, `off` turns it off). The keys for the security sources are optional too; `/api/health` lists the sources that will answer.

## Use it from a coding agent

The plugin runs the same engine inside Node, on your machine, with no Docker. For Claude Code:

```sh
claude plugin marketplace add odgradev/odgra
claude plugin install odgra@odgra
```

The marketplace in [`.claude-plugin/marketplace.json`](.claude-plugin/marketplace.json) points to a zip of the built plugin, with the Linux image, attached to a GitHub release and checked by its SHA-256. `npm run plugin:release` makes the zip and updates the file.

From a clone, `npm run setup` builds the plugin for Claude Code and Codex in `build/plugin`:

```sh
claude plugin marketplace add ./build/plugin
claude plugin install odgra@odgra

codex plugin marketplace add ./build/plugin
codex plugin add odgra@odgra
```

For whole projects, add the laptop machine (Windows with WSL 2, about 6 GB of disk): `npm run machine`. On a Linux computer that may be changed as root, such as a CI runner, `ODGRA_HOST_ROOT=1 npm run machine` sets it up on the computer itself. Remove it with `node laptop/machine.mjs remove`.

The agent gets `machine`, `put`, `run`, `fork`, `rewind`, `compare`, `merge`, `keep`, `check`, `storm`, `blame`, `flaky`, `culprit`, `audit`, `upgrade`, `runtime`, `pr`, `preview`, `look`, `ci`, `race`, `incident`, `share` and `unshare`. The project is written to only by `keep`, which refuses to overwrite a file that changed in the meantime and never touches `.env` or key files. `share` with `public` also lists the link on [odgra.dev/runs](https://odgra.dev/runs), where anyone can open it; `unshare` takes it off. `share`, `ci` with `fix`, `race` and the security lookups use the server in `ODGRA_URL`, `https://odgra.dev` by default; point it at `http://localhost:8787` to use your own.

**Worlds in the cloud.** [`cloud-engine.mjs`](plugin/server/cloud-engine.mjs) gives the same interface as the laptop machine on [Modal](https://modal.com): a world is a sandbox, saving is a snapshot of its disk, and a fork is a new sandbox from that snapshot, in about 0.3 s. `preview` shows the web server of a world: on the laptop machine through a relay of the keeper that connects from inside the world's network, behind one local address that picks the world with `?odgra_world=N`, optionally public through ngrok; on Modal through its own tunnels. Modal and ngrok are optional packages, installed once into `~/.odgra/extras`.

`pr` turns a world into a pull request through the GitHub API: one commit on a new branch, with the steps that led to the world as its description, after the files are checked for keys.

`flaky` runs the test command many times at once in copies of the current world, each with its own `PYTHONHASHSEED` and one of four time zones from UTC-8 to UTC+14, and reads the outcome of every test from pytest, unittest, node:test, jest, vitest, `go test -v`, `cargo test`, RSpec, Minitest or PHPUnit. Go's test cache is turned off and Minitest takes its order from the run's seed, so every run really runs and a failing one can be repeated. A test that fails in exactly the runs of some time zones depends on the clock; one that fails elsewhere is left to chance, and a flaky pytest test is then run on its own to tell shared state between tests from randomness inside one.

`culprit` finds the dependency update that broke a project. It compares the lock file (`package-lock.json`, pinned `requirements.txt`, `Cargo.lock`, `go.mod`, `Gemfile.lock` or `composer.lock`) with an earlier version, from git or from a world, installs both sets once so that later installs come from the cache, and then tries the new set with packages held back at their old versions, many worlds at a time. Delta debugging narrows the held back set until it cannot lose a package, so two updates that only fail together are found too. It ends with a world that has every other update.

`audit` installs packages (npm, pip, Cargo, Go modules, Bundler or Composer) in a throwaway copy and watches what the install does, and lists where package code runs on purpose: install scripts, `build.rs` and procedural macros, native extensions, Composer plugins. Fake secrets are planted first, fresh for each run: SSH, AWS, gcloud, Docker and Kubernetes keys, git and PyPI tokens, wallets, a browser's saved logins and a `.env`. A watcher inside the copy uses inotify to see which of them are opened and samples `/proc` for the programs that run; afterwards the disk is searched for files written outside the project, and the keeper's connection table gives the hosts, which are checked against threat feeds. Opening a planted secret, writing a shell startup file, cron entry or PATH folder, or running a downloader or a shell from an install script is reported as DANGER. For npm and pip, [`guard.mjs`](plugin/server/guard.mjs) also asks about the packages named, or the project's direct ones: known malware in OSV.dev (OpenSSF Malicious Packages) and the malware advisories of GitHub, reviewed GitHub security advisories, whether the version was built and signed by its own CI (npm provenance, PyPI attestations), install scripts, and how many days ago it was published. Known malware is DANGER too. A version that lost the signature its predecessor had, gained an install script and came out in the last three days is what a hijacked release looks like, and each of those is pointed out.

`incident` turns a Sentry crash into a test. It reads the latest event of the issue, finds the innermost function of the project in its stack by reading the Python files without importing them, and writes `test_sentry_<id>.py`, which calls that function with the values Sentry recorded for its parameters. When the test fails with the same exception in a world, the fix is done once it passes. Python only for now.

`ci` replays a failed GitHub Actions run. It takes the latest failed run of the current branch, or the one given, reads the log of the failed job through the GitHub API, finds the step that failed and the script it ran, and runs the earlier script steps of the job and then that script in a new world, with `CI=true`. When it fails the same way, the fixes can be forked with that script as the check and the winner opened with `pr`. With `fix`, Odgra does that itself: the files the error output names and the end of the output go to the model of the server, each proposed fix runs in its own world with the failing script as the check, a second round learns from what failed, and with `pr` the passing fix becomes a draft pull request. Steps that use `${{ }}` expressions or actions are reported, not replayed.

`race` asks every model of the server for one fix to the same failing check at the same time, runs each fix in its own world with that check, and lets the check decide: of the fixes that pass, the smallest change wins, and a tie goes to the faster answer. It reads the files the output names and the project files they import, so a failing test brings the code it tests. Which provider answered, whether its fix passed and which one won are added to [odgra.dev/models](https://odgra.dev/models); no code is kept.

`look` takes screenshots of the worlds shown with `preview`, with the Chrome or Edge already on the computer, and says how much of each page differs from the first world, so a fix that breaks the layout shows up before it is kept. PNG files are read with `node:zlib`, without packages.

Licenses come from [ClearlyDefined](https://clearlydefined.io), which reads the declared license and the license files of each release. `audit` lists the licenses of the npm and pip packages it installed and points out copyleft, source-available and unknown ones; `upgrade` says when a new version comes under another license than the one it replaces.

## In other editors and the terminal

The package `@odgra/odgra` on npm holds the same server, engine and Linux image. Any editor that speaks MCP can start it:

```json
{ "mcpServers": { "odgra": { "command": "npx", "args": ["-y", "@odgra/odgra", "mcp"] } } }
```

The agent passes the project folder in `project` the first time, or `ODGRA_PROJECT` sets it. The same package is a command line for one task on the project in the current folder, which it copies into a world first:

```sh
npx @odgra/odgra flaky "npm test" --runs 16
npx @odgra/odgra culprit "npm test"
npx @odgra/odgra audit left-pad@1.3.0
npx @odgra/odgra ci                # the latest failed run of this branch
npx @odgra/odgra ci --fix --pr      # ... fixed in worlds, the winner as a draft PR
npx @odgra/odgra race "npm test"    # one fix from every model, each in its own world
npx @odgra/odgra machine install   # the laptop machine
```

`npm install -g @odgra/odgra` puts `odgra` on the PATH, so `odgra flaky "npm test"` works the same way. Options are the arguments of the tool of the same name, read from the schemas in [`tools.mjs`](plugin/server/tools.mjs). `flaky`, `culprit` and `audit` exit with 1 when they find something. When `flaky` or `audit` finds nothing, it prints a badge for the README, served by `/api/badge`; it states what that run saw, nothing more. `npm run plugin` builds the package in `build/npm`.

## In GitHub Actions

The same tasks run in CI. The runner becomes the laptop machine itself: with `ODGRA_HOST_ROOT=1`, [`machine.mjs`](laptop/machine.mjs) sets up the btrfs file, the network bridge and the keeper as root through `sudo`, which takes about five minutes on the first job.

```yaml
- uses: actions/checkout@v4
- uses: odgradev/odgra@main
  with:
    task: flaky # or culprit, or audit
    command: npm test
    runs: 16
```

`flaky` fails the job when a test passes only sometimes. `culprit` compares the packages of the pull request with its base (or the previous commit) and names the update that breaks `command`. `audit` installs the project's packages, or `packages: left-pad@1.3.0`, with fake secrets planted, and fails on DANGER. The report goes to the job summary and to the outputs `report` and `found`; `fail: false` keeps the job green. Use it on runners that are thrown away after the job, since it changes the computer as root.

## Odgra Bot

[Odgra Bot](https://github.com/apps/odgra) is the GitHub App of the same server. Install it on a repository and it works from webhooks, with nothing to add to the workflows:

- **Pull requests.** When a pull request changes `package-lock.json`, `package.json` or a pinned `requirements*.txt`, every package it adds or moves to another version is checked as `audit` checks it, and one comment sums them up. The comment is edited, not repeated, when the pull request changes again.
- **Red CI.** When a run of a branch of the repository fails, the bot reads the failed step from the log, sends the files its output names and the files they import to the model, and opens a draft pull request with the first fix. The repository's own CI judges it; when it fails, the next fix replaces it on the same branch, three in all. The first that passes stays for review; when none does, the pull request is closed, its branch deleted and the original pull request told. Branches of forks are left alone, since they cannot be pushed to.
- **Flaky runs.** A failure on a commit that also passed in another run of the same workflow, or that passes when it is run again, is called flaky on the pull request, and a fix started for it is withdrawn.

It asks for Contents and Pull requests (write), Actions, Checks and Metadata (read), and listens to `pull_request` and `workflow_run`. [`server/bot.js`](server/bot.js) verifies each webhook with HMAC-SHA256, queues it in a Durable Object per repository and does the work in its alarm, so GitHub gets its answer at once. To run your own, create a GitHub App with the same permissions and events, point its webhook at `/api/github`, and set `GITHUB_APP_ID`, `GITHUB_WEBHOOK_SECRET` and `GITHUB_APP_KEY`, the private key as base64 PKCS#8 DER:

```sh
openssl pkcs8 -topk8 -nocrypt -in app.private-key.pem -outform der | base64 -w0
```

## Tests

```sh
npm test              # engine, fork, crash recovery, typing, code checker, worst day
npm run test:server   # starts its own server
npm run test:laptop   # real Node and Python projects on the laptop machine, needs `npm run machine`
npm run test:live     # links and plugin, needs `npm run dev` in another terminal
node test/pr.mjs      # a real pull request on a sandbox repository, needs GITHUB_TOKEN
node test/preview.mjs # previews on the laptop machine, public through ngrok with NGROK_AUTHTOKEN
node test/cloud.mjs   # the cloud machine on Modal, needs MODAL_TOKEN_ID and MODAL_TOKEN_SECRET
node test/flaky.mjs   # flaky unittest, pytest and node tests, the last two on the laptop machine
node test/ecosystems.mjs # flaky, culprit and audit in Rust, Go, Ruby and PHP, needs the laptop machine
node test/audit.mjs   # a home-made package that steals, beside clean npm and pip packages, needs the laptop machine
node test/culprit.mjs # chalk 5 and packaging 24 found among harmless updates, needs the laptop machine
node test/ci.mjs      # a failed CI job, with GitHub answered by a stand-in, replayed on the laptop machine
node test/look.mjs    # screenshots of three previews, one with a broken layout, needs Chrome or Edge
node test/incident.mjs # a crash sent to a Sentry sandbox project and replayed, needs SENTRY_DSN and SENTRY_AUTH_TOKEN
```

They run the real thing: a real Linux in a real browser, and the packaged plugin over MCP. Rival versions are stored in `test/fixtures`, so no key is needed. `node test/pages.mjs` clicks through the pages and calls the model.

## Limits

- Inside the emulator there is Python 3.14 and busybox. No internet, git, Node or pip packages.
- It is an emulator, so scripts and small projects suit it and heavy builds do not. Each live world needs a few hundred megabytes of memory.
- Crash recovery covers ordinary Python code. Generators and async functions are not resumed in place.
- "Nothing found" is evidence, not proof.
- `upgrade` knows only published vulnerabilities and what its sources have seen, and its verdict is as good as your tests. Some sources answer only a few times a day, Socket in particular. A Python package without a wheel may run its build script, inside a throwaway world, before it is looked up.
- `runtime` tries long-term support releases of Node only. It mentions lists of versions in workflows and images pinned by digest, but does not change them.

## Layout

```
guest/     Python that runs inside the machine: test runner, crash recovery, worst day, pick and check
public/    the site; public/engine is the engine, shared by browser and Node
server/    Cloudflare Worker: runs, live viewing, encrypted links, model calls, security intel, Odgra Bot
plugin/    MCP server and skill for coding agents
laptop/    the full-speed Linux machine for agents: installer and world keeper
ci/        the GitHub Action: runs flaky, culprit or audit on a CI runner
scripts/   builds the Linux image, the base snapshot, the plugin and the pages
test/      end-to-end tests
```

## Token

`$ODGRA` is on X Layer (chain 196). The only official contract:

```
0x6fc1c9e7fe9dd870a94b967267c4ec8f4e19c344
```

[View on Xeno](https://xeno.cash/token/0x6fc1c9e7fe9dd870a94b967267c4ec8f4e19c344). Check the address before you trade. Nothing in this repository needs the token: the code stays MIT licensed and works without it.

## License

[MIT](LICENSE). Third-party parts and their licenses are listed in [NOTICE.md](NOTICE.md).
