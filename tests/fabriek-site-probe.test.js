"use strict";

// fabriek-site-probe (cbundy/dev-system#1382): tested with a fake Playwright module in a temp cwd,
// so no browser is needed. The fake records close() on every path.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const TOOL = path.join(__dirname, "..", "images", "base", "fabriek-site-probe");

const FAKE_PLAYWRIGHT = `
const fs = require("fs");
const log = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(o) + "\\n");
exports.chromium = {
  launch: async () => {
    if (process.env.FAKE_NO_BROWSER) throw new Error("browserType.launch: Executable doesn't exist at /x");
    return {
      newContext: async () => ({
        newPage: async () => ({
          goto: async (url, opts) => {
            log({ goto: url, waitUntil: opts.waitUntil, timeout: opts.timeout });
            if (process.env.FAKE_HANG) { fs.writeFileSync(process.env.FAKE_HANG, String(process.pid)); setInterval(() => {}, 1000); await new Promise(() => {}); }
            if (process.env.FAKE_GOTO_THROW) throw new Error("page.goto: net::ERR_NAME_NOT_RESOLVED at " + url + "\\nCall log: x");
            const headers = process.env.FAKE_CF ? { "cf-mitigated": process.env.FAKE_CF } : {};
            return { status: () => Number(process.env.FAKE_STATUS || 200), headers: () => headers };
          },
          title: async () => process.env.FAKE_TITLE || "Home",
          url: () => process.env.FAKE_FINAL || "https://example.com/final",
          evaluate: async () => "FakeChrome/1.0",
        }),
      }),
      close: async () => { log({ closed: true }); },
    };
  },
};
`;

function setup({ playwright = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fsp-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  if (playwright) {
    fs.mkdirSync(path.join(dir, "node_modules", "playwright"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", "playwright", "package.json"), '{"name":"playwright","main":"index.js"}');
    fs.writeFileSync(path.join(dir, "node_modules", "playwright", "index.js"), FAKE_PLAYWRIGHT);
  }
  // an empty npm root so a global Playwright on the machine cannot be found
  fs.writeFileSync(path.join(bin, "npm"), `#!/bin/sh\necho ${path.join(dir, "no-global")}\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: dir, FAKE_LOG: path.join(dir, "fake.log") };
  for (const k of Object.keys(env)) if (k.startsWith("FAKE_") && k !== "FAKE_LOG") delete env[k];
  return { dir, env };
}

function run(ctx, args, extraEnv = {}) {
  return spawnSync("node", [TOOL, ...args], { cwd: ctx.dir, env: { ...ctx.env, ...extraEnv }, encoding: "utf8", timeout: 60000 });
}
const log = (ctx) => (fs.existsSync(ctx.env.FAKE_LOG) ? fs.readFileSync(ctx.env.FAKE_LOG, "utf8") : "");

test("a 200 page is reachable, exit 0, one navigation on domcontentloaded, browser closed", () => {
  const ctx = setup();
  const r = run(ctx, ["https://example.com/chart"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^url: https:\/\/example\.com\/chart$/m);
  assert.match(r.stdout, /^final_url: https:\/\/example\.com\/final$/m);
  assert.match(r.stdout, /^status: 200$/m);
  assert.match(r.stdout, /^title: Home$/m);
  assert.match(r.stdout, /^cf_mitigated: $/m);
  assert.match(r.stdout, /^user_agent: FakeChrome\/1\.0$/m);
  assert.match(r.stdout, /^verdict: reachable$/m);
  assert.match(log(ctx), /"waitUntil":"domcontentloaded","timeout":30000/);
  assert.equal(log(ctx).match(/"goto"/g).length, 1);
  assert.match(log(ctx), /"closed":true/);
});

test("a 403 with cf-mitigated is challenged, exit 4 (the Vost regression)", () => {
  const ctx = setup();
  const r = run(ctx, ["--timeout", "5", "https://openmarket.xyz/chart"], { FAKE_STATUS: "403", FAKE_CF: "challenge", FAKE_TITLE: "Just a moment..." });
  assert.equal(r.status, 4, r.stderr);
  assert.match(r.stdout, /^verdict: challenged$/m);
  assert.match(r.stdout, /^cf_mitigated: challenge$/m);
  assert.match(r.stdout, /^title: Just a moment\.\.\.$/m);
  assert.match(r.stdout, /^status: 403$/m);
  assert.match(log(ctx), /"timeout":5000/);
  assert.match(log(ctx), /"closed":true/);
});

test("a 404 without the header is blocked, exit 4", () => {
  const ctx = setup();
  const r = run(ctx, ["https://example.com/x"], { FAKE_STATUS: "404" });
  assert.equal(r.status, 4, r.stderr);
  assert.match(r.stdout, /^verdict: blocked$/m);
  assert.match(log(ctx), /"closed":true/);
});

test("a failed navigation exits 3 with a one-line reason and closes the browser", () => {
  const ctx = setup();
  const r = run(ctx, ["https://nope.invalid"], { FAKE_GOTO_THROW: "1" });
  assert.equal(r.status, 3);
  assert.match(r.stderr, /^fabriek-site-probe: could not load https:\/\/nope\.invalid: page\.goto: net::ERR_NAME_NOT_RESOLVED/m);
  assert.doesNotMatch(r.stderr, /Call log/);
  assert.match(log(ctx), /"closed":true/);
});

test("--json prints one parseable object with every field", () => {
  const ctx = setup();
  const r = run(ctx, ["--json", "https://example.com"], { FAKE_STATUS: "403", FAKE_CF: "challenge" });
  assert.equal(r.status, 4);
  const o = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(o), ["url", "final_url", "status", "title", "cf_mitigated", "user_agent", "verdict"]);
  assert.equal(o.status, 403);
  assert.equal(o.verdict, "challenged");
});

test("bad usage exits 2 and launches nothing", () => {
  const ctx = setup();
  for (const args of [[], ["ftp://x"], ["--timeout", "0", "https://example.com"], ["--timeout", "abc", "https://example.com"], ["--bogus", "https://example.com"]]) {
    const r = run(ctx, args);
    assert.equal(r.status, 2, args.join(" "));
  }
  assert.equal(log(ctx), "");
});

test("a missing Chromium and a missing Playwright both exit 69", () => {
  const ctx = setup();
  const a = run(ctx, ["https://example.com"], { FAKE_NO_BROWSER: "1" });
  assert.equal(a.status, 69);
  assert.match(a.stderr, /Chromium could not start/);
  const none = setup({ playwright: false });
  const b = run(none, ["https://example.com"], { NODE_PATH: "" });
  assert.equal(b.status, 69);
  assert.match(b.stderr, /Playwright is not installed/);
});

test("a SIGTERM while the page hangs closes the browser", async () => {
  const ctx = setup();
  const hang = path.join(ctx.dir, "hang.pid");
  const child = spawn("node", [TOOL, "https://example.com"], { cwd: ctx.dir, env: { ...ctx.env, FAKE_HANG: hang }, stdio: "ignore" });
  const exited = new Promise((resolve) => child.on("exit", (code, sig) => resolve({ code, sig })));
  const deadline = Date.now() + 15000;
  while (!fs.existsSync(hang) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  assert.ok(fs.existsSync(hang), "the page load started");
  child.kill("SIGTERM");
  const res = await exited;
  assert.equal(res.code, 143, String(res.sig));
  assert.match(log(ctx), /"closed":true/);
});
