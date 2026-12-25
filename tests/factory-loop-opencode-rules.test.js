"use strict";

// The slot rules on OpenCode (#1411, plugins/factory-loop-opencode/rules.ts), in two ways:
//
// - every case that the companion's own tests hold Claude Code to (plugins/factory-loop-workspace/tests/
//   verdicts.ts), and every one of the fabriek plugin's guard scripts' tests, put to the OpenCode adapter: the
//   same verdict, from the same list. The adapter is the real one, in a real checkout, on an OpenCode played here.
// - what the adapter does when something fails, or is not what it knows: the call is refused.
//
// What only a real server shows is in tests/factory-loop-opencode-rules-server.test.js.
const { test, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { register } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

// The plugin's modules import each other without a file extension; plain Node needs the ".ts".
const RESOLVER =
  "data:text/javascript," +
  encodeURIComponent(`export async function resolve(specifier, context, next) {
  try { return await next(specifier, context) } catch (err) {
    if (/^\\.\\.?\\//.test(specifier) && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + ".ts", context)
    throw err
  }
}`);
register(RESOLVER);

const PLUGINS = path.join(__dirname, "..", "plugins");
const PLUGIN = path.join(PLUGINS, "factory-loop-opencode");
const COMPANION = path.join(PLUGINS, "factory-loop-workspace");
const LOOP = path.join(PLUGINS, "factory-loop");
const NAME = "build-571-s7-a1";
const ME = /^factory-loop-workspace: /;

let rules;
let guards;
let companion;
let lists;
let dir;
let main;
let slot;
let loopDir;
const saved = { HOME: process.env.HOME, PATH: process.env.PATH, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" });

before(async () => {
  rules = await import(path.join(PLUGIN, "rules.ts"));
  guards = await import(path.join(PLUGIN, "guards.ts"));
  companion = (await import(path.join(COMPANION, "hooks", "register.ts"))).companionOf("OpenCode");
  lists = await import(path.join(COMPANION, "tests", "verdicts.ts"));

  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "opencode-rules-")));
  main = path.join(dir, "dev-system");
  slot = path.join(main, ".treehouse", "p", "3", "dev-system");
  loopDir = path.join(dir, "loop");
  fs.mkdirSync(path.join(main, "elsewhere"), { recursive: true });
  fs.writeFileSync(path.join(main, "treehouse.toml"), "");
  git(main, "init", "-q", "-b", "main");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "first");
  git(main, "worktree", "add", "-q", "-b", "issue-571", slot);
  fs.mkdirSync(path.join(slot, "sub"));
  fs.symlinkSync(path.join(main, "elsewhere"), path.join(slot, "link"));

  // the gate's program: it answers what the test wrote down for it, in turn
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "npm"), `#!/bin/sh\nanswer=$(ls '${dir}/gate' | head -1)\n. "${dir}/gate/$answer"\n`, { mode: 0o755 });
  // it records what the companion tells it, as the real one writes an event
  fs.writeFileSync(path.join(bin, "fabriek-event"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${dir}/events'\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.HOME = path.join(dir, "home");
  delete process.env.XDG_CONFIG_HOME;
});
after(() => {
  for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  fs.rmSync(dir, { recursive: true, force: true });
});

let left = [];
beforeEach(() => {
  for (const name of ["loop", "gate", "events", "home"]) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  git(slot, "symbolic-ref", "HEAD", "refs/heads/issue-571");
});
afterEach(async () => {
  for (const undo of left) undo();
  left = [];
});

// prepare: the slot as the loop leaves it for a step: its marker, and its gate's answers.
function prepare(marker = {}, gates = []) {
  const file = path.join(main, ".git", "worktrees", "dev-system", "factory-step.json");
  const whole = { v: 1, repo: "o/r", issue: 571, life: "ss1x2k", seq: 7, step: "build", role: "writer", branch: "issue-571", gateCommands: ["npm run lint", "npm test"], gateTimeoutMs: 60_000, loopDir };
  fs.writeFileSync(file, typeof marker === "string" ? marker : JSON.stringify({ ...whole, ...marker }));
  fs.mkdirSync(path.join(dir, "gate"), { recursive: true });
  gates.forEach((g, i) => fs.writeFileSync(path.join(dir, "gate", String(i)), `rm '${dir}/gate/${i}'\n${g}\n`));
}
const REVIEW = { step: "review", role: "reader" };

const lines = () => {
  const file = path.join(loopDir, "companion.jsonl");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
};
// what the companion wrote, by cause, a gate's start left out
const causes = () => lines().map((l) => l.cause).filter((c) => c !== "gate-start");

// opencode: an OpenCode with the rules on it, as one folder's copy of the plugin has them. change: what is
// different in the plugin's context.
async function opencode({ folder = slot, storage = new Map(), change = (ctx) => ctx } = {}) {
  const hooks = {};
  const hook = async (event, fn) => void (hooks[event] = fn);
  const sessions = new Map();
  const o = { hooks, storage, sessions, told: [], replies: [], removed: [], ids: 0 };
  const events = [];
  let wake = () => {};
  o.emit = (event) => (events.push(event), wake());
  const ctx = change({
    location: { directory: folder },
    options: { main },
    storage: {
      get: async (key) => (storage.has(key) ? JSON.parse(storage.get(key)) : undefined),
      set: async (key, value) => void storage.set(key, JSON.stringify(value)),
      remove: async (key) => void storage.delete(key),
      scan: async () => ({ entries: [] }),
    },
    session: {
      get: async ({ sessionID }) => {
        if (!sessions.has(sessionID)) throw new Error(`no session ${sessionID}`);
        return sessions.get(sessionID);
      },
      context: async ({ sessionID }) => sessions.get(sessionID).messages,
      synthetic: async (m) => void o.told.push(m),
      hook,
    },
    tool: { hook, transform: async (edit) => edit({ remove: (id) => o.removed.push(id) }) },
    permission: { hook, list: async () => [], reply: async (r) => void o.replies.push(r) },
    shell: { hook },
    event: {
      subscribe: async function* ({ signal }) {
        while (!signal.aborted) {
          while (events.length > 0) yield events.shift();
          await new Promise((resolve) => ((wake = resolve), signal.addEventListener("abort", resolve)));
        }
      },
    },
  });
  const { detach, vouch } = await rules.attach(ctx, companion);
  left.push(detach);
  o.vouch = vouch;

  // open: a session and its first message, as whoever starts one does it
  o.open = async ({ agent = "builder", title = NAME, text = `factory-slot: ${slot}\nYou are the builder.`, parentID, at = folder } = {}) => {
    const id = `ses_${++o.ids}`;
    const session = { agent, title, parentID, location: { directory: at }, messages: [] };
    sessions.set(id, session);
    try {
      await hooks.prompt({ sessionID: id, prompt: { text } });
    } catch (err) {
      return { id, deny: err.message };
    }
    session.messages.push({ type: "user", text });
    return { id };
  };
  // call: a tool's call by an agent: what it runs with, or why it does not
  o.call = async (sessionID, tool, input) => {
    const e = { tool, sessionID, id: `call_${++o.ids}`, input };
    try {
      await hooks["execute.before"](e);
      return { id: e.id, input: e.input };
    } catch (err) {
      return { id: e.id, deny: err.message };
    }
  };
  // ask: a permission rule that asks about a call that went ahead so far
  o.ask = async (sessionID, id, action = "shell", resources = ["x"]) => {
    const e = { sessionID, action, resources, source: { type: "tool", id }, effect: "ask" };
    await hooks.evaluate(e);
    return e;
  };
  o.idle = (sessionID, background = []) => hooks["experimental.idle"]({ sessionID, background });
  o.undo = detach;
  return o;
}

const until = async (what, get) => {
  for (let i = 0; i < 400; i++) {
    const value = await get();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`never came: ${what}`);
};

// --- the verdicts -----------------------------------------------------------------------------------------

// asCall: a case's call as OpenCode's tools take it; null when they have no such thing.
function asCall(c) {
  if ("write" in c) return ["write", { path: c.write.replace("<slot>", slot).replace("<main>", main), content: "x" }];
  if ("command" in c) return ["shell", { command: c.command, ...(c.inBackground ? { background: true } : {}) }];
  return c.inBackground || c.isolation !== undefined ? null : ["subagent", { agent: "helper", description: "looks", prompt: c.agent }];
}

const counted = { calls: 0, script: [], none: [] };

test("a call gets the verdict that it gets on Claude Code", { timeout: 300_000 }, async (t) => {
  for (const { what, roles = lists.BOTH, branch = "issue-571", cause, calls } of lists.VERDICTS) {
    for (const role of roles) {
      await t.test(`${what} (${role})`, async () => {
        prepare(role === "reader" ? REVIEW : {});
        if (branch === null) git(slot, "checkout", "-q", "--detach");
        else git(slot, "symbolic-ref", "HEAD", `refs/heads/${branch}`);
        const o = await opencode();
        const { id, deny } = await o.open(role === "reader" ? { agent: "reviewer", title: "review-571-s7-a1" } : {});
        assert.equal(deny, undefined);
        const said = [];
        const expected = [];
        for (const c of calls) {
          const asked = asCall(c);
          if (asked === null) {
            counted.none.push(`${JSON.stringify(c)} (${role})`);
            continue;
          }
          counted.calls++;
          const r = await o.call(id, ...asked);
          // the rules alone are held to the list; what a guard script of the fabriek plugin adds, it adds on both engines
          if (r.deny !== undefined && !ME.test(r.deny)) counted.script.push(`${JSON.stringify(c)} (${role})`);
          said.push([c, r.deny !== undefined && ME.test(r.deny) ? "refused" : "goes ahead"]);
          expected.push([c, cause === null ? "goes ahead" : "refused"]);
        }
        assert.deepEqual(said, expected);
        assert.deepEqual(causes(), cause === null ? [] : expected.map(() => cause));
      });
    }
  }
  t.diagnostic(`${counted.calls} calls, the same verdict; ${counted.none.length} that OpenCode has no way to make: ${counted.none.join(", ")}`);
  // OpenCode starts a sub-agent one way alone, and a list that grew by a kind of call it has must not land here
  assert.deepEqual([...new Set(counted.none.map((c) => c.replace(/ \(.*/, "")))], ['{"agent":"look around","inBackground":true}', '{"agent":"look around","isolation":"remote"}', '{"agent":"look around","isolation":"worktree"}']);
  // reads of GitHub that the fabriek plugin sends to its own command instead, for every agent on both engines
  for (const c of counted.script) assert.match(c, /"gh (pr view|issue view|api) /);
});

test("a question about a call is answered as on Claude Code, and nobody waits", async () => {
  prepare();
  const o = await opencode();
  const { id } = await o.open();
  const { rmHint } = await import(path.join(COMPANION, "hooks", "prompt.ts"));
  for (const { command, rewrite } of lists.PROMPTS) {
    const call = await o.call(id, "shell", { command });
    const e = await o.ask(id, call.id, "shell", [command]);
    assert.equal(e.effect, "deny", command);
    assert.match(e.message, /would wait on a person nobody watches.*OpenCode's own reason: a permission rule asks a person about shell.*Find another way to do it/s);
    assert.deepEqual([command, e.message.includes("Never `rm`"), rewrite === null || e.message.includes(rmHint(rewrite))], [command, rewrite !== null, true]);
  }
  assert.deepEqual(causes(), lists.PROMPTS.map(() => "prompt-denied"));
  const events = fs.readFileSync(path.join(dir, "events"), "utf8").trim().split("\n");
  assert.equal(events.length, lists.PROMPTS.length);
  assert.match(events[0], /^--type prompt_denied --data \{.*"agent_id":"ses_1","agent_type":"factory-loop:builder","tool_name":"shell"/);
});

test("the end of a turn is judged as on Claude Code", async (t) => {
  for (const { what, role = "writer", isChild, noCommands, gates, cause, told } of lists.GATES) {
    await t.test(what, async () => {
      const answers = gates === "slow" ? ["exec sleep 30"] : gates.map((g) => `printf '%s' '${g.output.replaceAll("'", "'\\''")}'; exit ${g.exitCode}`);
      prepare({ ...(role === "reader" ? REVIEW : {}), ...(noCommands ? { gateCommands: [] } : {}), ...(gates === "slow" ? { gateTimeoutMs: 300 } : {}) }, answers);
      const o = await opencode();
      const { id } = await o.open(role === "reader" ? { agent: "reviewer", title: "review-571-s7-a1" } : {});
      const helper = isChild ? (await o.open({ agent: "helper", title: "helps", text: "help", parentID: id })).id : id;
      await o.idle(helper);
      assert.deepEqual(causes(), cause === null ? [] : [cause]);
      assert.deepEqual(o.told.map((m) => m.sessionID), told === undefined ? [] : [id]);
      for (const text of told ?? []) assert.ok(o.told[0].text.includes(text), o.told[0].text);
    });
  }
});

test("an agent starts, or does not, as on Claude Code", async (t) => {
  for (const { what, type = "factory-loop:builder", name = NAME, hasSlotLine = true, marker, denied } of lists.STARTS) {
    await t.test(what, async () => {
      prepare(marker);
      const o = await opencode();
      const r = await o.open({ agent: type.replace("factory-loop:", ""), title: name, ...(hasSlotLine ? {} : { text: "You are the builder." }) });
      if (denied !== undefined) {
        assert.ok(r.deny?.includes(denied), r.deny);
        // and if its message had gone in all the same, it could do nothing
        assert.ok((await o.call(r.id, "read", { path: "a.txt" })).deny.includes(denied));
        return;
      }
      assert.equal(r.deny, undefined);
      // under the rules, or left alone
      assert.equal(ME.test((await o.call(r.id, "write", { path: `${main}/x`, content: "x" })).deny ?? ""), hasSlotLine);
    });
  }
});

test("the fabriek plugin's guard scripts say the same through OpenCode, test by test", { timeout: 300_000 }, (t) => {
  const files = fs.readdirSync(__dirname).filter((f) => /^forbid-.*\.test\.js$/.test(f));
  const scripts = guards.guardsOf(path.join(PLUGINS, "fabriek")).map((g) => path.basename(g.command.replaceAll('"', ""), ".sh"));
  assert.deepEqual(files.map((f) => f.replace(".test.js", "")).sort(), [...new Set(scripts)].sort(), "each guard has its tests");

  const env = { ...process.env, PATH: saved.PATH, HOME: saved.HOME };
  delete env.NODE_TEST_CONTEXT;
  let [tests, calls, refused] = [0, 0, 0];
  for (const file of files) {
    const log = path.join(dir, `${file}.log`);
    const argv = ["--no-warnings", "--import", path.join(PLUGIN, "tests", "as-claude.mjs"), "--test-reporter=tap", path.join(__dirname, file)];
    const r = spawnSync(process.execPath, argv, { encoding: "utf8", env: { ...env, HOOK_SCRIPT: file.replace(".test.js", ".sh"), HOOK_LOG: log }, maxBuffer: 1e8 });
    assert.equal(r.status, 0, `${file} through OpenCode:\n${r.stdout.split("\n").filter((l) => /^\s*(not ok|error:|\+|-)/.test(l)).slice(0, 40).join("\n")}\n${r.stderr.slice(0, 2000)}`);
    const passed = Number(/^# pass (\d+)$/m.exec(r.stdout)?.[1]);
    const said = fs.readFileSync(log, "utf8").trim().split("\n");
    tests += passed;
    calls += said.length;
    refused += said.filter((l) => l === "refused").length;
    assert.ok(passed > 0 && said.includes("refused") && said.includes("goes ahead"), `${file}: ${passed} tests, ${said.length} calls`);
    assert.deepEqual(said.filter((l) => l !== "refused" && l !== "goes ahead"), []);
  }
  t.diagnostic(`${tests} tests of ${files.length} guard scripts: ${calls} calls through OpenCode, ${refused} of them refused`);
});

// --- when something fails ---------------------------------------------------------------------------------

test("a call that nobody can judge is refused, with a reason", async () => {
  prepare();
  const o = await opencode();
  const { id } = await o.open();
  const refused = async (tool, input, reason) => assert.match((await o.call(id, tool, input)).deny ?? "it goes ahead", reason, JSON.stringify([tool, input]));
  await refused("some_new_tool", {}, /do not know the tool some_new_tool/);
  await refused("write", { content: "x" }, /names no file/);
  await refused("write", { path: " " }, /names no file/);
  await refused("edit", null, /names no file/);
  await refused("patch", { patchText: "*** Begin Patch\n*** End Patch" }, /names no file/);
  await refused("patch", { patchText: 7 }, /names no file/);
  await refused("shell", {}, /has no command/);
  await refused("shell", { command: ["git", "push"] }, /has no command/);
  await refused("write", { path: "box:/etc/x", content: "x" }, /names another machine/);
  await refused("shell", { command: "ls", workdir: "box:~" }, /names another machine/);
  await refused("subagent", { agent: "helper", description: "x", prompt: "x", model: "big/one" }, /leave `model` out/);

  // each file of a patch, however its line is indented, the new name of one too
  const patch = (...heads) => ({ patchText: ["*** Begin Patch", ...heads, "*** End Patch"].join("\n") });
  for (const head of [`*** Add File: ${main}/x`, `*** Update File: ${main}/x`, `*** Delete File: ../../../../x`, `  *** Update File: ${main}/x`, `*** Update File: a.txt\n*** Move to: ${main}/x`, "*** Add File: x\u2028/../../../../../x", "*** Add File: x\r/../../../../../x"])
    await refused("patch", patch("*** Add File: in.txt", "+x", head), /outside your slot/);
  assert.equal((await o.call(id, "patch", patch("*** Update File: a.txt", "*** Move to: b.txt"))).deny, undefined);
  // a path as OpenCode reads it
  await refused("write", { path: "~/../dev-system/x", content: "x" }, /outside your slot/);
});

test("a write through a link to a file that is not there yet is judged by where it makes the file", async () => {
  prepare();
  const o = await opencode();
  const { id } = await o.open();
  const links = { "to-main": `${main}/new.txt`, "to-link": "to-main", "by-link": "link/../new.txt", "to-slot": "sub/new.txt", "to-itself": "to-itself" };
  for (const [name, to] of Object.entries(links)) fs.symlinkSync(to, path.join(slot, name));
  try {
    for (const name of ["to-main", "to-link", "by-link"]) {
      assert.match((await o.call(id, "write", { path: name, content: "x" })).deny ?? "it goes ahead", /outside your slot/, name);
      assert.match((await o.call(id, "patch", { patchText: `*** Begin Patch\n*** Add File: ${name}\n+x\n*** End Patch` })).deny ?? "it goes ahead", /outside your slot/, name);
    }
    for (const name of ["to-slot", "to-itself"]) assert.equal((await o.call(id, "write", { path: name, content: "x" })).deny, undefined, name);
  } finally {
    for (const name of Object.keys(links)) fs.rmSync(path.join(slot, name));
  }
});

test("a command that runs a pipe is judged without waiting for what comes through it", async () => {
  prepare();
  const o = await opencode();
  const { id } = await o.open();
  const pipe = path.join(slot, "pipe");
  execFileSync("mkfifo", [pipe]);
  let late;
  try {
    const waited = new Promise((resolve) => (late = setTimeout(resolve, 10_000, "still waiting")));
    const r = await Promise.race([o.call(id, "shell", { command: "bash ./pipe" }), waited]);
    assert.equal(r.input?.command.includes("bash ./pipe"), true, JSON.stringify(r));
  } finally {
    clearTimeout(late);
    // whoever still waits for it gets its end
    fs.closeSync(fs.openSync(pipe, fs.constants.O_RDWR | fs.constants.O_NONBLOCK));
    fs.rmSync(pipe);
  }
});

test("a judge that fails refuses the call, and a gate that fails is written down", async () => {
  prepare();
  let isBroken = false;
  const storage = new Map();
  const o = await opencode({ storage, change: (ctx) => ({ ...ctx, storage: { ...ctx.storage, get: async (key) => (isBroken ? Promise.reject(new Error("the storage is gone")) : ctx.storage.get(key)) } }) });
  const { id } = await o.open();
  isBroken = true;
  assert.match((await o.call(id, "read", { path: "a.txt" })).deny, /its guard failed, so the call is refused/);
  const e = await o.ask(id, "call_x");
  assert.deepEqual([e.effect, /Find another way/.test(e.message)], ["deny", true]);
  // one that starts, too; and a message without the slot line is no agent's
  assert.match((await o.open()).deny, /not started outside its slot/);
  assert.equal((await o.open({ text: "hello" })).deny, undefined);
  await o.idle(id);
  assert.deepEqual([causes(), o.told], [[], []], "with no storage there is nobody to say whose gate it was");
  isBroken = false;

  // a message that does not arrive: the gate said no, and its agent ends all the same
  prepare({}, ["echo no; exit 1"]);
  const deaf = await opencode({ change: (ctx) => ({ ...ctx, session: { ...ctx.session, synthetic: async () => Promise.reject(new Error("the session is gone")) } }) });
  await deaf.idle((await deaf.open()).id);
  assert.deepEqual(causes(), ["gate-fail", "gate-unknown"]);
  assert.match(lines().at(-1).reason, /the stop gate hook failed \(the session is gone\)/);
});

test("a guard script that fails refuses the call, and rules without guard scripts do not load", async () => {
  const fabriek = path.join(dir, "fabriek");
  const { host } = (await import(path.join(PLUGIN, "shared.ts"))).shared({ location: { directory: main }, options: { main }, storage: {} }, fabriek);
  const input = [{ session_id: "s", cwd: main, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }];
  const say = async (script) => {
    fs.mkdirSync(path.join(fabriek, "hooks"), { recursive: true });
    fs.rmSync(path.join(fabriek, "hooks", "forbid-x.sh"), { force: true });
    fs.writeFileSync(path.join(fabriek, "hooks", "forbid-x.sh"), script === null ? "" : `#!/bin/sh\n${script}\n`, { mode: script === null ? 0o644 : 0o755 });
    return guards.scriptRefusal(host.process.run, fabriek, [{ tools: /^Bash$/, command: '"${CLAUDE_PLUGIN_ROOT}/hooks/forbid-x.sh"' }], input, main);
  };
  const decision = (d) => `echo '${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", ...d } })}'`;
  assert.equal(await say("cat > /dev/null"), null);
  assert.equal(await say(decision({ permissionDecision: "allow" })), null);
  assert.equal(await say(decision({ permissionDecision: "deny", permissionDecisionReason: "no" })), "no");
  for (const script of ["exit 1", "echo oops >&2; exit 2", "echo not json", "echo '{}'", null]) assert.match(await say(script), /the guard forbid-x could not judge this call, so it is refused: ./, String(script));

  assert.throws(() => guards.guardsOf(path.join(dir, "nowhere")), /ENOENT/);
  fs.writeFileSync(path.join(fabriek, "hooks", "hooks.json"), '{"hooks":{"PreToolUse":[]}}');
  assert.throws(() => guards.guardsOf(fabriek), /names no guard/);
});

// --- whose session it is ----------------------------------------------------------------------------------

test("a session that is not the loop's meets the guard scripts and the server's guard, and no slot rule", async () => {
  prepare();
  const o = await opencode();
  const mine = (await o.open({ agent: "build", title: "a talk", text: "hello" })).id;
  const child = (await o.open({ agent: "general", title: "looks", text: "look", parentID: mine })).id;
  for (const id of [mine, child]) {
    for (const [tool, input] of [["shell", { command: "gh pr merge 3" }], ["shell", { command: "sleep 9", background: true }], ["some_mcp_tool", {}], ["question", { questions: [] }], ["subagent", { agent: "general", description: "x", prompt: "x", model: "a/b" }]]) {
      const r = await o.call(id, tool, input);
      assert.deepEqual([r.deny, r.input], [undefined, input], `${id} ${tool}`);
    }
    assert.match((await o.call(id, "shell", { command: "git stash" })).deny, /git stash/);
    assert.match((await o.call(id, "shell", { command: "opencode run hi" })).deny, /start OpenCode itself/);
    assert.equal((await o.ask(id, "call_x")).effect, "ask");
    await o.idle(id);
  }
  // a sub-agent's write into the main checkout, as the script judges it on Claude Code: not a person's own
  assert.match((await o.call(child, "write", { path: `${main}/x`, content: "x" })).deny, /main checkout/);
  assert.equal((await o.call(mine, "write", { path: `${main}/x`, content: "x" })).deny, undefined);
  assert.deepEqual([lines(), o.told], [[], []]);
});

test("a helper has its agent's rules, and an agent outside its slot does not start", async () => {
  prepare();
  const storage = new Map();
  const o = await opencode({ storage });
  const { id } = await o.open();
  const helper = await o.open({ agent: "helper", title: "helps", text: "help", parentID: id });
  const its = await o.open({ agent: "helper", title: "helps", text: "help", parentID: helper.id });
  for (const h of [helper, its]) assert.match((await o.call(h.id, "write", { path: `${main}/x`, content: "x" })).deny, /outside your slot/);
  // after a restart, from what was kept
  const again = await opencode({ storage });
  again.sessions.set(id, o.sessions.get(id));
  assert.match((await again.call(id, "write", { path: `${main}/x`, content: "x" })).deny, /outside your slot/);

  // a session is judged by its first message, whatever happened in it before that
  o.sessions.set("ses_quiet", { agent: "builder", title: NAME, location: { directory: slot }, messages: [] });
  assert.equal((await o.call("ses_quiet", "write", { path: `${main}/x`, content: "x" })).deny, undefined);
  await o.hooks.prompt({ sessionID: "ses_quiet", prompt: { text: `factory-slot: ${slot}\nYou are the builder.` } });
  assert.match((await o.call("ses_quiet", "write", { path: `${main}/x`, content: "x" })).deny, /outside your slot/);

  const astray = await o.open({ at: main });
  assert.match(astray.deny, /was started in .*dev-system, which is not its slot/);
  assert.match((await o.call(astray.id, "read", { path: "x" })).deny, /not its slot/);
  // a helper of one that was refused is refused at its calls: an error at its start would end its parent
  const orphan = await o.open({ agent: "helper", title: "helps", text: "help", parentID: astray.id });
  assert.equal(orphan.deny, undefined);
  assert.match((await o.call(orphan.id, "read", { path: "x" })).deny, /not its slot/);
});

test("what the server's own settings ask is answered for this folder's agents alone", async () => {
  prepare();
  const o = await opencode();
  const { id } = await o.open();
  const mine = (await o.open({ agent: "build", title: "a talk", text: "hello" })).id;
  const { id: call } = await o.call(id, "shell", { command: "touch x" });
  const asked = (sessionID, directory, n) => ({ type: "permission.asked", location: { directory }, data: { id: `per_${n}`, sessionID, action: "shell", resources: ["touch x"], source: { type: "tool", id: call } } });
  o.emit(asked(id, main, 1));
  o.emit(asked(mine, slot, 2));
  o.emit(asked(id, slot, 3));
  await until("the answer", () => o.replies.length > 0);
  assert.deepEqual(o.replies.map((r) => [r.sessionID, r.requestID, r.decision]), [[id, "per_3", "reject"]]);
  assert.match(o.replies[0].message, /this shell call would wait on a person.*the server's `policies` ask a person about shell on touch x.*Find another way/s);
  assert.deepEqual(causes(), ["prompt-denied"]);
});

test("the gate waits for the agent's own work, and does not wake an agent that was stopped", async () => {
  prepare({}, ["echo no; exit 1"]);
  const o = await opencode();
  const { id } = await o.open();
  await o.idle(id, [{ kind: "shell", sessionID: id }]);
  assert.deepEqual([causes(), o.told], [[], []]);
  // what a helper's helper does is that one's to wait for
  await o.idle(id, [{ kind: "shell", sessionID: "ses_other" }]);
  assert.deepEqual([causes(), o.told.length], [["gate-fail"], 1]);

  fs.rmSync(loopDir, { recursive: true });
  prepare({}, ["sleep 0.5; exit 1"]);
  const ended = o.idle(id);
  await until("the gate at work", () => fs.existsSync(path.join(dir, "gate")) && fs.readdirSync(path.join(dir, "gate")).length === 0);
  o.emit({ type: "session.execution.interrupted", data: { sessionID: id } });
  await ended;
  assert.deepEqual(o.told.length, 1, "it was sent a message after it was stopped");
});

test("each copy takes the tool away and cleans the environment, and the main checkout's alone reports", async () => {
  const { workspaceRead } = await import(path.join(LOOP, "hooks", "v2", "sources-workspace.ts"));
  const { processIdOf } = await import(path.join(COMPANION, "hooks", "register.ts"));
  const { OPENCODE_WORDS } = await import(path.join(PLUGIN, "words.ts"));
  const folder = path.join(dir, "home", ".config", "opencode", "factory-loop", "workspace");
  const storage = new Map();
  let text;
  for (const at of [main, slot]) {
    const o = await opencode({ folder: at, storage });
    assert.deepEqual(o.removed, ["opencode_worktree_remove"]);
    const env = { OPENCODE_PASSWORD: "p", OPENCODE_SERVER_PASSWORD: "p", OPENROUTER_API_KEY: "k", OPENCODE_API_KEY: "k", GH_TOKEN: "t", HOME: "/h", TMPDIR: "/t" };
    o.hooks["create.before"]({ env });
    assert.deepEqual(Object.entries(env).filter(([, value]) => value !== undefined).map(([name]) => name), ["GH_TOKEN", "HOME", "TMPDIR"]);
    assert.equal(fs.existsSync(folder), false, "only a copy that is to run the loop says that the rules are there");
    if (at !== main) continue;
    await o.vouch();
    const [file] = fs.readdirSync(folder);
    text = fs.readFileSync(path.join(folder, file), "utf8");
    o.undo();
    fs.rmSync(folder, { recursive: true });
  }
  // as the loop reads it, for this process and no other
  const me = processIdOf(fs.readFileSync("/proc/self/stat", "utf8"));
  const read = (process) => workspaceRead(text, JSON.parse(text).session, process, Date.now(), OPENCODE_WORDS);
  assert.equal(read(me).ok, true, JSON.stringify(read(me)));
  assert.equal(read("1:1").ok, false);
});

test("a gate that the server's end cut off is not run beside its agent, which comes back and ends its turn again", async (t) => {
  // the loop holds its own lock in this session, and the gate was begun by a process that is gone
  const session = "ses_main";
  const own = path.join(dir, "home", ".config", "opencode", "factory-loop", "o__r");
  const at = new Date(Date.now() - 60_000).toISOString();
  prepare({ loopDir: own }, ["echo ran", "echo ran"]);
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, "act.lock"), JSON.stringify({ session, renewedAt: Date.now(), expiresAt: Date.now() + 3_600_000 }));
  const began = { at, issue: 571, life: "ss1x2k", seq: 7, cause: "gate-start", reason: "the stop gate started", startedAt: at, slot, gitDir: path.join(main, ".git", "worktrees", "dev-system"), process: "999999999:1" };
  const log = path.join(own, "companion.jsonl");
  fs.writeFileSync(log, `${JSON.stringify(began)}\n`);
  const handshake = path.join(dir, "home", ".config", "opencode", "factory-loop", "workspace", `${session}.json`);

  t.mock.timers.enable({ apis: ["setInterval"] });
  const o = await opencode({ folder: main, storage: new Map([[`${main}\nmain-session`, JSON.stringify(session)]]) });
  const silence = await o.vouch();
  fs.rmSync(handshake);
  t.mock.timers.tick(60_000);
  await until("the next minute's handshake", () => fs.existsSync(handshake));
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l).cause), ["gate-start"]);

  // a copy that no longer runs the loop leaves the file to the one that does
  silence();
  fs.rmSync(handshake);
  t.mock.timers.tick(180_000);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(fs.existsSync(handshake), false);
});
