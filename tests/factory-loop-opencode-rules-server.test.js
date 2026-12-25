"use strict";

// The slot rules (#1411, plugins/factory-loop-opencode/rules.ts) where only a real OpenCode server can show
// them, with a scripted model: that no call is left waiting for a person, what an agent's commands find in
// their environment, that a command past its time limit is gone, and that no agent works without the rules.
// tests/engine-checks-opencode.test.js runs the checks that every engine shares there, and
// tests/factory-loop-opencode-rules.test.js has the verdicts themselves.
//
// A machine without the pinned OpenCode skips these and says so (tests/harness.ts there).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PLUGINS = path.join(__dirname, "..", "plugins");
const PLUGIN = path.join(PLUGINS, "factory-loop-opencode");
const harness = import(path.join(PLUGIN, "tests", "harness.ts"));

// onServer: a test on a server of its own.
function onServer(what, run) {
  test(what, { timeout: 180_000 }, async (t) => {
    const why = await (await harness).missing();
    if (why === null) return (await harness).withOpenCode(run);
    console.log(`note: ${what}: did not run, ${why}`);
    t.skip(why);
  });
}

// FACTORY: the plugin, as far as these tests need it: the rules, and only then the agents, in every folder's
// copy; and in the main checkout's, the loop's own question whether an agent step may start.
//   plugins    where the rules and the companion are loaded from
//   isOpen     agents that may do all there is, a rule that asks about webfetch included, so that the rules
//              alone can refuse. Else the factory's own agents
//   said       a file for what the main checkout's copy found
const FACTORY = `
import { readFile, writeFile } from 'node:fs/promises'
import { AGENT_STEPS } from '${PLUGINS}/factory-loop/hooks/v2/types'
import { readWorkspace } from '${PLUGINS}/factory-loop/hooks/v2/sources-workspace'
import { processIdOf, workspaceHold } from '${PLUGINS}/factory-loop/hooks/v2/workspace'

export default {
  id: 'factory',
  setup: async ctx => {
    const { plugins, main, isOpen, said } = ctx.options
    const load = name => import(plugins + '/' + name)
    let why = null
    try {
      const { attach } = await load('factory-loop-opencode/rules.ts')
      const { companionOf } = await load('factory-loop-workspace/hooks/register.ts')
      const { vouch } = await attach(ctx, companionOf('OpenCode'))
      if (ctx.location.directory === main) await vouch()
      if (isOpen) await ctx.agent.transform(agents => {
        for (const [id, mode] of [['builder', 'primary'], ['helper', 'subagent']]) agents.update(id, a => Object.assign(a, { mode, description: id, system: 'You play a script.', permissions: [{ action: '*', resource: '*', effect: 'allow' }, { action: 'webfetch', resource: '*', effect: 'ask' }] }))
      })
      else await (await load('factory-loop-opencode/agents.ts')).defineAgents(ctx)
    } catch (err) {
      why = err.message
    }
    if (ctx.location.directory !== main) return
    const { mainSession, configDir } = await import('${PLUGIN}/shared.ts')
    const { OPENCODE_WORDS } = await import('${PLUGIN}/words.ts')
    const me = processIdOf(await readFile('/proc/self/stat', 'utf8'))
    const workspace = await readWorkspace({ readFile: file => readFile(file, 'utf8') }, configDir() + '/factory-loop/repo', await mainSession(ctx), me, Date.now(), OPENCODE_WORDS)
    await writeFile(said, JSON.stringify({ why, holds: AGENT_STEPS.map(step => workspaceHold({ v2: { workspace } }, step)) }))
  },
}
`;

// factory: a server with the rules on it and one prepared slot. scripts: by name, the calls that a session makes
// one after the other, whose first message names the script; then it says that it is done.
async function factory(h, scripts, { gate = [], plugins = PLUGINS, isOpen = false, ...serve } = {}) {
  const repo = h.repo(["slot"]);
  const slot = repo.folder("slot");
  const plugin = path.join(h.dir, "factory");
  fs.mkdirSync(plugin);
  fs.writeFileSync(path.join(plugin, "index.ts"), FACTORY);
  const said = path.join(h.dir, "said.json");
  const loopDir = path.join(h.dir, "loop");
  const scratch = path.join(loopDir, "scratch", "issue-1");
  const marker = { v: 1, repo: "o/r", issue: 1, life: "l1", seq: 1, step: "build", role: "writer", branch: "slot", gateCommands: gate, gateTimeoutMs: 60_000, loopDir, scratch };
  fs.writeFileSync(path.join(repo.main, ".git", "worktrees", "slot", "factory-step.json"), JSON.stringify(marker));

  // what the companion tells the event log stays here
  const bin = path.join(h.dir, "bin");
  const events = path.join(h.dir, "events");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "fabriek-event"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${events}'\n`, { mode: 0o755 });

  const asked = [];
  const model = await h.model(({ user, toolResults, tools }) => {
    const name = user.map((text) => /^script: (\S+)$/m.exec(text)?.[1]).find(Boolean);
    asked.push({ name, user, tools });
    return scripts[name]?.[toolResults.length] ?? { say: "done" };
  });
  const env = { ...serve.env, PATH: `${bin}:${process.env.PATH}` };
  const server = await h.serve({ cwd: repo.main, model, plugins: [{ package: plugin, options: { plugins, main: repo.main, isOpen, said } }], ...serve, env });
  await server.wake(repo.main);

  const start = (script, o = {}) => server.start({ agent: "builder", folder: slot, title: "build-1-s1-a1", text: `factory-slot: ${slot}\nscript: ${script}`, ...o });
  // results: what each of the session's calls came to
  const results = async (id) =>
    (await server.messages(id)).flatMap((m) => (m.type === "assistant" ? m.content : [])).filter((p) => p.type === "tool")
      .map(({ name, state }) => ({ name, status: state.status, text: state.status === "error" ? state.error.message : (state.content ?? []).map((c) => c.text ?? "").join("\n") }));
  const child = async (id) => (await server.api("GET", "/api/session?order=asc")).find((s) => s.parentID === id)?.id;
  // ended: the outcome of a session's turn and its helper's. OpenCode's own answer does not wait for a helper
  const ended = async (id) => {
    const first = await server.settled(id);
    const helper = await child(id);
    return helper === undefined ? [first.outcome] : [(await server.settled(helper)).outcome, (await server.settled(id)).outcome];
  };
  const waiting = async (id) => [...(await server.api("GET", `/api/session/${id}/permission`)), ...(await server.api("GET", `/api/session/${id}/form`))];
  const log = () => (fs.existsSync(path.join(loopDir, "companion.jsonl")) ? fs.readFileSync(path.join(loopDir, "companion.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).cause) : []);
  return { server, repo, slot, scratch, events, asked, start, results, child, ended, waiting, log, said: () => JSON.parse(fs.readFileSync(said, "utf8")) };
}

const HELPER = { call: "subagent", input: { agent: "helper", description: "helps", prompt: "script: helper" } };
const shell = (command, more = {}) => ({ call: "shell", input: { command, ...more } });
const isRunning = (pid) => {
  try {
    return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch {
    return false;
  }
};
async function until(what, look) {
  for (let i = 0; i < 1000; i++) {
    const found = await look();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`never came: ${what}`);
}

onServer("no call of an agent or its helper is left waiting for a person", async (h) => {
  const question = { call: "question", input: { questions: [{ header: "Which", question: "Which one?", options: [{ label: "a", description: "a" }, { label: "b", description: "b" }] }] } };
  const asks = [question, { call: "webfetch", input: { url: "https://example.com", format: "text" } }, shell("touch asked.txt")];
  const f = await factory(h, { agent: [...asks, HELPER], helper: asks, person: [question] }, {
    isOpen: true,
    // the owner's own settings, which stand above every rule: here they turn an allowed command into a question
    config: { policies: [{ action: "experimental.tool.auto", resource: "shell:touch*", effect: "deny" }] },
  });
  const id = await f.start("agent");
  assert.deepEqual(await f.ended(id), ["succeeded", "succeeded"]);
  const helper = await f.child(id);
  for (const session of [id, helper]) {
    const said = (await f.results(session)).filter((r) => r.name !== "subagent");
    assert.deepEqual(said.map((r) => [r.name, r.status]), [["question", "error"], ["webfetch", "error"], ["shell", "error"]]);
    for (const r of said) assert.match(r.text, /would wait on a person nobody watches.*Find another way to do it/s);
    assert.deepEqual(await f.waiting(session), []);
  }
  assert.equal(fs.existsSync(path.join(f.slot, "asked.txt")), false);
  assert.deepEqual(f.log().filter((c) => c === "prompt-denied").length, 6);
  assert.equal(fs.readFileSync(f.events, "utf8").trim().split("\n").filter((l) => l.startsWith("--type prompt_denied")).length, 6);

  // a person's own session in the same slot is asked, and waits
  const mine = await f.start("person", { title: "a talk", text: "script: person" });
  await until("the question", async () => (await f.waiting(mine)).length === 1);
  await f.server.api("POST", `/api/session/${mine}/interrupt`);
});

onServer("a command finds no secret of the server's, and cannot reach the server", async (h) => {
  const env = shell('env; echo "TMPDIR is $TMPDIR"');
  const outside = [
    shell("opencode run hi"),
    // OpenCode takes a call of `bash` for one of `shell`
    { call: "bash", input: { command: "sh -c 'opencode run hi'" } },
    shell("cat ~/.local/state/opencode/service.json"),
    shell("cat /proc/$PPID/environ"),
    { call: "read", input: { path: "~/.local/share/opencode/opencode.db" } },
    // the server's own code reads this one, so it is the server's
    { call: "read", input: { path: "/proc/self/environ" } },
    // a program of the agent's own, whose calls are calls
    { call: "execute", input: { code: 'return await tools.shell({ command: "opencode run hi" })' } },
  ];
  const secrets = { OPENROUTER_API_KEY: "secret-1", OPENCODE_API_KEY: "secret-2" };
  const f = await factory(h, { agent: [env, ...outside, HELPER], helper: [env, ...outside], person: [env] }, { isOpen: true, service: false, env: { ...secrets, GH_TOKEN: "kept" } });
  const id = await f.start("agent");
  assert.deepEqual(await f.ended(id), ["succeeded", "succeeded"]);
  const passwords = fs.readFileSync(`/proc/${f.server.pid}/environ`, "utf8").split("\0").filter((v) => /^OPENCODE_(SERVER_)?PASSWORD=./.test(v));
  assert.equal(passwords.length, 2, "the server has its password in its environment, under both names");

  const mine = await f.start("person", { agent: "build", title: "a talk", text: "script: person" });
  await f.server.settled(mine);
  for (const session of [id, await f.child(id), mine]) {
    const [first, ...others] = await f.results(session);
    const names = first.text.split("\n").filter((l) => /^\w+=/.test(l)).map((l) => l.split("=")[0]);
    assert.deepEqual(names.filter((n) => /^(OPENROUTER_|OPENCODE_(SERVER|PASSWORD|API))/.test(n)), []);
    assert.doesNotMatch(first.text, new RegExp(`secret-[12]|${passwords[0].split("=")[1]}`));
    assert.match(first.text, /^GH_TOKEN=kept$/m);
    if (session === mine) continue;
    assert.ok(first.text.includes(`TMPDIR is ${f.scratch}`), first.text);
    const refused = others.filter((r) => r.name !== "subagent");
    assert.equal(refused.length, outside.length);
    for (const r of refused) assert.match(r.text, /OpenCode/, JSON.stringify(r));
    // `execute` itself ends well, and says what its call met
    assert.deepEqual(refused.map((r) => r.status), [...outside.slice(1).map(() => "error"), "completed"]);
    assert.match(refused.at(-1).text, /^Error: .*start OpenCode itself/s);
  }
});

onServer("a command past its time limit is stopped, with all that it started", async (h) => {
  const f = await factory(h, { agent: [shell("echo begun; (trap '' TERM; sleep 61) & echo $! > pids; echo $$ >> pids; sleep 62", { timeout: 1500 }), shell("echo next")] });
  const id = await f.start("agent");
  assert.equal((await f.server.settled(id)).outcome, "succeeded");
  const [stopped, next] = await f.results(id);
  assert.match(stopped.text, /ran past its time limit, so it was stopped/);
  assert.doesNotMatch(stopped.text, /background/);
  assert.equal(next.text.trim().split("\n")[0], "next");
  const pids = fs.readFileSync(path.join(f.slot, "pids"), "utf8").trim().split("\n");
  assert.equal(pids.length, 2);
  await until("the end of the command", () => !pids.some(isRunning));
});

onServer("an agent that the loop stops during its gate is not started again", async (h) => {
  const f = await factory(h, { agent: [] }, { gate: ["touch began; sleep 3; exit 1"] });
  const id = await f.start("agent");
  await until("the gate", () => fs.existsSync(path.join(f.slot, "began")));
  await f.server.api("POST", `/api/session/${id}/interrupt`);
  assert.equal((await f.server.settled(id)).outcome, "interrupted");
  // the gate's own answer would have come by then
  await new Promise((resolve) => setTimeout(resolve, 4_000));
  assert.deepEqual([(await f.server.session(id)).outcome, f.asked.length], ["interrupted", 1]);
});

onServer("an agent that may not start never asks its model, and none is offered what the rules take away", async (h) => {
  const f = await factory(h, { agent: [] });
  await assert.rejects(f.start("agent", { title: "build-2-s1-a1" }), /HTTP 500/);
  await assert.rejects(f.start("agent", { folder: f.repo.main }), /HTTP 500/);
  assert.deepEqual(f.asked, []);
  await f.server.settled(await f.start("agent"));
  await f.server.settled(await f.start("person", { agent: "build", title: "a talk", text: "script: person" }));
  assert.deepEqual(f.asked.map((a) => a.name), ["agent", "person"]);
  for (const { tools } of f.asked) assert.deepEqual([tools.includes("shell"), tools.includes("opencode_worktree_remove")], [true, false]);
});

onServer("without the rules no agent starts, and the loop holds every agent step", async (h) => {
  const f = await factory(h, { agent: [shell("touch in-the-slot.txt")] });
  assert.deepEqual(f.said(), { why: null, holds: [null, null, null, null, null] });

  // the same plugin without its guard scripts, which the rules do not load without
  const plugins = path.join(h.dir, "plugins");
  fs.cpSync(PLUGINS, plugins, { recursive: true });
  fs.rmSync(path.join(plugins, "fabriek", "hooks", "hooks.json"));
  const inner = { ...h, dir: fs.mkdtempSync(path.join(h.dir, "second-")) };
  const without = await factory(inner, { agent: [shell("touch in-the-slot.txt")] }, { plugins });
  const { why, holds } = without.said();
  assert.match(why, /hooks\.json/);
  assert.equal(holds.length, 5);
  for (const hold of holds) assert.match(hold, /^workspace: the companion \(the slot rules\) is not loaded in this session .*; agent steps are held$/);
  // and one that something else starts there has no agent to run on
  const id = await without.start("agent").catch(() => null);
  if (id !== null) assert.notEqual((await without.server.settled(id)).outcome, "succeeded");
  assert.deepEqual([without.asked.length, fs.existsSync(path.join(without.slot, "in-the-slot.txt"))], [0, false]);
});
