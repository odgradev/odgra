// Installs or removes the laptop machine: a small Linux system of Odgra's own, next to nothing else you have.
//   node machine.mjs install | remove | status
// On Windows it is a WSL 2 system of its own. On a Linux computer that may be changed freely, such as a CI
// runner, ODGRA_HOST_ROOT=1 sets it up on the computer itself through sudo: a btrfs file under /var/lib, a
// network bridge and the keeper as root.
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
export const HOST = process.platform === "linux" && process.env.ODGRA_HOST_ROOT === "1";
const sudo = (cmd, o = {}) =>
  spawnSync("sudo", ["-n", "sh", "-c", cmd], { encoding: "utf8", maxBuffer: 1 << 26, ...o });
export const supported = () =>
  HOST
    ? process.arch === "x64" && sudo("true").status === 0
    : process.platform === "win32" && process.arch === "x64" && wsl(["--status"]).status === 0;
export const installed = () =>
  HOST
    ? sudo("test -f /opt/odgra/ready").status === 0
    : wsl(["-l", "-q"]).stdout?.split(/\r?\n/).includes(NAME) &&
      wsl(["-d", NAME, "-u", "root", "--exec", "test", "-f", "/opt/odgra/ready"]).status === 0;

async function base() {
  console.log("Downloading Ubuntu 26.04 base (30 MB)");
  const r = await fetch(URL_);
  if (!r.ok) throw Error("download failed: " + r.status);
  const b = Buffer.from(await r.arrayBuffer());
  if (createHash("sha256").update(b).digest("hex") !== SHA)
    throw Error("the download does not match its checksum");
  return b;
}
const must = (what, x) => {
  if (x.status) throw Error(`${what}: ${(x.stderr || x.stdout || "").slice(-600)}`);
  return x.stdout;
};
// On this Linux computer itself, as root.
async function installHere() {
  if (!supported()) throw Error("ODGRA_HOST_ROOT=1 needs 64-bit Linux and sudo without a password");
  if (installed()) return console.log("Already installed.");
  const b = await base();
  must("copying", sudo("mkdir -p /opt/odgra && cat > /opt/odgra/base.tar.gz", { input: b }));
  console.log("Installing git, Node, Python and a compiler inside it (a few minutes)");
  console.log(
    must(
      "setup",
      sudo("cat > /opt/odgra/setup.sh && sh /opt/odgra/setup.sh /opt/odgra/base.tar.gz", {
        input: fs.readFileSync(path.join(here, "setup.sh")),
      }),
    ).trim(),
  );
  must("finishing", sudo("touch /opt/odgra/ready"));
  console.log("Ready.");
}
async function install() {
  if (HOST) return installHere();
  if (!supported())
    throw Error(
      "The laptop machine needs 64-bit Windows with WSL 2 for now. Install it with: wsl --install --no-distribution",
    );
  if (wsl(["-l", "-q"]).stdout.split(/\r?\n/).includes(NAME)) {
    if (installed()) return console.log("Already installed.");
    throw Error("An unfinished installation exists. Run remove first.");
  }
  const b = await base();
  fs.mkdirSync(home, { recursive: true });
  const tar = path.join(home, "base.tar.gz");
  fs.writeFileSync(tar, b);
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
    else if (what === "remove" && HOST) {
      must(
        "removing",
        sudo(
          "if mountpoint -q /w; then umount -l /w; fi; rm -f /var/lib/odgra.btrfs; rm -rf /opt/odgra; rmdir /w 2>/dev/null; ip link del ogbr0 2>/dev/null; true",
        ),
      );
      console.log("Removed.");
    } else if (what === "remove") {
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
