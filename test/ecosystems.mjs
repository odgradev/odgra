// Rust, Go, Ruby and PHP on the laptop machine: flaky tests read from each runner, the update that broke a
// project found in each lock file, and what installing does. The toolchains come from Ubuntu inside one
// world. The breaks are real ones of the packages (rand 0.8 changed gen_range, rack 3 removed Rack::Server,
// monolog 3 passes objects to processors), except Go, where the check reads the module version.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { plugin, ok, failed } from "./live-plugin.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-eco-")),
  w = (f, body) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), body);
  };
// flaky tests, one per language, failing in every other run
w("flaky/go.mod", "module example.com/flaky\n\ngo 1.21\n");
w(
  "flaky/coin_test.go",
  'package flaky\n\nimport (\n\t"os"\n\t"strconv"\n\t"testing"\n)\n\nfunc TestCoin(t *testing.T) {\n\tn, _ := strconv.Atoi(os.Getenv("SEED"))\n\tif n%2 == 1 {\n\t\tt.Fatal("odd seed")\n\t}\n}\n\nfunc TestFine(t *testing.T) {}\n',
);
w("flaky/Cargo.toml", '[package]\nname = "flaky"\nversion = "0.1.0"\nedition = "2021"\n');
w(
  "flaky/src/lib.rs",
  '#[cfg(test)]\nmod tests {\n    #[test]\n    fn coin() {\n        let n: u32 = std::env::var("SEED").unwrap().parse().unwrap();\n        assert!(n % 2 == 0, "odd seed");\n    }\n    #[test]\n    fn fine() {}\n}\n',
);
w(
  "flaky/coin_test.rb",
  'require "minitest/autorun"\n\nclass CoinTest < Minitest::Test\n  def test_coin\n    assert_equal 0, ENV["SEED"].to_i % 2\n  end\n\n  def test_fine\n  end\nend\n',
);
// culprits
w(
  "rust/Cargo.toml",
  '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nrand = "0.7"\nitoa = "=1.0.1"\n',
);
w(
  "rust/src/lib.rs",
  "use rand::Rng;\n\npub fn roll() -> u32 {\n    rand::thread_rng().gen_range(1, 7)\n}\n\npub fn text(n: u32) -> String {\n    itoa::Buffer::new().format(n).to_string()\n}\n\n#[test]\nfn rolls() {\n    let r = roll();\n    assert!((1..7).contains(&r));\n    assert_eq!(text(r).len(), 1);\n}\n",
);
w("go/go.mod", "module example.com/app\n\ngo 1.21\n");
w(
  "go/main.go",
  'package main\n\nimport (\n\t"fmt"\n\t"os"\n\t"runtime/debug"\n\t"strings"\n\n\t"github.com/google/uuid"\n\t"github.com/pkg/errors"\n)\n\nfunc main() {\n\t_ = errors.New("x")\n\tfmt.Println(uuid.NewString())\n\tinfo, _ := debug.ReadBuildInfo()\n\tfor _, d := range info.Deps {\n\t\tif d.Path == "github.com/google/uuid" && !strings.HasPrefix(d.Version, "v1.3.") {\n\t\t\tfmt.Println("needs uuid v1.3, got", d.Version)\n\t\t\tos.Exit(1)\n\t\t}\n\t}\n}\n',
);
w("ruby/Gemfile", 'source "https://rubygems.org"\ngem "rack", "~> 2.2"\ngem "json", "2.7.1"\n');
w(
  "ruby/check.rb",
  'require "bundler/setup"\nrequire "rack"\nrequire "json"\nputs Rack::Server.name, JSON.generate([1])\n',
);
w(
  "php/composer.json",
  JSON.stringify(
    { require: { "monolog/monolog": "^2.9", "symfony/polyfill-ctype": "1.28.0" } },
    null,
    4,
  ),
);
w(
  "php/check.php",
  '<?php\nrequire "vendor/autoload.php";\n$l = new Monolog\\Logger("app");\n$l->pushHandler(new Monolog\\Handler\\NullHandler());\n$l->pushProcessor(function (array $r) { return $r; });\n$l->info("x");\necho "ok\\n";\n',
);

const T = plugin(),
  secs = (t) => ((performance.now() - t) / 1000).toFixed(0) + " s";
try {
  let r = await T("machine", { kind: "laptop" });
  if (r.startsWith("ERR")) console.log("skipped: " + r.split("\n")[0]);
  else {
    let t = performance.now();
    await T("put", { files: ["."], project: dir });
    // One toolchain per step, since each step has at most nine minutes.
    const apt = (pkgs) =>
      T("run", {
        command: `export DEBIAN_FRONTEND=noninteractive; apt-get -o Acquire::ForceIPv4=true -qq install -y --no-install-recommends ${pkgs} >/dev/null && echo installed`,
        seconds: 540,
      });
    r = await T("run", {
      command: "apt-get -o Acquire::ForceIPv4=true -qq update && echo updated",
      seconds: 300,
    });
    for (const p of [
      "build-essential",
      "cargo",
      "golang-go",
      "ruby ruby-bundler ruby-dev ruby-minitest",
      "composer php-cli php-xml php-mbstring unzip",
    ]) {
      const s = performance.now();
      r = await apt(p);
      console.log(`      ${p.split(" ")[0]}: ${secs(s)}`);
      ok(`${p.split(" ")[0]} installed`, r.includes("installed"), r);
    }
    r = await T("run", {
      command:
        "cargo --version && go version && bundle --version && composer --version 2>/dev/null | head -1",
    });
    console.log(`      toolchains: ${secs(t)}`);
    ok(
      "toolchains installed",
      /cargo \d/.test(r) && /go version/.test(r) && /Bundler/.test(r) && /Composer/.test(r),
      r,
    );

    // flaky
    t = performance.now();
    r = await T("flaky", { command: "cd /work/flaky && go test -v ./...", runs: 8 });
    ok(
      "go test: the flaky test is named",
      /FLAKY TestCoin: failed in 4 of 8 runs/.test(r) && !r.includes("TestFine"),
      r,
    );
    r = await T("flaky", { command: "cd /work/flaky && cargo test", runs: 8, seconds: 240 });
    ok(
      "cargo test: the flaky test is named",
      /FLAKY tests::coin: failed in 4 of 8 runs/.test(r) && !r.includes("tests::fine"),
      r,
    );
    r = await T("flaky", { command: "cd /work/flaky && ruby coin_test.rb -v", runs: 8 });
    ok(
      "minitest: the flaky test is named",
      /FLAKY CoinTest#test_coin: failed in 4 of 8 runs/.test(r) && !r.includes("test_fine"),
      r,
    );
    console.log(`      flaky: ${secs(t)}`);

    // culprits: the old lock as a world, then the update
    const lockOf = async (folder, before, after) => {
      r = await T("run", { command: `cd /work/${folder} && ${before}`, seconds: 400 });
      const id = /World (\d+)/.exec(r)[1];
      ok(`${folder}: old lock made`, r.includes("exit 0"), r);
      r = await T("run", { command: `cd /work/${folder} && ${after}`, seconds: 400 });
      ok(`${folder}: new lock made`, r.includes("exit 0"), r);
      return id;
    };
    t = performance.now();
    let before = await lockOf(
      "rust",
      "cargo generate-lockfile -q && grep -A1 'name = \"rand\"' Cargo.lock",
      'sed -i \'s/rand = "0.7"/rand = "0.8"/; s/itoa = "=1.0.1"/itoa = "=1.0.11"/\' Cargo.toml && cargo update -q',
    );
    r = await T("culprit", { check: "cargo test -q", before, folder: "rust", seconds: 300 });
    ok(
      "cargo: rand is named, not itoa",
      /enough for the check to pass:\n  rand 0\.7\.3 -> 0\.8\.\d+/.test(r) &&
        !/^  itoa /m.test(r) &&
        /https:\/\/crates\.io\/crates\/rand\//.test(r),
      r,
    );
    console.log(`      cargo culprit: ${secs(t)}`);

    t = performance.now();
    before = await lockOf(
      "go",
      "go get github.com/google/uuid@v1.3.0 github.com/pkg/errors@v0.9.0 && go run .",
      "go get github.com/google/uuid@v1.6.0 github.com/pkg/errors@v0.9.1",
    );
    r = await T("culprit", { check: "go run .", before, folder: "go" });
    ok(
      "go: uuid is named, not errors",
      /enough for the check to pass:\n  github\.com\/google\/uuid v1\.3\.0 -> v1\.6\.0/.test(r) &&
        !/^  github\.com\/pkg\/errors /m.test(r),
      r,
    );
    console.log(`      go culprit: ${secs(t)}`);

    t = performance.now();
    before = await lockOf(
      "ruby",
      "bundle lock >/dev/null && grep -E '^    (rack|json) ' Gemfile.lock",
      'sed -i \'s/"~> 2.2"/"~> 3.0"/; s/"2.7.1"/"2.7.2"/\' Gemfile && bundle lock >/dev/null',
    );
    r = await T("culprit", {
      check: "ruby check.rb",
      before,
      folder: "ruby",
      seconds: 200,
    });
    ok(
      "bundler: rack is named, not json",
      /enough for the check to pass:\n  rack 2\.2\.\d+ -> 3\.\d+\.\d+/.test(r) &&
        !/^  json /m.test(r),
      r,
    );
    console.log(`      bundler culprit: ${secs(t)}`);

    t = performance.now();
    before = await lockOf(
      "php",
      "composer update --no-install --no-interaction -q && grep -c monolog composer.lock",
      "sed -i 's/\\^2.9/^3.7/; s/1.28.0/1.31.0/' composer.json && composer update --no-install --no-interaction -q",
    );
    r = await T("culprit", { check: "php check.php", before, folder: "php", seconds: 200 });
    ok(
      "composer: monolog is named, not the polyfill",
      /enough for the check to pass:\n  monolog\/monolog 2\.\d+\.\d+ -> 3\.\d+\.\d+/.test(r) &&
        !/^  symfony\/polyfill-ctype /m.test(r),
      r,
    );
    console.log(`      composer culprit: ${secs(t)}`);

    // what installing does
    t = performance.now();
    r = await T("audit", { packages: ["libc@0.2.155"], kind: "cargo" });
    ok(
      "cargo audit: the build script is listed, nothing alarming",
      r.includes("libc 0.2.155: build script (build.rs)") && r.includes("Nothing alarming"),
      r,
    );
    r = await T("audit", { packages: ["github.com/google/uuid@v1.6.0"], kind: "go" });
    ok(
      "go audit: no module code runs",
      r.includes("Go runs no code of the modules") && r.includes("Nothing alarming"),
      r,
    );
    r = await T("audit", { packages: ["json@2.7.2"], kind: "bundler" });
    ok(
      "bundler audit: the native extension is listed",
      r.includes("json-2.7.2: native extension (extconf.rb)") && r.includes("Nothing alarming"),
      r,
    );
    r = await T("audit", { packages: ["psr/log@3.0.0"], kind: "composer" });
    ok(
      "composer audit: nothing runs",
      r.includes("No Composer plugin or install script") && r.includes("Nothing alarming"),
      r,
    );
    console.log(`      audits: ${secs(t)}`);
  }
} finally {
  ok("the process exits by itself", (await T.end()) === 0);
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed() ? 1 : 0);
