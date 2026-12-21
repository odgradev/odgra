// The pages used the way a person uses them. Needs a running server with an AI key: the last
// examples and the code checker call the real model.
import { chrome } from "../scripts/browser.mjs";
import { CHECK } from "./cases/check.mjs";
const U = "http://localhost:8787";
let bad = 0;
const ok = (n, v, x = "") => {
    if (!v) bad++;
    console.log(v ? "OK   " : "FAIL ", n, x);
  },
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const c = await chrome(U + "/alive"),
  p = c.page;
await p.setViewport({ width: 1280, height: 1150 });
const T = (q, s) => q.$eval(s, (e) => e.textContent),
  btn = (q, t) =>
    q.evaluate((t) => {
      const b = [...document.querySelectorAll("button")].find(
        (b) => (t === "Join" ? b.textContent === t : b.textContent.startsWith(t)) && b.offsetParent,
      );
      if (!b) throw Error("no such button: " + t);
      b.click();
    }, t),
  wait = (q, f, a, ms = 20000) => q.waitForFunction(f, { timeout: ms }, a),
  has = (q, s, t, ms) =>
    wait(q, ([s, t]) => document.querySelector(s)?.textContent.includes(t), [s, t], ms),
  type = async (q, t) => {
    await q.type("#cmd", t);
    await q.keyboard.press("Enter");
  };
try {
  await has(p, "#st", "Ready");
  const names = await p.$$eval("#ex option", (o) => o.map((x) => x.value));
  const go = async (i) => {
    await p.select("#ex", names[i]);
    await p.click("#run");
    await sleep(200);
    await wait(p, () => !document.getElementById("run").disabled, null, 90000);
    return [await T(p, "#st"), await T(p, "#out")];
  };
  let r = await go(3);
  ok("migration", r[1].includes("total 3300.25"), JSON.stringify(r));
  await p.evaluate(() => document.querySelectorAll("#log details").forEach((d) => (d.open = true)));
  await btn(p, "Look inside this world");
  await has(p, "#tty .term", "/work #");
  await type(p, "ls /work; cat db/log.txt");
  await has(p, "#tty .term", "as_us");
  ok(
    "open a world that lost",
    !(await T(p, "#tty .term")).includes("users.csv"),
    "users.csv really is gone in there",
  );
  await p.screenshot({ path: "results/p-pick.png" });
  await btn(p, "Close");
  r = await go(4);
  ok("queens", r[1].startsWith("Q...."), r[0]);
  for (const i of [5, 6]) {
    r = await go(i);
    ok(
      names[i],
      r[0].startsWith("Finished"),
      JSON.stringify(r) +
        " | " +
        (await p.$$eval("#log summary", (e) => e.map((x) => x.textContent))).join(" | "),
    );
  }
  await btn(p, "Share this crash");
  await has(p, "#after", "No known secret");
  await btn(p, "Create the link");
  await p.waitForSelector("#after .url");
  const url = await p.$eval("#after .url", (e) => e.value);
  const X = await c.browser.createBrowserContext(),
    q = await X.newPage();
  await q.setViewport({ width: 1280, height: 1000 });
  q.on("pageerror", (e) => ok("page error", false, e.message));
  await q.goto(url);
  await has(q, "#st", "frozen at its crash");
  await btn(q, "Look inside");
  await has(q, "#tty .term", "/work #");
  await type(q, "cat avg.py");
  await has(q, "#tty .term", "def average");
  ok("someone else opens the crash link", true, await T(q, "#log pre"));
  await q.click("#run");
  await sleep(300);
  await wait(q, () => !document.getElementById("run").disabled, null, 90000);
  ok(
    "someone else continues with the model",
    (await T(q, "#out")).includes("10.0"),
    await T(q, "#st"),
  );
  await btn(p, "Delete this link");
  await has(p, "#after", "Link deleted");
  await q.reload();
  await has(q, "#st", "deleted or has expired");
  ok("link is deleted", true);
  await q.goto(U + "/computer");
  await has(q, "#tty .term", "/work #");
  await type(q, "echo keep > a.txt");
  await type(q, "rm a.txt");
  await has(q, "#tty", "you are here");
  await sleep(800);
  await btn(q, "Undo last");
  await has(q, "#st", "Went back");
  await type(q, "ls; echo done");
  await has(q, "#tty .term", "a.txt\ndone");
  ok("undo on the page", true, await T(q, "#st"));
  await type(q, "echo 1 > ok.txt");
  await type(q, "mkdir box");
  await type(q, "rm ok.txt");
  await type(q, "ls");
  await sleep(500);
  await btn(q, "Find what broke it");
  await q.type("#check", "test -f /work/ok.txt");
  await btn(q, "Search the steps");
  await has(q, "#tty .box", "broke it");
  ok(
    "find the step that broke it",
    (await T(q, "#tty .box pre")) === "rm ok.txt",
    await T(q, "#tty .box"),
  );
  await q.screenshot({ path: "results/p-blame.png" });
  await btn(q, "Go back to just before it");
  await has(q, "#st", "Went back");
  await type(q, "printf 'top\\n' > page.txt");
  await type(q, "echo mine >> page.txt; echo 1 > mine.txt");
  await sleep(500);
  await btn(q, "Undo last");
  await wait(
    q,
    () =>
      window.term.computer.steps.at(-1).label.includes("mine") &&
      window.term.computer.at !== window.term.computer.steps.at(-1).id,
  );
  await type(q, "echo yours >> page.txt; echo 2 > yours.txt");
  await sleep(500);
  await btn(q, "Join two branches");
  await btn(q, "Join");
  await has(q, "#tty .box", "changed the same place");
  await q.screenshot({ path: "results/p-join.png", fullPage: true });
  await q.type(
    "#joincheck",
    "tail -1 page.txt | grep -q mine && grep -q yours page.txt && test -f mine.txt && test -f yours.txt",
  );
  await btn(q, "Join");
  await has(q, "#tty .box", "Joined.");
  await type(q, "cat page.txt | tr '\\n' ' '; ls *.txt");
  await has(q, "#tty .term", "top yours mine");
  ok(
    "join two branches",
    (await T(q, "#tty .term")).includes("yours.txt"),
    await T(q, "#tty .box"),
  );
  await type(q, "K=sk-ant-api03-" + "Ab1".repeat(12));
  await sleep(500);
  await btn(q, "Share this computer");
  await has(q, "#tty", "Stop: this looks");
  ok("secret warning", true);
  await q.screenshot({ path: "results/p-computer.png" });
  await q.goto(U + "/storm");
  await has(q, "#st", "Ready");
  await q.click("#run");
  await has(q, "#st", "Done in", 120000);
  ok("worst day", (await T(q, "#sum")).startsWith("2 of 8"), await T(q, "#days"));
  await q.screenshot({ path: "results/p-storm.png", fullPage: true });
  await q.goto(U + "/check");
  await has(q, "#st", "Ready");
  for (const [code, want] of [
    [null, "Problems found"],
    [CHECK.slug.good, "No problem found"],
  ]) {
    if (code) await q.$eval("#code", (e, v) => (e.value = v), code);
    await q.click("#run");
    await sleep(200);
    await wait(q, () => !document.getElementById("run").disabled, null, 90000);
    const said = await T(q, "#out");
    ok("check: " + want, said.startsWith(want), said.startsWith(want) ? "" : said);
    if (!code) await q.screenshot({ path: "results/p-check.png" });
  }
} catch (e) {
  bad++;
  console.log("FAIL ", e.message, await T(p, "#st"));
  await p.screenshot({ path: "results/p-fail.png" });
}
await c.close();
process.exit(bad ? 1 : 0);
