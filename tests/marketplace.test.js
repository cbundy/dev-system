// Tests for this repo's Claude plugin marketplace (.claude-plugin/marketplace.json): the fabriek
// plugin is listed under the marketplace "callum", and its old name callum-flow stays a second
// name for the same plugin until the aliases are removed (cbundy/dev-system#1361). The plugin
// installer itself (plugins.sh) is cbundy/agent-stack's and is tested there.
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { spawnSync } = require("node:child_process");

test("this repo's marketplace declares the fabriek plugin under callum", () => {
  const marketplace = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", ".claude-plugin", "marketplace.json"), "utf8"),
  );
  assert.equal(marketplace.name, "callum");
  assert.ok(marketplace.plugins.some((p) => p.name === "fabriek"));
});

test("this repo's marketplace keeps callum-flow as a second name for the same plugin, and validates", () => {
  const root = path.join(__dirname, "..");
  const marketplace = JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin", "marketplace.json"), "utf8"));
  const byName = Object.fromEntries(marketplace.plugins.map((p) => [p.name, p]));
  assert.equal(byName.fabriek.source, "./plugins/fabriek");
  assert.equal(byName["callum-flow"].source, byName.fabriek.source);
  assert.match(byName["callum-flow"].description, /old name/);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(root, "plugins", "fabriek", ".claude-plugin", "plugin.json"), "utf8")).name,
    "fabriek",
  );
  const claude = spawnSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).stdout.trim();
  if (!claude) {
    console.log("note: claude is not on PATH, so `claude plugin validate .` was skipped");
    return;
  }
  const r = spawnSync(claude, ["plugin", "validate", "."], { cwd: root, encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});
