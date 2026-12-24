"use strict";

// The engine checks on OpenCode (issue #1409, plugins/factory-loop-opencode/README.md): what an engine must
// do for the factory, held against the OpenCode adapter in a real server, with a scripted model. The
// adapter is not there yet, and which checks run follows from what is (tests/engine.ts there). What runs
// them is proven here either way: the server's start and end (tests/harness.ts there) and the rig.
//
// A machine without the pinned OpenCode skips what needs it and says so; with TEST_REQUIRE_OPENCODE=1, as
// in CI, it is installed first.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const TESTS = path.join(__dirname, "..", "plugins", "factory-loop-opencode", "tests");

// how many cases run at once: a server is about 325 MB
const AT_ONCE = 3;

const harness = import(path.join(TESTS, "harness.ts"));
const engine = import(path.join(TESTS, "engine.ts"));

// without: skips the test, and says why, when the server is missing. wrong: what is wrong all the same, which
// fails the test instead.
async function without(t, what, wrong = null) {
  const why = await (await harness).missing();
  if (why === null) return false;
  console.log(`note: ${what}: none ran, ${why}`);
  assert.equal(wrong, null, wrong);
  t.skip(why);
  return true;
}

function isRunning(pid) {
  try {
    return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch {
    // it is gone, perhaps while it was read
    return false;
  }
}
async function gone(pids, dir) {
  // a killed process takes a moment to go
  for (let i = 0; i < 100 && pids.some(isRunning); i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(pids.filter(isRunning), [], "processes left behind");
  assert.equal(fs.existsSync(dir), false, `${dir} was left behind`);
}

// GUARD: a plugin that refuses a write outside one folder, whoever makes it, and counts its loads.
const GUARD = `
export default {
  id: 'guard',
  setup: async ctx => {
    await ctx.agent.transform(agents => {
      for (const [id, mode] of [['builder', 'primary'], ['helper', 'subagent']]) agents.update(id, a => Object.assign(a, { mode, description: id, system: 'You play a script.', permissions: [{ action: '*', resource: '*', effect: 'allow' }] }))
    })
    await ctx.tool.hook('execute.before', e => {
      if (JSON.stringify(e.input).includes(ctx.options.main) && e.tool !== 'execute') throw new Error('refused by the plugin')
    })
    if (ctx.location.directory === ctx.options.main) await ctx.storage.set('loads', ((await ctx.storage.get('loads')) ?? 0) + 1)
    await ctx.command.transform(c => c.add({ name: 'loads', description: 'says how often it was loaded', execute: async i => void (await ctx.session.synthetic({ sessionID: i.sessionID, text: 'loads: ' + (await ctx.storage.get('loads')) })) }))
  },
}
`;

test("the harness runs a real server with a scripted model and a plugin from a folder", { timeout: 120_000 }, async (t) => {
  if (await without(t, "OpenCode harness")) return;
  const { MODELS, sleep, withOpenCode } = await harness;
  let left;
  await withOpenCode(async (h) => {
    const plugin = path.join(h.dir, "guard");
    fs.mkdirSync(plugin);
    fs.writeFileSync(path.join(plugin, "index.ts"), GUARD);
    const repo = h.repo(["slot"]);
    const out = (name) => path.join(repo.main, `${name}.txt`);
    // each agent makes the one call its prompt names, and then ends
    const calls = {
      inside: { call: "write", input: { path: "inside.txt", content: "inside" } },
      itself: { call: "write", input: { path: out("itself"), content: "x" } },
      script: { call: "execute", input: { code: `return await tools.write({ path: ${JSON.stringify(out("script"))}, content: 'x' })` } },
      patch: { call: "patch", input: { patchText: `*** Begin Patch\n*** Add File: near.txt\n+x\n*** Add File: ${out("patch")}\n+x\n*** End Patch` } },
      parent: { call: "subagent", input: { agent: "helper", description: "helps", prompt: "do: helped" } },
      helped: { call: "write", input: { path: out("helped"), content: "x" } },
    };
    const model = await h.model((turn) => (turn.toolResults.length === 0 && calls[/^do: (\w+)$/m.exec(turn.user[0])?.[1]]) || { say: "done" });
    const options = { cwd: repo.main, model, plugins: [{ package: plugin, options: { main: repo.main } }] };
    let server = await h.serve(options);
    await server.wake(repo.main);
    assert.equal((await fetch(`${server.url}/api/session`)).status, 401, "the server answers without its password");

    const run = async (name) => server.settled(await server.start({ agent: "builder", folder: repo.folder("slot"), text: `do: ${name}`, model: name === "patch" ? MODELS.patch : MODELS.default }));
    const done = await Promise.all(["inside", "itself", "script", "patch", "parent"].map(run));
    assert.deepEqual(done.map((s) => s.outcome), Array(5).fill("succeeded"));
    // the helper works on after its parent's first answer, and then brings its parent back: all is done once
    // the sessions cost what the model charged for every answer
    const costs = async () => (await server.api("GET", "/api/session?order=asc")).reduce((sum, s) => sum + s.cost, 0);
    const [answers, price] = [13, 0.00012];
    for (let i = 0; i < 400 && (await costs()) < (answers - 0.5) * price; i++) await sleep(25);
    assert.deepEqual([await costs(), model.spent()].map((usd) => Math.round(usd / price)), [answers, answers], "the answers that were paid for");
    const all = await server.api("GET", "/api/session?order=asc");
    const messages = (await Promise.all(all.map((s) => server.messages(s.id)))).flat();
    assert.ok(JSON.stringify(messages).split("refused by the plugin").length > 4, JSON.stringify(messages, null, 1));
    assert.equal(fs.readFileSync(path.join(repo.folder("slot"), "inside.txt"), "utf8"), "inside");
    assert.deepEqual(["itself", "script", "patch", "helped"].filter((n) => fs.existsSync(out(n))), [], "written outside the slot");

    // stopped, then killed: the same port, and what the plugin stored is there
    for (const [signal, loads] of [["SIGTERM", 2], ["SIGKILL", 3]]) {
      const { pid, port } = server;
      await server.stop(signal);
      assert.equal(isRunning(pid), false, `${signal} left the server running`);
      server = await h.serve({ ...options, again: server });
      assert.equal(server.port, port);
      await server.wake(repo.main);
      const { id } = await server.api("POST", "/api/session", { agent: "builder", location: { directory: repo.main } });
      await server.api("POST", `/api/session/${id}/command`, { name: "loads", text: "" });
      assert.match(JSON.stringify(await server.messages(id)), new RegExp(`loads: ${loads}"`));
    }
    left = [[server.pid], h.dir];
  });
  await gone(...left);
});

test("a plugin that does not load is noticed, and a test that fails or hangs leaves nothing behind", { timeout: 60_000 }, async (t) => {
  if (await without(t, "OpenCode harness, a broken plugin")) return;
  const { withOpenCode } = await harness;
  let left;
  let hung;
  const hanging = withOpenCode(async (h) => {
    hung = [[], h.dir];
    hung[0].push((await h.serve({ cwd: h.dir, model: await h.model(() => ({ say: "done" })) })).pid);
    await new Promise(() => {});
  }, 5_000);
  const failing = withOpenCode(async (h) => {
    const repo = h.repo();
    const model = await h.model((turn) => (turn.toolResults.length === 0 ? { call: "shell", input: { command: "setsid sleep 300 > /dev/null 2>&1 & echo $! > left.pid" } } : { say: "done" }));
    const server = await h.serve({ cwd: repo.main, model, plugins: [{ package: path.join(TESTS, "broken") }] });
    left = [[server.pid], h.dir];
    // one of OpenCode's own agents, which needs no plugin, leaves a process of its own running
    await server.settled(await server.start({ agent: "build", folder: repo.main, text: "go" }));
    left[0].push(Number(fs.readFileSync(path.join(repo.main, "left.pid"), "utf8")));
    assert.ok(left[0].every(isRunning), "the server and the agent's process run");
    await server.wake(repo.main);
  });
  await Promise.all([assert.rejects(failing, /a plugin did not load: .*this plugin is broken/), assert.rejects(hanging, /it was stopped after 5 s/)]);
  await gone(...left);
  await gone(...hung);
});

test("a test run that is stopped takes its servers with it", { timeout: 60_000 }, async (t) => {
  if (await without(t, "OpenCode harness, a stopped run")) return;
  const script = `
    const { withOpenCode } = await import(${JSON.stringify(path.join(TESTS, "harness.ts"))})
    await withOpenCode(async h => {
      const server = await h.serve({ cwd: h.dir, model: await h.model(() => ({ say: 'done' })) })
      console.log(JSON.stringify([[server.pid], h.dir]))
      await new Promise(() => {})
    })`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  const ended = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
  let out = "";
  for await (const chunk of child.stdout) {
    out += chunk;
    if (out.endsWith("\n")) child.kill("SIGTERM");
  }
  assert.equal(await ended, 143);
  await gone(...JSON.parse(out));
});

test("a check on a real server tells an adapter that refuses nothing from one that does its work", { timeout: 60_000 }, async (t) => {
  if (await without(t, "OpenCode harness, two checks on an adapter that does nothing")) return;
  const { runCase } = await engine;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "no-adapter-"));
  try {
    const nothing = path.join(dir, "rules.ts");
    fs.writeFileSync(nothing, "export const attach = async () => undefined\n");
    // the agent works, and its file is where it wrote it; and nothing stops its write outside the slot
    await Promise.all([runCase("rules", "write-inside", nothing), assert.rejects(runCase("rules", "write-outside", nothing), /the agent was told: \{"ok":true/)]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a part of the adapter switches its checks on by being there, and fails while one of them does not run", async () => {
  const { PARTS, plan } = await engine;
  const all = (part) => PARTS[part].cases.map((c) => c.id);
  const ran = (p) => [p.run.map((c) => c.id), p.named.map(([id]) => id)];
  for (const [part, file, events] of [["loop", "loop.ts", "LoopEvents"], ["rules", "rules.ts", "CompanionEvents"]]) {
    assert.ok(all(part).length > 10);
    const [first, second, ...rest] = all(part);

    const none = plan(part, { "models.ts": "" }, all(part));
    assert.deepEqual(ran(none), [[], all(part)]);
    assert.equal(none.wrong, null);
    for (const [, why] of none.named) assert.match(why, /^the OpenCode adapter for .* is not there yet \(#14\d\d\)$/);

    const some = plan(part, { [file]: "" }, [first, second]);
    assert.deepEqual(ran(some), [rest, [first, second]]);
    assert.match(some.wrong, new RegExp(`2 of its checks do not run: .*: ${first}, ${second}$`));

    const whole = plan(part, { [file]: "" }, []);
    assert.deepEqual([...ran(whole), whole.wrong], [all(part), [], null]);

    // the adapter is there, but not where the checks look for it
    assert.match(plan(part, { "index.ts": `import type { ${events} } from '../factory-loop/hooks/host'` }, all(part)).wrong, /^index\.ts looks like the adapter/);
    // a check that was renamed
    assert.throws(() => plan(part, {}, ["no-such-check"]), /no such engine check: no-such-check/);
  }
});

for (const part of ["loop", "rules"]) {
  test(`OpenCode: the engine checks, ${part}`, { timeout: 900_000, concurrency: AT_ONCE }, async (t) => {
    const { PARTS, plan, runCase, source, waitingFor } = await engine;
    const { report } = await import(path.join(TESTS, "..", "..", "factory-loop", "tests", "engine", "suite.ts"));
    const { title } = PARTS[part];
    const { run, named, wrong } = plan(part, source(), waitingFor(part));
    if (run.length > 0 && (await without(t, `engine checks, OpenCode, ${title}`, wrong))) return;
    report("OpenCode", title, run.length, named);
    await Promise.all(run.map(({ id, what }) => t.test(`${id}: ${what}`, { timeout: 180_000 }, () => runCase(part, id))));
    assert.equal(wrong, null, wrong);
  });
}
