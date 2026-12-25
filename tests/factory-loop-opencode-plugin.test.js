"use strict";

// The factory's plugin as OpenCode loads it (cbundy/dev-system#1410, plugins/factory-loop-opencode/index.ts): what
// it refuses to start with, what it gives every folder, and that one loop runs for a main checkout, whatever loads
// the plugin twice. The loop is the real one, on the stand-ins of plugins/factory-loop-opencode/tests/world.ts.
//
// A machine without the pinned OpenCode skips what needs the server and says so; in CI it is installed first.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { register } = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// the plugin's modules name each other without ".ts", as OpenCode resolves them
register(
  "data:text/javascript," +
    encodeURIComponent(`export async function resolve(specifier, context, next) {
  try { return await next(specifier, context) } catch (err) {
    if (/^\\.\\.?\\//.test(specifier) && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + ".ts", context)
    throw err
  }
}`),
);

const PLUGIN = path.join(__dirname, "..", "plugins", "factory-loop-opencode");
const TESTS = path.join(PLUGIN, "tests");
const harness = import(path.join(TESTS, "harness.ts"));
const world = import(path.join(TESTS, "world.ts"));
const plugin = import(path.join(PLUGIN, "index.ts"));

const AGENTS = ["builder", "designer-v2", "factory", "fixer", "helper", "intake", "releaser", "reviewer", "triage"];

const at = (folder) => `location%5Bdirectory%5D=${encodeURIComponent(folder)}`;

test("it does not start on a server that a branch's own settings could change, or without knowing the main checkout", async (t) => {
  const { default: factory } = await plugin;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-plugin-"));
  const before = process.env.OPENCODE_DISABLE_PROJECT_CONFIG;
  t.after(() => {
    if (before === undefined) delete process.env.OPENCODE_DISABLE_PROJECT_CONFIG;
    else process.env.OPENCODE_DISABLE_PROJECT_CONFIG = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const repo = (name) => {
    spawnSync("git", ["init", "-q", path.join(dir, name)]);
    return path.join(dir, name);
  };
  const [main, other] = [repo("main"), repo("other")];
  // it touches nothing of OpenCode's here
  const setup = (options, directory = main) => factory.setup({ options, location: { directory } });

  delete process.env.OPENCODE_DISABLE_PROJECT_CONFIG;
  await assert.rejects(setup({ main }), /start the server with OPENCODE_DISABLE_PROJECT_CONFIG=1/);
  process.env.OPENCODE_DISABLE_PROJECT_CONFIG = "1";
  await assert.rejects(setup({}), /set the option `main`/);
  await assert.rejects(setup({ main: "main" }), /absolute path/);
  await assert.rejects(setup({ main: dir }), /is no git checkout/);
  // a person's other repository, on the same server, is none of the factory's
  assert.equal(await setup({ main }, other), undefined);
  assert.equal(await setup({ main }, dir), undefined);
});

test("the lock of a checkout's loop: one holds it, the next has it once that one lets go, and one that loses it says so and waits again", async (t) => {
  const { holdLock } = await import(path.join(PLUGIN, "lock.ts"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-lock-"));
  const file = path.join(dir, "lock");
  const log = [];
  const hold = (name) => holdLock(file, { held: () => log.push(`${name} held`), lost: () => log.push(`${name} lost`), waits: () => log.push(`${name} waits`) });
  const said = async (line, from = 0) => {
    for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) if (log.indexOf(line, from) >= 0) return log.length;
    assert.fail(`never said: ${line}, only ${log}`);
  };
  const releases = [];
  t.after(async () => {
    for (const release of releases) await release();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  releases.push(hold("a"));
  await said("a held");
  releases.push(hold("b"));
  await said("b waits");
  assert.equal(log.includes("b held"), false);
  await releases[0]();
  await said("b held");
  assert.equal(log.includes("a lost"), false, "it was let go of, not lost");

  // the process that has the lock dies by itself
  const holder = fs.readdirSync("/proc").find((p) => /^\d+$/.test(p) && open(p).includes(file));
  process.kill(Number(holder), "SIGKILL");
  const from = await said("b lost");
  await said("b held", from);
});

// open: the files that a process of ours has open.
function open(pid) {
  try {
    return fs.readdirSync(`/proc/${pid}/fd`).map((fd) => fs.readlinkSync(`/proc/${pid}/fd/${fd}`));
  } catch {
    return [];
  }
}

// contextIn: as much of OpenCode's plugin context as a loop that does nothing asks for.
const nothing = async () => {};
const IDLE = { id: "ses_main", cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { busy: 1, idle: 2 }, outcome: "succeeded" };
function contextIn(main) {
  const kept = new Map();
  return {
    location: { directory: main },
    options: { main },
    storage: { get: async (key) => kept.get(key), set: async (key, value) => void kept.set(key, value), remove: async (key) => void kept.delete(key), scan: async () => ({ entries: [] }) },
    tool: { transform: nothing, reload: nothing },
    command: { transform: nothing, reload: nothing },
    model: { list: async () => ({ data: [{ providerID: "a", id: "b", cost: [] }] }) },
    agent: { list: async () => ({ data: [] }) },
    session: { hook: nothing, get: async () => IDLE, list: async () => ({ data: [], cursor: {} }), context: async () => [], create: async () => IDLE, prompt: nothing, synthetic: nothing, interrupt: nothing, wait: nothing, update: nothing, switchModel: nothing },
  };
}

// folder: a temp folder with a checkout `main` in it, which OpenCode's settings are in as well until the test ends;
// unload goes first then.
function folder(t, name, unload) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name)));
  const before = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = path.join(dir, "config");
  t.after(async () => {
    await unload();
    if (before === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const main = path.join(dir, "main");
  spawnSync("git", ["init", "-q", main]);
  return main;
}

test("the main conversation is made once OpenCode lists its model, however long the owner's own providers take", async (t) => {
  const { attach } = await import(path.join(PLUGIN, "loop.ts"));
  let detach = async () => {};
  const ctx = contextIn(folder(t, "opencode-main-model-", () => detach()));
  ctx.options.mainModel = "own/model";
  // OpenCode's list grows while the server starts, and stands still for a while in between
  const start = Date.now();
  const listed = (providerID, id) => ({ providerID, id, enabled: true, cost: [] });
  ctx.model.list = async () => ({ data: [listed("openrouter", "a/b"), ...(Date.now() - start > 2_000 ? [listed("own", "model")] : [])] });
  const made = new Promise((resolve) => {
    let session;
    Object.assign(ctx.session, { get: async () => session ?? Promise.reject(Object.assign(new Error("none"), { name: "SessionNotFoundError" })), create: async (s) => (resolve(s), (session = IDLE)) });
  });
  detach = await attach(ctx, { loaded: nothing, sessionStarted: nothing, sessionActive: nothing, turnStarted: nothing, turnEnded: nothing });
  assert.deepEqual((await made).model, { providerID: "own", id: "model" });
});

test("a loop that cannot start says so, and starts once it can", { timeout: 60_000 }, async (t) => {
  const { attach } = await import(path.join(PLUGIN, "loop.ts"));
  let detach = async () => {};
  const ctx = contextIn(folder(t, "opencode-start-fails-", () => detach()));
  let starts = 0;
  const started = new Promise((resolve) => {
    ctx.storage.scan = async () => {
      if (starts++ === 0) throw new Error("the storage is locked");
      return { entries: [] };
    };
    detach = attach(ctx, { loaded: nothing, sessionStarted: async () => resolve(), sessionActive: nothing, turnStarted: nothing, turnEnded: nothing });
  });
  detach = await detach;
  await started;
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(starts, 2);
  const said = fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME, "opencode", "factory-loop", "opencode.log"), "utf8");
  assert.match(said, /^\S+ the loop waits: it did not start, and tries again every 15 seconds: the storage is locked\n\S+ the loop started\n$/);
});

test("the model is asked to pass the loop's answer to a command on to the person, who sees nothing else of it", { timeout: 30_000 }, async (t) => {
  const { attach } = await import(path.join(PLUGIN, "loop.ts"));
  let detach = async () => {};
  const ctx = contextIn(folder(t, "opencode-command-", () => detach()));
  const commands = new Map();
  let edit;
  const list = async () => edit({ add: (c) => commands.set(c.name, c) });
  ctx.command = { transform: (given) => ((edit = given), list()), reload: list };
  const posted = new Promise((resolve) => (ctx.session.synthetic = async (m) => resolve(m)));
  const events = { loaded: nothing, sessionStarted: ($) => $.command.register({ name: "factory", description: "d" }), sessionActive: nothing, turnStarted: nothing, turnEnded: nothing, commandRun: async (_, args) => ({ text: `Pass 6: ${args}` }) };
  detach = await attach(ctx, events);
  for (const end = Date.now() + 10_000; !commands.has("factory") && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
  await commands.get("factory").execute({ sessionID: "ses_main", prompt: { text: "status" } });
  const { sessionID, description, text } = await posted;
  assert.deepEqual([sessionID, description, text.split("\n\n")[0]], ["ses_main", "/factory status", "Pass 6: status"]);
  assert.match(text, /They have not seen it\. Your reply is that answer, word for word/);
});

test("a copy that has to wait before it takes the loop up again starts one, and none once it has been unloaded", async (t) => {
  const { attach } = await import(path.join(PLUGIN, "loop.ts"));
  let detach = async () => {};
  const main = folder(t, "opencode-takes-up-", () => detach());
  const until = async (what, look) => {
    for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) {
      const found = look();
      if (found) return found;
    }
    assert.fail(`it never came: ${what}`);
  };
  const ctx = contextIn(main);
  // each loop runs a command that takes its time to end, whoever asks, and so does the loop. It gets no further: one
  // that should not be there would keep this process alive
  const loops = [];
  const events = {
    loaded: () => {},
    sessionStarted: ($) => {
      const loop = { isBusy: true };
      loops.push(loop);
      const over = () => (loop.isBusy = false);
      $.process.run(["sh", "-c", 'trap "" TERM; sleep 6']).then(over, over);
      return new Promise(() => {});
    },
    sessionActive: nothing,
    turnStarted: nothing,
    turnEnded: nothing,
  };
  // the process that has the lock, once it has said so, dies by itself: the copy waits for it again
  const lock = path.join(main, ".git", "factory-loop.lock");
  const holder = (not) => fs.readdirSync("/proc").find((p) => /^\d+$/.test(p) && p !== not && open(p).includes(lock) && fs.readFileSync(`/proc/${p}/comm`, "utf8") === "cat\n");
  const loseLock = async () => {
    const pid = await until("the lock", () => holder());
    process.kill(Number(pid), "SIGKILL");
    await until("the lock, once more", () => holder(pid));
    await new Promise((r) => setTimeout(r, 200));
  };

  // vouched: how many of its loops the slot rules speak for now
  const vouched = new Set();
  const vouch = async () => {
    const own = {};
    vouched.add(own);
    return () => void vouched.delete(own);
  };
  // a copy elsewhere has the lock: this one runs no loop, and says nothing in its place
  const other = spawn("flock", [lock, "sleep", "60"], { detached: true });
  t.after(() => other.exitCode === null && other.signalCode === null && process.kill(-other.pid, "SIGKILL"));
  await until("the other one's lock", () => isLocked(main));
  detach = await attach(ctx, events, vouch);
  await new Promise((r) => setTimeout(r, 1_500));
  assert.deepEqual([loops.length, vouched.size], [0, 0]);
  process.kill(-other.pid, "SIGKILL");
  await until("the loop", () => loops.length === 1);
  assert.equal(vouched.size, 1);
  await loseLock();
  await loseLock();
  assert.deepEqual(loops, [{ isBusy: true }], "the next loop waits for what the last one still runs");
  assert.equal(vouched.size, 0);
  await until("the next loop", () => loops.length > 1);
  assert.equal(loops[0].isBusy, false);
  assert.equal(vouched.size, 1);
  await loseLock();
  assert.deepEqual(loops.map((l) => l.isBusy), [false, true], "it had the lock twice, and started two loops");
  await detach();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(loops.length, 2, "a loop started in a copy that had been unloaded");
  assert.equal(vouched.size, 0);
  assert.equal(isLocked(main), false);
});

// passes: the loop's own log of what it planned and did, in the HOME of one server.
function passes(home) {
  const dir = path.join(home, ".config", "opencode", "factory-loop", "acme__widgets");
  if (!fs.existsSync(dir)) return [];
  const read = (f) => fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l));
  return fs.readdirSync(dir).filter((f) => f.startsWith("decisions-")).sort().flatMap(read).filter((l) => l.pass !== undefined);
}
const noteIn = (home) => fs.readFileSync(path.join(home, ".config", "opencode", "factory-loop", "opencode.log"), "utf8");

// isLocked: a loop holds the lock of this checkout.
const isLocked = (main) => spawnSync("flock", ["--nonblock", path.join(main, ".git", "factory-loop.lock"), "true"]).status !== 0;

// handshakeOf: the file in which the slot rules say that they guard a session
// (plugins/factory-loop/hooks/v2/workspace.ts).
const handshakeOf = (home, session) => path.join(home, ".config", "opencode", "factory-loop", "workspace", `${session}.json`);

test("on a real server: every folder has the agents and the tools, one loop runs, and no agent starts while the slot rules are silent or the owner has stopped it", { timeout: 240_000 }, async (t) => {
  const { MODELS, missing, sleep, withOpenCode } = await harness;
  const { RELEASE, worldIn } = await world;
  const why = await missing();
  if (why !== null) {
    console.log(`note: the factory's plugin on OpenCode: not run, ${why}`);
    return t.skip(why);
  }
  const until = async (what, look, ms = 45_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
      const found = await look();
      if (found) return found;
    }
    assert.fail(`it never came: ${what}`);
  };
  await withOpenCode(async (h) => {
    const models = Object.fromEntries(["designer", "builder", "fixer", "reviewer", "triage", "intake"].map((role) => [`${role}Model`, MODELS.default]));
    const w = worldIn(path.join(h.dir, "world"), {
      queue: [5],
      issues: { 5: { title: "The work" } },
      milestone: RELEASE.ready,
      config: { mode: "act", passEvery: "5s", queueEvery: "5s", ...models },
    });
    // nobody answers: the wake is there for the owner to stop
    const offered = new Map();
    const model = await h.model((turn) => {
      const last = turn.user.at(-1);
      offered.set(/^TASK release/m.test(last) ? "main" : last, turn.tools);
      return /^TASK release|factory loop's designer/m.test(last) ? { hang: true } : { say: "ok" };
    });
    const serve = (again) => h.serve({ cwd: w.main, model, env: { ...w.env, OPENCODE_DISABLE_PROJECT_CONFIG: "1" }, plugins: [{ package: PLUGIN, options: { main: w.main, mainModel: MODELS.default } }], ...(again === undefined ? {} : { again }) });
    const start = async () => {
      const server = await serve();
      const folder = path.join(server.home, ".config", "opencode", "factory-loop");
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "config.json"), JSON.stringify(w.config));
      await server.wake(w.main);
      return server;
    };
    const a = await start();
    await a.wake(w.slots[0]);

    // every folder of the repository is given the same
    for (const folder of [w.main, w.slots[0]]) {
      const agents = (await a.api("GET", `/api/agent?${at(folder)}`)).map((x) => x.id);
      assert.deepEqual(AGENTS.filter((id) => !agents.includes(id)), []);
      const providers = (await a.api("GET", `/api/provider?${at(folder)}`)).map((p) => p.id);
      assert.equal(providers.includes("opencode"), false, "OpenCode's own free models are off");
      assert.equal(providers.includes("scripted"), true);
    }

    // the main conversation is there, on its own model, with the loop's tools, and hears of the release
    await until("the wake", () => offered.has("main"));
    const sessions = () => a.api("GET", "/api/session?limit=100");
    const [main, ...others] = await sessions();
    assert.deepEqual([main.agent, main.location.directory, `${main.model.providerID}/${main.model.id}`, others.length], ["factory", w.main, MODELS.default, 0]);
    for (const tool of ["factory_answer", "factory_control", "skill", "subagent"]) assert.ok(offered.get("main").includes(tool), `${tool} is not in ${offered.get("main")}`);
    assert.deepEqual(offered.get("main").filter((name) => /^opencode_|^question$|^websearch$/.test(name)), []);

    // the slot rules are not heard from: the loop plans the issue's design and holds it. They say every minute that
    // they are there, so what they say is taken away again and again
    const handshake = handshakeOf(a.home, main.id);
    const heard = fs.readFileSync(handshake);
    const silent = (look) => () => (fs.rmSync(handshake, { force: true }), look());
    const waits = (home) => passes(home).filter((p) => (p.skipped ?? []).some((s) => s.issue === 5 && s.why.includes("companion")));
    const held = await until("a step that waits for the slot rules", silent(() => waits(a.home).at(-1)));
    assert.match(JSON.stringify(held.skipped), /the slot rules\) is not loaded in this session .* agent steps are held/);
    assert.equal((await sessions()).length, 1);

    // the owner stops the main conversation, and then the rules are heard: still nothing starts, until the owner types
    await a.api("POST", `/api/session/${main.id}/interrupt`);
    await until("the end of the main conversation's work", silent(async () => (await a.session(main.id)).outcome === "interrupted"));
    fs.writeFileSync(handshake, heard);
    const stopped = (p) => (p.outcomes ?? []).some((o) => o.summary === "held: session stopped");
    await until("two passes that hold the step", () => passes(a.home).filter(stopped).length >= 2);
    assert.equal((await sessions()).length, 1);
    await a.api("POST", `/api/session/${main.id}/prompt`, { text: "Go on." });
    const designer = await until("the designer", async () => (await sessions()).find((s) => s.agent === "designer-v2"));
    assert.deepEqual([designer.title, designer.location.directory], ["design-5-s2-a1", w.slots[0]]);

    // OpenCode sets the main checkout's copy up again: another loop takes over, and it is still one
    for (let i = 0; i < 2; i++) {
      const before = passes(a.home).length;
      await a.api("POST", `/api/location/reload?${at(w.main)}`);
      await a.wake(w.main);
      await until("a pass of the new loop", () => passes(a.home).length > before + 1);
      assert.equal(isLocked(w.main), true);
    }
    assert.equal(new Set(passes(a.home).map((p) => p.loaded)).size, 3);
    assert.equal((await sessions()).filter((s) => s.agent === "designer-v2").length, 1, "a loop that takes over finds the agent at work");
    const gaps = passes(a.home).map((p) => Date.parse(p.at)).map((ms, i, all) => (i === 0 ? Infinity : ms - all[i - 1]));
    assert.ok(Math.min(...gaps) > 1_000, `two loops ran side by side: ${gaps}`);

    // somebody removes the agent's session: the step is not waited for any longer, and gets another
    await a.api("DELETE", `/api/session/${designer.id}`);
    const second = await until("another designer", async () => (await sessions()).find((s) => s.agent === "designer-v2"));
    assert.match(second.title, /^design-5-s\d-a2$/);

    // another server that opens the same checkout runs none, until this one is gone
    const b = await start();
    await until("the wait of the second server", () => /the loop waits: another copy/.test(noteIn(b.home)));
    await sleep(6_000);
    assert.deepEqual(passes(b.home), []);
    await a.stop("SIGKILL");
    await until("the second server's loop", () => passes(b.home).length > 0);
    await b.stop();
    assert.equal(isLocked(w.main), false, "a server that has stopped holds no lock");
  }, 220_000);
});
