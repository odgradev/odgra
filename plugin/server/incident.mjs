// A crash reported to Sentry, turned into a test that fails the same way in a world. The test calls the
// function that raised, with the arguments Sentry recorded, so a fix is done when the test passes.
// Needs SENTRY_AUTH_TOKEN with read access; SENTRY_ORG and SENTRY_PROJECT pick the latest issue.

// "https://acme.sentry.io/issues/123/", ".../organizations/acme/issues/123/" or "123".
export function issueOf(s, org) {
  const t = String(s ?? "").trim();
  if (/^\d+$/.test(t)) return { id: t, org };
  let u;
  try {
    u = new URL(t);
  } catch {
    return null;
  }
  const id = /\/issues\/(\d+)/.exec(u.pathname)?.[1],
    named =
      /\/organizations\/([\w-]+)\//.exec(u.pathname)?.[1] ||
      /^([\w-]+)\.sentry\.io$/.exec(u.host)?.[1];
  return id ? { id, org: named || org } : null;
}

export class Sentry {
  constructor(token, base = "https://us.sentry.io", f = fetch) {
    this.token = token;
    this.base = base.replace(/\/+$/, "");
    this.f = f;
  }
  async get(path) {
    const r = await this.f(this.base + "/api/0" + path, {
      headers: { Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(20000),
    });
    const o = await r.json().catch(() => ({}));
    if (!r.ok)
      throw Error(
        `Sentry said ${r.status} to ${path.split("?")[0]}: ${o.detail || "no reason"}${r.status === 403 || r.status === 404 ? ". The token may not reach this organization or project" : ""}`,
      );
    return o;
  }
  async latestIssue(org, project) {
    const l = await this.get(
      `/projects/${org}/${project}/issues/?query=${encodeURIComponent("is:unresolved")}&sort=date&limit=1&statsPeriod=14d`,
    );
    if (!l.length) throw Error(`no unresolved issue in ${org}/${project} in the last 14 days`);
    return l[0].id;
  }
  // The issue and what its latest event knows: the exception, its frames with local variables, the runtime.
  async crash(org, id) {
    const [issue, e] = await Promise.all([
      this.get(`/organizations/${org}/issues/${id}/`),
      this.get(`/organizations/${org}/issues/${id}/events/latest/`),
    ]);
    const ex = e.entries?.find((x) => x.type === "exception")?.data?.values?.at(-1);
    if (!ex) throw Error(`the latest event of issue ${id} has no exception`);
    return {
      id,
      title: issue.title,
      link: issue.permalink,
      count: +issue.count || 1,
      users: issue.userCount || 0,
      first: issue.firstSeen,
      last: issue.lastSeen,
      platform: e.platform,
      runtime: e.contexts?.runtime
        ? `${e.contexts.runtime.name} ${e.contexts.runtime.version}`
        : null,
      type: ex.type,
      value: ex.value,
      frames: (ex.stacktrace?.frames || []).map((f) => ({
        file: f.filename,
        abs: f.absPath,
        fn: f.function,
        line: f.lineNo,
        code: f.context?.find(([n]) => n === f.lineNo)?.[1] ?? null,
        app: f.inApp !== false,
        vars: f.vars || {},
      })),
    };
  }
}

// Runs in the world, with the frames as JSON on stdin. Reads Python files, never imports them: it finds the
// innermost frame whose function is a top-level function of a project file, and turns the recorded values of
// its parameters into Python literals.
export const PICK = String.raw`
import ast, json, os, sys
frames = json.load(sys.stdin)
files = []
for d, ds, fs in os.walk("/work"):
    ds[:] = [x for x in ds if not x.startswith(".") and x not in ("node_modules", "venv", ".venv", "__pycache__")]
    files += [os.path.join(d, f)[6:] for f in fs if f.endswith(".py")]
def find(fr):
    for p in (fr.get("file"), fr.get("abs")):
        if p and p.lstrip("/") in files:
            return p.lstrip("/")
    tail = [x for x in files if fr.get("abs") and fr["abs"].endswith("/" + x)]
    return max(tail, key=len) if tail else None
def value(v):
    if isinstance(v, str):
        try:
            return ast.literal_eval(v), v.endswith("...") or v.endswith("'...")
        except Exception:
            return v, v.endswith("...")
    return v, False
why = []
for fr in reversed(frames):
    if not fr.get("app"):
        continue
    f = find(fr)
    if not f:
        why.append("%s is not in /work" % (fr.get("file") or fr.get("abs")))
        continue
    tree = ast.parse(open("/work/" + f, encoding="utf8").read())
    fn = next((n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == fr.get("fn")), None)
    if not fn:
        why.append("%s in %s is not a top-level function" % (fr.get("fn"), f))
        continue
    a = fn.args
    names = [x.arg for x in a.posonlyargs + a.args + a.kwonlyargs]
    pos = a.posonlyargs + a.args
    defaults = {x.arg for x in pos[len(pos) - len(a.defaults):]} | {x.arg for x, d in zip(a.kwonlyargs, a.kw_defaults) if d is not None}
    args, cut, missing = [], [], []
    for n in names:
        if n in fr["vars"]:
            v, c = value(fr["vars"][n])
            try:
                ast.literal_eval(repr(v))
            except Exception:
                missing.append(n)
                continue
            args.append([n, repr(v)])
            if c:
                cut.append(n)
        elif n not in defaults:
            missing.append(n)
    if missing:
        why.append("%s in %s: no recorded value for %s" % (fn.name, f, ", ".join(missing)))
        continue
    print(json.dumps({"file": f, "fn": fn.name, "line": fr.get("line"), "args": args, "cut": cut, "async": isinstance(fn, ast.AsyncFunctionDef)}))
    sys.exit(0)
print(json.dumps({"why": why or ["no frame of the project's own code"]}))
`;

// The test, as the user will keep it.
export function testFile(c, p) {
  const dir = p.file.includes("/") ? p.file.slice(0, p.file.lastIndexOf("/")) : "",
    mod = p.file.slice(dir ? dir.length + 1 : 0, -3),
    call = `${p.fn}(${p.args.map(([n, v]) => `${n}=${v}`).join(", ")})`,
    name = `test_sentry_${c.id}`;
  return {
    path: `test_sentry_${c.id}.py`,
    name,
    body: `# Sentry issue ${c.id}: ${c.type}: ${String(c.value).split("\n")[0].slice(0, 120)}
# Seen ${c.count} time${c.count > 1 ? "s" : ""}${c.last ? `, last on ${c.last.slice(0, 10)}` : ""}. ${c.link || ""}
# Calls ${p.fn} (${p.file} line ${p.line}) with the arguments Sentry recorded. It fails while the bug is there.
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ${JSON.stringify(dir)}))
${p.async ? "import asyncio\n" : ""}from ${mod} import ${p.fn}


def ${name}():
    ${p.async ? `asyncio.run(${call})` : call}


if __name__ == "__main__":
    ${name}()
    print("passed")
`,
  };
}

export const stack = (c) =>
  c.frames
    .filter((f) => f.app)
    .slice(-6)
    .map((f) => `  ${f.file}:${f.line} in ${f.fn}${f.code ? `\n      ${f.code.trim()}` : ""}`)
    .join("\n");
