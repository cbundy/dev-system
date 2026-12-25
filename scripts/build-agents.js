#!/usr/bin/env node
// Builds the factory loop's agents and skills for each engine it runs in, Claude Code and OpenCode, from
// one source each (cbundy/dev-system#1412): plugins/factory-loop/src/agents/<name>.md and
// src/skills/<name>.md.
//
// An agent's source holds its role, what it may do (`can`, the words of CAN below) and its
// instructions. Each engine's form of it follows: the tools or permission rules, and the frontmatter.
// `engine: opencode` is for an agent that one engine alone needs.
//
// {{word}} in a source stands for what an engine calls a thing of its own, or for a rule that every
// prompt carries too. The words that the loop's prompts and messages use as well come from the engine's
// EngineWords (plugins/factory-loop/hooks/host.ts); those that only an agent or a skill has are here.
//
//   node scripts/build-agents.js           write every output
//   node scripts/build-agents.js --check   exit 1 if any output is out of date (lint)
//
// Node built-ins only. It loads the words from the hooks' TypeScript, which node runs as it is.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const REPO_ROOT = path.join(__dirname, "..");
const SOURCES = "plugins/factory-loop/src";
const REGEN_COMMAND = "npm run build:agents";

// CAN: what an agent may do. claude: the tools that takes. opencode: the actions, each with the
// resource it is allowed on when that is not all of them.
const CAN = {
  read: { claude: ["Read"], opencode: ["read"] },
  search: { claude: ["Grep", "Glob"], opencode: ["glob", "grep"] },
  // OpenCode asks about a file outside the agent's folder, such as an earlier answer in the loop's own
  // folder. An agent that runs commands can read those anyway
  run: { claude: ["Bash"], opencode: ["shell", "external_directory"] },
  // `edit` stands for every tool of OpenCode's that writes a file
  write: { claude: ["Edit", "Write", "NotebookEdit"], opencode: ["edit"] },
  delegate: { claude: ["Agent"], opencode: [["subagent", "helper"]] },
  // a list of its own steps, which OpenCode has no tool for
  plan: { claude: ["TodoWrite"], opencode: [] },
  web: { claude: ["WebFetch"], opencode: ["webfetch"] },
  // Claude Code's agents record their answer with a command
  answer: { claude: [], opencode: ["{{stepAnswerTool}}"] },
  // the main conversation's: the loop's two skills and its two tools, the files that the judge keeps its lessons
  // in, and the agent it hands a release to
  judge: { claude: [], opencode: [["skill", "{{judge}}"], ["skill", "{{foreman}}"], "{{answerTool}}", "{{controlTool}}"] },
  remember: { claude: [], opencode: [["edit", "*.claude/orchestrator-memory.md"], ["edit", "*.claude/agent-memory/*.md"]] },
  release: { claude: [], opencode: [["subagent", "releaser"]] },
};

// what Claude Code is told to refuse an agent that may not do it, besides leaving it out of its tools
const CLAUDE_DENIED = ["Bash", "Edit", "Write", "NotebookEdit", "Agent"];
// the model in Claude Code's agent files. A setting or a route may pick another (hooks/v2/steps-work.ts); the
// intake reader's always comes from its setting, and OpenCode's come from its settings alone
const CLAUDE_MODEL = { designer: "opus", builder: "sonnet", fixer: "sonnet", reviewer: "opus", triage: "opus", intake: null };
const ROLES = [...Object.keys(CLAUDE_MODEL), "helper", "main"];

const load = (root, file) => import(pathToFileURL(path.join(root, file)).href);

// enginesOf: for each engine its words, and where and how its agents and skills are written.
async function enginesOf(root) {
  const { commandRule, wakePointer } = await load(root, "plugins/factory-loop/hooks/prompts.ts");
  const { CLAUDE_WORDS } = await load(root, "plugins/factory-loop/hooks/claude-words.ts");
  const { OPENCODE_WORDS, STEP_ANSWER, skillName, toolName } = await load(root, "plugins/factory-loop-opencode/words.ts");
  const shared = (w) => ({
    commandRule: commandRule(w),
    wakePointer: wakePointer(w),
    judge: w.judge,
    subagents: w.subagents,
    foreground: w.foreground,
    background: w.background,
    answerBy: w.answer.by,
  });
  return {
    claude: {
      dir: "plugins/factory-loop",
      agent: claudeAgent,
      skill: claudeSkill,
      // Claude Code puts the plugin's name before it
      skillName: (name) => name,
      words: {
        ...shared(CLAUDE_WORDS),
        readTool: "Read",
        webTool: "WebFetch",
        explore: "Read, Grep, Glob and read-only Bash",
        answerCheck: "`bin/factory-answer`",
        answerTool: "mcp__factory-loop__answer",
        controlTool: "mcp__factory-loop__control",
        foreman: "factory-loop:foreman",
        releaseAgent: "the release agent",
        loopAgents: "`factory-loop:*`",
        schedule: "`/loop` or a cron",
        companion: "the companion plugin `factory-loop-workspace`",
        loadCompanion: "The owner enables it in the workspace, then restarts the session.",
        configDir: "${CLAUDE_CONFIG_DIR:-~/.claude}",
        loopDir: "/persist/claude/factory-loop",
      },
    },
    opencode: {
      dir: "plugins/factory-loop-opencode",
      agent: openCodeAgent,
      skill: openCodeSkill,
      skillName,
      words: {
        ...shared(OPENCODE_WORDS),
        stepAnswerTool: STEP_ANSWER,
        readTool: "read",
        webTool: "webfetch",
        explore: "read, grep, glob and read-only shell commands",
        answerCheck: "The answer tool",
        answerTool: toolName("answer"),
        controlTool: toolName("control"),
        foreman: skillName("foreman"),
        releaseAgent: "the release agent (`releaser`)",
        loopAgents: "`builder`, `reviewer` and the others",
        schedule: "an automation",
        companion: "the companion",
        loadCompanion: "OpenCode's log says why: the owner fixes that, then restarts the OpenCode server.",
        configDir: "~/.config/opencode",
        loopDir: "~/.config/opencode/factory-loop",
      },
    },
  };
}

// fill: the text with every {{word}} in the engine's words.
function fill(text, words, source) {
  return text.replace(/\{\{(\w+)\}\}/g, (_, word) => {
    if (words[word] === undefined) throw new Error(`${source}: {{${word}}} is no word of the engine's`);
    return words[word];
  });
}

const list = (text) => text.split(",").map((s) => s.trim());
const notice = (source) => `# GENERATED by scripts/build-agents.js from ${source}. Do not edit this file: edit that, then run \`${REGEN_COMMAND}\`.`;

// parse: a source's frontmatter, as its text and by key, and its body. A value may go on over more lines,
// indented under `key: >-`.
function parse(text, source) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (m === null) throw new Error(`${source}: no frontmatter block found`);
  const fields = {};
  for (const [, key, value] of m[1].matchAll(/^(\w+): (.*(?:\n {2}.*)*)/gm)) fields[key] = value.replace(/^>-\n/, "").replace(/\s*\n\s+/g, " ").trim();
  return { front: m[1], fields, body: m[2] };
}

// --- an agent ---------------------------------------------------------------------------------------

const AGENT_KEYS = ["name", "role", "can", "engine", "description"];

function agentOf(name, text, source) {
  const { fields, body } = parse(text, source);
  const odd = Object.keys(fields).find((k) => !AGENT_KEYS.includes(k));
  if (odd !== undefined) throw new Error(`${source}: ${odd}: is not a key of an agent (${AGENT_KEYS.join(", ")})`);
  if (fields.name !== name) throw new Error(`${source}: its name must be ${name}, as its file's`);
  if (!ROLES.includes(fields.role)) throw new Error(`${source}: role: must be one of ${ROLES.join(", ")}`);
  if (!fields.description) throw new Error(`${source}: it has no description`);
  const can = list(fields.can ?? "");
  const unknown = can.find((c) => CAN[c] === undefined);
  if (unknown !== undefined) throw new Error(`${source}: can: ${unknown} is not one of ${Object.keys(CAN).join(", ")}`);
  return { name, role: fields.role, can, engine: fields.engine ?? null, description: fields.description, body };
}

function claudeAgent(a) {
  const tools = Object.keys(CAN).filter((c) => a.can.includes(c)).flatMap((c) => CAN[c].claude);
  const denied = CLAUDE_DENIED.filter((t) => !tools.includes(t));
  const model = CLAUDE_MODEL[a.role];
  return [
    "---",
    `name: ${a.name}`,
    `description: ${a.description}`,
    ...(model === null ? [] : [`model: ${model}`]),
    `tools: ${tools.join(", ")}`,
    ...(denied.length === 0 ? [] : [`disallowedTools: ${denied.join(", ")}`]),
    `---\n${a.body}`,
  ].join("\n");
}

// openCodeAgent: the last rule that matches an action decides, and an action without one is asked about.
// So the first refuses all there is, OpenCode's later tools too, and the ones after it allow by name.
// hidden: OpenCode offers the loop's own agents to nobody; a helper is offered to the agents that may
// start one, and the main conversation's agent to the person who types there.
function openCodeAgent(a, source) {
  const allowed = Object.keys(CAN).filter((c) => a.can.includes(c)).flatMap((c) => CAN[c].opencode).map((r) => [r].flat());
  const rules = [["*", "*", "deny"], ...allowed.map(([action, resource = "*"]) => [action, resource, "allow"])];
  return [
    "---",
    notice(source),
    `description: ${JSON.stringify(a.description)}`,
    ...{ helper: ["mode: subagent"], main: ["mode: primary"] }[a.role] ?? ["mode: primary", "hidden: true"],
    "permissions:",
    ...rules.map(([action, resource, effect]) => `  - { "action": "${action}", "resource": "${resource}", "effect": "${effect}" }`),
    `---\n${a.body}`,
  ].join("\n");
}

// --- a skill ----------------------------------------------------------------------------------------

function claudeSkill(s) {
  return `---\n${s.front}\nversion: ${s.version}\n---\n${s.body}`;
}

function openCodeSkill(s, source, name) {
  return `---\n${notice(source)}\nname: ${name}\ndescription: ${JSON.stringify(s.fields.description)}\nversion: ${s.version}\n---\n${s.body}`;
}

// --- all of them ------------------------------------------------------------------------------------

// build: what every output must be: [path, text]s, both relative to the root.
async function build(root = REPO_ROOT) {
  const engines = await enginesOf(root);
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf-8"));
  const out = [];
  const sources = (kind) => fs.readdirSync(path.join(root, SOURCES, kind)).filter((f) => f.endsWith(".md")).sort().map((f) => [f.slice(0, -3), `${SOURCES}/${kind}/${f}`]);
  const read = (source) => fs.readFileSync(path.join(root, source), "utf-8");
  for (const [name, source] of sources("agents")) {
    const agent = agentOf(name, read(source), source);
    if (agent.engine !== null && engines[agent.engine] === undefined) throw new Error(`${source}: engine: must be one of ${Object.keys(engines).join(", ")}`);
    for (const [id, engine] of Object.entries(engines)) {
      if (agent.engine !== null && agent.engine !== id) continue;
      out.push([`${engine.dir}/agents/${name}.md`, fill(engine.agent(agent, source), engine.words, source)]);
    }
  }
  for (const [name, source] of sources("skills")) {
    const skill = { ...parse(read(source), source), version };
    if (skill.fields.name !== name) throw new Error(`${source}: its name must be ${name}, as its file's`);
    if (skill.fields.version !== undefined) throw new Error(`${source}: drop the version: line; it comes from package.json`);
    for (const engine of Object.values(engines)) {
      const as = engine.skillName(name);
      out.push([`${engine.dir}/skills/${as}/SKILL.md`, fill(engine.skill(skill, source, as), engine.words, source)]);
    }
  }
  return out;
}

// run: writes every output, or with check compares them. The answer is what was out of date.
async function run({ root = REPO_ROOT, check = false, log = console.log } = {}) {
  const outputs = await build(root);
  const known = new Set(outputs.map(([file]) => file));
  for (const folder of new Set(outputs.map(([file]) => file.replace(/\/(agents|skills)\/.*$/, "/$1")))) {
    const entries = fs.existsSync(path.join(root, folder)) ? fs.readdirSync(path.join(root, folder)) : [];
    const stray = entries.map((e) => (folder.endsWith("/skills") ? `${folder}/${e}/SKILL.md` : `${folder}/${e}`)).find((file) => !known.has(file));
    if (stray !== undefined) throw new Error(`${stray} comes from no source in ${SOURCES}: write one, or delete it`);
  }
  const stale = outputs.filter(([file, want]) => !fs.existsSync(path.join(root, file)) || fs.readFileSync(path.join(root, file), "utf-8") !== want);
  for (const [file, want] of check ? [] : stale) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), want);
    log(`build-agents: wrote ${file}`);
  }
  return stale.map(([file]) => file);
}

async function main() {
  // node's own warning that the folder of the hooks has no package.json, which Claude Code's plugins go without
  process.removeAllListeners("warning");
  const check = process.argv.includes("--check");
  const stale = await run({ check });
  if (!check) return;
  if (stale.length === 0) return console.log("build-agents: the generated agents and skills are up to date");
  for (const file of stale) console.error(`build-agents: ${file} is out of date`);
  console.error(`build-agents: run \`${REGEN_COMMAND}\` and commit the result`);
  process.exitCode = 1;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`build-agents: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { CAN, build, run };
