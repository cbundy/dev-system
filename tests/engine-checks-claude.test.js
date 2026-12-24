"use strict";

// The engine checks for the loop on the Claude Code adapter (issue #1409): what an engine must do for
// the factory loop, held against plugins/factory-loop/hooks/claude.ts as Claude Code loads it. A plugin
// test cannot replace a module of the plugin it tests, so this makes a copy of the plugin in which the
// bench loop stands in the real one's place, and has Claude Code run the checks in it. The checks for
// the companion's rules need no such copy: plugins/factory-loop-workspace/tests/engine.test.ts.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const PLUGIN = path.join(__dirname, "..", "plugins", "factory-loop");

test("the loop's engine checks pass on the Claude Code adapter", (t) => {
  if (spawnSync("sh", ["-c", "command -v claude"]).status !== 0) {
    assert.notEqual(process.env.TEST_REQUIRE_CLAUDE, "1", "claude is not on PATH, and TEST_REQUIRE_CLAUDE=1");
    console.log("note: engine checks, Claude Code, the loop: none ran, claude is not on PATH");
    return t.skip("claude is not on PATH");
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "engine-checks-claude-"));
  try {
    const copy = path.join(dir, "factory-loop");
    // without the plugin's own tests, which are about the real loop
    fs.cpSync(PLUGIN, copy, { recursive: true, filter: (f) => !f.endsWith(".test.ts") });
    fs.writeFileSync(path.join(copy, "hooks", "register.ts"), "import { farBench } from '../tests/engine/far-bench'\n\nexport const loop = farBench('/far')\n");
    fs.renameSync(path.join(copy, "tests", "engine", "claude-loop.ts"), path.join(copy, "tests", "engine", "claude-loop.test.ts"));
    // claude names no test before all have run, so the limit is above what they take when each one waits in
    // vain (claude-loop.ts, `patience`)
    const r = spawnSync("claude", ["plugin", "test", copy], { encoding: "utf8", timeout: 360_000, stdio: ["ignore", "pipe", "pipe"] });
    const out = `${r.stdout}${r.stderr}${r.error ? `\n${r.error}` : ""}`;
    assert.equal(r.status, 0, out);
    const notes = out.split("\n").filter((l) => l.startsWith("note: "));
    assert.match(notes[0] ?? "", /^note: engine checks, Claude Code, the loop: [1-9]\d* of \d+ ran$/, out);
    for (const line of notes) console.log(line);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
