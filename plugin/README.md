# Odgra

A private Linux computer your coding agent can split, rewind and compare. It runs inside Node on your own machine, with no Docker and no cloud account.

## What it does

- **Try many fixes at once.** `fork` copies the whole running computer, tries a different idea in each copy and runs the same check in all of them.
- **Undo anything.** Every command is a step. `rewind` brings back files, processes and memory.
- **Check finished Python code.** `check` races it against independent versions on hundreds of inputs and shows where they disagree.
- **Run a script on its worst day.** `storm` kills it after each file change, fills the disk, removes and cuts its data files and moves the clock to 29 February and past 2038.
- **Find what broke it.** `blame` runs a check in copies of earlier steps and names the first one where it fails.
- **Wait less.** The likely next command already runs in a spare copy. Set `ODGRA_GUESS=0` to turn this off.
- **Stay safe.** Your project is not touched until `keep` writes the files you chose. It refuses to overwrite newer changes and never copies `.env` or key files.
- **Share a computer as a link.** `share` encrypts the computer on your machine and refuses to continue when it finds secrets.

## Limits

Python 3.14 and busybox only. No internet, git, Node or pip packages inside the computer. It is an emulator, so it suits scripts and small projects, not heavy builds. A clean check is evidence, not proof.

## Requirements

Node 22 or newer, and about 700 MB of free memory for each world that runs at the same time.
