// Commands typed as fast as possible must not lose a letter. Usage: node test/typing.mjs [rounds]
import { serve, chrome } from "../scripts/browser.mjs";
const s = await serve(),
  c = await chrome(s.url + "/blank.html"),
  n = +process.argv[2] || 12;
const r = await c.page.evaluate(async (n) => {
  const { Odgra } = await import("/engine/odgra.js"),
    { Computer } = await import("/engine/computer.js"),
    og = new Odgra();
  await og.load();
  const bad = [],
    z = (ms) => new Promise((r) => setTimeout(r, ms));
  let total = 0;
  const one = async (i) => {
    const c = new Computer(og);
    await c.open();
    if (i % 3) while (!c.screen.includes("/work #")) await z(1);
    if (i % 3 === 2) await z(i * 9);
    const lines = ["echo keep-one > a.txt", "echo keep-two > b.txt", "cat a.txt b.txt; echo fin"];
    for (const l of lines) await c.exec(l);
    const t = performance.now();
    while (!/\nfin\n/.test(c.screen) && performance.now() - t < 6000) await z(20);
    await c.undo();
    await c.exec("cat a.txt b.txt; echo again");
    while (!/\nagain\n/.test(c.screen) && performance.now() - t < 9000) await z(20);
    total++;
    if (
      !c.screen.includes("keep-one\nkeep-two\nagain") ||
      !lines.slice(0, 2).every((l) => c.screen.includes(l))
    )
      bad.push([i, c.screen]);
    c.close();
  };
  for (let i = 0; i < n; i += 4)
    await Promise.all([0, 1, 2, 3].filter((k) => i + k < n).map((k) => one(i + k)));
  return { total, bad };
}, n);
console.log(r.bad.length ? "FAIL " : "OK   ", `typing intact ${r.total - r.bad.length}/${r.total}`);
for (const [i, x] of r.bad.slice(0, 6)) console.log(i, JSON.stringify(x));
await c.close();
s.close();
process.exit(r.bad.length ? 1 : 0);
