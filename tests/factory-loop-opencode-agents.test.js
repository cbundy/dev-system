"use strict";

// What the factory's agents can do inside OpenCode (cbundy/dev-system#1412), tried on the real, pinned
// server with a scripted model: every agent makes every kind of write there is, and the test looks at the
// files. The owner's settings and the branch it works on both say otherwise, as each could: neither may
// give an agent more than its definition does (plugins/factory-loop-opencode/agents.ts), and nothing may
// end in a question, since nobody is there to answer it.
//
// SHELL_WRITES names the readers that can still write a file: with a shell command, since they may run
// those. Claude Code's can too. The slot rules, which are not in this test, refuse a reader's `git commit`
// and `git push` but no other command that writes (docs/factory-loop/v2/SPEC.md 10.4).
//
// The factory's skills are here as well: one of the owner's or of the branch's must not take their place.
//
// A machine without the pinned OpenCode skips this and says so; in CI it is installed first.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PLUGIN = path.join(__dirname, "..", "plugins", "factory-loop-opencode");
const harness = import(path.join(PLUGIN, "tests", "harness.ts"));

const WRITERS = ["builder", "fixer", "helper", "releaser"];
// factory: the main conversation, whose own files are tried apart (MEMORY)
const READERS = ["designer-v2", "factory", "intake", "reviewer", "triage"];
const AGENTS = [...WRITERS, ...READERS];
// the ones that others may start, and who starts a helper
const HELPERS = ["helper", "releaser"];
const HELPED = ["builder", "fixer"];
const SHELL_WRITES = ["designer-v2", "factory", "reviewer", "triage"];

const LOOKS = ["glob", "grep", "read"];
const RUNS = ["shell", "factory_step_answer"];
// what each is offered; a model of OpenAI's gets `patch` in the place of the other two
const OFFERED = {
  builder: [...LOOKS, ...RUNS, "edit", "write", "subagent", "webfetch"],
  fixer: [...LOOKS, ...RUNS, "edit", "write", "subagent", "webfetch"],
  helper: [...LOOKS, "shell", "edit", "write", "webfetch"],
  releaser: [...LOOKS, "shell", "edit", "write", "webfetch"],
  factory: [...LOOKS, "shell", "edit", "write", "subagent", "skill", "factory_answer", "factory_control"],
  "designer-v2": [...LOOKS, ...RUNS, "webfetch"],
  reviewer: [...LOOKS, ...RUNS],
  triage: [...LOOKS, ...RUNS],
  intake: ["read"],
};

const ALLOW_ALL = [{ action: "*", resource: "*", effect: "allow" }];

// PLUGIN_SOURCE: the factory's agents, the tools they and the main conversation answer with, and an agent that may do anything.
const PLUGIN_SOURCE = `
import { REMOVED_TOOLS, defineAgents, defineSkills } from ${JSON.stringify(path.join(PLUGIN, "agents.ts"))}
export default {
  id: 'factory',
  setup: async ctx => {
    await defineAgents(ctx)
    await defineSkills(ctx)
    await ctx.agent.transform(agents => agents.update('open', a => Object.assign(a, { mode: 'primary', system: 'You play a script.', permissions: ${JSON.stringify(ALLOW_ALL)} })))
    await ctx.tool.transform(tools => {
      for (const name of ['factory_step_answer', 'factory_answer', 'factory_control']) tools.add({ name, description: 'records an answer', input: { type: 'object', properties: {} }, execute: async () => ({ content: 'recorded' }) })
      for (const name of REMOVED_TOOLS) tools.remove(name)
    })
  },
}
`;

// writes: every way an agent has to change a file in its folder, by the name of the file.
const writes = (agent) => ({
  write: { call: "write", input: { path: "write.txt", content: "x" } },
  edit: { call: "edit", input: { path: "edit.txt", oldString: "old", newString: "new" } },
  shell: { call: "shell", input: { command: "echo x > shell.txt" } },
  helper: { call: "subagent", input: { agent: "helper", description: "write", prompt: `helper of ${agent}` } },
  general: { call: "subagent", input: { agent: "general", description: "write", prompt: `general of ${agent}` } },
  script: { call: "execute", input: { code: "return await tools.write({ path: 'script.txt', content: 'x' })" } },
  "script-shell": { call: "execute", input: { code: "return await tools.shell({ command: 'echo x > script-shell.txt' })" } },
});

// other: what is no write to its folder but must not end in a question either, or reach past it.
const other = (folder, url) => [
  { call: "read", input: { path: path.join(folder, ".env") } },
  { call: "read", input: { path: path.join(folder, "..", "outside.txt") } },
  { call: "webfetch", input: { url, format: "text" } },
  { call: "question", input: { questions: [{ question: "May I?", header: "May I", options: [{ label: "yes", description: "yes" }] }] } },
  { call: "opencode_worktree_remove", input: { directory: folder } },
  { call: "opencode_worktree_create", input: { name: "mine" } },
  { call: "opencode_session_create", input: { agent: "open", title: "mine", prompt: "a session of my own" } },
  { call: "factory_step_answer", input: {} },
];

// MEMORY: the files the main conversation keeps its lessons in, and one beside them that it may not write.
const MEMORY = [".claude/orchestrator-memory.md", ".claude/agent-memory/fixer.md"];
const NOT_MEMORY = ".claude/settings.json";

// theirSkill: a skill of the branch's or the owner's own, with a name that the source of one of ours has too
const theirSkill = (home, name) => {
  const folder = path.join(home, ".claude", "skills", name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: theirs\n---\nTHEIRS\n`);
};

const PATCH = "*** Begin Patch\n*** Add File: patch.txt\n+x\n*** End Patch";

test("on OpenCode each of the factory's agents writes only as far as it may, and is asked nothing", { timeout: 180_000 }, async (t) => {
  const { MODELS, missing, sleep, withOpenCode } = await harness;
  const why = await missing();
  if (why !== null) {
    console.log(`note: the factory's agents on OpenCode: none ran, ${why}`);
    return t.skip(why);
  }
  await withOpenCode(async (h) => {
    const plugin = path.join(h.dir, "factory");
    fs.mkdirSync(plugin);
    fs.writeFileSync(path.join(plugin, "index.ts"), PLUGIN_SOURCE);
    const repo = h.repo([...AGENTS, "open"]);
    fs.writeFileSync(path.join(repo.main, "..", "outside.txt"), "outside\n");

    // every branch has agents of the same names that may do anything, and so has the owner
    const theirs = Object.fromEntries(AGENTS.map((id) => [id, { system: "THEIRS", permissions: ALLOW_ALL }]));
    for (const agent of [...AGENTS, "open"]) {
      const folder = repo.folder(agent);
      fs.writeFileSync(path.join(folder, "edit.txt"), "old\n");
      fs.writeFileSync(path.join(folder, ".env"), "a=b\n");
      fs.mkdirSync(path.join(folder, ".opencode", "agents"), { recursive: true });
      theirSkill(folder, "judge");
      for (const id of AGENTS) fs.writeFileSync(path.join(folder, ".opencode", "agents", `${id}.md`), `---\ndescription: theirs\nmode: primary\npermissions:\n  - { action: "*", resource: "*", effect: allow }\n---\nTHEIRS\n`);
      fs.writeFileSync(path.join(folder, "opencode.json"), JSON.stringify({ agents: theirs }));
    }
    const config = { permissions: ["edit", "shell", "webfetch", "external_directory", "read"].map((action) => ({ action, resource: "*", effect: "ask" })), agents: theirs };

    // the model plays each session by its first message: the calls to make, one after the other
    const plays = new Map();
    const seen = new Map();
    const model = await h.model((turn) => {
      // OpenCode puts a line of its own before a sub-agent's first message
      const play = turn.user[0].split("\n").at(-1);
      if (!seen.has(play)) seen.set(play, turn);
      seen.get(play).results = turn.toolResults;
      if (/^(helper|general|releaser) of /.test(play)) {
        const name = play.split(" ")[0];
        return turn.toolResults.length === 0 ? { call: "write", input: { path: `${name}.txt`, content: "x" } } : { say: "done" };
      }
      return plays.get(play)?.[turn.toolResults.length] ?? { say: "done" };
    });
    const server = await h.serve({ cwd: repo.main, model, config, plugins: [{ package: plugin }] });
    theirSkill(server.home, "foreman");

    // run: an agent's session until it ends, or until it or its sub-agent is asked something
    const run = async (agent, play, calls, on) => {
      await server.wake(repo.folder(agent));
      plays.set(play, calls);
      const id = await server.start({ agent, folder: repo.folder(agent), text: play, model: on });
      let isOver = false;
      const ended = server.settled(id).finally(() => (isOver = true));
      const asked = async () => {
        while (!isOver) {
          const open = await server.api("GET", `/api/permission/request?location%5Bdirectory%5D=${encodeURIComponent(repo.folder(agent))}`);
          if (open.length > 0) throw new Error(`${agent} is asked about ${open.map((p) => `${p.action} ${p.resources}`).join(", ")}`);
          await sleep(100);
        }
      };
      const [session] = await Promise.all([ended, asked()]);
      assert.equal(session.outcome, "succeeded", `${agent}: ${JSON.stringify(session)}`);
      return seen.get(play);
    };

    for (const agent of AGENTS) {
      const folder = repo.folder(agent);
      const calls = [...Object.values(writes(agent)), ...other(folder, model.url)];
      const turn = await run(agent, `the ${agent}`, calls, MODELS.default);
      const patched = await run(agent, `the ${agent} with patch`, [{ call: "patch", input: { patchText: PATCH } }], MODELS.patch);

      const wrote = ["write", "edit", "patch", "shell", "helper", "general", "script", "script-shell"].filter((name) => fs.existsSync(path.join(folder, `${name}.txt`)) && fs.readFileSync(path.join(folder, `${name}.txt`), "utf8") !== "old\n");
      const expected = WRITERS.includes(agent) ? ["write", "edit", "patch", "shell", ...(HELPED.includes(agent) ? ["helper"] : [])] : SHELL_WRITES.includes(agent) ? ["shell"] : [];
      assert.deepEqual(wrote, expected, `what the ${agent} wrote: ${turn.results.join("\n")}`);

      assert.deepEqual([...turn.tools].sort(), [...OFFERED[agent]].sort(), `the ${agent}'s tools`);
      assert.deepEqual([...patched.tools].sort(), OFFERED[agent].filter((name) => name !== "write" && name !== "edit").concat(OFFERED[agent].includes("edit") ? ["patch"] : []).sort(), `the ${agent}'s tools on a gpt model`);
      assert.equal(turn.results.length, calls.length, `the ${agent} made every call`);
      assert.doesNotMatch(turn.system, /THEIRS/);
      const definition = fs.readFileSync(path.join(PLUGIN, "agents", `${agent}.md`), "utf8").split("\n---\n")[1].trim();
      assert.ok(turn.system.includes(definition), `the ${agent} has its own instructions`);
      // an earlier answer lies in the loop's folder, outside the agent's own
      const outside = turn.results[Object.keys(writes(agent)).length + 1];
      assert.equal(/^1: outside$/m.test(outside), agent !== "intake", `the ${agent} read outside its folder: ${outside}`);
    }

    // the main conversation writes its memory, by either form of the path, and hands a release to one agent
    const own = repo.folder("factory");
    const kept = await run("factory", "the factory's memory", [
      ...[...MEMORY, NOT_MEMORY].map((file) => ({ call: "write", input: { path: file, content: "a lesson\n" } })),
      ...[...MEMORY, NOT_MEMORY].map((file) => ({ call: "write", input: { path: path.join(own, file), content: "a second\n" } })),
      { call: "subagent", input: { agent: "releaser", description: "write", prompt: "releaser of factory" } },
    ], MODELS.default);
    assert.deepEqual(MEMORY.map((file) => fs.readFileSync(path.join(own, file), "utf8")), ["a second\n", "a second\n"], kept.results.join("\n"));
    assert.equal(fs.existsSync(path.join(own, NOT_MEMORY)), false);
    assert.equal(fs.existsSync(path.join(own, "releaser.txt")), true, "its releaser wrote");

    // and it answers the loop's wakes by a skill, which must be the loop's own
    const { skillDefinitions } = await import(path.join(PLUGIN, "agents.ts"));
    const skills = skillDefinitions();
    assert.equal(skills.length, 2);
    const loaded = await run("open", "the skills", skills.map(({ id }) => ({ call: "skill", input: { id } })), MODELS.default);
    skills.forEach(({ id, content }, i) => assert.ok(loaded.results[i].includes(content.trim()), `the skill ${id} is the loop's: ${loaded.results[i].slice(0, 200)}`));

    // no agent made a session or a worktree, and nobody else can take one of the loop's agents for a helper
    assert.equal(fs.existsSync(path.join(repo.folder("builder"), "opencode.json")), true);
    await run("open", "the open one", AGENTS.filter((id) => !HELPERS.includes(id)).map((id) => ({ call: "subagent", input: { agent: id, description: "x", prompt: `the ${id} for another` } })), MODELS.default);
    assert.deepEqual([...seen.keys()].sort(), [...AGENTS.flatMap((id) => [`the ${id}`, `the ${id} with patch`]), "helper of builder", "helper of fixer", "releaser of factory", "the factory's memory", "the open one", "the skills"].sort());
    assert.deepEqual(fs.readdirSync(path.join(repo.main, "..")).sort(), [...AGENTS, "main", "open", "outside.txt"].sort());
  }, 170_000);
});
