---
name: odgra
description: Try several approaches at once, undo risky commands, and check finished Python code with the Odgra computer (tools put, run, fork, rewind, compare, merge, machine, keep, check, storm, blame, flaky, culprit, audit, upgrade, runtime, pr, preview, look, ci, race, incident, share). Use when two or more fixes are plausible, before a destructive or uncertain command, after writing Python functions whose correctness matters, to fix vulnerable or outdated npm and pip packages, or to move a project to a newer Node or Python version, to find flaky tests or the dependency update that broke a project, to see what installing a package does before it runs on the real computer, to turn a Sentry crash into a failing test, or when a GitHub Actions run failed.
---

# Odgra: a computer that forks

Odgra is a private Linux computer. The default is small (Python 3.14 and busybox, no internet, no pip packages, no git or node). Every command is a numbered world. Nothing reaches the real project until `keep` is called with `save`.

If the work needs packages, network, Node or a whole project, call `machine` with `laptop` first, then `put` with `.`. It is full-speed Ubuntu with internet, so do not run commands there that publish, deploy or send anything. If it is not installed, tell the user the command from the error message and continue with the normal tools.

## Unsure between approaches

1. `put` the files that matter, not the whole repository. In Codex, pass `project` with the absolute project path the first time.
2. `fork` with one entry per approach and one shared `check` command that exits with 0 only when the result is right.
3. `compare` two passing worlds if it is not obvious which is better. Prefer the smaller change.
4. `keep` the winner and list the changed files in `save`.

## Two tries that are each half right

`merge` them with a `check`. If they touched the same lines, every way to settle it is tried. If several pass, `compare` them and choose from the task. Without a check, joined files are not proven to work together.

## Risky command

`run` it in Odgra first. If it breaks something, `rewind` brings back files, processes and memory. If it worked earlier and you do not know which step broke it, call `blame` with a check command.

## Scripts that write files

Before you call a script done that saves data, copies files or handles dates, `put` it with small sample data and call `storm` with its command. Fix every PROBLEM. For `changed`, decide from the task whether the program should have refused, and ask the user if the task does not say.

## Vulnerable packages

Call `machine` with `laptop`, `put` with `.`, then `upgrade` with the project's test command as `check`.

- STOPPED means the project depends on malware, known to OSV.dev or found in its code by Socket. Nothing was installed. Tell the user before anything else.
- ATTACKED IN THE WILD comes first: attackers use that hole now. Say so even if the user asked about another package.
- A line naming hosts that installing reached beyond the registries is worth a look; DANGER on one means threat feeds know it as hostile.
- DANGER lines mean antivirus engines, MalwareBazaar or Socket object to a version the upgrade brings in. Do not `keep` that world; show the lines to the user.
- For an upgrade that breaks the project, `rewind` to its world, change the code there until the check passes, then `merge` it with the winning world.
- WARNING names packages the tests never touch. Say this to the user, or write a test for them first.
- `keep` the winning world with the files it names in `save`. Report the holes that are left. No known hole does not mean safe.

## Web pages

To let the user see a change, call `preview` with the world, the command that starts the server and its port, and give them the address. To compare two versions, preview both and tell them about ?odgra_world=N. Set `share` only when they ask for a link for someone else. Stop previews that are no longer needed. To see whether a change breaks the layout, preview the worlds and call `look`: it returns screenshots and how much each page differs from the first world. Show the pictures to the user when a page differs.

If the laptop machine is not installed or this computer is slow, `machine` with `cloud` works the same way on Modal, if the user has an account.

## Pull requests

Before installing a package that is new to the project, little known or suspicious, call `audit` with it on the laptop machine. If the result has DANGER lines, do not install it on the real computer, and tell the user what it did. Its registry lines matter too: `look` on a version that lost the CI signature of the version before it, gained an install script or came out days ago is worth saying, even when the install itself was quiet.

When the project broke after packages were updated, `put` it on the laptop machine and call `culprit` with its test command (npm, pip, Cargo, Go, Bundler and Composer lock files); pass `before` when the old versions are not in git HEAD. Offer the world it leaves to hold that package back, or adapt the code to the new version.

When a test fails only sometimes, or before trusting a test suite that has failed at random, call `flaky` with the test command. For a test bound to a time zone, fix the code or the test to use an explicit zone; for one that fails together with others only, find the state they share. Call `flaky` again to confirm.

When the user points at a Sentry issue or a crash in production, `put` the project and call `incident` with the link or id (or nothing for the latest one). If it says the crash was reproduced, fix the code in that world until the test it names passes, run the other tests too, and offer to keep the fix together with the test. If no frame matched, use the stack it shows to write the test by hand.

When CI failed on GitHub, choose the laptop machine, `put` the project and call `ci` (with the run link if the user gave one). If it is reproduced, `fork` the plausible fixes with the script it names as the check, then offer `pr` for the world that passes. When the user wants Odgra to find the fix itself, call `ci` with `fix` (and `pr` only if they asked for a pull request). If it is not reproduced, say what it suspects is missing instead of guessing a fix.

When the user wants several models to try a failing check, or asks which model fixes it best, call `race` with the check (and `files` when the output names none). Report the winner and its change, and `keep` its world only if the user wants it. "Nobody won" means no fix passed; read the worlds with `compare` before trying your own.

Only when the user asks for one: call `pr` with the world, the files and a short title and body. If it refuses because of a key, remove the key in a new world and use that one. Give the user the link.

## Newer Node or Python

Call `machine` with `laptop`, `put` with `.`, then `runtime` with the project's test command as `check`. Do not guess support dates from memory: call it without `check` to get them.

- `keep` the winning world with the files it names in `save`. Pass on every note about files it could not change.
- If the newest version fails, the answer names a world where it is already installed. Offer to fix the code there, or do it if the user asked for the newest version.
- WARNING means the check never ran Node or Python. Use a check that does.

## Checking finished code

Use this after writing Python functions with plain inputs (numbers, text, lists, dicts), especially before saying the work is done.

1. Write down the task in words, the function names and parameters, and any constants. Do not include the code.
2. Get three versions that were written without seeing the code. If you can start subagents, give each only that description and ask for a different method. Otherwise write them yourself from the description, each with a different algorithm, and tell the user that they are less independent.
3. Call `check` with the file, the versions as `rivals`, and 10 to 20 valid example calls that include boundaries, ties and repeats.
4. PROBLEMS: read each input, decide who is right from the task, and fix the code. Never change the code only to match the rivals. UNCLEAR: show the user the input and the possible answers and ask. "nothing found" is evidence, not proof, so do not call the code proven correct.

## Sharing

`share` publishes the whole computer, including its memory. Call it only when the user asks for a link. If it reports secrets, stop and ask. Set `public` only when the user wants it listed on odgra.dev/runs for everyone.
