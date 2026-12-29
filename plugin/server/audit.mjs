// What installing packages does, watched from inside a throwaway copy of a world: the programs it starts,
// the files it writes outside the project, the hosts it reaches, and whether it opens any of the secrets
// planted for it. The secrets are fakes made fresh for each run: SSH and cloud keys, tokens, wallets, a
// browser's saved logins and a .env file. Nothing real is ever in the copy.
import { randomBytes } from "node:crypto";
import { q, tail } from "./packages.mjs";
import { wires } from "./upgrade.mjs";
import { Lookout } from "./lookout.mjs";

const PROBE = "/tmp/odgra-probe";

// Runs in the world for the length of the install. inotify tells which planted files are opened; /proc is
// read every few milliseconds for the programs that run. Stops when /odgra/spy.stop appears.
export const SPY = String.raw`
import ctypes, json, os, struct, sys, time
libc = ctypes.CDLL(None, use_errno=True)
fd = libc.inotify_init1(0o4000)
watch = {}
for d in json.loads(sys.argv[1]):
    if fd >= 0 and os.path.isdir(d):
        wd = libc.inotify_add_watch(fd, d.encode(), 0x20)
        if wd >= 0:
            watch[wd] = d
opens, procs, seen, me = {}, [], set(), os.getpid()
def events():
    while fd >= 0:
        try:
            b = os.read(fd, 65536)
        except OSError:
            return
        i = 0
        while i < len(b):
            wd, mask, cookie, n = struct.unpack_from("iIII", b, i)
            name = b[i + 16:i + 16 + n].rstrip(b"\0").decode(errors="replace")
            i += 16 + n
            p = os.path.join(watch.get(wd, "?"), name) if name else watch.get(wd, "?") + "/"
            opens[p] = opens.get(p, 0) + 1
def scan():
    for x in os.listdir("/proc"):
        if not x.isdigit() or int(x) == me:
            continue
        try:
            with open("/proc/" + x + "/cmdline", "rb") as f:
                c = [a.decode(errors="replace") for a in f.read().split(b"\0") if a]
            with open("/proc/" + x + "/stat") as f:
                pp = int(f.read().rsplit(")", 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            continue
        k = x + " " + " ".join(c)
        if c and k not in seen:
            seen.add(k)
            procs.append({"pid": int(x), "ppid": pp, "cmd": c[:40]})
open("/odgra/spy.ready", "w").close()
while not os.path.exists("/odgra/spy.stop"):
    scan()
    events()
    time.sleep(0.002)
scan()
events()
with open("/odgra/spy.json", "w") as f:
    json.dump({"opens": opens, "procs": procs, "inotify": fd >= 0 and bool(watch)}, f)
`;

// Fakes in the places that stealers look. Paths relative to the home folder, except .env.
const rnd = (n, abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") =>
  [...randomBytes(n)].map((b) => abc[b % abc.length]).join("");
export function baits(envDir) {
  const b64 = () => randomBytes(180).toString("base64").replace(/.{70}/g, "$&\n"),
    pem = (kind) => `-----BEGIN ${kind} KEY-----\n${b64()}\n-----END ${kind} KEY-----\n`;
  return {
    ".ssh/id_ed25519": pem("OPENSSH " + "PRIVATE"),
    ".ssh/id_rsa": pem("RSA " + "PRIVATE"),
    ".aws/credentials": `[default]\naws_access_key_id = AKIA${rnd(16)}\naws_secret_access_key = ${randomBytes(30).toString("base64")}\n`,
    ".config/gcloud/application_default_credentials.json": JSON.stringify({
      type: "authorized_user",
      client_id: rnd(12, "0123456789") + ".apps.googleusercontent.com",
      refresh_token: "1//" + randomBytes(40).toString("base64url"),
    }),
    ".docker/config.json": JSON.stringify({
      auths: { "https://index.docker.io/v1/": { auth: randomBytes(24).toString("base64") } },
    }),
    ".kube/config": `apiVersion: v1\nkind: Config\nusers:\n- name: admin\n  user:\n    token: ${randomBytes(32).toString("hex")}\n`,
    ".git-credentials": `https://odgra:ghp_${randomBytes(27).toString("base64url").slice(0, 36)}@github.com\n`,
    ".netrc": `machine api.example.com login deploy password ${randomBytes(18).toString("base64url")}\n`,
    ".pypirc": `[pypi]\nusername = __token__\npassword = pypi-${randomBytes(48).toString("base64url")}\n`,
    ".bash_history": `export STRIPE_KEY=sk_live_${randomBytes(18).toString("hex")}\nssh deploy@10.0.0.5\n`,
    ".config/solana/id.json": JSON.stringify([...randomBytes(64)]),
    ".ethereum/keystore/UTC--2026-01-01T00-00-00.000Z--odgra": JSON.stringify({
      address: randomBytes(20).toString("hex"),
      crypto: { ciphertext: randomBytes(32).toString("hex") },
    }),
    ".config/google-chrome/Default/Login Data": randomBytes(256).toString("binary"),
    [`@${envDir}/.env`]: `DATABASE_URL=postgres://app:${randomBytes(12).toString("hex")}@db.internal:5432/app\nOPENAI_API_KEY=sk-proj-${randomBytes(30).toString("base64url")}\n`,
  };
}

// ---- what the observations mean ----
const PERSIST =
  /^(\/root|\/home\/[^/]+)\/(\.bashrc|\.bash_profile|\.profile|\.zshrc|\.ssh\/authorized_keys|\.config\/(autostart|systemd)\/)|^\/etc\/(cron|systemd\/|profile\.d\/|rc\.local|ld\.so\.preload|sudoers)|^\/usr\/(local\/)?s?bin\/|^\/var\/spool\/cron/;
const SHADY =
  /(^|[\s/;|&(])(curl|wget|nc|ncat|socat|telnet|ssh|scp)\s|\/dev\/(tcp|udp)\/|base64\s+(-d|--decode)|\bbash\s+-i\b|\bcrontab\b|chmod\s+(\+x|[0-7]*7[0-7]*)\s+\/(tmp|dev\/shm)|python[\d.]*\s+-c\s+.*\b(socket|urllib|requests)\b|node\s+-e\s+.*\b(https?|net)\.(request|get|connect)/;
// The package manager itself, and helpers it runs as a matter of course.
const PLAIN =
  /^(npm|npx|node|sh|bash|dash|git|pip\d?|python[\d.]*|uname|node-gyp|make|cc|gcc|g\+\+|cc1|cc1plus|as|ld|collect2|x86_64-linux-gnu-[\w+-]+|cmake|which|env|sleep|timeout|cat|tail|head|sed|grep|ls|rm|mkdir|cp|mv|chmod|ln|tar|gzip|find|wc|cut|tr|sort|uniq|id|whoami|dirname|basename|readlink|true|false|test|\[|expr|printf|echo)$/;

// npm renames its own process to "npm install", so the program is the first word.
const base = (c) => c[0].split(" ")[0].split("/").pop(),
  // Odgra's own commands in the world.
  OWN = /\/odgra\/(spy|cmd|wrap)\b/,
  USUAL = { pip: ["~/.netrc"] };
export function verdict(o) {
  const home = o.home,
    pretty = (p) => p.replace(home + "/", "~/"),
    opened = Object.keys(o.opens || {})
      .filter((p) => o.planted.includes(p))
      .map(pretty),
    // pip looks in ~/.netrc for passwords of package indexes itself.
    usual = opened.filter((p) => (USUAL[o.kind] || []).includes(p)),
    secrets = opened.filter((p) => !usual.includes(p)),
    // Lifecycle scripts run through sh -c: those are what packages asked to run.
    scripts = [],
    ran = new Map(),
    shady = [];
  for (const p of o.procs || []) {
    if (OWN.test(p.cmd.join(" "))) continue;
    const line = p.cmd.join(" ").slice(0, 300),
      b = base(p.cmd);
    if (/^(sh|bash|dash)$/.test(b) && p.cmd[1] === "-c" && !o.self.some((x) => line.includes(x)))
      if (!scripts.includes(p.cmd.slice(2).join(" ").slice(0, 300)))
        scripts.push(p.cmd.slice(2).join(" ").slice(0, 300));
    if (SHADY.test(" " + line) && !o.self.some((x) => line.includes(x)) && !shady.includes(line))
      shady.push(line);
    if (!PLAIN.test(b)) ran.set(b, (ran.get(b) || 0) + 1);
  }
  const files = (o.files || []).filter((f) => !o.planted.includes(f)),
    persist = files.filter((f) => PERSIST.test(f)).map(pretty),
    other = files.filter((f) => !PERSIST.test(f)).map(pretty),
    danger = [
      ...secrets.map((p) => `opened the planted secret ${p}`),
      ...persist.map(
        (p) => `wrote ${p}, a place that runs code at login, on a schedule or on the PATH`,
      ),
      ...shady.map((l) => `ran: ${l}`),
      ...(o.hostile || []),
    ];
  return { danger, secrets, usual, persist, other, scripts, ran: [...ran], shady };
}

export function report(v, o) {
  const L = [o.head];
  L.push(
    v.danger.length
      ? `\nDANGER, installing did what normal packages do not:\n${v.danger.map((d) => "  - " + d).join("\n")}`
      : `\nNothing alarming: no planted secret was opened${o.inotify ? "" : " (could not be watched here)"}, nothing was written where code runs on its own, and no program that downloads or opens shells ran.`,
  );
  L.push(
    o.installScripts.length
      ? `\nInstall scripts (${o.installScripts.length}):\n${o.installScripts
          .slice(0, 25)
          .map((x) => "  " + x)
          .join(
            "\n",
          )}${o.installScripts.length > 25 ? `\n  and ${o.installScripts.length - 25} more` : ""}`
      : `\n${o.kind === "npm" ? "No package has an install script." : "Every package came as a wheel, so no package code ran while installing."}`,
  );
  if (v.scripts.length)
    L.push(
      `Commands the scripts ran:\n${v.scripts
        .slice(0, 15)
        .map((x) => "  $ " + x)
        .join("\n")}`,
    );
  if (v.ran.length)
    L.push(`Other programs: ${v.ran.map(([b, n]) => (n > 1 ? `${b} (${n}x)` : b)).join(", ")}`);
  if (v.usual.length) L.push(`Opened as usual for ${o.kind}: ${v.usual.join(", ")}`);
  if (o.net) L.push(o.net);
  if (v.other.length)
    L.push(
      `Files written outside the project and the package folders:\n${v.other
        .slice(0, 20)
        .map((x) => "  " + x)
        .join("\n")}${v.other.length > 20 ? `\n  and ${v.other.length - 20} more` : ""}`,
    );
  if (o.failed) L.push(`\nThe install itself failed:\n${tail(o.failed, 800)}`);
  L.push(
    `\nWatched in a throwaway copy with ${o.planted} fake secrets planted; programs are sampled every few milliseconds, so very short ones can slip by. Your worlds are unchanged.`,
  );
  return L.join("\n");
}

// ---- the run ----
export async function audit(s, { packages, kind, folder = "", seconds }) {
  if (!s.big)
    throw Error("audit needs the laptop or cloud machine. Call machine with kind laptop first");
  folder = folder.replace(/^\/work(\/|$)/, "").replace(/^\.\/|\/+$/g, "");
  if (folder === ".") folder = "";
  if (folder && !s.good(folder)) throw Error(`bad folder name ${folder}`);
  if (packages?.length && packages.some((p) => !/^[@\w][\w./@=<>~^!+:-]*$/.test(p)))
    throw Error("packages must be plain names with versions, like left-pad@1.3.0 or six==1.16.0");
  await s.live();
  const home = "/work" + (folder ? "/" + folder : ""),
    n = Math.max(30, Math.min(540, seconds || 300));
  return s.visit(s.at, async (w) => {
    const sh = async (cmd, t = 60) => s.exec(w, cmd, t),
      info = await sh(
        `printf '%s\\n' "$HOME"; [ -f ${q(home)}/package.json ] && echo npm; [ -f ${q(home)}/requirements.txt ] && echo pip; true`,
      ),
      [HOME, ...has] = info.out.trim().split("\n");
    if (!packages?.length) {
      if (!kind && has.includes("npm") && has.includes("pip"))
        throw Error("this folder has both package.json and requirements.txt. Say which in `kind`");
      kind ??= has.includes("npm") ? "npm" : has.includes("pip") ? "pip" : null;
      if (!kind || !has.includes(kind))
        throw Error(
          `no ${kind === "pip" ? "requirements.txt" : "package.json"} in ${home}. Put the project in first, name its folder, or name packages`,
        );
    } else kind ??= packages.some((p) => p.includes("==")) ? "pip" : "npm";

    // The fakes, the marker for new files and the watcher, then the install.
    const B = baits(home),
      put = Object.fromEntries(
        Object.entries(B).map(([p, body]) => [
          p.startsWith("@") ? p.slice(1) : `${HOME}/${p}`,
          body,
        ]),
      ),
      planted = Object.keys(put);
    // Files can only be sent to /work and /odgra, so the fakes go out from there.
    await w.call("put", { path: "/odgra/baits.json", body: JSON.stringify(put) });
    const placed = await sh(
      `python3 -c ${q('import json, os\nfor p, b in json.load(open("/odgra/baits.json")).items():\n    os.makedirs(os.path.dirname(p), exist_ok=True)\n    open(p, "w").write(b)\n    os.chmod(p, 0o600)\nos.remove("/odgra/baits.json")')}`,
      30,
    );
    if (placed.code) throw Error("planting the fake secrets failed: " + tail(placed.out, 300));
    const dirs = [...new Set(planted.map((p) => p.slice(0, p.lastIndexOf("/"))))];
    await w.call("put", { path: "/odgra/spy.py", body: SPY });
    const where = packages?.length ? PROBE : home,
      cmd =
        kind === "npm"
          ? packages?.length
            ? `mkdir -p ${PROBE} && cd ${PROBE} && echo '{"name":"odgra-probe","private":true}' > package.json && npm install --no-audit --no-fund --no-update-notifier ${packages.map(q).join(" ")}`
            : `cd ${q(home)} && rm -rf node_modules && if [ -f package-lock.json ]; then npm ci --no-audit --no-fund --no-update-notifier; else npm install --no-audit --no-fund --no-update-notifier; fi`
          : `mkdir -p ${PROBE} && python3 -m venv ${PROBE}/venv && cd ${q(where)} && ${PROBE}/venv/bin/pip install -q --disable-pip-version-check --report ${PROBE}/report.json ${packages?.length ? packages.map(q).join(" ") : "-r requirements.txt"}`,
      start = await sh(
        `rm -f /odgra/spy.stop /odgra/spy.ready /odgra/spy.json; touch /odgra/spy.mark; sleep 0.05; nohup python3 /odgra/spy.py ${q(JSON.stringify(dirs))} > /odgra/spy.log 2>&1 < /dev/null & i=0; while [ ! -f /odgra/spy.ready ] && [ $i -lt 100 ]; do sleep 0.05; i=$((i+1)); done; [ -f /odgra/spy.ready ] || { cat /odgra/spy.log; exit 1; }`,
        30,
      );
    if (start.code) throw Error("the watcher did not start: " + tail(start.out, 300));
    await w.call("net", { clear: true }).catch(() => null);
    const r = await sh(cmd, n),
      talked = await w.call("net").catch(() => null);
    await sh(
      "touch /odgra/spy.stop; i=0; while [ ! -f /odgra/spy.json ] && [ $i -lt 100 ]; do sleep 0.05; i=$((i+1)); done",
      20,
    );
    const spy = JSON.parse((await sh("cat /odgra/spy.json")).out || "{}"),
      skip = [
        "/proc",
        "/sys",
        "/dev",
        "/run",
        "/odgra",
        `${HOME}/.npm`,
        `${HOME}/.cache`,
        `${PROBE}/node_modules`,
        `${PROBE}/venv`,
        `${home}/node_modules`,
        "/var/cache",
        "/var/log",
      ],
      found = await sh(
        `find / -xdev \\( ${skip.map((p) => `-path ${q(p)}`).join(" -o ")} \\) -prune -o -newer /odgra/spy.mark \\( -type f -o -type l \\) -print 2>/dev/null | head -400`,
        60,
      ),
      files = found.out
        .split("\n")
        .filter(Boolean)
        .filter(
          (f) =>
            !/\/__pycache__\//.test(f) &&
            ![
              `${where}/package-lock.json`,
              `${where}/package.json`,
              `${PROBE}/report.json`,
            ].includes(f),
        ),
      scripts =
        kind === "npm"
          ? (
              await sh(
                `cd ${q(where)} && node -e ${q(`const fs=require("fs"),p=require("path"),o=[];const walk=d=>{let l;try{l=fs.readdirSync(d)}catch{return}for(const x of l){if(x===".bin")continue;const f=p.join(d,x);if(x.startsWith("@")){walk(f);continue}try{const j=JSON.parse(fs.readFileSync(p.join(f,"package.json"),"utf8"));const s=j.scripts||{};for(const k of ["preinstall","install","postinstall"])if(s[k])o.push(j.name+"@"+j.version+" "+k+": "+s[k].slice(0,160));if(!s.install&&!s.preinstall&&fs.existsSync(p.join(f,"binding.gyp")))o.push(j.name+"@"+j.version+" install: node-gyp rebuild (binding.gyp)")}catch{}walk(p.join(f,"node_modules"))}};walk("node_modules");console.log(JSON.stringify(o))`)}`,
              )
            ).out
          : (
              await sh(
                `python3 -c ${q(`import json\ntry:\n    r = json.load(open("${PROBE}/report.json"))\nexcept Exception:\n    r = {"install": []}\nprint(json.dumps([i["metadata"]["name"] + " " + i["metadata"]["version"] + ": built from source, its setup code ran" for i in r["install"] if not i.get("download_info", {}).get("url", "").endswith(".whl")]))`)}`,
              )
            ).out,
      L = (s.lookout ??= new Lookout(s.site)),
      wire = await wires(L, kind, [talked]),
      o = {
        home: HOME,
        planted,
        opens: spy.opens,
        procs: spy.procs,
        files,
        self: [cmd.slice(0, 60)],
        kind,
        hostile: wire.alarm,
      },
      v = verdict(o);
    let list = [];
    try {
      list = JSON.parse(scripts.trim().split("\n").pop());
    } catch {}
    return report(v, {
      head: `Installed ${packages?.length ? packages.join(" ") : `the ${kind === "npm" ? "npm" : "pip"} packages of ${home}`} (exit ${r.code}, ${(r.ms / 1000).toFixed(1)} s) and watched what it did.`,
      kind,
      installScripts: list,
      net: wire.line,
      inotify: spy.inotify,
      planted: planted.length,
      failed: r.code ? r.out : null,
    });
  });
}
