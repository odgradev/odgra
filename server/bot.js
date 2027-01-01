// Odgra Bot, the GitHub App. GitHub sends webhooks to /api/github; each repository has one Bot room that
// works through its jobs in an alarm, so a slow model or registry never holds up the webhook.
//
//   pull_request  new or changed npm and pip packages are checked (guard.mjs) and summed up in one comment
//   workflow_run  a red run is read back; if the same commit also passed, it is called flaky and left alone.
//                 Otherwise the model proposes fixes and they are tried one by one on a draft pull request,
//                 with the repository's own CI as the judge. The first that passes stays; if none does, the
//                 pull request is closed and its branch deleted.
import { DurableObject } from "cloudflare:workers";
import { guard } from "../plugin/server/guard.mjs";
import { signed, MANIFESTS, MARK, changed, packagesComment } from "./pulls.js";
import * as ci from "../plugin/server/ci.mjs";
import { ciFixes } from "./ideas.js";

const API = "https://api.github.com",
  BRANCH = "odgra/fix-",
  TRIES = 3,
  enc = new TextEncoder();
const unb64 = (s) =>
    new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, "")), (c) => c.charCodeAt(0))),
  url64 = (x) =>
    (typeof x === "string" ? btoa(x) : btoa(String.fromCharCode(...new Uint8Array(x))))
      .replace(/=+$/, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");

// ---- tokens ----
// The app signs a short JWT with its private key (PKCS#8, base64 DER) and trades it for a token of one installation.
async function appJwt(env) {
  const key = await crypto.subtle.importKey(
      "pkcs8",
      Uint8Array.from(atob(env.GITHUB_APP_KEY), (c) => c.charCodeAt(0)),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    ),
    now = Math.floor(Date.now() / 1000),
    data = `${url64(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${url64(JSON.stringify({ iat: now - 60, exp: now + 540, iss: String(env.GITHUB_APP_ID) }))}`;
  return `${data}.${url64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(data)))}`;
}
const asApp = async (env, path, method, f) => {
  const r = await f(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await appJwt(env)}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "odgra-bot",
    },
  });
  if (!r.ok) throw Error(`${path}: GitHub said ${r.status}`);
  return r.json();
};
export const appToken = async (env, installation, f = fetch) =>
  (await asApp(env, `/app/installations/${installation}/access_tokens`, "POST", f)).token;

// A token for reading public GitHub data (advisories) at the signed-in rate limit: GITHUB_TOKEN when set,
// otherwise one from any installation of the app, kept for 50 minutes of its hour. None: undefined.
let reader = { token: undefined, until: 0 };
export async function readToken(env, f = fetch) {
  if (env.GITHUB_TOKEN) return env.GITHUB_TOKEN;
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_KEY) return undefined;
  if (Date.now() < reader.until) return reader.token;
  try {
    const [one] = await asApp(env, "/app/installations?per_page=1", "GET", f);
    reader = { token: one && (await appToken(env, one.id, f)), until: Date.now() + 50 * 60e3 };
  } catch {
    reader = { token: undefined, until: Date.now() + 5 * 60e3 };
  }
  return reader.token;
}

class Repo {
  constructor(token, repo, f = fetch) {
    this.token = token;
    this.repo = repo;
    this.f = (u, i) => f(u, i);
  }
  async api(method, path, body, raw) {
    const r = await this.f(API + path.replace("{repo}", `/repos/${this.repo}`), {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "odgra-bot",
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    if (raw) return r;
    if (r.status === 404 && method === "GET") return null;
    const o = r.status === 204 ? {} : await r.json().catch(() => ({}));
    if (!r.ok)
      throw Error(`GitHub said ${r.status} to ${method} ${path.split("?")[0]}: ${o.message || ""}`);
    return o;
  }
  async file(path, ref) {
    const o = await this.api(
      "GET",
      `{repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${ref}`,
    );
    return o?.type === "file" && o.encoding === "base64" && o.size <= 400000
      ? unb64(o.content)
      : null;
  }
  async log(job) {
    const r = await this.api("GET", `{repo}/actions/jobs/${job}/logs`, null, true);
    return r.ok ? r.text() : "";
  }
  async comment(number, body, mark) {
    if (mark) {
      const all = (await this.api("GET", `{repo}/issues/${number}/comments?per_page=100`)) || [];
      const mine = all.find((c) => c.performed_via_github_app && c.body?.includes(mark));
      if (mine) return this.api("PATCH", `{repo}/issues/comments/${mine.id}`, { body });
    }
    return this.api("POST", `{repo}/issues/${number}/comments`, { body });
  }
  // A commit of whole files on top of a parent, without a working copy.
  async commit(parent, files, message) {
    const base = (await this.api("GET", `{repo}/git/commits/${parent}`)).tree.sha,
      tree = await this.api("POST", "{repo}/git/trees", {
        base_tree: base,
        tree: Object.entries(files).map(([path, content]) => ({
          path,
          mode: "100644",
          type: "blob",
          content,
        })),
      });
    return (
      await this.api("POST", "{repo}/git/commits", { message, tree: tree.sha, parents: [parent] })
    ).sha;
  }
}

// ---- what changed in the packages of a pull request ----
async function pullPackages(gh, env, job) {
  const { number, base, head } = job,
    files = [];
  for (let page = 1; page <= 3; page++) {
    const l = (await gh.api("GET", `{repo}/pulls/${number}/files?per_page=100&page=${page}`)) || [];
    files.push(...l);
    if (l.length < 100) break;
  }
  const names = files.filter((f) => f.status !== "removed").map((f) => f.filename),
    dirs = {};
  // per folder and ecosystem, the lock file wins over the manifest
  for (const f of names)
    for (const m of MANIFESTS)
      if (m.test(f)) {
        const k = `${f.slice(0, f.lastIndexOf("/") + 1)}:${m.kind}`;
        if (!dirs[k] || dirs[k].m.rank > m.rank) dirs[k] = { f, m };
      }
  const found = [];
  for (const { f, m } of Object.values(dirs).slice(0, 6)) {
    const [a, b] = await Promise.all([gh.file(f, base), gh.file(f, head)]),
      list = changed(a ? m.read(a) : {}, b ? m.read(b) : {});
    if (!list.length) continue;
    const result = await guard(m.kind, list, { token: gh.token });
    found.push({
      file: f,
      kind: m.kind,
      guess: m.rank > 0,
      result,
      more: list.length > 30 ? list.length - 30 : 0,
    });
  }
  if (found.length) await gh.comment(number, packagesComment(found), MARK);
  return found.length;
}

// ---- a red CI run ----
// The script of the failed step, from the job log; then the files its output names.
async function readFailure(gh, run) {
  const jobs = (
      (await gh.api("GET", `{repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=50`))?.jobs ||
      []
    ).filter((j) => j.conclusion === "failure"),
    job = jobs[0];
  if (!job) return null;
  const f = ci.failed(await gh.log(job.id));
  if (!f || f.action || !ci.runnable(f.command)) return null;
  const log = f.lines
      .slice(0, (f.upto ?? f.lines.length) + 15)
      .filter((l) => l.trim())
      .slice(-150)
      .join("\n"),
    files = {};
  const read = async (name) => {
    if (name in files || Object.keys(files).length >= 8) return false;
    const b = await gh.file(name, run.head_sha).catch(() => null);
    if (!b || b.length > 60000 || b.includes("\0")) return false;
    files[name] = b;
    return true;
  };
  for (const name of ci.named(`${f.lines.join("\n")}\n${f.command}`)) await read(name);
  for (const name of Object.keys(files))
    for (const choices of ci.linked(name, files[name]))
      for (const c of choices) if (c in files || (await read(c))) break;
  return { job: job.name, command: f.command, log, files };
}

export class Bot extends DurableObject {
  constructor(c, e) {
    super(c, e);
    this.sql = c.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS job(seq INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT); CREATE TABLE IF NOT EXISTS fix(branch TEXT PRIMARY KEY, body TEXT); CREATE TABLE IF NOT EXISTS seen(k TEXT PRIMARY KEY, at INTEGER)",
    );
  }
  async enqueue(job) {
    this.sql.exec("INSERT INTO job(body) VALUES(?)", JSON.stringify(job));
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now());
  }
  once(k) {
    this.sql.exec("DELETE FROM seen WHERE at<?", Date.now() - 30 * 864e5);
    if (this.sql.exec("SELECT 1 FROM seen WHERE k=?", k).toArray().length) return false;
    this.sql.exec("INSERT INTO seen VALUES(?,?)", k, Date.now());
    return true;
  }
  fixOf(branch) {
    const r = this.sql.exec("SELECT body FROM fix WHERE branch=?", branch).toArray()[0];
    return r ? JSON.parse(r.body) : null;
  }
  saveFix(x) {
    this.sql.exec("INSERT OR REPLACE INTO fix VALUES(?,?)", x.branch, JSON.stringify(x));
  }
  async alarm() {
    const r = this.sql.exec("SELECT seq, body FROM job ORDER BY seq LIMIT 1").toArray()[0];
    if (!r) return;
    this.sql.exec("DELETE FROM job WHERE seq=?", r.seq);
    const job = JSON.parse(r.body);
    try {
      const gh = new Repo(await appToken(this.env, job.installation), job.repo);
      if (job.type === "pull") await pullPackages(gh, this.env, job);
      else if (job.type === "red") await this.red(gh, job.run);
      else if (job.type === "fixrun") await this.judged(gh, job.run);
      else if (job.type === "rerun") await this.rerun(gh, job.run);
    } catch (e) {
      console.error(`bot ${job.type} ${job.repo}: ${e.message}`);
    }
    if (this.sql.exec("SELECT 1 FROM job LIMIT 1").toArray().length)
      await this.ctx.storage.setAlarm(Date.now());
  }
  async red(gh, run) {
    if (!this.once(`red:${run.workflow_id}:${run.head_sha}`)) return;
    const pr = run.pull_requests?.[0]?.number;
    // the same commit passed in another run of this workflow: flaky, not broken
    const runs = (
      await gh.api(
        "GET",
        `{repo}/actions/workflows/${run.workflow_id}/runs?head_sha=${run.head_sha}&per_page=20`,
      )
    )?.workflow_runs;
    if (runs?.some((x) => x.id !== run.id && x.conclusion === "success")) {
      if (pr)
        await gh.comment(
          pr,
          `Odgra: **${run.name}** failed on ${run.head_sha.slice(0, 7)} but passed on the same commit in another run, so the failure is flaky rather than caused by this change. To find the test: \`npx @odgra/odgra flaky\`. [Run](${run.html_url})`,
        );
      return;
    }
    const f = await readFailure(gh, run);
    if (!f || !Object.keys(f.files).length) return;
    const got = await ciFixes(this.env, {
      command: f.command,
      log: f.log,
      files: f.files,
      tried: [],
      n: TRIES,
    });
    const fixes = got.proposals.map((p) => ({
      title: p.title,
      why: p.why,
      files: Object.fromEntries(Object.entries(p.files).filter(([k, v]) => v !== f.files[k])),
    }));
    if (!fixes.length) return;
    const x = {
      branch: `${BRANCH}${run.id}`,
      base: run.head_branch,
      sha: run.head_sha,
      workflow: run.workflow_id,
      name: run.name,
      failed: run.html_url,
      job: f.job,
      fixes,
      at: 0,
      provider: got.provider,
      model: got.model,
      origin: pr,
    };
    const c = await gh.commit(x.sha, fixes[0].files, `Fix CI: ${fixes[0].title}`);
    await gh.api("POST", "{repo}/git/refs", { ref: `refs/heads/${x.branch}`, sha: c });
    const p = await gh.api("POST", "{repo}/pulls", {
      title: `Fix CI: ${fixes[0].title}`,
      head: x.branch,
      base: x.base,
      draft: true,
      body: this.body(x, "running"),
    });
    x.pr = p.number;
    this.saveFix(x);
    if (pr)
      await gh.comment(
        pr,
        `Odgra: **${run.name}** failed in ${f.job}. Trying fixes on #${p.number}; this repository's CI decides which one works.`,
      );
  }
  body(x, state) {
    const now = x.fixes[x.at],
      done = x.fixes
        .slice(0, state === "none" ? x.at + 1 : x.at)
        .map((p, i) => `${i + 1}. ${p.title}: CI failed`);
    return [
      `**${x.name}** failed in "${x.job}" on ${x.sha.slice(0, 7)} ([run](${x.failed})).`,
      state === "passed"
        ? `Fix ${x.at + 1} of ${x.fixes.length} passed CI: **${now.title}**. ${now.why}`
        : state === "none"
          ? `None of the ${x.fixes.length} fixes made CI pass, so this pull request is closed.`
          : `Trying fix ${x.at + 1} of ${x.fixes.length}: **${now.title}**. ${now.why}`,
      done.length ? `Tried before:\n${done.join("\n")}` : "",
      `Fixes are tried one after another on this branch, and this repository's own CI decides. Proposed by ${x.provider}. Review it like any other change. [Odgra](https://odgra.dev)`,
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  // A run that failed passed when it was run again on the same commit: flaky. A fix started for it is withdrawn.
  async rerun(gh, run) {
    const first = await gh.api("GET", `{repo}/actions/runs/${run.id}/attempts/1`);
    if (first?.conclusion !== "failure" || !this.once(`rerun:${run.id}`)) return;
    const x = this.fixOf(`${BRANCH}${run.id}`),
      pr = run.pull_requests?.[0]?.number,
      say = `Odgra: **${run.name}** failed on ${run.head_sha.slice(0, 7)}, then passed when it was run again on the same commit, so the failure is flaky. To find the test: \`npx @odgra/odgra flaky\`. [Run](${run.html_url})`;
    if (pr) await gh.comment(pr, say);
    if (x && !x.done) {
      x.done = "flaky";
      this.saveFix(x);
      await gh.comment(x.pr, say + " No fix is needed, so this pull request is closed.");
      await gh.api("PATCH", `{repo}/pulls/${x.pr}`, { state: "closed" });
      await gh
        .api("DELETE", `{repo}/git/refs/heads/${encodeURIComponent(x.branch)}`)
        .catch(() => null);
    }
  }
  // A run on a fix branch finished: keep the fix, try the next, or give up.
  async judged(gh, run) {
    const x = this.fixOf(run.head_branch);
    if (!x || run.workflow_id !== x.workflow || x.done) return;
    const head = (await gh.api("GET", `{repo}/git/ref/heads/${encodeURIComponent(x.branch)}`))
      ?.object?.sha;
    if (head && run.head_sha !== head) return; // an older attempt
    if (run.conclusion === "success") {
      x.done = "passed";
      this.saveFix(x);
      await gh.api("PATCH", `{repo}/pulls/${x.pr}`, { body: this.body(x, "passed") });
      await gh.comment(
        x.pr,
        `CI passed with fix ${x.at + 1}: ${x.fixes[x.at].title}. Ready for review.`,
      );
      return;
    }
    if (run.conclusion !== "failure") return;
    if (x.at + 1 >= x.fixes.length) {
      x.done = "none";
      this.saveFix(x);
      await gh.api("PATCH", `{repo}/pulls/${x.pr}`, {
        body: this.body(x, "none"),
        state: "closed",
      });
      await gh
        .api("DELETE", `{repo}/git/refs/heads/${encodeURIComponent(x.branch)}`)
        .catch(() => null);
      if (x.origin)
        await gh.comment(
          x.origin,
          `Odgra: none of the ${x.fixes.length} fixes tried on #${x.pr} made **${x.name}** pass, so it is closed. The failure needs a person.`,
        );
      return;
    }
    x.at++;
    const p = x.fixes[x.at],
      c = await gh.commit(x.sha, p.files, `Fix CI: ${p.title}`);
    await gh.api("PATCH", `{repo}/git/refs/heads/${encodeURIComponent(x.branch)}`, {
      sha: c,
      force: true,
    });
    this.saveFix(x);
    await gh.api("PATCH", `{repo}/pulls/${x.pr}`, {
      title: `Fix CI: ${p.title}`,
      body: this.body(x, "running"),
    });
  }
}

// The webhook: checked, sorted and queued; GitHub gets its answer at once.
export async function webhook(req, env) {
  const text = await req.text();
  if (!(await signed(env.GITHUB_WEBHOOK_SECRET, text, req.headers.get("X-Hub-Signature-256"))))
    return Response.json({ error: "bad signature" }, { status: 401 });
  const event = req.headers.get("X-GitHub-Event"),
    e = JSON.parse(text),
    repo = e.repository?.full_name,
    installation = e.installation?.id;
  if (event === "ping") return Response.json({ ok: true });
  if (!repo || !installation) return Response.json({ ignored: true });
  let job = null;
  if (
    event === "pull_request" &&
    ["opened", "synchronize", "reopened"].includes(e.action) &&
    !e.pull_request.head.ref.startsWith(BRANCH)
  )
    job = {
      type: "pull",
      number: e.number,
      base: e.pull_request.base.sha,
      head: e.pull_request.head.sha,
    };
  else if (event === "workflow_run" && e.action === "completed") {
    const r = e.workflow_run,
      run = {
        id: r.id,
        name: r.name,
        workflow_id: r.workflow_id,
        head_sha: r.head_sha,
        head_branch: r.head_branch,
        conclusion: r.conclusion,
        html_url: r.html_url,
        pull_requests: (r.pull_requests || []).map((p) => ({ number: p.number })),
      };
    // only branches of this repository: a fork's branch cannot be pushed to
    const own = r.head_repository?.full_name === repo;
    if (r.head_branch?.startsWith(BRANCH)) job = { type: "fixrun", run };
    else if (own && r.conclusion === "failure" && r.run_attempt === 1) job = { type: "red", run };
    else if (own && r.conclusion === "success" && r.run_attempt > 1) job = { type: "rerun", run };
  }
  if (!job) return Response.json({ ignored: true });
  await env.BOT.get(env.BOT.idFromName(repo)).enqueue({ ...job, repo, installation });
  return Response.json({ queued: job.type }, { status: 202 });
}
