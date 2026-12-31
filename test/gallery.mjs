// share with public lists the link on /runs; only its owner can list or hide it, and unshare takes it off.
// Needs a running server: npm run dev, or ODGRA_URL pointing at one.
import assert from "node:assert/strict";

const site = (process.env.ODGRA_URL ||= "http://localhost:8787");
try {
  await fetch(site + "/api/health");
} catch {
  console.log(`gallery: skipped, no server at ${site} (npm run dev)`);
  process.exit(0);
}
const { Session } = await import("../plugin/server/session.mjs"),
  s = new Session(),
  list = async () => (await (await fetch(site + "/api/gallery")).json()).runs;
try {
  await s.run({ command: "echo hello > /work/hi.txt" });
  const out = await s.share({ title: "gallery test", public: true });
  console.log(out);
  assert.match(out, /Listed on .*\/runs/);
  const id = /unshare with id ([0-9a-f]{20})/.exec(out)[1],
    key = /#[0-9a-f]{20}\.([\w-]{22})/.exec(out)[1],
    got = (await list()).find((x) => x.id === id);
  assert.ok(got, "listed");
  assert.equal(got.title, "gallery test");
  assert.equal(got.key, key);
  assert.equal(got.page, "/computer");

  // someone without the token can neither list nor hide it
  const as = (method, body, url = "/api/gallery") =>
    fetch(site + url, {
      method,
      headers: { "Content-Type": "application/json", Authorization: "Bearer nope" },
      body: body && JSON.stringify(body),
    });
  assert.equal((await as("POST", { id, key, page: "/computer", title: "taken" })).status, 403);
  assert.equal((await as("DELETE", null, "/api/gallery/" + id)).status, 403);
  assert.equal((await as("POST", { id, key, page: "/evil", title: "x" })).status, 400);

  assert.match(await s.unshare({ id }), /deleted/);
  assert.ok(!(await list()).some((x) => x.id === id), "gone with the link");
  console.log("gallery: all passed");
} finally {
  // the emulator keeps worker threads alive
  setTimeout(() => process.exit(process.exitCode ?? 0), 100);
}
