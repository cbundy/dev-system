"use strict";

// The command that starts the factory in a container (images/base/fabriek-start, cbundy/dev-system#1413) and the
// switch in front of the base image's own commands (fabriek-engine), without Docker: their folders are temp ones.
// The first half runs a stand-in for OpenCode, the second the pinned server with the factory's own plugin and a
// scripted model, and no way to the internet. The image's container test (images/base/test/factory/05-opencode.sh) runs the same in a container.
//
// A machine without the pinned OpenCode skips the second half and says so; in CI it is installed first.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const BASE = path.join(ROOT, "images", "base");
const PLUGINS = path.join(ROOT, "plugins");
const TESTS = path.join(PLUGINS, "factory-loop-opencode", "tests");
const harness = import(path.join(TESTS, "harness.ts"));
const world = import(path.join(TESTS, "world.ts"));

const KEY = "sk-or-test-7f3a";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, look, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const found = await look();
    if (found) return found;
  }
  assert.fail(`it never came: ${what()}`);
}

// container: the folders of a container in a temp folder: the volume, which a second one may share, and a home of
// its own. env: what it is given; it has nothing of this machine's.
function container(dir, name, env = {}) {
  const at = (...p) => path.join(dir, ...p);
  const bin = at(name, "bin");
  for (const d of [bin, at(name, "home", ".cache"), at(name, "secrets"), at("persist")]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(path.join(BASE, "fabriek-start"), path.join(bin, "fabriek-start"));
  // the base image's own commands, which say how they were called
  for (const own of ["dev-remote-control", "dev-init", "dev-doctor", "dev-login"]) fs.writeFileSync(path.join(bin, own), `#!/bin/sh\necho "own ${own} [$*] logins=\${DEV_LOGIN_TOOLS-unset} plugins=\${DEV_DEFAULT_PLUGINS-unset} dirs=\${DEV_PERSIST_LIST-unset} name=\${DEV_MACHINE_NAME-unset}"\n`, { mode: 0o755 });
  const c = {
    at: (...p) => at(name, ...p),
    persist: (...p) => at("persist", "opencode", ...p),
    env: {
      PATH: process.env.PATH,
      HOME: at(name, "home"),
      TMPDIR: at(name),
      DEV_SYSTEM_SHARE: BASE,
      DEV_SECRETS_DIR: at(name, "secrets"),
      DEV_WORKSPACE_SECRETS_DIR: at(name, "workspace-secrets"),
      FABRIEK_BIN_DIR: bin,
      FABRIEK_OPENCODE_DIR: at("persist", "opencode"),
      FABRIEK_OPENCODE_LOCK: at(name, "lock"),
      ...env,
    },
  };
  // as: a command under the name of one of the base image's, through the switch
  c.as = (command, args = [], more = {}) => {
    const link = path.join(at(name), command);
    fs.rmSync(link, { force: true });
    fs.symlinkSync(path.join(BASE, "fabriek-engine"), link);
    return spawnSync(link, args, { env: { ...c.env, ...more }, encoding: "utf8", timeout: 20_000 }).stdout.trim();
  };
  // doctor: what dev-doctor's drop-in for OpenCode says, one line for each check
  c.doctor = (isBeforeTheStart = false) => {
    const say = "for f in ok info warn fail; do eval \"$f() { echo \\\"$f: \\$*\\\"; }\"; done";
    const r = spawnSync("bash", ["-uc", `${say}; WARN_ONLY=${isBeforeTheStart}; . "$DEV_SYSTEM_SHARE/doctor.d/60-opencode.sh"`], { env: c.env, encoding: "utf8", timeout: 40_000 });
    assert.equal(r.stderr, "");
    assert.equal(r.status, 0);
    return r.stdout.split("\n").filter(Boolean);
  };
  // start: the image's default command, until the test ends it
  c.start = (t) => {
    const child = spawn(path.join(bin, "fabriek-start"), [], { env: c.env, stdio: ["ignore", "pipe", "pipe"], cwd: at(name) });
    const run = { pid: child.pid, out: "", status: undefined };
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (run.out += d));
    const ended = new Promise((resolve) => child.on("close", (code, signal) => resolve((run.status = code ?? signal))));
    run.says = (text, ms) => until(() => `"${text}" in:\n${run.out}`, () => run.out.includes(text), ms);
    run.stop = async (signal = "SIGTERM") => {
      if (run.status === undefined) child.kill(signal);
      return ended;
    };
    t.after(() => run.stop());
    return run;
  };
  return c;
}

function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fabriek-start-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

// --- with a stand-in for OpenCode ---------------------------------------------------------------------------

// standIn: a plugin's folder that brings a program of ours for the server.
function standIn(dir, script) {
  const plugin = path.join(dir, "plugins", "factory-loop-opencode");
  fs.mkdirSync(path.join(plugin, "bin"), { recursive: true });
  const server = path.join(dir, "opencode");
  fs.writeFileSync(server, `#!/bin/bash\n[ "$1" != --version ] || { echo opencode v9.9.9; exit; }\n${script}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(plugin, "bin", "opencode.mjs"), `console.log(${JSON.stringify(server)})\n`);
  return plugin;
}
function checkout(dir) {
  const main = path.join(dir, "widgets");
  assert.equal(spawnSync("git", ["init", "-q", main]).status, 0);
  return main;
}

test("on Claude Code the base image's commands run as they are, with the same environment", (t) => {
  const c = container(tempDir(t), "one");
  for (const engine of [{}, { FABRIEK_ENGINE: "claude-code" }, { FABRIEK_ENGINE: "" }]) {
    for (const [command, args] of [["dev-init", []], ["dev-init", ["--repo"]], ["dev-doctor", ["--warn-only"]], ["dev-login", ["status"]], ["dev-remote-control", []], ["dev-remote-control", ["--post-start"]]]) {
      assert.equal(c.as(command, args, engine), `own ${command} [${args.join(" ")}] logins=unset plugins=unset dirs=unset name=unset`);
    }
    const direct = spawnSync(c.at("bin", "fabriek-start"), ["--post-start"], { env: { ...c.env, ...engine }, encoding: "utf8" });
    assert.match(direct.stdout, /^own dev-remote-control \[--post-start\]/);
  }
  assert.match(c.as("dev-init", [], { DEV_MACHINE_NAME: "old" }), /name=old$/);
  assert.match(c.as("dev-init", [], { DEV_MACHINE_NAME: "old", FABRIEK_NAME: "mine" }), /name=mine$/);
});

test("on OpenCode no login or plugin of Claude Code is asked for, and OpenCode's folder joins the volume's", (t) => {
  const c = container(tempDir(t), "one", { FABRIEK_ENGINE: "opencode", DEV_DEFAULT_PLUGINS: "fabriek@callum=x" });
  for (const command of ["dev-init", "dev-doctor", "dev-login"]) assert.equal(c.as(command), `own ${command} [] logins=gh plugins= dirs=${BASE}/persist-dirs-opencode name=unset`);
  assert.match(c.as("dev-login", [], { DEV_LOGIN_TOOLS: "" }), /logins= /, "what the owner asks for stands");
});

test("a container without Coder says that it cannot restart itself, which is what /factory update answers with", (t) => {
  const c = container(tempDir(t), "one", { FABRIEK_ENGINE: "opencode" });
  const r = spawnSync("bash", [path.join(BASE, "dev-restart-self"), "--check"], { env: c.env, encoding: "utf8" });
  // the loop's own words around it: plugins/factory-loop/tests/update-check.test.ts
  assert.deepEqual([r.status, r.stderr], [1, "dev-restart-self: not running in a Coder workspace (CODER_WORKSPACE_ID is unset); nothing to do.\n"]);
});

test("an unknown engine starts nothing, says so, and stays until the container stops", async (t) => {
  const c = container(tempDir(t), "one", { FABRIEK_ENGINE: "opencod" });
  const run = c.start(t);
  await run.says("FABRIEK_ENGINE is 'opencod', which is neither claude-code nor opencode: no factory is started");
  await sleep(300);
  assert.equal(run.status, undefined);
  assert.equal(await run.stop(), 0);
  assert.doesNotMatch(run.out, /own dev-remote-control/);
});

test("dev-doctor says what the factory misses before it starts, and nothing on Claude Code", (t) => {
  const dir = tempDir(t);
  const given = { FABRIEK_ENGINE: "opencode", DEV_WORKSPACE: checkout(dir), FACTORY_DB_WRITER_URL: "postgresql://w@db/f", FACTORY_DB_READER_URL: "postgresql://r@db/f" };
  assert.deepEqual(container(dir, "claude", { ...given, FABRIEK_ENGINE: "claude-code" }).doctor(), []);
  assert.deepEqual(container(dir, "unset", { DEV_WORKSPACE: given.DEV_WORKSPACE }).doctor(), []);
  assert.match(container(dir, "typo", { FABRIEK_ENGINE: "opencod" }).doctor().join("\n"), /^fail: FABRIEK_ENGINE is 'opencod'[^\n]*$/);

  const bare = container(dir, "bare", { FABRIEK_ENGINE: "opencode" });
  const missing = bare.doctor();
  assert.equal(missing.length, 5, missing.join("\n"));
  for (const [i, what] of [/^fail: there is no model key/, /^fail: FABRIEK_BUDGET_USD is not set/, /^fail: the factory has no database \(writer\)/, /^fail: the factory has no database \(reader\)/, /^fail: the factory is not running/].entries()) assert.match(missing[i], what);

  const whole = container(dir, "whole", { ...given, FABRIEK_BUDGET_USD: "50", FABRIEK_BUDGET_RESET_DAY: "1" });
  fs.writeFileSync(whole.at("secrets", "openrouter-api-key"), KEY);
  assert.deepEqual(whole.doctor(true), [`ok: the model key is there (${whole.at("secrets", "openrouter-api-key")})`, "ok: the budget is set: 50 dollars a month", "info: the factory has not started yet (fabriek-start)"]);
});

test("it waits for the main checkout, starts a server that ends again after a growing pause, and stops the one that runs", async (t) => {
  const dir = tempDir(t);
  const plugin = standIn(dir, `echo "server $(ls "$HOME/runs" | wc -l) $*"; touch "$HOME/runs/$$"; [ "$(ls "$HOME/runs" | wc -l)" -ge 4 ] || exit 7; trap 'echo in good order; kill $!; exit 0' TERM; sleep 60 & wait`);
  const c = container(dir, "one", { FABRIEK_ENGINE: "opencode", FABRIEK_OPENCODE_PLUGIN: plugin, DEV_WORKSPACE: path.join(dir, "widgets"), FABRIEK_RESTART_PAUSE: "1" });
  fs.mkdirSync(path.join(c.env.HOME, "runs"));
  const run = c.start(t);
  await run.says(`waiting for the main checkout in ${dir}/widgets`);
  checkout(dir);
  await run.says("server 3 serve --service --port 4096");
  for (const s of ["1", "2", "4"]) assert.match(run.out, new RegExp(`OpenCode ended \\(status 7\\) after \\d+ seconds: starting it again in ${s} seconds`));
  assert.match(run.out, /no model key: put it in the file openrouter-api-key/);
  assert.match(run.out, /FABRIEK_BUDGET_USD is not set to an amount in dollars: the factory looks and plans, and takes no work/);
  assert.match(run.out, /this factory has no name: set FABRIEK_NAME/);
  // a second one leaves the first alone
  const second = c.start(t);
  await second.says("already running");
  assert.equal(await run.stop(), 0);
  assert.match(run.out, /stopping OpenCode\nin good order\n$/);
});

test("settings that cannot be read are left alone, and the container stays", async (t) => {
  const dir = tempDir(t);
  const c = container(dir, "one", { FABRIEK_ENGINE: "opencode", FABRIEK_OPENCODE_PLUGIN: standIn(dir, "echo started"), DEV_WORKSPACE: checkout(dir) });
  fs.mkdirSync(c.persist("config"), { recursive: true });
  fs.writeFileSync(c.persist("config", "opencode.json"), "{ // mine\n}");
  const run = c.start(t);
  await run.says("opencode.json cannot be read as plain JSON");
  assert.equal(fs.readFileSync(c.persist("config", "opencode.json"), "utf8"), "{ // mine\n}");
  assert.doesNotMatch(run.out, /started/);
});

test("a settings folder that is in the home directory already is left alone, and named with what to do", async (t) => {
  const dir = tempDir(t);
  const c = container(dir, "one", { FABRIEK_ENGINE: "opencode", FABRIEK_OPENCODE_PLUGIN: standIn(dir, "echo started"), DEV_WORKSPACE: checkout(dir) });
  const mine = path.join(c.env.HOME, ".config", "opencode");
  fs.mkdirSync(mine, { recursive: true });
  fs.writeFileSync(path.join(mine, "opencode.json"), "{}");
  // an empty one gives way
  fs.mkdirSync(path.join(c.env.HOME, ".local", "share", "opencode"), { recursive: true });
  const run = c.start(t);
  const why = `${mine} is a folder of its own, where a link to ${c.persist("config")} has to be: move what is in it there, or mount it there`;
  await run.says(`fabriek-start: ${why}, and start the container again. No factory is started.`);
  assert.equal(c.doctor().at(-1), `fail: the factory is not started: ${why} do that, and start the container again`);
  assert.equal(fs.readFileSync(path.join(mine, "opencode.json"), "utf8"), "{}");
  assert.doesNotMatch(run.out, /^started/m);
});

test("a plugin that does not say where its OpenCode is starts nothing, and that is said", async (t) => {
  const dir = tempDir(t);
  const plugin = standIn(dir, "echo started");
  fs.writeFileSync(path.join(plugin, "bin", "opencode.mjs"), "");
  const run = container(dir, "one", { FABRIEK_ENGINE: "opencode", FABRIEK_OPENCODE_PLUGIN: plugin, DEV_WORKSPACE: checkout(dir) }).start(t);
  await run.says("OpenCode is not there and could not be installed (above). No factory is started.");
  assert.doesNotMatch(run.out, /ended|^started/m);
});

// --- with OpenCode itself -----------------------------------------------------------------------------------

function onServer(what, run) {
  test(what, { timeout: 200_000 }, async (t) => {
    const why = await (await harness).missing();
    if (why === null) return (await harness).withOpenCode((h) => run(t, h), 180_000);
    console.log(`note: ${what}: did not run, ${why}`);
    t.skip(why);
  });
}

// machine: a checkout with stand-ins for GitHub and the rest, OpenCode's settings with the scripted model in them,
// as an owner would have put it there, and containers that share its volume.
async function machine(h, plugin = path.join(PLUGINS, "factory-loop-opencode")) {
  const { MODELS } = await harness;
  const { worldIn } = await world;
  const dir = fs.realpathSync(h.dir);
  const w = worldIn(path.join(dir, "world"));
  const model = await h.model(() => ({ say: "ok" }));
  const config = path.join(dir, "persist", "opencode", "config");
  fs.mkdirSync(path.join(config, "factory-loop"), { recursive: true });
  fs.writeFileSync(path.join(config, "factory-loop", "config.json"), JSON.stringify({ ...w.config, passEvery: "5s" }));
  const providers = { scripted: { package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: model.url, apiKey: "none" }, models: { default: {} } } };
  fs.writeFileSync(path.join(config, "opencode.json"), JSON.stringify({ model: MODELS.default, providers, plugins: [{ package: "/old/plugins/factory-loop-opencode", options: { main: "/old", mainModel: MODELS.default } }] }));
  const { DEV_MACHINE_NAME: _, ...env } = { ...w.env, FACTORY_DB_WRITER_URL: "postgresql://w@db/f", FACTORY_DB_READER_URL: "postgresql://r@db/f" };
  const port = String(20_000 + (process.pid % 20_000));
  return {
    w,
    dir,
    config,
    container: (name, more = {}) => {
      const c = container(dir, name, { ...env, FABRIEK_ENGINE: "opencode", FABRIEK_NAME: "bare", FABRIEK_OPENCODE_PLUGIN: plugin, FABRIEK_OPENCODE_PORT: port, FABRIEK_RESTART_PAUSE: "1", DEV_WORKSPACE: w.main, OPENCODE_DISABLE_MODELS_FETCH: "1", HTTPS_PROXY: "http://127.0.0.1:9", ...more });
      fs.writeFileSync(c.at("secrets", "openrouter-api-key"), `${KEY}\n`);
      // the server that is installed already
      fs.symlinkSync(path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "dev-system"), c.at("home", ".cache", "dev-system"));
      return c;
    },
  };
}
const service = (c) => JSON.parse(fs.readFileSync(c.persist("state", "service.json"), "utf8"));
async function ask(c, what, main) {
  const { url, password } = service(c);
  const r = await fetch(`${url}/api/${what}${what.includes("?") ? "&" : "?"}location%5Bdirectory%5D=${encodeURIComponent(main)}`, { headers: { authorization: `Basic ${btoa(`opencode:${password}`)}` } });
  return (await r.json()).data;
}
const mainOf = (list) => list.filter((s) => s.agent === "factory").map((s) => s.id);

onServer("the factory starts on OpenCode, plans and does nothing, and a new container on the same volume carries on", async (t, h) => {
  const m = await machine(h);
  const loop = path.join(m.config, "factory-loop", "acme__widgets");
  const passes = () => (fs.existsSync(loop) ? fs.readdirSync(loop).filter((f) => f.startsWith("decisions-")) : []);
  const one = m.container("one");
  const run = one.start(t);
  await run.says(`the factory runs, on OpenCode 2.6.7 at http://127.0.0.1:${one.env.FABRIEK_OPENCODE_PORT}, in ${m.w.main}`);
  await until(() => `a pass:\n${run.out}`, () => passes().length > 0 && fs.existsSync(path.join(loop, "settings.json")));
  const settings = JSON.parse(fs.readFileSync(path.join(loop, "settings.json"), "utf8"));
  assert.match(JSON.stringify(settings), /observe/);

  // the owner's settings stay, and ours are in
  const written = JSON.parse(fs.readFileSync(path.join(m.config, "opencode.json"), "utf8"));
  assert.equal(written.model, "scripted/default");
  assert.deepEqual(written.plugins, [{ package: one.env.FABRIEK_OPENCODE_PLUGIN, options: { main: m.w.main, mainModel: "scripted/default" } }]);
  assert.deepEqual([written.update, written.experimental], ["disable", { location_idle_timeout: false }]);

  const [session] = await until(() => "the main conversation", async () => mainOf(await ask(one, "session?limit=100", m.w.main)), 30_000);
  assert.ok(session);

  // `opencode` alone, from anywhere, is that conversation: here with the client that only says how it was called
  const client = path.join(m.dir, "client");
  fs.mkdirSync(path.join(client, "bin"), { recursive: true });
  fs.writeFileSync(path.join(client, "says"), "#!/bin/sh\necho \"$PWD $* $OPENCODE_DISABLE_PROJECT_CONFIG\"\n", { mode: 0o755 });
  fs.writeFileSync(path.join(client, "bin", "opencode.mjs"), `console.log(${JSON.stringify(path.join(client, "says"))})\n`);
  const opened = (...args) => spawnSync(path.join(BASE, "opencode"), args, { env: { ...one.env, FABRIEK_OPENCODE_PLUGIN: client }, cwd: "/", encoding: "utf8" }).stdout.trim();
  assert.equal(opened(), `${m.w.main} --session ${session} 1`);
  assert.equal(opened("models"), "/ models 1");

  const healthy = [/^ok: the model key is there/, /^ok: the budget is set/, /^ok: OpenCode 2\.6\.7 answers on 127\.0\.0\.1:\d+$/, /^ok: the factory's plugin is active in /];
  const said = one.doctor();
  assert.equal(said.length, healthy.length, said.join("\n"));
  for (const [i, what] of healthy.entries()) assert.match(said[i], what);
  assert.ok(!said.join().includes(KEY));

  // a server that dies is started again, and so is the loop in it
  const { pid } = service(one);
  assert.ok(fs.readFileSync(`/proc/${pid}/environ`, "utf8").includes(`OPENROUTER_API_KEY=${KEY}`), "the server has the key");
  const children = spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  assert.ok(children.length > 0, "the plugin's lock is a process of the server's");
  for (const child of children) assert.ok(!fs.readFileSync(`/proc/${child}/environ`, "utf8").includes(KEY), "and what it starts has not");
  process.kill(pid, "SIGKILL");
  await run.says("OpenCode ended (status 137)");
  await until(() => `it runs again:\n${run.out}`, () => run.out.split("the factory runs, on OpenCode").length === 3);
  assert.doesNotMatch(run.out, /does NOT run/, "that the killed server's lock is only just free is no alarm");
  const { password } = service(one);
  assert.equal(await run.stop(), 0);
  assert.equal(fs.existsSync(one.persist("state", "service.json")), false);

  // what a killed container leaves names a pid that is another process's in the next one
  const bystander = spawn("sleep", ["100"]);
  t.after(() => bystander.kill());
  fs.writeFileSync(one.persist("state", "service.json"), JSON.stringify({ id: "x", version: "2.6.7", url: "http://127.0.0.1:1", pid: bystander.pid, password: "x" }));
  const two = m.container("two");
  const again = two.start(t);
  await again.says("the factory runs, on OpenCode");
  assert.equal(bystander.exitCode ?? bystander.signalCode, null, "the other process still runs");
  assert.deepEqual(mainOf(await ask(two, "session?limit=100", m.w.main)), [session], "the same conversation");
  assert.equal(service(two).password, password, "and the same password, as docs/run-with-docker.md says");
  assert.equal(await again.stop(), 0);

  assert.ok(!`${run.out}${again.out}`.includes(KEY), "the key is in no log");
  const left = spawnSync("grep", ["-rl", KEY, m.dir, "--exclude-dir=secrets"], { encoding: "utf8" });
  assert.equal(left.stdout, "", "and in no file but its own");
});

onServer("a server that a client left behind gives way to the factory's", async (t, h) => {
  const m = await machine(h);
  const c = m.container("one");
  for (const [name, at] of [["config", ".config"], ["data", ".local/share"], ["state", ".local/state"]]) {
    fs.mkdirSync(c.persist(name), { recursive: true });
    fs.mkdirSync(path.join(c.env.HOME, at), { recursive: true });
    fs.symlinkSync(c.persist(name), path.join(c.env.HOME, at, "opencode"));
  }
  const { stdout } = spawnSync("node", [path.join(PLUGINS, "factory-loop-opencode", "bin", "opencode.mjs")], { encoding: "utf8" });
  const client = spawn(stdout.trim(), ["serve", "--service", "--port", "0"], { env: c.env, stdio: "ignore" });
  const ended = new Promise((resolve) => client.on("exit", resolve));
  t.after(() => client.kill("SIGKILL"));
  await until(() => "the client's server", () => fs.existsSync(c.persist("state", "service.json")));
  const run = c.start(t);
  await run.says(`another OpenCode server runs here (pid ${client.pid}), which is not the factory's: stopping it`);
  await ended;
  await run.says("the factory runs, on OpenCode");
  assert.equal(await run.stop(), 0);
});

onServer("while another container runs the loop of this checkout the factory does not run, which is said, until it does", async (t, h) => {
  const m = await machine(h);
  const c = m.container("one");
  const passes = () => spawnSync("sh", ["-c", `cat '${m.config}'/factory-loop/acme__widgets/decisions-*.jsonl`], { encoding: "utf8" }).stdout;
  const other = spawn("flock", ["--no-fork", path.join(m.w.main, ".git", "factory-loop.lock"), "sleep", "300"]);
  t.after(() => other.kill("SIGKILL"));
  await until(() => "the other one's lock", () => spawnSync("flock", ["--nonblock", path.join(m.w.main, ".git", "factory-loop.lock"), "true"]).status !== 0);
  const run = c.start(t);
  await run.says("the factory does NOT run: its loop waits: another copy of the plugin runs the loop of this checkout");
  assert.match(c.doctor().at(-1), /^fail: the factory does not run: its loop waits: another copy of the plugin runs the loop of this checkout only one container at a time /);
  assert.doesNotMatch(run.out, /the factory runs/);
  assert.equal(passes(), "");
  other.kill("SIGKILL");
  await run.says("the factory runs, on OpenCode");
  assert.match(c.doctor().at(-1), /^ok: the factory's plugin is active in .*, and runs the loop$/);
  await until(() => "a pass", passes);

  // what the plugin's log says last of its own loop counts, and not what another container's copy says there
  const says = (line) => (fs.appendFileSync(path.join(m.config, "factory-loop", "opencode.log"), `2026-01-01T00:00:00.000Z ${line}\n`), c.doctor().at(-1));
  assert.match(says("the loop waits: another copy of the plugin runs the loop"), /^ok: /);
  assert.match(says("the loop waits: it did not start, and tries again every 15 seconds: why"), /^fail: the factory does not run: its loop waits: it did not start, and tries again every 15 seconds: why /);
  assert.match(says("the loop started"), /^ok: /);
  assert.equal(await run.stop(), 0);
});

onServer("the plugin's folder may be given with a slash at its end, and through a link", async (t, h) => {
  const m = await machine(h);
  const link = path.join(m.dir, "plugins-by-a-link");
  fs.symlinkSync(PLUGINS, link);
  const passwords = [];
  for (const [name, given, written] of [["slash", `${PLUGINS}/factory-loop-opencode/`, `${PLUGINS}/factory-loop-opencode`], ["link", `${link}//factory-loop-opencode`, `${link}/factory-loop-opencode`]]) {
    const c = m.container(name, { FABRIEK_OPENCODE_PLUGIN: given });
    const run = c.start(t);
    await run.says("the factory runs, on OpenCode");
    assert.match(c.doctor().at(-1), /^ok: the factory's plugin is active/);
    // one entry, with the owner's own option
    const { plugins } = JSON.parse(fs.readFileSync(path.join(m.config, "opencode.json"), "utf8"));
    assert.deepEqual(plugins, [{ package: written, options: { main: m.w.main, mainModel: "scripted/default" } }]);
    // how docs/run-with-docker.md changes the password
    passwords.push(service(c).password);
    fs.rmSync(c.persist("config", "service.json"));
    assert.equal(await run.stop(), 0);
  }
  assert.notEqual(passwords[0], passwords[1]);
});

onServer("a plugin that does not load is said, with the reason", async (t, h) => {
  const broken = path.join(fs.realpathSync(h.dir), "plugins");
  fs.cpSync(PLUGINS, broken, { recursive: true, filter: (from) => !/node_modules|\/tests$/.test(from) });
  fs.writeFileSync(path.join(broken, "factory-loop-opencode", "index.ts"), "throw new Error('broken on purpose')\n");
  const m = await machine(h, path.join(broken, "factory-loop-opencode"));
  const c = m.container("one");
  const run = c.start(t);
  await run.says("the factory does NOT run: its plugin did not load: ");
  assert.match(run.out, /did not load: .*broken on purpose/);
  assert.match(c.doctor().at(-1), /^fail: the factory does not run: its plugin did not load: .*broken on purpose/);
  assert.equal(await run.stop(), 0);
});
