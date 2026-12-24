"use strict";

// The companion names no engine (issue #1407). hooks/host.ts holds the types of what it asks of the
// engine it runs in and of a tool call, the same file as the loop's, since plugins import nothing
// across plugin folders. hooks/claude.ts, the module hooks.json loads, is the Claude Code adapter: the
// one file that imports `claude-code` and spells the names only Claude Code has. This reads the source
// as text, since plugin tests cannot read files and `claude plugin validate` reports a type error as a
// warning alone. The loop's half is tests/factory-loop-engine.test.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PLUGINS = path.join(__dirname, "..", "plugins");
const HOOKS = path.join(PLUGINS, "factory-loop-workspace", "hooks");
const ADAPTER = "claude.ts";

const files = fs.readdirSync(HOOKS, { recursive: true }).filter((f) => /\.(m?ts|m?js)$/.test(f));

// code: a file's source without its comment lines, which may tell of an engine.
const code = (file) =>
  fs
    .readFileSync(path.join(HOOKS, file), "utf8")
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n");

test("the companion's engine types are the loop's, byte for byte", () => {
  const loop = fs.readFileSync(path.join(PLUGINS, "factory-loop", "hooks", "host.ts"), "utf8");
  const companion = fs.readFileSync(path.join(HOOKS, "host.ts"), "utf8");
  assert.ok(companion === loop, "plugins/factory-loop/hooks/host.ts and plugins/factory-loop-workspace/hooks/host.ts differ: change the two together");
});

test("the engine checks' shared files are the loop's, byte for byte", () => {
  // plugins/factory-loop/tests/engine/suite.ts says why there are two
  for (const file of ["suite.ts", "machine.ts", "stand-in.ts", "claude.ts"]) {
    const [loop, companion] = ["factory-loop", "factory-loop-workspace"].map((p) => fs.readFileSync(path.join(PLUGINS, p, "tests", "engine", file), "utf8"));
    assert.ok(companion === loop, `tests/engine/${file} differs between plugins/factory-loop and plugins/factory-loop-workspace: change the two together`);
  }
});

test("one file of the companion imports claude-code, its adapter, which is the module hooks.json loads", () => {
  assert.ok(files.length >= 14, `${files.length} files read`);
  // any quoted specifier: an import or export (type-only too), import(), require() or a module declaration
  const importers = files.filter((f) => /["'`]claude-code(\/[^"'`]*)?["'`]/.test(code(f)));
  assert.deepEqual(importers, [ADAPTER], `only ${ADAPTER} may import claude-code: take what the file needs from host.ts instead`);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(HOOKS, "hooks.json"), "utf8")), { modules: [`./${ADAPTER}`] });
});

test("a name only Claude Code has is spelled in the adapter alone", () => {
  // its tools, their arguments, its hooks and variables, its types and its own name
  const names = /["'`](?:Bash|Agent|Edit|Write|MultiEdit|NotebookEdit)["'`]|\b(?:file_path|notebook_path|run_in_background|subagentType|subagent_type|transcript_path|notification_type)\b|\bclassic\.|["'`]tool\.(?:call|check)["'`]|\bCLAUDE_|\bEngineInterface\b|Claude Code/;
  assert.match(code(ADAPTER), names);
  const spelled = files.filter((f) => f !== ADAPTER).flatMap((f) => code(f).split("\n").filter((l) => names.test(l)).map((l) => `${f}: ${l.trim()}`));
  assert.deepEqual(spelled, []);
});

test("the adapter lists the variables the companion reads, each under its own name, and no other", () => {
  const read = new Set();
  for (const f of files.filter((f) => f !== ADAPTER)) {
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
