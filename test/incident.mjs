// A crash sent to a Sentry sandbox project, read back and replayed through the packaged plugin. Needs
// SENTRY_DSN of that project and SENTRY_AUTH_TOKEN that can read it (in the environment or .dev.vars).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { plugin, key, ok, failed } from "./live-plugin.mjs";

const DSN = key("SENTRY_DSN"),
  TOKEN = key("SENTRY_AUTH_TOKEN");
if (!DSN || !TOKEN) {
  console.log("skipped: no SENTRY_DSN or SENTRY_AUTH_TOKEN");
  process.exit(0);
}
const ORG = key("SENTRY_ORG") || "odgra",
  PROJECT = key("SENTRY_PROJECT") || "odgra-sandbox",
  base = key("SENTRY_URL") || "https://us.sentry.io";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-incident-"));
fs.mkdirSync(path.join(dir, "shop"));
fs.writeFileSync(
  path.join(dir, "shop", "prices.py"),
  "def average(prices, rounding=2):\n    total = sum(prices)\n    return round(total / len(prices), rounding)\n",
);
fs.writeFileSync(
  path.join(dir, "app.py"),
  "from shop.prices import average\n\nprint(average([]))\n",
);

// The crash as the Sentry SDK reports it from a server where the project lives in /srv/app.
const d = new URL(DSN),
  id = randomUUID().replace(/-/g, ""),
  event = {
    event_id: id,
    timestamp: Date.now() / 1000,
    platform: "python",
    level: "error",
    environment: "odgra-test",
    contexts: { runtime: { name: "CPython", version: "3.12.3" } },
    exception: {
      values: [
        {
          type: "ZeroDivisionError",
          value: "division by zero",
          stacktrace: {
            frames: [
              {
                filename: "app.py",
                abs_path: "/srv/app/app.py",
                function: "<module>",
                lineno: 3,
                in_app: true,
              },
              {
                filename: "shop/prices.py",
                abs_path: "/srv/app/shop/prices.py",
                function: "average",
                lineno: 3,
                context_line: "    return round(total / len(prices), rounding)",
                vars: { prices: "[]", rounding: "2", total: "0" },
                in_app: true,
              },
            ],
          },
        },
      ],
    },
  };
const sent = await fetch(`https://${d.host}/api/${d.pathname.slice(1)}/envelope/`, {
  method: "POST",
  headers: {
    "Content-Type": "application/x-sentry-envelope",
    "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${d.username}, sentry_client=odgra-test/0.1`,
  },
  body:
    [{ event_id: id, dsn: DSN }, { type: "event" }, event]
      .map((x) => JSON.stringify(x))
      .join("\n") + "\n",
});
ok("the crash reaches Sentry", sent.ok, sent.status);
let issue;
for (let i = 0; i < 30 && !issue; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  const r = await fetch(`${base}/api/0/projects/${ORG}/${PROJECT}/events/${id}/`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  if (r.ok) issue = (await r.json()).groupID;
}
ok("and becomes an issue", !!issue);

const T = plugin({
  SENTRY_AUTH_TOKEN: TOKEN,
  SENTRY_ORG: ORG,
  SENTRY_PROJECT: PROJECT,
  SENTRY_URL: base,
});
try {
  await T("put", { files: ["app.py", "shop"], project: dir });
  let r = await T("incident", { issue: `https://${ORG}.sentry.io/issues/${issue}/` });
  const world = +/Reproduced in world (\d+)/.exec(r)?.[1];
  ok(
    "reproduced from a link to the issue",
    world > 0 &&
      r.includes(`test_sentry_${issue}.py`) &&
      r.includes("average(prices=[], rounding=2)"),
    r,
  );
  r = await T("run", {
    command: `sed -i 's|    return round(total / len(prices), rounding)|    return round(total / len(prices), rounding) if prices else 0.0|' shop/prices.py && python3 test_sentry_${issue}.py`,
  });
  ok("the test passes once the bug is fixed", r.includes("passed") && r.includes("exit 0"), r);
  r = await T("incident", {});
  ok("without an issue, the latest one is taken", r.includes(`Sentry issue ${issue}`), r);
  r = await T("incident", { issue: "not an issue" });
  ok("a wrong issue is refused", r.startsWith("ERR"), r);
} finally {
  ok("the process exits by itself", (await T.end()) === 0);
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed() ? 1 : 0);
