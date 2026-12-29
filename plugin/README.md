# Odgra

A private Linux computer your coding agent can split, rewind and compare. It runs inside Node on your own machine, with no Docker and no cloud account.

## What it does

- **Try many fixes at once.** `fork` copies the whole running computer, tries a different idea in each copy and runs the same check in all of them.
- **Join two tries.** `merge` puts the file changes of two worlds together. Where they conflict, it builds every way to settle it and lets your check decide.
- **Work on whole projects.** `machine` switches to full-speed Ubuntu with internet, git, Node, Python and a compiler, still with copies in about 0.1 s. Install it once with `node laptop/machine.mjs install` from this folder. Windows with WSL 2 only for now.
- **Find the update that broke it.** After `npm update` or new pins in `requirements.txt`, `culprit` names the package whose new version breaks your check, by installing the new set with packages held back at their old versions in many worlds at once. The old versions come from git (HEAD by default) or from a world. You get a world with every other update, ready to keep. Needs the laptop or cloud machine.
- **See what an install does.** `audit` installs your project's packages, or packages you name, in a throwaway copy with fake keys, tokens, wallets and a `.env` planted, and reports any of them being opened, files written where code runs on its own, downloaders or shells started by install scripts, hosts reached beyond the registries, and every install script. Needs the laptop or cloud machine; hosts are seen on the laptop machine only.
- **Upgrade vulnerable packages safely.** `upgrade` finds npm and pip packages with known holes, tries the fixes in separate worlds and keeps the versions your tests accept. It names the upgrade that breaks the project, and tells you when your tests never touch an upgraded package. Holes that are attacked in the wild (CISA KEV) or have public exploits come first, Socket stops packages with hostile code before they are installed, and the new versions are traced to their source (signed provenance, OpenSSF Scorecard, VirusTotal). Every host the installation reaches is noted from outside the world, and those beyond the package registries are checked against threat feeds. Needs the laptop machine. Names and versions of public packages, and the CVE ids of their holes, are sent to OSV.dev, deps.dev and FIRST.org, and to the Odgra server in `ODGRA_URL`, which asks CISA, NVD, Vulners, Socket, VirusTotal and MalwareBazaar. Without that server they are asked directly with the keys in your environment.
- **Move to a newer Node or Python.** `runtime` tells when the version you use stops getting security fixes, runs your tests on every newer supported one in separate worlds, and updates the files that name the version. Needs the laptop machine. Uses endoflife.date, Docker Hub and OSV.dev, and downloads official builds.
- **Fork in the cloud.** `machine` with `cloud` runs the worlds as [Modal](https://modal.com) sandboxes: a fork is a new sandbox from a snapshot of the disk, ready in under a second. For when this computer is busy or has no WSL. Needs a Modal account (`MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET`) and the package `modal`, installed once with the command the tool gives. The project is uploaded to Modal.
- **Look at a version in the browser.** `preview` starts the web server of a world in a copy of its own and gives an address. Several worlds share one address and `?odgra_world=N` switches between them, so two versions can be compared side by side. On the laptop machine it is local unless you ask for a public link through ngrok (`NGROK_AUTHTOKEN` and the package `@ngrok/ngrok`); on the cloud machine the address is public but hard to guess.
- **Propose it as a pull request.** `pr` puts files of a world on a new branch of your GitHub repository and opens a pull request with the steps that led there. Your project and its git history are not touched. It refuses when the files hold what looks like a key; before that they are sent to GitGuardian through the Odgra server. Uses `GITHUB_TOKEN` or the sign-in of `gh`.
- **Turn a crash into a test.** `incident` reads a Sentry issue, finds the project function that raised and writes `test_sentry_<id>.py`, which calls it with the arguments Sentry recorded. It runs the test in a new world and says whether the crash came back, so the fix is done when that test passes. Python only for now. Uses `SENTRY_AUTH_TOKEN` with read access; `SENTRY_ORG` and `SENTRY_PROJECT` pick the latest issue when none is named, and `SENTRY_URL` points at another region or a self-hosted Sentry (`https://us.sentry.io` by default). The issue is read from Sentry; nothing is sent there.
- **Undo anything.** Every command is a step. `rewind` brings back files, processes and memory.
- **Check finished Python code.** `check` races it against independent versions on hundreds of inputs and shows where they disagree.
- **Run a script on its worst day.** `storm` kills it after each file change, fills the disk, removes and cuts its data files and moves the clock to 29 February and past 2038.
- **Find flaky tests.** `flaky` runs your tests many times at once in separate copies, each with another hash seed and time zone, and names the tests that pass only sometimes, with their error and the exact settings of a failing run. It says when a test fails only in certain time zones, and runs a flaky pytest test on its own to tell whether other tests leave state behind. Reads pytest, unittest -v, node --test, jest and vitest.
- **Find what broke it.** `blame` runs a check in copies of earlier steps and names the first one where it fails.
- **Wait less.** The likely next command already runs in a spare copy. Set `ODGRA_GUESS=0` to turn this off.
- **Stay safe.** Your project is not touched until `keep` writes the files you chose. It refuses to overwrite newer changes and never copies `.env` or key files.
- **Share a computer as a link.** `share` encrypts the computer on your machine and refuses to continue when it finds secrets.

## Limits

The small computer has Python 3.14 and busybox only, with no internet, git, Node or pip packages. The laptop machine has those, but rewinding it restores files, not running programs, and its isolation is that of a container. It is an emulator, so it suits scripts and small projects, not heavy builds. A clean check is evidence, not proof.

## Requirements

Node 22 or newer, and about 700 MB of free memory for each world that runs at the same time.
