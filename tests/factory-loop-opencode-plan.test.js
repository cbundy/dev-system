"use strict";

// The loop plans the same on OpenCode as on Claude Code (cbundy/dev-system#1410): from each recorded state of a
// factory (plugins/factory-loop-opencode/tests/plans/states.ts), in observe mode, once through each engine's own
// adapter. Both read the same world through the same commands, with their clock at the moment of the recording. The
// state that each made of it is compared, and every action that it would take: what it is, on which issue, by which
// rule and why.
//
// A machine without the pinned OpenCode skips this and says so; in CI it is installed first.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { register } = require("node:module");
const fs = require("node:fs");
const path = require("node:path");

// the plugins' modules name each other without ".ts", as the engines resolve them. RESOLVE is for this process and,
// as a file, for the ones it starts
const RESOLVE = `export async function resolve(specifier, context, next) {
  try { return await next(specifier, context) } catch (err) {
    if (/^\\.\\.?\\//.test(specifier) && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + ".ts", context)
    throw err
  }
}`;
register("data:text/javascript," + encodeURIComponent(RESOLVE));

const TESTS = path.join(__dirname, "..", "plugins", "factory-loop-opencode", "tests");
const harness = import(path.join(TESTS, "harness.ts"));
const world = import(path.join(TESTS, "world.ts"));
const states = import(path.join(TESTS, "plans", "states.ts"));

// a server is about 325 MB
const AT_ONCE = 3;

// firstPass: what the loop logs of its first pass: the line on what it planned, and the state that it planned it
// from. configDir: the engine's.
async function firstPass(configDir, what) {
  const dir = path.join(configDir, "factory-loop", "acme__widgets");
  const first = (folder, isIt) => (fs.existsSync(folder) ? fs.readdirSync(folder).filter(isIt).map((f) => path.join(folder, f))[0] : undefined);
  for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    // the state is written last, and whole
    const [day] = fs.existsSync(path.join(dir, "states")) ? fs.readdirSync(path.join(dir, "states")) : [];
    const state = day && first(path.join(dir, "states", day), (f) => f === "1.json");
    if (!state) continue;
    const [line] = fs.readFileSync(first(dir, (f) => f.startsWith("decisions-")), "utf8").split("\n");
    return { ...JSON.parse(line), state: JSON.parse(fs.readFileSync(state, "utf8")) };
  }
  assert.fail(`${what}: no pass`);
}

// inCommon: all that a pass logs, but for what is the engine's own: how long it took, the settings that name a model
// (each engine has its own, and a scripted one none of the defaults), its session and its process (which the digest
// counts in), and in a problem its folder. Commands that run side by side come in any order.
function inCommon({ ms: _ms, digest: _digest, config: _config, state, problems, commands, ...line }) {
  const { session: _session, process: _process, ...workspace } = state.v2.workspace;
  return { ...line, commands: commands.toSorted(), state: { ...state, v2: { ...state.v2, workspace } }, problems: problems?.map((p) => p.replace(/\/\S+\/factory-loop\//g, "<config>/factory-loop/").replace(/tmp\.\d+/g, "tmp")) };
}

const configure = (configDir, config) => {
  fs.mkdirSync(path.join(configDir, "factory-loop"), { recursive: true });
  fs.writeFileSync(path.join(configDir, "factory-loop", "config.json"), JSON.stringify({ ...config, mode: "observe" }));
};

test("from every recorded state the loop plans the same actions on OpenCode as on Claude Code", { timeout: 300_000 }, async (t) => {
  const { missing, withOpenCode } = await harness;
  const { worldIn } = await world;
  const why = await missing();
  if (why !== null) {
    console.log(`note: the loop's plans on OpenCode and on Claude Code: not compared, ${why}`);
    return t.skip(why);
  }
  const all = (await states).recorded();
  const planned = new Map();

  await withOpenCode(async (h) => {
    const resolver = path.join(h.dir, "resolve.mjs");
    fs.writeFileSync(resolver, `import { register } from "node:module"\nregister("data:text/javascript," + encodeURIComponent(${JSON.stringify(RESOLVE)}))\n`);
    const model = await h.model(() => ({ say: "ok" }));
    const compare = async ({ name, at, given }, i) => {
      const w = worldIn(path.join(h.dir, `world-${i}`), given, Math.max(2, given.leases.length));
      const home = path.join(h.dir, `claude-${i}`);
      configure(path.join(home, ".claude"), w.config);
      const claude = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", resolver, path.join(TESTS, "plans", "claude.ts"), w.main, at], {
        env: { ...w.env, HOME: home, FABRIEK_MODEL_AUTH: "api-key" },
        stdio: ["ignore", "inherit", "inherit"],
      });
      const onClaude = firstPass(path.join(home, ".claude"), `${name} on Claude Code`).finally(() => claude.kill("SIGKILL"));

      const server = await h.serve({ cwd: w.main, model, env: w.env, plugins: [{ package: path.join(TESTS, "plans"), options: { main: w.main, at } }] });
      configure(path.join(server.home, ".config", "opencode"), w.config);
      const onOpenCode = server.wake(w.main).then(() => firstPass(path.join(server.home, ".config", "opencode"), `${name} on OpenCode`));
      planned.set(name, await Promise.all([onClaude, onOpenCode]));
      await server.stop("SIGKILL");
    };
    const queue = [...all.entries()];
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) await compare(next[1], next[0]);
    }));
  }, 280_000);

  assert.equal(planned.size, all.length);
  const kinds = new Set();
  for (const [name, [onClaude, onOpenCode]] of planned) {
    assert.deepEqual(onOpenCode.actions, onClaude.actions, name);
    assert.deepEqual(inCommon(onOpenCode), inCommon(onClaude), name);
    for (const a of onClaude.actions) kinds.add(a.kind);
  }
  // the states ask for every kind of thing that the loop does before a merge
  assert.ok(all.length > 50);
  assert.deepEqual([...kinds].sort(), ["agent-step", "claim", "event", "heartbeat", "label", "pr", "slot", "sweep", "tell"]);
});
