// A newer Node or Python: when does the current one lose support, and on which newer one does the project still work?
import { Advisories, order, line } from "./advisories.mjs";
import {
  npm,
  pip,
  q,
  tail,
  bench,
  judge,
  Road,
  preview,
  malware,
  plain,
  REQ,
} from "./packages.mjs";
import { places, move, watched, calendar, newer, tag, release } from "./versions.mjs";

const RT = "/odgra/rt",
  SYSTEM = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

// Official builds, checked against the published checksums. Python comes through uv, which does that itself.
const fetchers = {
  node: (r) => `d=${RT}/${r.name}
a=$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/'); f=node-v${r.latest}-linux-$a.tar.xz; u=https://nodejs.org/dist/v${r.latest}
cd ${RT} && curl -fsSL --retry 3 -O $u/$f && curl -fsSL --retry 3 $u/SHASUMS256.txt | grep " $f\\$" | sha256sum -c --quiet - && mkdir $d.part && tar -xJf $f -C $d.part --strip-components=1 && rm $f && mv $d.part $d`,
  python: (r) =>
    `p=$(UV_PYTHON_INSTALL_DIR=${RT}/uv ${RT}/tool/bin/uv python install -q ${r.name} && UV_PYTHON_INSTALL_DIR=${RT}/uv ${RT}/tool/bin/uv python find --managed-python ${r.name}) && ln -sfn "$(dirname "$(dirname "$(readlink -f "$p")")")" ${RT}/${r.name}`,
};
const fresh = (name) =>
  `rm -rf node_modules /odgra/venv; unset VIRTUAL_ENV; export PATH=${RT}/${name}/bin:${SYSTEM}`;

// Exact pins become "this version or a later one of the same line", so that pip may pick builds for the new Python.
export const loosen = (text) =>
  text.replace(/[^\r\n]+/g, (l) => {
    const m = REQ.exec(l),
      v = m && /^==\s*(\d[\w.]*)$/.exec(m[4].trim())?.[1];
    if (!v) return l;
    const [a, b] = line(v).split(".").map(Number);
    return `${m[1]}${m[2]}${m[3] || ""}>=${v},<${b === undefined ? a + 1 : `0.${b + 1}`}${m[5]}`;
  });
const ago = (day, today) => {
  const m = Math.round((new Date(today) - new Date(day)) / 2629800000);
  return m < 1
    ? "this month"
    : m < 24
      ? `${m} month${m > 1 ? "s" : ""} ago`
      : `${Math.floor(m / 12)} years ago`;
};

export async function runtime(s, { check, folder = "", kind, from, to, seconds }) {
  folder = folder.replace(/^\/work(\/|$)/, "").replace(/^\.\/|\/+$/g, "");
  if (folder === ".") folder = "";
  if (folder && !s.good(folder)) throw Error(`bad folder name ${folder}`);
  const began = Date.now(),
    left = () => 470 - (Date.now() - began) / 1000,
    today = new Date().toISOString().slice(0, 10),
    home = "/work" + (folder ? "/" + folder : ""),
    box = bench(s, home, left);
  seconds = Math.min(seconds || 120, 240);
  await s.live();
  const start = s.at;

  // ---- which version is it now ----
  const seen = await s.visit(start, async (w) => {
    const top = await s.exec(
        w,
        `cd ${q(home)} || exit 1; ls -A; [ -d .github/workflows ] && ls -d .github/workflows/*; true`,
        20,
      ),
      files = {};
    if (top.code) throw Error(`there is no folder ${home}. Put the project in first`);
    const names = top.out.split("\n").filter(Boolean),
      take = async (f) => {
        if (s.good(f) && files[f] === undefined) {
          const t = await box(w).read(f);
          if (t) files[f] = t;
        }
      };
    for (const f of names) if (watched("node", f) || watched("python", f)) await take(f);
    return { files, npm: names.includes("package.json"), pip: names.includes("requirements.txt") };
  });
  if (!kind) {
    const node = seen.npm || places("node", seen.files).length > 0,
      python = seen.pip || places("python", seen.files).length > 0;
    if (node === python)
      throw Error(
        node
          ? "this folder uses both Node and Python. Say which in `kind`"
          : `nothing in ${home} looks like a Node or Python project. Put the project in first, or name its folder`,
      );
    kind = node ? "node" : "python";
  }
  const Name = kind === "node" ? "Node" : "Python",
    named = places(kind, seen.files),
    firm = named.filter((p) => p.release && p.how !== "range"),
    all = await calendar(kind),
    want = (v, what) => {
      const r = release(kind, v),
        x = all.find((y) => y.name === r);
      if (!x) throw Error(`${what}: ${Name} ${v} is not a known release`);
      return x;
    };
  from ??= (firm.length ? firm : named.filter((p) => p.release))
    .map((p) => p.release)
    .sort(order)[0];
  if (!from)
    throw Error(
      `no file in ${home} names a ${Name} version. Ask the user which one they run and pass it in \`from\``,
    );
  const now = want(from, "from"),
    alive = now.ends > today,
    goals = to ? [want(to, "to")] : newer(kind, all, now.name, today).slice(-5),
    others = [...new Set(firm.map((p) => p.release))].filter((r) => r !== now.name),
    head = [
      `${Name} ${now.name} ${alive ? `gets security fixes until ${now.ends}` : `has had no security fixes since ${now.ends}, ${ago(now.ends, today)}`} (endoflife.date).`,
      named.length
        ? `Named in: ${[...new Set(named.map((p) => `${p.file} (${p.value})`))].join(", ")}`
        : "",
      others.length
        ? `The files disagree: ${Name} ${others.join(" and ")} ${others.length > 1 ? "are" : "is"} named too.`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
  const life = (r) => `security fixes until ${r.ends}`;
  if (to && order(goals[0].name, now.name) <= 0)
    throw Error(`${Name} ${goals[0].name} is not newer than ${now.name}`);
  if (!goals.length)
    return `${head}\n\nNo newer ${kind === "node" ? "long-term support " : ""}release exists. Nothing to do.`;
  if (!check)
    return `${head}\n\nNewer releases${kind === "node" ? " with long-term support" : ""}: ${goals.map((r) => `${r.name} (${life(r)})`).join(", ")}\n\nNothing was changed. Call runtime again with check, the command that runs the project's tests, and they are tried.`;

  // ---- all versions side by side in one world, which the tries are copied from ----
  const M = kind === "node" ? npm : pip,
    packed = kind === "node" ? seen.npm : seen.pip,
    A = new Advisories(kind === "node" ? "npm" : "pip"),
    missing = new Map(),
    shelf = s.add(start, `download ${Name} ${[now, ...goals].map((r) => r.name).join(", ")}`);
  let lock;
  await s.visit(start, async (w) => {
    const c = box(w);
    await c.must(
      `mkdir -p ${RT}${kind === "python" ? ` && { [ -x ${RT}/tool/bin/uv ] || { /usr/bin/python3 -m venv ${RT}/tool && ${RT}/tool/bin/pip install -q --disable-pip-version-check uv; }; }` : ""}`,
      120,
    );
    const r = await c.run(
      `${[now, ...goals]
        .map(
          (r) =>
            `( [ -x ${RT}/${r.name}/bin/${kind} ] || [ -x ${RT}/${r.name}/bin/python3 ] || { ${fetchers[kind](r)}; } ) > ${RT}/${r.name}.log 2>&1 &`,
        )
        .join(
          "\n",
        )}\nwait\n${[now, ...goals].map((r) => `[ -x ${RT}/${r.name}/bin/${kind === "node" ? "node" : "python3"} ] || echo "MISSING ${r.name} $(tail -c 200 ${RT}/${r.name}.log | tr '\\n' ' ')"`).join("\n")}\ntrue`,
      300,
    );
    if (r.late) throw Error("downloading took too long");
    for (const [, v, why] of r.out.matchAll(/^MISSING (\S+) (.*)$/gm)) missing.set(v, why.trim());
    await s.store(shelf, w);
  });
  const ready = goals.filter((r) => !missing.has(r.name));
  if (!ready.length)
    throw Error(`no newer ${Name} could be downloaded: ${[...missing.values()].at(-1)}`);

  // Malware runs while it is being installed, so everything is looked up before anything is installed.
  if (packed) {
    let why;
    for (const r of [now, ...ready].filter((x) => !missing.has(x.name))) {
      try {
        const first = await s.visit(shelf.id, async (w) => {
          const c = box(w);
          await c.must(fresh(r.name), 60);
          return preview(M, c);
        });
        const evil = await malware(A, first.pairs);
        if (evil) return evil;
        lock = first.lock;
        why = null;
        break;
      } catch (e) {
        why = e;
        if (!/could not|No matching|error|failed/i.test(e.message)) break;
      }
    }
    if (why) throw why;
  }

  // ---- worlds ----
  const install = async (c) => {
    if (!packed) return;
    if (lock && !(await c.read("package-lock.json"))) await c.write("package-lock.json", lock);
    await c.must(M.install, 300);
  };
  // Takes newer packages within the promises the project already makes.
  const refresh = async (c) => {
    if (kind === "node") {
      await c.must("npm update --package-lock-only --ignore-scripts --no-audit --no-fund", 240);
    } else {
      const old = await pip.files(c);
      for (const f in old) await c.write(f, loosen(old[f]));
    }
    const { pairs } = await preview(M, c);
    if (await malware(A, pairs)) throw Error("a newer package is known malware");
    if (kind === "node") return install(c);
    return c.must(M.install, 300);
  };
  const road = new Road();
  const attempt = async (r, { plan, renew, built } = {}) => {
    const n = s.add(shelf.id, `${Name} ${r.name}${renew ? " with newer packages" : ""}`),
      t = { r, n, ok: false, renew, plan };
    try {
      await s.visit(shelf.id, (w) =>
        road.share(async () => {
          const c = box(w);
          await c.must(fresh(r.name) + (built ? "; export PIP_ONLY_BINARY=:all:" : ""), 60);
          t.version = /\d[\d.]*/.exec(
            await c.must(kind === "node" ? "node -v" : "python3 -V", 20),
          )[0];
          if (r !== now) {
            t.plan = plan ?? (await move(kind, seen.files, now.name, t.version, tag));
            for (const [f, b] of Object.entries(t.plan.files)) await c.write(f, b);
          }
          if (renew) {
            const old = kind === "python" ? await pip.files(c) : null,
              before = kind === "node" ? readVersions(await npm.list(c)) : null;
            await refresh(c);
            const { list } = await M.list(c);
            if (kind === "python") {
              const set = Object.fromEntries(list.map((p) => [plain(p.name), p.version]));
              t.moved = [];
              for (const f in old) {
                const text = old[f].replace(/[^\r\n]+/g, (l) => {
                  const m = REQ.exec(l),
                    was = m && /^==\s*(\d[\w.]*)$/.exec(m[4].trim())?.[1],
                    v = m && set[plain(m[2])];
                  if (!was || !v || order(v, was) === 0) return l;
                  t.moved.push(`${m[2]} ${was} -> ${v}`);
                  return l.replace(/==\s*\d[\w.]*/, "==" + v);
                });
                await c.write(f, text);
              }
            } else
              t.moved = list
                .filter((p) => before.get(p.at) && before.get(p.at) !== p.version)
                .map((p) => `${p.name} ${before.get(p.at)} -> ${p.version}`);
            if (!t.moved.length) return void (t.same = true);
          } else await install(c);
          if (built) await c.must("unset PIP_ONLY_BINARY", 10);
          t.ran = true;
          Object.assign(t, await judge(c, check, seconds, { road, left }));
          n.out = t.out;
          await s.store(n, w);
        }),
      );
    } catch (e) {
      t.net = !!e.net;
      t.out = "the packages could not be installed: " + e.message;
      n.why = e.message;
    }
    n.status = t.ok ? "passed" : t.ran ? "failed" : "dead";
    return t;
  };
  const [old, ...tried] = await Promise.all([
    missing.has(now.name) ? null : attempt(now),
    ...ready.map(async (r) => {
      // Compiling an old Python package can take minutes, so ready-made builds are tried first.
      const built = kind === "python" && packed,
        first = await attempt(r, { built });
      if (first.ok || first.net || !packed || left() < 90) return first;
      const { plan } = first,
        again = await attempt(r, { plan, renew: true, built });
      if (again.ok || !built || first.ran || left() < 90) return again.ok ? again : first;
      return attempt(r, { plan });
    }),
  ]);

  const show = (t) =>
      `${Name} ${t.r.name} (${t.version || t.r.latest}, ${life(t.r)}): ${t.ok ? `the check passes${t.renew ? " with newer packages" : ""}, world ${t.n.id}` : t.ran ? `the check fails, world ${t.n.id}` : "the packages cannot be installed"}`,
    lost = [...missing].map(
      ([v, why]) => `${Name} ${v}: could not be downloaded. ${tail(why, 160)}`,
    ),
    base = !old
      ? ""
      : old.ok
        ? `${Name} ${now.name} (now): the check passes, world ${old.n.id}`
        : `${Name} ${now.name} (now): ${old.ran ? "the check fails" : "the packages cannot be installed"} there too, so a failure below may have nothing to do with the version\n${tail(old.out || "(no output)", 500)}`,
    table = [base, ...tried.map(show), ...lost].filter(Boolean).join("\n"),
    good = tried.filter((t) => t.ok),
    win = good.at(-1),
    broken = tried.filter((t) => !t.ok && (!win || order(t.r.name, win.r.name) > 0)),
    why = broken.length
      ? `\n\nWhat fails:\n\n${broken.map((t) => `${Name} ${t.r.name}\n${tail(t.out || "(no output)", 700)}`).join("\n\n")}`
      : "",
    fix = broken.filter((t) => t.ran).at(-1),
    next =
      old && !old.ok && !win
        ? `\n\nThe check fails on every version, so it says nothing about the newer ones. Make it pass on ${Name} ${now.name} first.`
        : fix
          ? `\n\n${win ? `That is not the newest. If the user asked for the newest version, do not stop there. ` : ""}To go on to ${Name} ${fix.r.name} the code must change: call keep with world ${fix.n.id} and no save, edit the code there until the check passes, then call keep with that world and save the files you edited and ${JSON.stringify(await changed(fix))}. World ${fix.n.id} already runs ${Name} ${fix.r.name} and names it in the version files.`
          : "",
    spent = `Took ${Math.round((Date.now() - began) / 1000)} s.`;

  // Files of the project that this world changed on its own.
  async function changed(t) {
    const was = { ...seen.files };
    if (packed && kind === "python")
      Object.assign(was, await s.visit(start, (w) => pip.files(box(w))));
    if (packed && kind === "node")
      was["package-lock.json"] = await s.visit(start, (w) => box(w).read("package-lock.json"));
    return s.visit(t.n.id, async (w) => {
      const out = [];
      for (const f in was)
        if (was[f] !== undefined && (await box(w).read(f)) !== was[f])
          out.push((home + "/" + f).slice(6));
      return out;
    });
  }
  if (!win) return `${head}\n\n${table}\n${spent} You are still in world ${s.at}.${why}${next}`;

  // A check that never starts Node or Python passes on every version. So: break it and see.
  let blind = false;
  if (left() > 40)
    await s
      .visit(win.n.id, async (w) => {
        const c = box(w);
        await c.must(
          `f=$(readlink -f "$(command -v ${kind === "node" ? "node" : "python3"})") && case $f in ${RT}/*) rm "$f" && printf '#!/bin/sh\\nexit 97\\n' > "$f" && chmod +x "$f";; *) exit 1;; esac`,
          20,
        );
        blind = !(await c.run(check, seconds)).code;
      })
      .catch(() => {});
  const save = await changed(win),
    lines = [
      win.moved?.length
        ? `Newer packages were needed: ${win.moved.slice(0, 12).join(", ")}${win.moved.length > 12 ? ` and ${win.moved.length - 12} more` : ""}`
        : "",
      win.shaky ? "The check failed once and passed the second time, so it is not steady." : "",
      blind
        ? `WARNING: the check also passes when ${Name} is broken on purpose. It does not run the project with it, so passing proves nothing.`
        : "",
      folder
        ? "Files outside this folder, such as workflows at the top of the project, were not looked at."
        : "",
      ...win.plan.notes,
    ].filter(Boolean);
  return `${head}\n\n${table}\n${spent}\n\nNewest that works: ${Name} ${win.r.name}, world ${win.n.id}.${lines.length ? "\n" + lines.join("\n") : ""}${why}\n\nYou are still in world ${s.at}. ${save.length ? `To take ${Name} ${win.r.name}, call keep with world ${win.n.id} and save ${JSON.stringify(save)}. ` : ""}The user must also install ${Name} ${win.r.name} on their own computer and wherever the project runs.${next}`;
}
const readVersions = ({ list }) => new Map(list.map((p) => [p.at, p.version]));
