// Writes the HTML pages from one shared frame. Run after changing a page: npm run pages
import fs from "node:fs";

const mark = fs.readFileSync("public/icon.svg", "utf8").trim();
const TOOLS = [
  ["/computer", "Computer"],
  ["/alive", "Keep it running"],
  ["/check", "Check code"],
  ["/fix", "Fix a bug"],
  ["/storm", "Worst day"],
  ["/audit", "Audit"],
];
const HELP = [
  ["/runs", "runs"],
  ["/models", "models"],
  ["/docs", "docs"],
  ["/faq", "faq"],
];
const frame = ({ path, title, description, body, head = "", script }) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <meta name="description" content="${description}" />
    <meta name="theme-color" content="#050505" />
    ${path ? `<link rel="canonical" href="https://odgra.dev${path}" />` : `<meta name="robots" content="noindex" />`}
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Odgra" />
    <meta property="og:url" content="https://odgra.dev${path}" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:image" content="https://odgra.dev/og.png?v=2" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="Odgra: computers that fork. Try every guess, keep one." />
    <meta name="twitter:card" content="summary_large_image" />
    <link rel="icon" href="/icon.svg" type="image/svg+xml" />
    <link rel="preload" href="/fonts/schibsted-grotesk.woff2" as="font" type="font/woff2" crossorigin />
    <link rel="stylesheet" href="/app.css" />
    ${head}
  </head>
  <body>
    <div class="top">
      <a class="brand" href="/">${mark.replace("<svg", '<svg aria-hidden="true"')}Odgra</a>
      <nav aria-label="Tools">
        ${TOOLS.map(([href, name]) => `<a href="${href}"${href === path ? ' aria-current="page"' : ""}>${name}</a>`).join("\n        ")}
      </nav>
      <nav class="help" aria-label="Help">
        ${HELP.map(([href, name]) => `<a href="${href}"${href === path ? ' aria-current="page"' : ""}>${name}</a>`).join("\n        ")}
        <a href="https://x.com/odgradev" rel="me">x</a>
      </nav>
      <a class="source" href="https://github.com/odgradev/odgra">source on github</a>
      <details class="menu">
        <summary>menu</summary>
        <nav aria-label="Pages">
          ${[...TOOLS, ...HELP].map(([href, name]) => `<a href="${href}"${href === path ? ' aria-current="page"' : ""}>${name.toLowerCase()}</a>`).join("\n          ")}
          <a href="https://x.com/odgradev" rel="me">x @odgradev</a>
          <a href="https://github.com/odgradev/odgra">source on github</a>
        </nav>
      </details>
    </div>
    ${body}
    ${script ? `<script type="module" src="${script}"></script>` : ""}
  </body>
</html>
`;
const tool = ({ heading, text, bar, work, wide }) => `<main class="tool">
      <header><h1>${heading}</h1><p>${text}</p></header>
      <div class="bar">${bar}<span id="st" role="status">Loading</span></div>
      <div class="work${wide ? " wide" : ""}">${work}</div>
    </main>`;

const pages = {
  "index.html": frame({
    path: "/",
    title: "Odgra: computers that fork",
    description:
      "A Linux computer in a browser tab that you can split into copies, rewind, and share as a link.",
    head: '<link rel="stylesheet" href="/home.css" />',
    body: fs.readFileSync("scripts/pages/home.html", "utf8"),
    script: "/home.js",
  }),
  "computer.html": frame({
    path: "/computer",
    title: "Computer | Odgra",
    description: "A Linux computer in your browser where every command can be undone.",
    body: tool({
      heading: "A computer with undo",
      text: "Break anything. Every command is a step, and going back restores files, running programs and memory.",
      bar: "",
      wide: true,
      work: `<section><div id="crash"></div><div id="tty"><div class="term">Starting Linux</div></div></section>
        <section><h2>Your links</h2><div id="links"></div><div class="controls"><button id="again">Refresh</button></div></section>`,
    }),
    script: "/computer.js",
  }),
  "alive.html": frame({
    path: "/alive",
    title: "Keep it running | Odgra",
    description: "When a Python program crashes, repair it at that moment and let it continue.",
    body: tool({
      heading: "A crash is not the end",
      text: "The computer freezes at the error. Repairs are tried in separate copies, and the program continues from there.",
      bar: `<select id="ex" aria-label="Example"></select><button class="go" id="run">Run the program</button><button id="stop" disabled>Stop</button>`,
      work: `<section>
          <label for="src" id="sn"></label><textarea id="src" class="tall" spellcheck="false"></textarea>
          <div id="dbox"><label for="dat" id="dn"></label><textarea id="dat" class="short" spellcheck="false"></textarea></div>
        </section>
        <section><h2>Program output</h2><div class="term" id="out"></div>
          <div id="ask"></div><div id="log"></div><div id="after"></div><div id="tty"></div></section>`,
    }),
    script: "/alive.js",
  }),
  "check.html": frame({
    path: "/check",
    title: "Check code | Odgra",
    description: "Race a Python function against independent versions on hundreds of inputs.",
    body: tool({
      heading: "Your AI says it’s done. Check.",
      text: "Claude writes three rival versions from the task alone, without seeing your code. Then all of them run on hundreds of inputs.",
      bar: `<select id="ex" aria-label="Example"></select><button class="go" id="run">Check it</button>`,
      work: `<section>
          <label for="task">What should the code do?</label><textarea id="task" class="short"></textarea>
          <label for="code">The Python code to check</label><textarea id="code" class="tall" spellcheck="false"></textarea>
        </section>
        <section><h2>Result</h2><div id="out"><p class="empty">Disagreements with the rivals appear here, with the exact input that causes them.</p></div></section>`,
    }),
    script: "/check.js",
  }),
  "fix.html": frame({
    path: "/fix",
    title: "Fix a bug | Odgra",
    description: "Try many repairs for a failing Python test at once, each in its own computer.",
    body: tool({
      heading: "Try every fix at once",
      text: "Each idea gets its own copy of the computer and runs your tests there. If two fixes pass but disagree, you decide.",
      bar: `<select id="ex" aria-label="Example"></select><select id="mode" aria-label="Where ideas come from"><option value="ai" selected>Ideas from Claude</option><option value="mutation">Small edits, no AI</option></select><button class="go" id="run">Split the world</button><button id="stop" disabled>Stop</button>`,
      work: `<section>
          <label for="src" id="sn"></label><textarea id="src" class="tall" spellcheck="false"></textarea>
          <label for="tst" id="tn"></label><textarea id="tst" spellcheck="false"></textarea>
        </section>
        <section><h2>Worlds</h2><div id="tree"><p class="empty">Every fix that is tried appears here with its test result.</p></div>
          <div id="ask"></div><div id="info"></div><div id="tty"></div></section>`,
    }),
    script: "/fix.js",
  }),
  "storm.html": frame({
    path: "/storm",
    title: "Worst day | Odgra",
    description:
      "Run a program with a full disk, a sudden power cut, a missing file, 29 February and the year 2038.",
    body: tool({
      heading: "Run it on its worst day",
      text: "Power cut, full disk, missing file, 29 February, the year 2038. Eight copies of the computer each go wrong in one way, and you see which ones lose data.",
      bar: `<select id="ex" aria-label="Example"></select><button class="go" id="run">Start the worst day</button>`,
      work: `<section>
          <label for="command">Command</label><input id="command" class="url" autocomplete="off" spellcheck="false" />
          <div id="files"></div>
        </section>
        <section><h2>Eight bad days</h2><div id="sum"></div><div id="days"></div></section>`,
    }),
    script: "/storm.js",
  }),
  "audit.html": frame({
    path: "/audit",
    title: "Audit | Odgra",
    description:
      "Check packages, hosts and leaked keys against fifteen security sources at once: known holes, attacks in the wild, public exploits and malware.",
    body: tool({
      heading: "Ask the whole security world",
      text: "Paste a package.json, a requirements.txt, a list of hosts or a file that might hold keys. Fifteen sources answer at once, and you see only what they can back up.",
      bar: `<select id="mode" aria-label="What to check"><option value="packages">Packages</option><option value="hosts">Hosts</option><option value="secrets">Leaked keys</option></select><select id="ex" aria-label="Example"></select><button class="go" id="run">Check it</button>`,
      work: `<section>
          <label for="src" id="sn">package.json, package-lock.json, requirements.txt, or one name@version per line</label><textarea id="src" class="tall" spellcheck="false"></textarea>
          <p class="fine" id="note"></p>
        </section>
        <section><h2>Report</h2><div id="sum"></div><div id="out"><p class="empty">What the sources know appears here, worst first.</p></div><p class="fine" id="srcs"></p></section>`,
    }),
    script: "/audit.js",
  }),
  "runs.html": frame({
    path: "/runs",
    title: "Runs | Odgra",
    description: "Computers people shared from Odgra, still running where they were left.",
    body: `<main class="tool">
      <header><h1>Runs people shared</h1><p>Computers their owners chose to show. Each one opens as your own copy, running where it was left; nothing you do there reaches anyone else.</p></header>
      <div class="bar"><span id="st" role="status">Loading</span></div>
      <div id="runs" class="gallery"></div>
      <p class="fine">To add yours: on <a href="/computer">the computer page</a>, under Your links, choose Show on /runs. From an agent, share with public. Links expire after 30 days and leave this list with them.</p>
    </main>`,
    script: "/runs.js",
  }),
  "models.html": frame({
    path: "/models",
    title: "Model race | Odgra",
    description:
      "Which models fix failing checks: every race asks each model for one fix and runs them all in separate worlds.",
    body: `<main class="tool">
      <header><h1>Model race</h1><p>Every <code>odgra race</code> asks each model for one fix to the same failing check, runs every fix in its own world, and lets the check decide. Of the fixes that pass, the smallest change wins; a tie goes to the faster answer.</p></header>
      <div class="bar"><span id="st" role="status">Loading</span></div>
      <div class="scroll"><table class="board"><thead><tr><th>Model</th><th>Races</th><th>Answered</th><th>Passed the check</th><th>Won</th><th>Answer time</th></tr></thead><tbody id="rows"></tbody></table></div>
      <p class="fine">Counted from races people ran on their own projects: which provider answered, whether its fix passed and which one won. No code is kept. A key that was refused (billing, access) is not counted against the model. Run one: <code>npx @odgra/odgra race "npm test"</code></p>
    </main>`,
    script: "/models.js",
  }),
  "docs.html": frame({
    path: "/docs",
    title: "Docs | Odgra",
    description:
      "Install the Odgra plugin, choose a machine, and use its tools, the GitHub Action and the HTTP API.",
    body: fs.readFileSync("scripts/pages/docs.html", "utf8"),
  }),
  "faq.html": frame({
    path: "/faq",
    title: "FAQ | Odgra",
    description:
      "What leaves your browser, how a fork differs from a snapshot, which languages work, and other questions about Odgra.",
    body: fs.readFileSync("scripts/pages/faq.html", "utf8"),
  }),
  "404.html": frame({
    path: "",
    title: "Not found | Odgra",
    description: "This page does not exist.",
    body: `<main class="tool"><header><h1>No world here</h1><p>This page does not exist. <a href="/">Go to the start page</a>.</p></header></main>`,
  }),
};
for (const [file, html] of Object.entries(pages)) fs.writeFileSync("public/" + file, html);
console.log("wrote", Object.keys(pages).join(", "));
