"use strict";

// The factory's plugin as OpenCode loads it (cbundy/dev-system#1410, plugins/factory-loop-opencode/index.ts): what
// it refuses to start with, what it gives every folder, and that one loop runs for a main checkout, whatever loads
// the plugin twice. The loop is the real one, on the stand-ins of plugins/factory-loop-opencode/tests/world.ts.
//
// A machine without the pinned OpenCode skips what needs the server and says so; in CI it is installed first.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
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

// handshake: what the slot rules write in the session that they guard (plugins/factory-loop/hooks/v2/workspace.ts).
function handshake(server, session) {
  const stat = fs.readFileSync(`/proc/${server.pid}/stat`, "utf8");
  const start = stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[19];
  const file = path.join(server.home, ".config", "opencode", "factory-loop", "workspace", `${session}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ v: 1, session, process: `${server.pid}:${start}`, version: "test", at: new Date().toISOString() }));
}

test("on a real server: every folder has the agents and the tools, one loop runs, and no agent starts without the slot rules or while the owner has stopped it", { timeout: 240_000 }, async (t) => {
  const { MODELS, missing, sleep, withOpenCode } = await harness;
  const { worldIn } = await world;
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
      milestone: "Next release (v1.0.0)\nExpected: patch\n#4 closed  Done\n",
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

    // the slot rules are not there: the loop plans the issue's design and holds it
    const waits = (home) => passes(home).filter((p) => (p.skipped ?? []).some((s) => s.issue === 5 && s.why.includes("companion")));
    const held = await until("a step that waits for the slot rules", () => waits(a.home).at(-1));
    assert.match(JSON.stringify(held.skipped), /the slot rules\) is not loaded in this session .* agent steps are held/);
    assert.equal((await sessions()).length, 1);

    // the owner stops the main conversation, and then the rules come: still nothing starts, until the owner types
    await a.api("POST", `/api/session/${main.id}/interrupt`);
    await until("the end of the main conversation's work", async () => (await a.session(main.id)).outcome === "interrupted");
    handshake(a, main.id);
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
