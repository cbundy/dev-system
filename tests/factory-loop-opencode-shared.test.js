"use strict";

// The engine calls that both parts of the OpenCode adapter use (#1410, plugins/factory-loop-opencode/shared.ts):
// the clock, the environment, processes, files, and what the plugin's copies share. Run on the real machine; that
// they work inside a real OpenCode server is what the engine checks show (tests/engine-checks-opencode.test.js).
const { test, before, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PLUGIN = path.join(__dirname, "..", "plugins", "factory-loop-opencode");
const MAIN = "/repos/main";

let load;
let dir;
let s;
let storage;
const saved = {};

// plugin: one copy of the plugin, as OpenCode gives it its context. Copies share the storage.
function plugin(directory = MAIN) {
  const ctx = {
    location: { directory },
    options: { main: MAIN },
    storage: {
      get: async (key) => (storage.has(key) ? JSON.parse(storage.get(key)) : undefined),
      set: async (key, value) => void storage.set(key, JSON.stringify(value)),
      remove: async (key) => void storage.delete(key),
      scan: async () => ({ entries: [] }),
    },
  };
  return { ctx, ...load.shared(ctx, "/plugins/factory-loop") };
}

const setEnv = (name, value) => {
  if (!(name in saved)) saved[name] = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

before(async () => {
  load = await import(path.join(PLUGIN, "shared.ts"));
});
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-shared-"));
  setEnv("HOME", dir);
  setEnv("XDG_CONFIG_HOME", undefined);
  storage = new Map();
  s = plugin();
});
afterEach(() => {
  s.close();
  for (const [name, value] of Object.entries(saved)) setEnv(name, value);
  fs.rmSync(dir, { recursive: true, force: true });
});

const isRunning = (pid) => {
  try {
    process.kill(pid, 0);
    // a killed process that nobody has collected yet runs no more
    return !fs.existsSync("/proc/self/stat") || !/\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
};
async function until(what, look) {
  for (let i = 0; i < 200; i++) {
    if (look()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`it never came: ${what}`);
}

test("a command gives its exit code, both outputs, and takes its folder, variables and input", async () => {
  const { run } = s.host.process;
  const r = await run(["sh", "-c", 'cat; echo "$COLOUR $PWD" >&2; exit 3'], { cwd: fs.realpathSync(dir), env: { COLOUR: "blauw" }, stdin: "één" });
  assert.deepEqual(r, { exitCode: 3, stdout: "één", stderr: `blauw ${fs.realpathSync(dir)}\n` });
  // as a shell counts it
  assert.equal((await run(["sh", "-c", "kill -TERM $$"])).exitCode, 143);
  // it reads none of what it is given
  assert.equal((await run(["true"], { stdin: "x".repeat(1_000_000) })).exitCode, 0);
});

test("a program that is not there, and a folder that is not, reject with ENOENT", async () => {
  await assert.rejects(s.host.process.run(["no-such-program-1410"]), /ENOENT/);
  await assert.rejects(s.host.process.run(["true"], { cwd: path.join(dir, "gone") }), /ENOENT/);
});

test("at its time limit a command's whole process group is killed, and only then does the call reject", async () => {
  const pids = path.join(dir, "pids");
  // one that ends when it is told to, with a child that does not listen
  const script = `(trap '' TERM; echo $$ >> ${pids}; sh -c 'trap "" TERM; echo $$ >> ${pids}; while :; do sleep 0.1; done') & wait`;
  const began = Date.now();
  await assert.rejects(s.host.process.run(["sh", "-c", script], { timeoutMs: 700 }), /^Error: sh was still running after 700 ms$/);
  assert.ok(Date.now() - began < 5_000, "it took too long");
  const started = fs.readFileSync(pids, "utf8").trim().split("\n").map(Number);
  assert.equal(started.length, 2);
  await until("the end of every process", () => !started.some(isRunning));
});

test("a command that will not end by itself is killed all the same", async () => {
  await assert.rejects(s.host.process.run(["sh", "-c", 'trap "" TERM; while :; do sleep 0.1; done'], { timeoutMs: 100 }), /still running after 100 ms/);
});

test("a command is over when it exits, whatever it leaves running with its output", async () => {
  const began = Date.now();
  const r = await s.host.process.run(["sh", "-c", "sleep 30 & echo $!"], { timeoutMs: 20_000 });
  assert.ok(Date.now() - began < 10_000, "it waited for what was left running");
  process.kill(Number(r.stdout), "SIGKILL");
  assert.equal(r.exitCode, 0);
});

test("no command sees the server's own secrets", async () => {
  // OpenCode reads its password under either name, this one first
  setEnv("OPENCODE_PASSWORD", "wachtwoord 1");
  setEnv("OPENCODE_SERVER_PASSWORD", "wachtwoord 2");
  setEnv("OPENROUTER_API_KEY", "sleutel");
  setEnv("GH_TOKEN", "for gh");
  const { stdout } = await s.host.process.run(["env"]);
  // the lines at fault alone, so that a failure prints no more of the environment
  assert.deepEqual(stdout.split("\n").filter((l) => /wachtwoord|sleutel/.test(l)), []);
  assert.match(stdout, /^GH_TOKEN=for gh$/m);
});

test("a write makes its folder, is whole, and leaves a link and a file's mode as they were", async () => {
  const file = path.join(dir, "a", "b", "note.txt");
  await s.host.fs.write(file, "one");
  assert.equal(await s.host.fs.read(file), "one");
  fs.chmodSync(file, 0o600);
  const link = path.join(dir, "link");
  fs.symlinkSync(file, link);
  await s.host.fs.write(link, "two");
  assert.equal(fs.readFileSync(file, "utf8"), "two");
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // nothing of how it was done is left
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["note.txt"]);
  await assert.rejects(s.host.fs.write(dir, "x"), /EISDIR/);
});

test("reading, listing and looking up files", async () => {
  fs.mkdirSync(path.join(dir, "sub"));
  fs.writeFileSync(path.join(dir, "file"), "12345");
  fs.symlinkSync(path.join(dir, "sub"), path.join(dir, "to-sub"));
  fs.symlinkSync(path.join(dir, "gone"), path.join(dir, "to-nothing"));
  const { list, stat, exists, read } = s.host.fs;
  const all = (await list(dir)).sort((a, b) => (a.name < b.name ? -1 : 1));
  assert.deepEqual(all.map((e) => [e.name, e.kind]), [["file", "file"], ["sub", "dir"], ["to-nothing", "other"], ["to-sub", "dir"]]);
  assert.equal(all[0].size, 5);
  assert.deepEqual(await stat(path.join(dir, "to-sub"), { resolve: true }), { kind: "dir", realPath: fs.realpathSync(path.join(dir, "sub")) });
  assert.deepEqual([await exists(path.join(dir, "file")), await exists(path.join(dir, "gone"))], [true, false]);
  await assert.rejects(read(path.join(dir, "gone")), /ENOENT/);
  await assert.rejects(list(path.join(dir, "gone")), /ENOENT/);
  await assert.rejects(stat(path.join(dir, "gone"), { resolve: true }), /ENOENT/);
});

test("timers run, survive one that throws, and stop with their copy of the plugin", async () => {
  let ticks = 0;
  let late = false;
  s.host.clock.every(5, () => {
    ticks++;
    throw new Error("a tick failed");
  });
  s.host.clock.after(5, () => (late = true)).cancel();
  await until("three ticks", () => ticks >= 3);
  s.close();
  const seen = ticks;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(ticks, seen);
  assert.equal(late, false);
  const log = path.join(dir, ".config", "opencode", "factory-loop", "opencode.log");
  await until("the log", () => fs.existsSync(log));
  // once, however often it failed
  assert.match(fs.readFileSync(log, "utf8"), /^\S+ a timer failed: a tick failed\n$/);
});

test("closing a copy of the plugin ends the commands it still runs", async () => {
  const pid = path.join(dir, "pid");
  const run = s.host.process.run(["sh", "-c", `echo $$ > ${pid}; sleep 30`]);
  await until("the command", () => fs.existsSync(pid) && fs.readFileSync(pid, "utf8") !== "");
  s.close();
  assert.equal((await run).exitCode, 143);
});

test("the settings folder is OpenCode's own", async () => {
  assert.equal(await s.host.session.configDir(), `${dir}/.config/opencode`);
  setEnv("XDG_CONFIG_HOME", "/etc//conf/");
  assert.equal(await s.host.session.configDir(), "/etc/conf/opencode");
});

test("state is kept for every copy of the plugin, by its id, and for this factory alone", async () => {
  const slot = plugin("/repos/slot");
  await s.host.state.set("agents", { step: "build", gone: undefined }, "ses_1");
  assert.deepEqual(await slot.host.state.get("agents", "ses_1"), { step: "build" });
  assert.equal(await slot.host.state.get("agents", "ses_2"), undefined);
  assert.equal(await slot.host.state.get("agents"), undefined);
  const other = plugin();
  other.ctx.options.main = "/repos/other";
  assert.equal(await other.host.state.get("agents", "ses_1"), undefined);
  await slot.host.state.set("agents", undefined, "ses_1");
  assert.equal(await s.host.state.get("agents", "ses_1"), undefined);
});

test("the main conversation has one id: chosen by the main checkout's copy, and kept", async () => {
  const slot = plugin("/repos/slot");
  await assert.rejects(slot.host.session.id(), /no main conversation yet/);
  const [a, b] = await Promise.all([s.host.session.id(), load.shared(s.ctx, "/plugins/factory-loop-workspace").host.session.id()]);
  assert.match(a, /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  assert.equal(b, a);
  assert.equal(await slot.host.session.id(), a);
  // a copy that is loaded later, as after a restart
  assert.equal(await plugin().host.session.id(), a);
});

test("ids sort as OpenCode's own do: messages by their time, sessions the other way round", async () => {
  const messages = Array.from({ length: 50 }, () => load.newId("msg"));
  const sessions = Array.from({ length: 50 }, () => load.newId("ses"));
  assert.deepEqual([...messages].sort(), messages);
  assert.deepEqual([...sessions].sort().reverse(), sessions);
  assert.equal(new Set([...messages, ...sessions]).size, 100);
});
