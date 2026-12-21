// Undo, sharing a computer or a crash as a link, and the secret scan. Needs a server: node test/link.mjs [url]
import { chrome } from "../scripts/browser.mjs";
const URL0 = process.argv[2] || "http://localhost:8787";
let bad = 0;
const ok = (n, v, x = "") => {
  if (!v) bad++;
  console.log(v ? "OK   " : "FAIL ", n, typeof x === "string" ? x : JSON.stringify(x));
};
const A = await chrome(URL0 + "/alive"),
  H = `const { Odgra } = await import("/engine/odgra.js"), { Computer } = await import("/engine/computer.js"), S = await import("/engine/share.js"), { Life } = await import("/engine/life.js"); const til = async (c, x, ms = 15000) => { const t = performance.now(); while (!(typeof x === "string" ? c.screen.includes(x) : x.test(c.screen))) { if (performance.now() - t > ms) throw Error("never appeared: " + x + " | screen: " + c.screen.slice(-300)); await new Promise(r => setTimeout(r, 30)); } };`;
const run = (p, body, ...a) =>
  p.evaluate(new Function("...a", `return (async () => { ${H} ${body} })()`), ...a);
try {
  const r = await run(
    A.page,
    `const og = window.og = new Odgra(), c = window.c = new Computer(og), o = {}; await og.load(); await c.open(); await til(c, "/work #");
    await c.exec("echo hello > a.txt; ls"); await til(c, "a.txt\\n/work #"); await c.exec("rm a.txt; ls; echo gone"); await til(c, /\\ngone\\n/); o.ms = await c.undo(); o.label = c.step().label; await c.exec("cat a.txt; echo back"); await til(c, /\\nhello\\nback/); o.undo = true;
    await c.exec("python3"); await til(c, ">>> "); await c.exec("x = 41"); await til(c, /x = 41\\n>>> $/); await c.exec("x = 0"); await til(c, /x = 0\\n>>> $/); await c.undo(); await c.exec("x + 1"); await til(c, /\\n42\\n>>> $/); o.py = true;
    await c.exec("print('héllo ✓')"); await til(c, /\\nhéllo ✓\\n/); o.utf = true; o.steps = c.steps.map(s => [s.id, s.parent, s.label, s.bytes]);
    const f = await c.freeze(); f.meta.title = "python session"; o.secret0 = S.secrets(f); const t = performance.now(), l = await S.publish({ ...f, base: og.meta.id }); o.up = Math.round(performance.now() - t); o.link = l; return o;`,
  );
  ok("undo brings back a deleted file", r.undo, `${r.ms} ms`);
  ok("undo inside a live python session", r.py);
  ok("non-ASCII input", r.utf);
  ok(
    "steps branch",
    r.steps.some((s) => r.steps.filter((x) => x[1] === s[0]).length > 1),
    r.steps.map((s) => `${s[0]}<${s[1]} ${s[2]}`).join(" | "),
  );
  ok("no false secret warning", !r.secret0.length, r.secret0);
  ok(
    "computer becomes a link",
    r.link.url,
    `${(r.link.bytes / 1048576).toFixed(2)} MB, ${r.up} ms`,
  );
  const B = await A.browser.createBrowserContext(),
    p = await B.newPage();
  await p.goto(URL0 + "/alive"); // someone else, with no stored data
  const v = await run(
    p,
    `const o = {}, t = performance.now(), L = await S.fetchLink(a[0]), og = new Odgra(); await og.load(undefined, L.base); const c = new Computer(og); await c.open({ snap: L.snaps[0], ...L.meta }); o.ms = Math.round(performance.now() - t); await c.exec("x * 2"); await til(c, /\\n82\\n>>> $/); o.title = L.meta.title; c.close(); const e = async h => { try { await S.fetchLink(h); return "opened"; } catch (x) { return x.message; } }; o.wrong = await e(a[0].slice(0, -4) + "AAAA"); o.del = (await fetch("/api/links/" + a[0].slice(0, 20), { method: "DELETE" })).status; o.raw = new TextDecoder("latin1").decode(await (await fetch("/api/links/" + a[0].slice(0, 20))).arrayBuffer()).includes("python session"); return o;`,
    r.link.url.split("#")[1],
  );
  ok(
    "someone else continues the same python session",
    true,
    `x is still 41, ${v.ms} ms including the Linux download`,
  );
  ok("a wrong key is refused", v.wrong.includes("damaged"), v.wrong);
  ok("others cannot delete", v.del === 403);
  ok("the server stores only ciphertext", !v.raw);
  const s = await run(
    A.page,
    `const o = {}; await c.exec("exit()"); await til(c, /\\/work # $/); await c.exec("echo 'API_KEY=\\"q8Zr2Lk9Tn4V\\"' > .env; echo ghp_" + "a1B2".repeat(9) + " > /root/t"); await til(c, /\\/work # $/); await new Promise(r => setTimeout(r, 300)); const f = await c.freeze(); f.meta.screen = ""; o.found = S.secrets(f); c.close(); await S.unpublish(a[0]); try { await S.fetchLink(a[1]); o.gone = "still there"; } catch (e) { o.gone = e.message; } o.left = S.myLinks().length; return o;`,
    r.link.id,
    r.link.url.split("#")[1],
  );
  ok(
    "secrets are found in memory",
    ["GitHub token", "password or secret"].every((k) => s.found.some((x) => x.kind === k)),
    s.found,
  );
  ok("delete a link", /deleted/.test(s.gone) && !s.left, s.gone);
  const k = await run(
    A.page,
    `const { EX } = await import("/alive-examples.js"), E = Object.values(EX)[a[0]], l = new Life(og, { files: E.files, main: E.main, propose: async () => { throw Error("stop here"); } }); try { await l.run(); } catch {} const x = l.crashLink(1); x.meta.title = "crash"; const y = await S.publish({ ...x, base: og.meta.id, page: "/alive" }); return { url: y.url, mb: y.bytes / 1048576, secret: S.secrets(x), live: og.live };`,
    1,
  );
  ok(
    "crash becomes a link",
    k.url && !k.live && !k.secret.length,
    `${k.mb.toFixed(2)} MB ${JSON.stringify(k.secret)}`,
  );
  const h = await run(
    p,
    `const L = await S.fetchLink(a[0]), og = new Odgra(); await og.load(undefined, L.base); const t = performance.now(), l = Life.fromLink(og, L, { propose: async q => [{ title: "zero", files: { ...q.files, [q.main]: q.files[q.main].replace("float(raw)", "float(raw or 0)") } }] }); const r = await l.run(); return { out: r.out, code: r.code, ms: Math.round(performance.now() - t), mode: l.nodes[0].mode, redone: l.nodes[0].redone };`,
    k.url.split("#")[1],
  );
  ok(
    "someone else repairs the crash and continues",
    h.code === 0 && h.out.startsWith("n 1000 seen 1000 unique 1000"),
    h,
  );
} catch (e) {
  bad++;
  console.log("FAIL ", e.message.slice(0, 700));
}
await A.close();
process.exit(bad ? 1 : 0);
