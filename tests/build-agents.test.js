// Tests for scripts/build-agents.js (cbundy/dev-system#1412): the factory loop's agents and skills for
// Claude Code and OpenCode come from one source each, and --check catches any that do not. Each test
// changes a throwaway copy of the files that it reads. What OpenCode's permission rules let an agent do is
// tried on a real server in factory-loop-opencode-agents.test.js.
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const { CAN, build, run } = require(path.join(ROOT, "scripts", "build-agents.js"));

const LOOP = "plugins/factory-loop";
const OPENCODE = "plugins/factory-loop-opencode";
const COPIED = ["package.json", "scripts/build-agents.js", `${LOOP}/src`, `${LOOP}/hooks`, `${LOOP}/agents`, `${LOOP}/skills`, `${OPENCODE}/words.ts`, `${OPENCODE}/agents`, `${OPENCODE}/skills`];
const AGENTS = ["builder", "designer-v2", "fixer", "intake", "reviewer", "triage"];
// OPENCODES: the ones that Claude Code has itself; TOOLS: what CAN's words for the factory's tools become there
const OPENCODES = ["factory", "helper", "releaser"];
const TOOLS = { stepAnswer: "factory_step_answer", answer: "factory_answer", control: "factory_control" };
const SKILLS = [`${LOOP}/skills/foreman/SKILL.md`, `${LOOP}/skills/judge/SKILL.md`, `${OPENCODE}/skills/factory-foreman/SKILL.md`, `${OPENCODE}/skills/factory-judge/SKILL.md`].sort();

function copy(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "build-agents-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const file of COPIED) fs.cpSync(path.join(ROOT, file), path.join(root, file), { recursive: true });
  return root;
}

const read = (root, file) => fs.readFileSync(path.join(root, file), "utf-8");

function change(root, file, from, to) {
  const text = read(root, file);
  assert.ok(text.includes(from), `${file} no longer holds: ${from}`);
  fs.writeFileSync(path.join(root, file), text.replace(from, to));
}

const quiet = { log: () => {} };
// node warns, for each copy, that the hooks have no package.json, which Claude Code's plugins go without
process.removeAllListeners("warning");

test("the committed agents and skills are what their sources make", async () => {
  assert.deepEqual(await run({ check: true, ...quiet }), []);
});

test("every agent of the loop has a form for each engine; the helpers and the main conversation are OpenCode's alone", async () => {
  const files = (await build()).map(([file]) => file);
  const agents = (dir) => files.filter((f) => f.startsWith(`${dir}/agents/`)).map((f) => path.basename(f, ".md"));
  assert.deepEqual(agents(LOOP), AGENTS);
  assert.deepEqual(agents(OPENCODE), [...AGENTS, ...OPENCODES].sort());
  assert.deepEqual(files.filter((f) => f.includes("/skills/")).sort(), SKILLS);
});

test("a generated file edited by hand is stale, for either engine, and a build puts it back", async (t) => {
  const root = copy(t);
  for (const file of [`${LOOP}/agents/reviewer.md`, `${LOOP}/skills/judge/SKILL.md`, `${OPENCODE}/agents/reviewer.md`, `${OPENCODE}/skills/factory-judge/SKILL.md`]) {
    const was = read(root, file);
    fs.appendFileSync(path.join(root, file), "one more line\n");
    assert.deepEqual(await run({ root, check: true, ...quiet }), [file]);
    await run({ root, ...quiet });
    assert.equal(read(root, file), was);
  }
  fs.rmSync(path.join(root, `${OPENCODE}/agents/intake.md`));
  assert.deepEqual(await run({ root, check: true, ...quiet }), [`${OPENCODE}/agents/intake.md`]);
});

test("a change to a source reaches both engines' files, what an agent may do in each one's own terms", async (t) => {
  const root = copy(t);
  change(root, `${LOOP}/src/agents/reviewer.md`, "can: read, search, run, answer", "can: read, search, run, answer, write");
  assert.deepEqual(await run({ root, ...quiet }), [`${LOOP}/agents/reviewer.md`, `${OPENCODE}/agents/reviewer.md`]);
  assert.match(read(root, `${LOOP}/agents/reviewer.md`), /^tools: .*\bEdit, Write, NotebookEdit$/m);
  assert.match(read(root, `${LOOP}/agents/reviewer.md`), /^disallowedTools: Agent$/m);
  assert.match(read(root, `${OPENCODE}/agents/reviewer.md`), /"action": "edit", "resource": "\*", "effect": "allow"/);
});

test("a change to the words that the loop's prompts use makes the files that say them stale", async (t) => {
  const root = copy(t);
  change(root, `${LOOP}/hooks/claude-words.ts`, "judge: 'factory-loop:judge'", "judge: 'factory-loop:arbiter'");
  change(root, `${OPENCODE}/words.ts`, "toolName('step_answer')", "toolName('result')");
  const stale = await run({ root, check: true, ...quiet });
  assert.ok(stale.includes(`${LOOP}/skills/judge/SKILL.md`));
  // every agent that records an answer must be allowed the tool by its new name; the intake reader has none
  assert.deepEqual(stale.filter((f) => f.startsWith(`${OPENCODE}/agents/`)).map((f) => path.basename(f, ".md")), AGENTS.filter((a) => a !== "intake"));
});

test("a new version of the system is a new version of both engines' skills, as release-bump writes it", async (t) => {
  const root = copy(t);
  const pkg = JSON.parse(read(root, "package.json"));
  fs.writeFileSync(path.join(root, "package.json"), `${JSON.stringify({ ...pkg, version: "9.8.7" }, null, 2)}\n`);
  assert.deepEqual((await run({ root, check: true, ...quiet })).sort(), SKILLS);
  for (const file of SKILLS) change(root, file, `version: ${pkg.version}`, "version: 9.8.7");
  assert.deepEqual(await run({ root, check: true, ...quiet }), []);
});

test("a source that says something no engine knows is refused, and so is a file that no source makes", async (t) => {
  const reviewer = `${LOOP}/src/agents/reviewer.md`;
  const judge = `${LOOP}/src/skills/judge.md`;
  const cases = [
    [(root) => fs.appendFileSync(path.join(root, reviewer), "Use {{telepathy}}.\n"), /reviewer\.md: \{\{telepathy\}\} is no word/],
    [(root) => change(root, reviewer, "can: read", "can: fly, read"), /reviewer\.md: can: fly is not one of/],
    [(root) => change(root, reviewer, "role: reviewer", "role: critic"), /reviewer\.md: role: must be one of/],
    [(root) => change(root, reviewer, "role: reviewer", "role: reviewer\ntools: Bash"), /reviewer\.md: tools: is not a key of an agent/],
    [(root) => change(root, reviewer, "name: reviewer", "name: critic"), /reviewer\.md: its name must be reviewer/],
    [(root) => change(root, reviewer, "role: reviewer", "role: reviewer\nengine: other"), /reviewer\.md: engine: must be one of claude, opencode/],
    [(root) => change(root, judge, "name: judge", "name: judge\nversion: 1.0.0"), /judge\.md: drop the version: line/],
    [(root) => fs.writeFileSync(path.join(root, `${LOOP}/agents/critic.md`), "---\nname: critic\n---\n"), /factory-loop\/agents\/critic\.md comes from no source/],
    [(root) => fs.mkdirSync(path.join(root, `${OPENCODE}/skills/gone`)), /factory-loop-opencode\/skills\/gone\/SKILL\.md comes from no source/],
  ];
  for (const [breakIt, message] of cases) {
    const root = copy(t);
    breakIt(root);
    await assert.rejects(run({ root, check: true, ...quiet }), message);
  }
});

test("--check exits 1 and names each stale file; without it the files are written", (t) => {
  const root = copy(t);
  const cli = (...args) => spawnSync(process.execPath, [path.join(root, "scripts", "build-agents.js"), ...args], { encoding: "utf-8" });
  assert.equal(cli("--check").status, 0);
  change(root, `${LOOP}/src/agents/intake.md`, "\n---\n", "\n---\n\nOne more rule.\n");
  const stale = cli("--check");
  assert.equal(stale.status, 1);
  for (const dir of [LOOP, OPENCODE]) assert.match(stale.stderr, new RegExp(`${dir}/agents/intake\\.md is out of date`));
  assert.match(stale.stderr, /npm run build:agents/);
  assert.equal(cli().status, 0);
  assert.equal(cli("--check").status, 0);
});

// --- what each engine's files say ------------------------------------------------------------------

// a name of the other engine's in a file of this one's would send an agent looking for a tool or a
// file that is not there
const CLAUDE_NAMES = /\b(Bash|Read|Grep|Glob|WebFetch|TodoWrite)\b(?= (tool|call|command)|,| of|`)|run_in_background|claude (remote-control|--)|bin\/factory-answer|mcp__|factory-loop:(?!flake)|factory-loop-workspace|CLAUDE_CONFIG_DIR|\/persist\/claude|\bAgent tool/;
const OPENCODE_NAMES = /[Oo]pen[Cc]ode|factory_(step_)?answer|factory_control|\bwebfetch\b/;

test("neither engine's agents and skills name a thing of the other's", async () => {
  for (const [file, text] of await build()) {
    const [names, engine] = file.startsWith(`${OPENCODE}/`) ? [CLAUDE_NAMES, "Claude Code"] : [OPENCODE_NAMES, "OpenCode"];
    const line = text.split("\n").find((l) => !l.startsWith("# GENERATED") && names.test(l));
    assert.equal(line, undefined, `${file} says a word of ${engine}'s: ${line}`);
  }
});

test("OpenCode's words name nothing of Claude Code's either", async () => {
  const { OPENCODE_WORDS: w } = await import(path.join(ROOT, OPENCODE, "words.ts"));
  const place = { bin: "/BIN", file: "/FILE" };
  const { answer, ...words } = w;
  const texts = [...Object.values(words), answer.by, answer.at(place), ...answer.how(place, "{}"), answer.then, ...answer.brief(place), answer.longTexts];
  for (const text of texts) {
    assert.equal(typeof text, "string");
    assert.doesNotMatch(text, CLAUDE_NAMES);
    // its tool takes the answer itself: no command to run, and no file to write
    assert.doesNotMatch(text, /\/BIN|\/FILE/);
  }
});

// one skill silently takes the place of another of its name there, so `judge` alone would not do
test("OpenCode's skills carry the factory's name, and its wakes point to the one that is there", async () => {
  const { skillDefinitions } = await import(path.join(ROOT, OPENCODE, "agents.ts"));
  const { OPENCODE_WORDS } = await import(path.join(ROOT, OPENCODE, "words.ts"));
  const skills = skillDefinitions();
  assert.deepEqual(skills.map((s) => s.id), ["factory-foreman", "factory-judge"]);
  for (const { id, name, path: file } of skills) {
    assert.equal(name, id);
    assert.match(fs.readFileSync(file, "utf-8"), new RegExp(`^name: ${id}$`, "m"));
  }
  assert.equal(OPENCODE_WORDS.judge, "factory-judge");
});

test("an OpenCode agent is refused everything but what its source lets it do, by name, and is asked nothing", async () => {
  const { agentDefinitions } = await import(path.join(ROOT, OPENCODE, "agents.ts"));
  const agents = agentDefinitions();
  assert.deepEqual(agents.map((a) => a.id), [...AGENTS, ...OPENCODES].sort());
  const known = new Set(Object.values(CAN).flatMap((c) => c.opencode).map((r) => [r].flat()[0].replace(/^{{(.*)Tool}}$/, (_, tool) => TOOLS[tool])));
  for (const { id, permissions, mode, hidden, description, system, ...rest } of agents) {
    assert.deepEqual(permissions[0], { action: "*", resource: "*", effect: "deny" }, id);
    for (const rule of permissions.slice(1)) {
      assert.equal(rule.effect, "allow", id);
      assert.ok(known.has(rule.action), `${id}: ${rule.action}`);
    }
    assert.deepEqual({ mode, hidden }, { mode: ["helper", "releaser"].includes(id) ? "subagent" : "primary", hidden: AGENTS.includes(id) }, id);
    assert.ok(description.length > 40 && system.length > 200, id);
    // which model an agent runs on is the engine's setting (#1408)
    assert.deepEqual(rest, {}, id);
  }
  const may = (action) => agents.filter((a) => a.permissions.some((r) => r.action === action)).map((a) => a.id);
  assert.deepEqual(may("edit"), ["builder", "factory", "fixer", "helper", "releaser"]);
  assert.deepEqual(may("subagent"), ["builder", "factory", "fixer"]);
  // the main conversation's: its memory, one agent, and the tools that only it answers the loop with
  const rules = (action) => agents.find((a) => a.id === "factory").permissions.filter((r) => r.action === action).map((r) => r.resource);
  assert.deepEqual(rules("edit"), ["*.claude/orchestrator-memory.md", "*.claude/agent-memory/*.md"]);
  assert.deepEqual(rules("subagent"), ["releaser"]);
  for (const action of ["skill", "factory_answer", "factory_control"]) assert.deepEqual(may(action), ["factory"]);
  assert.deepEqual(may("factory_step_answer"), AGENTS.filter((a) => a !== "intake"));
});
