# @odgra/odgra

**Computers that fork.** A private Linux computer your coding agent can split, rewind and compare, as an MCP server for any editor and as a command line. It runs inside Node on your own machine, with no Docker and no dependencies.

Website: [odgra.dev](https://odgra.dev) · Reference: [odgra.dev/docs](https://odgra.dev/docs) · Source: [github.com/odgradev/odgra](https://github.com/odgradev/odgra)

## In your editor

Odgra speaks the Model Context Protocol over stdio. Add it to the MCP settings of your editor:

```json
{
  "mcpServers": {
    "odgra": { "command": "npx", "args": ["-y", "@odgra/odgra", "mcp"] }
  }
}
```

That is the format of Cursor (`.cursor/mcp.json`), Windsurf (`~/.codeium/windsurf/mcp_config.json`) and Claude Desktop (`claude_desktop_config.json`). VS Code (`.vscode/mcp.json`) names the list `servers`:

```json
{
  "servers": {
    "odgra": { "type": "stdio", "command": "npx", "args": ["-y", "@odgra/odgra", "mcp"] }
  }
}
```

The agent passes the project folder in `project` the first time, or you set it once with `"env": { "ODGRA_PROJECT": "/path/to/project" }`. Claude Code and Codex can also install Odgra as a plugin: see the repository.

The agent gets `machine`, `put`, `run`, `fork`, `rewind`, `compare`, `merge`, `keep`, `check`, `storm`, `blame`, `flaky`, `culprit`, `audit`, `upgrade`, `runtime`, `pr`, `preview`, `look`, `ci`, `incident`, `share` and `unshare`. Your project is written to only by `keep`, which refuses to overwrite newer changes and never touches `.env` or key files.

## In a terminal

Run inside your project. The folder is copied into a private world first, and your files are never changed.

```sh
npx @odgra/odgra flaky "npm test" --runs 16   # tests that pass only sometimes, and why
npx @odgra/odgra culprit "npm test"           # the dependency update that broke the project
npx @odgra/odgra audit left-pad@1.3.0         # what installing a package touches, with fake secrets planted
npx @odgra/odgra upgrade "npm test"           # fix vulnerable packages, judged by your tests
npx @odgra/odgra runtime "npm test"           # the newest Node or Python your project works on
npx @odgra/odgra ci --fix                     # replay the failed GitHub Actions run, try fixes in worlds
npx @odgra/odgra race "npm test"              # one fix from every model, each in its own world
npx @odgra/odgra run "uname -a"               # one command in the small emulated Linux machine
```

`flaky`, `culprit` and `audit` exit with 1 when they find something, so they can guard a build.

## Machines

- **small** (built in): an emulated x86 computer with Python 3.14 and busybox, no internet. Files, running programs and memory can be rewound.
- **laptop**: full-speed Ubuntu with internet, git, Node, Python and a compiler, with copies of the whole disk in about 0.1 s. Set it up once with `npx @odgra/odgra machine install` (Windows with WSL 2, about 6 GB of disk; on a Linux computer you may change as root, such as a CI runner, with `ODGRA_HOST_ROOT=1`). Remove it with `npx @odgra/odgra machine remove`.
- **cloud**: the same on [Modal](https://modal.com), with your own Modal account. Pick it with `--machine cloud`.

## Limits

The small computer has no internet, git, Node or pip packages. The laptop machine rewinds files, not running programs, and its isolation is that of a container. A clean report is evidence, not proof.

MIT license.
