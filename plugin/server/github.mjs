// Opens a pull request from the files of a world, after looking for leaked keys in them. Uses the GitHub
// API directly, so the project's own git history and working tree are never touched.
import { execFileSync } from "node:child_process";

// Keys that have a fixed shape. GitGuardian finds many more; these are found even without it.
const SHAPES = [
  ["AWS access key", /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["GitHub token", /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/],
  ["private key", /-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY( BLOCK)?-----/],
  ["Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Stripe live key", /\b[rs]k_live_[0-9A-Za-z]{20,}\b/],
  ["OpenAI or Anthropic key", /\bsk-(ant-|proj-)?[A-Za-z0-9_-]{32,}\b/],
  ["npm token", /\bnpm_[A-Za-z0-9]{36}\b/],
];
export function shapes(files) {
  const found = [];
  for (const { filename, document } of files)
    document.split("\n").forEach((l, i) => {
      for (const [kind, re] of SHAPES)
        if (re.test(l)) found.push({ file: filename, kind, line: i + 1 });
    });
  return found;
}

// owner/name from a remote url, or null.
export function repoOf(url) {
  const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(\.git)?\/?$/.exec(String(url).trim());
  return m ? `${m[1]}/${m[2]}` : null;
}
export function token(env = process.env) {
  if (env.GITHUB_TOKEN || env.GH_TOKEN) return env.GITHUB_TOKEN || env.GH_TOKEN;
  try {
    return (
      execFileSync("gh", ["auth", "token"], { encoding: "utf8", timeout: 10000 }).trim() || null
    );
  } catch {
    return null;
  }
}

export class GitHub {
  constructor(token, f = fetch) {
    this.token = token;
    this.f = f;
  }
  async api(method, path, body) {
    const r = await this.f("https://api.github.com" + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "odgra",
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    const o = await r.json().catch(() => ({}));
    if (!r.ok)
      throw Error(
        `GitHub said ${r.status} to ${method} ${path.split("?")[0]}: ${o.message || "no reason"}${r.status === 404 || r.status === 403 ? ". The token may not reach this repository or lack Contents and Pull requests write access" : ""}`,
      );
    return o;
  }
  // The latest failed run of a branch, or of the repository when the branch has none.
  async failedRun(repo, branch) {
    const R = `/repos/${repo}/actions/runs?status=failure&per_page=1`;
    const runs = branch
      ? (await this.api("GET", `${R}&branch=${encodeURIComponent(branch)}`)).workflow_runs
      : [];
    const run = runs?.[0] || (await this.api("GET", R)).workflow_runs?.[0];
    if (!run) throw Error(`${repo} has no failed GitHub Actions run`);
    return run;
  }
  async failedJobs(repo, run) {
    const R = `/repos/${repo}/actions/runs/${run}`,
      [info, jobs] = await Promise.all([
        this.api("GET", R),
        this.api("GET", `${R}/jobs?filter=latest&per_page=100`),
      ]);
    return { info, jobs: jobs.jobs.filter((j) => j.conclusion === "failure") };
  }
  // A job log is plain text behind a redirect; fetch drops the token on the way to the other host.
  async log(repo, job) {
    const r = await this.f(`https://api.github.com/repos/${repo}/actions/jobs/${job}/logs`, {
      headers: {
        Authorization: `Bearer ${this.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "odgra",
      },
      signal: AbortSignal.timeout(60000),
    });
    if (!r.ok)
      throw Error(
        `GitHub said ${r.status} to the log of job ${job}${r.status === 410 ? ": logs are deleted after their retention period" : ""}`,
      );
    return r.text();
  }
  // One commit on a new branch from the tip of base, then the pull request.
  async open({ repo, base, branch, title, body, files, draft }) {
    const R = `/repos/${repo}`;
    base ||= (await this.api("GET", R)).default_branch;
    const tip = (await this.api("GET", `${R}/git/ref/heads/${encodeURIComponent(base)}`)).object
        .sha,
      tree = (await this.api("GET", `${R}/git/commits/${tip}`)).tree.sha;
    const entries = [];
    for (const [path, buf] of Object.entries(files)) {
      const b = await this.api("POST", `${R}/git/blobs`, {
        content: Buffer.from(buf).toString("base64"),
        encoding: "base64",
      });
      entries.push({ path, mode: "100644", type: "blob", sha: b.sha });
    }
    const made = await this.api("POST", `${R}/git/trees`, { base_tree: tree, tree: entries });
    if (made.sha === tree) return { same: true, base };
    const commit = await this.api("POST", `${R}/git/commits`, {
      message: title,
      tree: made.sha,
      parents: [tip],
    });
    await this.api("POST", `${R}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha });
    const pr = await this.api("POST", `${R}/pulls`, {
      title,
      head: branch,
      base,
      body,
      draft: !!draft,
    });
    return { url: pr.html_url, number: pr.number, branch, base, commit: commit.sha };
  }
}
