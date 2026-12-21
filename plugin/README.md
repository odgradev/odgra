# Odgra

A private Linux computer your coding agent can split, rewind and compare. It runs inside Node on your own machine, with no Docker and no cloud account.

## What it does

- **Try many fixes at once.** `fork` copies the whole running computer, tries a different idea in each copy and runs the same check in all of them.
- **Undo anything.** Every command is a step. `rewind` brings back files, processes and memory.
- **Check finished Python code.** `check` races it against independent versions on hundreds of inputs and shows where they disagree.
- **Stay safe.** Your project is not touched until `keep` writes the files you chose. It refuses to overwrite newer changes and never copies `.env` or key files.
- **Share a computer as a link.** `share` encrypts the computer on your machine and refuses to continue when it finds secrets.

## Limits

Python 3.14 and busybox only. No internet, git, Node or pip packages inside the computer. It is an emulator, so it suits scripts and small projects, not heavy builds. A clean check is evidence, not proof.

## Requirements

Node 22 or newer, and about 700 MB of free memory for each world that runs at the same time.
