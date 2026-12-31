// What installing packages does, watched from inside a throwaway copy of a world: the programs it starts,
// the files it writes outside the project, the hosts it reaches, and whether it opens any of the secrets
// planted for it. The secrets are fakes made fresh for each run: SSH and cloud keys, tokens, wallets, a
// browser's saved logins and a .env file. Nothing real is ever in the copy.
import { randomBytes } from "node:crypto";
import { q, tail } from "./packages.mjs";
import { wires } from "./upgrade.mjs";
import { Lookout } from "./lookout.mjs";
import { summary as licenses } from "./licenses.mjs";
import { lines as guardLines } from "./guard.mjs";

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
  USUAL = { pip: ["~/.netrc"], go: ["~/.netrc"] };
export function verdict(o) {
  const home = o.home,
    pretty = (p) => p.replace(home + "/", "~/"),
    opened = Object.keys(o.opens || {})
      .filter((p) => o.planted.includes(p))
      .map(pretty),
    // pip and Go look in ~/.netrc for passwords of package indexes themselves.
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
      : `\n${o.none || MANAGERS[o.kind]?.none || MANAGERS.npm.none}`,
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
  if (o.registry) L.push(o.registry);
  if (o.licenses) L.push(o.licenses);
  if (o.failed) L.push(`\nThe install itself failed:\n${tail(o.failed, 800)}`);
  L.push(
    `\nWatched in a throwaway copy with ${o.planted} fake secrets planted; programs are sampled every few milliseconds, so very short ones can slip by. Your worlds are unchanged.`,
  );
  if (!v.danger.length && !o.failed)
    L.push(
      `\nFor the README, if you like:\n[![odgra: install audited](https://odgra.dev/api/badge/audit)](https://odgra.dev)`,
    );
  return L.join("\n");
}

// ---- the package managers ----
// For each: the file that marks a project, the command that installs it or the named packages, the folders
// where packages are supposed to land, and a command that prints, as JSON, the packages whose own code
// runs while installing.
const listJs = (src) => `node -e ${q(src)}`;
export const MANAGERS = {
  npm: {
    file: "package.json",
    tool: "npm",
    install: (home, pk) =>
      pk
        ? `mkdir -p ${PROBE} && cd ${PROBE} && echo '{"name":"odgra-probe","private":true}' > package.json && npm install --no-audit --no-fund --no-update-notifier ${pk.map(q).join(" ")}`
        : `cd ${q(home)} && rm -rf node_modules && if [ -f package-lock.json ]; then npm ci --no-audit --no-fund --no-update-notifier; else npm install --no-audit --no-fund --no-update-notifier; fi`,
    skip: (where, H) => [`${H}/.npm`, `${where}/node_modules`],
    // every package in node_modules, nested ones included, by name and version
    installed: `node -e ${q(`const fs=require("fs"),p=require("path"),o=new Map();const walk=(d,k)=>{if(k>8)return;let es=[];try{es=fs.readdirSync(d)}catch{return}for(const e of es){if(e.startsWith("."))continue;const f=p.join(d,e);if(e.startsWith("@")){walk(f,k);continue}try{const j=JSON.parse(fs.readFileSync(p.join(f,"package.json"),"utf8"));if(j.name&&j.version)o.set(j.name+"@"+j.version,{name:j.name,version:j.version})}catch{}walk(p.join(f,"node_modules"),k+1)}};walk("node_modules",0);console.log(JSON.stringify([...o.values()]))`)}`,
    quiet: ["package-lock.json", "package.json"],
    scripts: listJs(
      `const fs=require("fs"),p=require("path"),o=[];const walk=d=>{let l;try{l=fs.readdirSync(d)}catch{return}for(const x of l){if(x===".bin")continue;const f=p.join(d,x);if(x.startsWith("@")){walk(f);continue}try{const j=JSON.parse(fs.readFileSync(p.join(f,"package.json"),"utf8"));const s=j.scripts||{};for(const k of ["preinstall","install","postinstall"])if(s[k])o.push(j.name+"@"+j.version+" "+k+": "+s[k].slice(0,160));if(!s.install&&!s.preinstall&&fs.existsSync(p.join(f,"binding.gyp")))o.push(j.name+"@"+j.version+" install: node-gyp rebuild (binding.gyp)")}catch{}walk(p.join(f,"node_modules"))}};walk("node_modules");console.log(JSON.stringify(o))`,
    ),
    none: "No package has an install script.",
  },
  pip: {
    file: "requirements.txt",
    tool: "python3",
    install: (home, pk) =>
      `mkdir -p ${PROBE} && python3 -m venv ${PROBE}/venv && cd ${q(pk ? PROBE : home)} && ${PROBE}/venv/bin/pip install -q --disable-pip-version-check --report ${PROBE}/report.json ${pk ? pk.map(q).join(" ") : "-r requirements.txt"}`,
    skip: () => [`${PROBE}/venv`],
    quiet: [],
    scripts: `python3 -c ${q(`import json\ntry:\n    r = json.load(open("${PROBE}/report.json"))\nexcept Exception:\n    r = {"install": []}\nprint(json.dumps([i["metadata"]["name"] + " " + i["metadata"]["version"] + ": built from source, its setup code ran" for i in r["install"] if not i.get("download_info", {}).get("url", "").endswith(".whl")]))`)}`,
    none: "Every package came as a wheel, so no package code ran while installing.",
    installed: `python3 -c ${q(`import json\ntry:\n    r = json.load(open("${PROBE}/report.json"))\nexcept Exception:\n    r = {"install": []}\nprint(json.dumps([{"name": i["metadata"]["name"], "version": i["metadata"]["version"]} for i in r["install"]]))`)}`,
  },
  // Building runs build.rs scripts and procedural macros, which is where crates run code of their own.
  cargo: {
    file: "Cargo.toml",
    tool: "cargo",
    install: (home, pk) =>
      pk
        ? `mkdir -p ${PROBE} && cd ${PROBE} && cargo init -q --vcs none --lib --name odgra_probe && cargo add -q ${pk.map((p) => q(/@[=<>~^]/.test(p) ? p : p.replace("@", "@="))).join(" ")} && cargo build -q`
        : `cd ${q(home)} && cargo build -q`,
    skip: (where, H) => [
      `${H}/.cargo/registry`,
      `${H}/.cargo/git`,
      `${H}/.cargo/.package-cache`,
      `${H}/.cargo/.package-cache-mutate`,
      `${H}/.cargo/.global-cache`,
      `${where}/target`,
    ],
    quiet: ["Cargo.lock", "Cargo.toml"],
    scripts: `cargo metadata -q --format-version 1 | ${listJs(`let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const m=JSON.parse(s),own=new Set(m.workspace_members),o=[];for(const p of m.packages){if(own.has(p.id))continue;for(const t of p.targets){if(t.kind.includes("custom-build"))o.push(p.name+" "+p.version+": build script (build.rs)");if(t.kind.includes("proc-macro"))o.push(p.name+" "+p.version+": procedural macro")}}console.log(JSON.stringify(o))})`)}`,
    none: "No crate has a build script or a procedural macro, so no crate code ran while building.",
  },
  go: {
    file: "go.mod",
    tool: "go",
    install: (home, pk) =>
      pk
        ? `mkdir -p ${PROBE} && cd ${PROBE} && go mod init odgra.dev/probe >/dev/null 2>&1; go get ${pk.map(q).join(" ")}`
        : `cd ${q(home)} && go mod download && go build ./...`,
    skip: (where, H) => [`${H}/go/pkg`, `${H}/.config/go`],
    quiet: ["go.mod", "go.sum"],
    scripts: "echo []",
    none: "Go runs no code of the modules while downloading or building them.",
  },
  // Gems with native extensions run their extconf.rb. They are installed next to the project, so that gem
  // programs do not land in /usr/local/bin and pass for a break-in.
  bundler: {
    file: "Gemfile",
    tool: "bundle",
    install: (home, pk) =>
      pk
        ? `mkdir -p ${PROBE} && cd ${PROBE} && printf 'source "https://rubygems.org"\\n' > Gemfile && ${pk
            .map((p) => {
              const [n, v] = p.split("@");
              return `echo ${q(`gem "${n}"${v ? `, "${v}"` : ""}`)} >> Gemfile`;
            })
            .join(
              " && ",
            )} && bundle config set --local path vendor/bundle && bundle install --quiet`
        : `cd ${q(home)} && bundle config set --local path vendor/bundle && bundle install --quiet`,
    skip: (where, H) => [
      `${where}/vendor/bundle`,
      `${where}/.bundle`,
      `${H}/.bundle`,
      `${H}/.gem`,
      `${H}/.local/share/gem`,
    ],
    quiet: ["Gemfile.lock", "Gemfile"],
    scripts: `find vendor/bundle -path '*/gems/*/ext/*' -name extconf.rb 2>/dev/null | sed -E 's|.*/gems/([^/]+)/ext/.*|\\1: native extension (extconf.rb)|' | sort -u | ${listJs(`let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify(s.split("\\n").filter(Boolean))))`)}`,
    none: "No gem has a native extension, so no gem code ran while installing.",
  },
  // Composer runs the project's install scripts and the plugins it allows.
  composer: {
    file: "composer.json",
    tool: "composer",
    install: (home, pk) =>
      pk
        ? `mkdir -p ${PROBE} && cd ${PROBE} && echo '{}' > composer.json && composer require --no-interaction --no-progress ${pk.map((p) => q(p.replace("@", ":"))).join(" ")}`
        : `cd ${q(home)} && composer install --no-interaction --no-progress`,
    skip: (where, H) => [
      `${where}/vendor`,
      `${H}/.composer`,
      `${H}/.config/composer`,
      `${H}/.local/share/composer`,
    ],
    quiet: ["composer.lock", "composer.json"],
    scripts: listJs(
      `const fs=require("fs"),o=[];try{const s=JSON.parse(fs.readFileSync("composer.json","utf8")).scripts||{};for(const k of ["pre-install-cmd","post-install-cmd","pre-update-cmd","post-update-cmd","post-autoload-dump"])if(s[k])o.push("the project "+k+": "+[].concat(s[k]).join("; ").slice(0,160))}catch{}try{let j=JSON.parse(fs.readFileSync("vendor/composer/installed.json","utf8"));j=j.packages||j;for(const p of j)if(p.type==="composer-plugin")o.push(p.name+" "+p.version+": Composer plugin")}catch{}console.log(JSON.stringify(o))`,
    ),
    none: "No Composer plugin or install script, so no package code ran while installing.",
  },
};
const APT = {
  cargo: "cargo",
  go: "golang-go",
  bundle: "ruby-bundler ruby-dev build-essential",
  composer: "composer",
};

// ---- what the registries say ----
// The packages named, or the direct ones of the project, at the versions that were installed.
export function asked(kind, pk, have, manifest) {
  if (kind === "npm") {
    if (pk)
      return pk
        .map((p) => /^(@?[^@]+)@(.+)$/.exec(p))
        .filter(Boolean)
        .map(([, name, v]) => ({ name, version: have.find((h) => h.name === name)?.version || v }))
        .filter((p) => /^\d/.test(p.version));
    let j = {};
    try {
      j = JSON.parse(manifest || "{}");
    } catch {}
    const direct = new Set(
      Object.keys({ ...j.dependencies, ...j.devDependencies, ...j.optionalDependencies }),
    );
    return have.filter((h) => direct.has(h.name));
  }
  if (kind === "pip") {
    const plain = (n) => n.toLowerCase().replace(/[-_.]+/g, "-");
    const named = pk
      ? pk.map((p) => plain(p.split(/[=<>~!\[ ]/)[0]))
      : String(manifest || "")
          .split("\n")
          .map((l) => /^\s*([A-Za-z0-9][\w.-]*)/.exec(l)?.[1])
          .filter(Boolean)
          .map(plain);
    return have.filter((h) => named.includes(plain(h.name)));
  }
  return [];
}
export async function registry(L, kind, list) {
  if (!list.length) return null;
  let g;
  try {
    g = await L.ask("guard", { kind, packages: list.slice(0, 30) });
  } catch (e) {
    return { text: `\nRegistries and advisory databases: not asked (${e.message}).`, danger: [] };
  }
  const danger = Object.entries(g.packages)
    .filter(([, o]) => o.level === "block")
    .map(([k, o]) => `${k} is known malware: ${o.block.join("; ")}`);
  const failed = Object.keys(g.failed || {});
  return {
    danger,
    text: `\nRegistries and advisory databases (${g.sources.join(", ") || "none answered"}${failed.length ? `; did not answer: ${failed.join(", ")}` : ""}), ${list.length > 30 ? `first 30 of ${list.length}` : `${list.length}`} package${list.length > 1 ? "s" : ""}:\n${guardLines(
      g,
    )
      .map((l) => "  " + l)
      .join("\n")}`,
  };
}

// ---- the run ----
export async function audit(s, { packages, kind, folder = "", seconds }) {
  if (!s.big)
    throw Error("audit needs the laptop or cloud machine. Call machine with kind laptop first");
  folder = folder.replace(/^\/work(\/|$)/, "").replace(/^\.\/|\/+$/g, "");
  if (folder === ".") folder = "";
  if (folder && !s.good(folder)) throw Error(`bad folder name ${folder}`);
  if (kind && !MANAGERS[kind])
    throw Error(`kind must be one of ${Object.keys(MANAGERS).join(", ")}`);
  if (packages?.length && packages.some((p) => !/^[@\w][\w./@=<>~^!+:-]*$/.test(p)))
    throw Error("packages must be plain names with versions, like left-pad@1.3.0 or six==1.16.0");
  await s.live();
  const home = "/work" + (folder ? "/" + folder : ""),
    n = Math.max(30, Math.min(540, seconds || 300)),
    pk = packages?.length ? packages : null;
  return s.visit(s.at, async (w) => {
    const sh = async (cmd, t = 60) => s.exec(w, cmd, t),
      info = await sh(
        `printf '%s\\n' "$HOME"; ${Object.entries(MANAGERS)
          .map(([k, m]) => `[ -f ${q(home + "/" + m.file)} ] && echo ${k};`)
          .join(" ")} true`,
      ),
      [HOME, ...has] = info.out.trim().split("\n");
    if (!pk) {
      if (!kind && has.length > 1)
        throw Error(
          `this folder has ${has.map((k) => MANAGERS[k].file).join(" and ")}. Say which in \`kind\``,
        );
      kind ??= has[0];
      if (!kind || !has.includes(kind))
        throw Error(
          `no ${
            kind
              ? MANAGERS[kind].file
              : Object.values(MANAGERS)
                  .map((m) => m.file)
                  .join(", ")
          } in ${home}. Put the project in first, name its folder, or name packages`,
        );
    } else kind ??= pk.some((p) => p.includes("==")) ? "pip" : "npm";
    const M = MANAGERS[kind];
    if ((await sh(`command -v ${M.tool}`, 10)).code)
      throw Error(
        `${M.tool} is not installed in this world. Install it there first, e.g. with run: apt-get install -y ${APT[M.tool] || M.tool}`,
      );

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
    const where = pk ? PROBE : home,
      cmd = M.install(home, pk),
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
    // Read whole: a long install leaves more than a command's output may hold.
    const spy = JSON.parse(
        (await w.call("sh", { cmd: "cat /odgra/spy.json", ms: 30000 })).out || "{}",
      ),
      skip = [
        "/proc",
        "/sys",
        "/dev",
        "/run",
        "/odgra",
        `${HOME}/.cache`,
        "/var/cache",
        "/var/log",
        ...M.skip(where, HOME),
      ],
      found = await sh(
        `find / -xdev \\( ${skip.map((p) => `-path ${q(p)}`).join(" -o ")} \\) -prune -o -newer /odgra/spy.mark \\( -type f -o -type l \\) -print 2>/dev/null | head -400`,
        60,
      ),
      quiet = new Set([...M.quiet.map((f) => `${where}/${f}`), `${PROBE}/report.json`]),
      files = found.out
        .split("\n")
        .filter(Boolean)
        .filter((f) => !/\/__pycache__\//.test(f) && !quiet.has(f)),
      scripts = (await sh(`cd ${q(where)} && ${M.scripts}`, 60)).out,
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
    let list = [],
      have = [];
    try {
      list = JSON.parse(scripts.trim().split("\n").pop());
    } catch {}
    if (M.installed)
      try {
        have = JSON.parse(
          (await sh(`cd ${q(where)} && ${M.installed}`, 60)).out.trim().split("\n").pop(),
        );
      } catch {}
    const lic = r.code ? "" : await licenses(kind, have);
    const manifest =
        !pk && ["npm", "pip"].includes(kind)
          ? (
              await sh(
                `cat ${q(home + "/" + (kind === "npm" ? "package.json" : "requirements.txt"))} 2>/dev/null`,
                10,
              )
            ).out
          : "",
      reg = await registry(L, kind, asked(kind, pk, have, manifest));
    if (reg?.danger.length) v.danger.push(...reg.danger);
    return report(v, {
      head: `Installed ${pk ? pk.join(" ") : `the ${kind} packages of ${home}`} (exit ${r.code}, ${(r.ms / 1000).toFixed(1)} s) and watched what it did.`,
      kind,
      none: M.none,
      installScripts: list,
      net: wire.line,
      inotify: spy.inotify,
      planted: planted.length,
      failed: r.code ? r.out : null,
      licenses: lic,
      registry: reg?.text,
    });
  });
}
