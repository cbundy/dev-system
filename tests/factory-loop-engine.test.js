"use strict";

// The factory loop names no engine (issue #1406). hooks/host.ts holds the loop's own types for what
// it asks of the engine it runs in, and hooks/claude.ts, the module hooks.json loads, is the Claude
// Code adapter: the one file that imports `claude-code` and spells the names only Claude Code has.
// This reads the source as text, since plugin tests cannot read files and `claude plugin validate`
// reports a type error as a warning alone.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PLUGIN = path.join(__dirname, "..", "plugins", "factory-loop");
const ADAPTER = "hooks/claude.ts";

// every file of the loop's code: its hooks module, its types and its scripts, each by its path in the plugin
const files = ["hooks", "types", "bin"].flatMap((dir) =>
  fs
    .readdirSync(path.join(PLUGIN, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(PLUGIN, path.join(e.parentPath ?? e.path, e.name))),
);
const hooks = files.filter((f) => f.startsWith("hooks/"));

// code: a file's source without its comment lines, which may tell of an engine.
const code = (file) =>
  fs
    .readFileSync(path.join(PLUGIN, file), "utf8")
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n");

test("one file of the loop imports claude-code, its adapter, which is the module hooks.json loads", () => {
  assert.ok(files.length >= 100, `${files.length} files read`);
  // the plugin's types tell Claude Code of the state it publishes: a declaration, which imports nothing
  // and the generated event schemas list the engines an event may name: data, by the one line it is
  const allowed = { "types/index.d.ts": /^declare module 'claude-code' \{$/m, "hooks/v2/event-schemas.ts": /^ *"engine": \{"enum":\["claude-code","opencode",null\]\},$/gm };
  const source = (f) => (f in allowed ? code(f).replace(allowed[f], "") : code(f));
  // any quoted specifier: an import or export (type-only too), import(), require() or a module declaration
  const importers = files.filter((f) => /["'`]claude-code(\/[^"'`]*)?["'`]/.test(source(f)));
  assert.deepEqual(importers, [ADAPTER], `only ${ADAPTER} may import claude-code: take what the file needs from hooks/host.ts instead`);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8")), { modules: [`./${path.basename(ADAPTER)}`] });
});

test("a name only Claude Code has is spelled in the adapter alone", () => {
  const names = /mcp__factory-loop__|\bCLAUDE_CONFIG_DIR\b|\bCLAUDE_SESSION_ID\b|\bEngineInterface\b|\bTaskStop\b/;
  assert.match(code(ADAPTER), names);
  const spelled = hooks.filter((f) => f !== ADAPTER).flatMap((f) => code(f).split("\n").filter((l) => names.test(l)).map((l) => `${f}: ${l.trim()}`));
  // what the trace has always called a stop: a label, not a call
  assert.deepEqual(spelled, ["hooks/exec.ts: export const STOP_NAME = 'TaskStop'"]);
});

test("the adapter lists the variables the loop reads, each under its own name, and no other", () => {
  const read = new Set();
  for (const f of hooks.filter((f) => f !== ADAPTER)) {
    for (const [, arg] of code(f).matchAll(/\.env\.get\(([^)]*)\)/g)) {
      const name = /^'(\w+)'$/.exec(arg)?.[1];
      assert.ok(name, `${f}: env.get(${arg}) must take a literal name, so it can be checked against ${ADAPTER}`);
      read.add(name);
    }
  }
  const listed = [...code(ADAPTER).matchAll(/^\s*(\w+): \(\) => \$\.env\.get\('(\w+)'\),$/gm)];
  for (const [, key, name] of listed) assert.equal(key, name, `${ADAPTER}: ${key} reads ${name}`);
  assert.deepEqual(listed.map(([, key]) => key).sort(), [...read].sort());
});
