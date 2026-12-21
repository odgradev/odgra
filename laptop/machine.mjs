// Installs or removes the laptop machine: a small Linux system of Odgra's own, next to nothing else you have.
//   node machine.mjs install | remove | status
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const NAME = "odgra";
const here = path.dirname(fileURLToPath(import.meta.url)),
  home = path.join(os.homedir(), ".odgra", "machine"),
  URL_ =
    "https://cdimage.ubuntu.com/ubuntu-base/releases/26.04/release/ubuntu-base-26.04.1-base-amd64.tar.gz",
  SHA = "a496a960472ce474a59590b8987d3a1135d3cbef1991f3b1abe8cacfea8bf85a";
const wsl = (args, o = {}) =>
  spawnSync("wsl.exe", args, {
    env: { ...process.env, WSL_UTF8: "1" },
    encoding: "utf8",
    windowsHide: true,
    ...o,
  });
export const supported = () =>
  process.platform === "win32" && process.arch === "x64" && wsl(["--status"]).status === 0;
export const installed = () =>
  wsl(["-l", "-q"]).stdout?.split(/\r?\n/).includes(NAME) &&
  wsl(["-d", NAME, "-u", "root", "--exec", "test", "-f", "/opt/odgra/ready"]).status === 0;

async function install() {
  if (!supported())
    throw Error(
      "The laptop machine needs 64-bit Windows with WSL 2 for now. Install it with: wsl --install --no-distribution",
    );
  if (wsl(["-l", "-q"]).stdout.split(/\r?\n/).includes(NAME)) {
    if (installed()) return console.log("Already installed.");
    throw Error("An unfinished installation exists. Run remove first.");
  }
  console.log("Downloading Ubuntu 26.04 base (30 MB)");
  const r = await fetch(URL_);
  if (!r.ok) throw Error("download failed: " + r.status);
  const b = Buffer.from(await r.arrayBuffer());
  if (createHash("sha256").update(b).digest("hex") !== SHA)
    throw Error("the download does not match its checksum");
  fs.mkdirSync(home, { recursive: true });
  const tar = path.join(home, "base.tar.gz");
  fs.writeFileSync(tar, b);
  const must = (what, x) => {
    if (x.status) throw Error(`${what}: ${(x.stderr || x.stdout || "").slice(-600)}`);
    return x.stdout;
  };
  const root = (cmd, input) =>
    wsl(["-d", NAME, "-u", "root", "--exec", "sh", "-c", cmd], { input, maxBuffer: 1 << 26 });
  try {
    must(
      "creating the system",
      wsl(["--import", NAME, path.join(home, "disk"), tar, "--version", "2"]),
    );
    // Windows drives and Windows programs stay out of reach.
    must(
      "locking it down",
      root(
        "cat > /etc/wsl.conf",
        "[automount]\nenabled=false\nmountFsTab=false\n[interop]\nenabled=false\nappendWindowsPath=false\n",
      ),
    );
    must("restarting", wsl(["--terminate", NAME]));
    must("copying", root("mkdir -p /opt/odgra; cat > /opt/odgra/base.tar.gz", b));
    console.log("Installing git, Node, Python and a compiler inside it (a few minutes)");
    console.log(
      must(
        "setup",
        root(
          "tr -d '\\r' > /opt/odgra/setup.sh; sh /opt/odgra/setup.sh /opt/odgra/base.tar.gz",
          fs.readFileSync(path.join(here, "setup.sh")),
        ),
      ).trim(),
    );
    must("finishing", root("touch /opt/odgra/ready"));
  } catch (e) {
    wsl(["--unregister", NAME]);
    throw e;
  } finally {
    fs.rmSync(tar, { force: true });
  }
  console.log("Ready.");
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const what = process.argv[2];
    if (what === "install") await install();
    else if (what === "remove") {
      if (wsl(["--unregister", NAME]).status) throw Error("it is not installed");
      fs.rmSync(home, { recursive: true, force: true });
      console.log("Removed.");
    } else if (what === "status") console.log(installed() ? "installed" : "not installed");
    else throw Error("use: node machine.mjs install | remove | status");
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
