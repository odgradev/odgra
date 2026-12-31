// A failed GitHub Actions run, read back: which job and step failed, the shell script that step ran,
// and the error it printed. session.ci then runs that script again in a world.

const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z ?/,
  ANSI = /\x1b\[[0-9;]*m/g;

// "123", "https://github.com/o/r/actions/runs/123" or ".../runs/123/job/456"
export function runOf(s) {
  const m = /(?:actions\/runs\/)?(\d{5,})(?:\/job\/(\d+))?\/?$/.exec(String(s).trim());
  return m ? { run: m[1], job: m[2] || null } : null;
}

// The log of one job, cut into steps. Script steps start with "##[group]Run <first line>"; when the script
// has more lines, they follow in cyan and end before "shell:". Action steps (uses:) show "Run owner/name@ref".
export function steps(log) {
  const out = [];
  let cur = null,
    head = false;
  for (const raw of String(log).split(/\r?\n/)) {
    const line = raw.replace(STAMP, "");
    const g = /^##\[group\]Run (.*)$/.exec(line);
    if (g) {
      cur = { first: g[1].trim(), script: [], lines: [], error: null, upto: null };
      out.push(cur);
      head = true;
      continue;
    }
    if (!cur) continue;
    if (head) {
      if (line.startsWith("##[endgroup]")) {
        head = false;
        continue;
      }
      if (/^\x1b\[36;1m/.test(line)) cur.script.push(line.replace(ANSI, ""));
      continue;
    }
    const e = /^##\[error\](.*)$/.exec(line);
    if (e && cur.error === null) {
      cur.error = e[1].replace(ANSI, "").trim();
      cur.upto = cur.lines.length;
    } else if (!line.startsWith("##[")) cur.lines.push(line.replace(ANSI, ""));
  }
  for (const s of out) {
    s.action = !s.script.length && /^[\w.-]+\/[\w./-]+@[\w./-]+$/.test(s.first);
    s.command = s.action ? null : (s.script.length ? s.script : [s.first]).join("\n").trim();
  }
  return out;
}

// The step that failed: the first with an error, or the last script step.
export function failed(log) {
  const all = steps(log),
    bad = all.find((s) => s.error) || all.filter((s) => !s.action).at(-1);
  if (!bad) return null;
  // what the step printed around its first error, without the clean-up of the job that follows
  const at = bad.upto ?? bad.lines.length,
    after = [];
  for (const l of bad.lines.slice(at, at + 15)) {
    if (/^(Post job cleanup|Cleaning up orphan processes|\[command\]\/usr\/bin\/git )/.test(l))
      break;
    after.push(l);
  }
  const tail = [
    ...bad.lines
      .slice(0, at)
      .filter((l) => l.trim())
      .slice(-30),
    ...after.filter((l) => l.trim()),
  ];
  // the script steps before it, which usually install and build what it needs
  const before = all.slice(0, all.indexOf(bad)).filter((x) => !x.action && x.command);
  return { ...bad, tail, before };
}

// Expressions are filled in by GitHub before the script runs; they cannot be run here.
export const runnable = (cmd) => !!cmd && !/\$\{\{/.test(cmd);
