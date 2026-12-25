"use strict";

// The factory as it runs on OpenCode (cbundy/dev-system#1411): its plugin loaded from its own folder, with the loop
// and the slot rules together, into a real OpenCode server. One issue goes from ready through its design, a build
// whose gate fails once, the review and its pull request to the merge; a second time the server is killed in the
// middle of that, and it ends the same; and with the slot rules broken no agent works. The model plays a script, and GitHub,
// the event store and the pool are stand-ins that write down what they are asked
// (plugins/factory-loop-opencode/tests/world.ts); git, the slots, the gate and the helper are real.
//
// A machine without the pinned OpenCode skips this and says so; in CI it is installed first.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PLUGINS = path.join(__dirname, "..", "plugins");
const TESTS = path.join(PLUGINS, "factory-loop-opencode", "tests");
const harness = import(path.join(TESTS, "harness.ts"));
const world = import(path.join(TESTS, "world.ts"));

const BRIEF = ["## Design brief (designer, 2026-12-24)", "Add steps.txt.", "## Rollout", "merge", "## Observability", "none - no new decision", "## Compatibility", "none - no schema, event or reader change", ""].join("\n\n");

// onServer: a test that needs the pinned OpenCode.
function onServer(what, ms, run) {
  test(what, { timeout: ms + 20_000 }, async (t) => {
    const why = await (await harness).missing();
    if (why === null) return (await harness).withOpenCode(run, ms);
    console.log(`note: ${what}: did not run, ${why}`);
    t.skip(why);
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// the first gate comes after some 70 s on a machine with nothing else to do
async function until(what, look, ms = 180_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const found = await look();
    if (found) return found;
  }
  assert.fail(`it never came: ${what}`);
}
const at = (folder) => `location%5Bdirectory%5D=${encodeURIComponent(folder)}`;
const linesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "") : []);

const PUSH = "git add -A && git commit -qm 'Add steps.txt' && git push -q origin HEAD:issue-5; echo head=$(git rev-parse HEAD)";
const answer = (t) => ({ call: "factory_step_answer", input: { result: "built", head: /head=(\w+)/.exec(t.toolResults.at(-1))[1], title: "Add steps.txt", summary: "Adds steps.txt.", evidence: null } });

// factory: a machine of its own with the factory's settings, one issue that is ready and the scripted agents. The
// gate of a build wants checked.txt, which the builder adds once it has heard so. The gate and the helper take long
// enough for a server to be killed in them.
// plugins: where the plugin's folder is loaded from; merges: whether GitHub lets a pull request be merged.
async function factory(h, name, { plugins = PLUGINS, merges = false } = {}) {
  const { MODELS } = await harness;
  const { RELEASE, worldIn } = await world;
  const dir = path.join(h.dir, name);
  const at = (file) => path.join(dir, file);
  fs.mkdirSync(dir);
  const models = Object.fromEntries(["designer", "builder", "fixer", "reviewer", "triage", "intake"].map((role) => [`${role}Model`, MODELS.default]));
  const gateCommands = [`echo ran >> '${at("gates")}'; sleep 2; test -f checked.txt || { echo 'checked.txt is missing'; exit 3; }`];
  const w = worldIn(at("world"), { queue: [5], issues: { 5: { title: "The work" } }, milestone: RELEASE.ready, merges, config: { mode: "act", passEvery: "5s", queueEvery: "5s", gateCommands, ...models } });

  // what each agent does, one call after the other; a helper's session is asked for by the builder's words
  const steps = {
    designer: [{ call: "factory_step_answer", input: { kind: "brief", brief: BRIEF } }],
    builder: [
      { call: "write", input: { path: path.join(w.main, "outside.txt"), content: "mine\n" } },
      { call: "subagent", input: { agent: "helper", description: "writes", prompt: "help: write steps.txt" } },
      // OpenCode lets it end its turn while its helper works, and wakes it with what that said
      (t) => (/<background-result/.test(t.user.at(-1)) ? { call: "shell", input: { command: PUSH } } : { say: "I wait for my helper." }),
      answer,
      (t) => (/checked\.txt is missing/.test(t.user.at(-1)) ? { call: "shell", input: { command: `echo yes > checked.txt; ${PUSH}` } } : { say: "It is built." }),
      answer,
    ],
    reviewer: [{ call: "factory_step_answer", input: { verdict: "approve", findings: [], summary: "It adds steps.txt, as the brief says.", bump: "patch" } }],
    helper: [{ call: "shell", input: { command: "sleep 3; echo first > steps.txt" } }],
  };
  // asked: whose turn it was, for each question that the model was asked
  const asked = [];
  const model = await h.model((t) => {
    const who = /factory loop's (\w+)/.exec(t.user[0])?.[1] ?? (/^help:/m.test(t.user[0]) ? "helper" : "main");
    asked.push(who);
    if (who === "main") {
      const wake = t.user.findLast((text) => /^TASK release id=/m.test(text));
      if (wake !== undefined && t.toolResults.length === 0) return { call: "factory_answer", input: { id: /id=(\S+)/.exec(wake)[1], decision: "hold" } };
      // the loop would ask again in the next hour, which may come at any moment
      if (wake !== undefined) w.set({ milestone: RELEASE.none });
      return { say: "ok" };
    }
    // a call that the server's end cut off is made again, as a model would
    const step = steps[who][t.toolResults.filter((r) => !r.includes('"type":"aborted"')).length];
    return step === undefined ? { say: "done" } : typeof step === "function" ? step(t) : step;
  });

  const f = { w, asked, server: undefined };
  const config = () => path.join(f.server.home, ".config", "opencode", "factory-loop");
  // start: the server, for the first time or again; it says why its plugin did not load
  f.start = async () => {
    const again = f.server;
    f.server = await h.serve({ cwd: w.main, model, env: { ...w.env, OPENCODE_DISABLE_PROJECT_CONFIG: "1" }, plugins: [{ package: path.join(plugins, "factory-loop-opencode"), options: { main: w.main, mainModel: MODELS.default } }], ...(again === undefined ? {} : { again }) });
    fs.mkdirSync(config(), { recursive: true });
    fs.writeFileSync(path.join(config(), "config.json"), JSON.stringify(w.config));
    return f.server.wake(w.main).then(() => null, (err) => err.message);
  };
  f.gates = () => linesOf(at("gates")).length;
  f.sessions = () => f.server.api("GET", "/api/session?limit=100");
  f.entries = () => w.calls().filter((c) => c.program === "fabriek-event" && c.args[1] === "loop_entry").map((c) => JSON.parse(c.args[c.args.indexOf("--data") + 1])).filter((e) => ["agent-step", "task"].includes(e.kind));
  f.isDone = (step) => f.entries().some((e) => e.status === "done" && e.key.includes(`/${step}/`));
  // isOver: the issue is closed, and its slot is given back
  f.isOver = () => w.calls().some((c) => c.program === "treehouse" && c.args[0] === "return");
  f.companion = () => linesOf(path.join(config(), "acme__widgets", "companion.jsonl")).map((l) => JSON.parse(l));
  return f;
}

const count = (list) => Object.fromEntries([...new Set(list)].sort().map((x) => [x, list.filter((y) => y === x).length]));

// whatCameOfIt: all that a run leaves behind, once its review is done.
async function whatCameOfIt(f) {
  const { w } = f;
  const { DEVICE } = await world;
  const sessions = await f.sessions();
  const conversation = await f.server.messages(sessions.find((s) => s.agent === "factory").id);
  const calls = conversation.flatMap((m) => (m.type === "assistant" ? m.content : [])).filter((p) => p.type === "tool");
  const entries = f.entries();
  // the event log may miss a start: one that the loop had saved and not logged yet when it died
  for (const [entry, times] of Object.entries(count(entries.map((e) => `${e.key} ${e.status}`)))) assert.equal(times, 1, entry);
  const start = w.git(w.origin, "rev-list", "--max-parents=0", "main");
  const named = (e) => (e.kind === "task" ? "wake" : /\/(design|build|review)\//.exec(e.key)[1]);
  assert.equal(w.calls().filter((c) => c.args.includes("--device") && c.args[c.args.indexOf("--device") + 1] !== DEVICE).length, 0);
  return {
    sessions: count(sessions.map((s) => `${s.agent}${/^\w+-5-/.test(s.title) ? ` ${s.title}` : ""}: ${s.outcome}`)),
    wakes: conversation.filter((m) => m.type === "user" && m.text.includes("TASK release")).length,
    answers: calls.map((p) => (p.state.content ?? []).map((c) => c.text.replace(/: \S+/, "")).join("")),
    ended: count(entries.filter((e) => e.status !== "running").map((e) => `${named(e)} ${e.status}`)),
    steps: new Set(entries.map((e) => e.key)).size,
    rules: count(f.companion().map((l) => l.cause).filter((c) => c !== "gate-start")),
    outside: fs.existsSync(path.join(w.main, "outside.txt")),
    claims: w.calls().filter((c) => c.program === "fabriek-claim" && c.args[0] === "5").length,
    comments: w.comments().map((c) => [c.issue, c.body.split("\n")[0]]),
    prs: w.prs().map((p) => [p.branch, p.title, p.body.includes("Closes #5")]),
    commits: w.git(w.origin, "log", "--format=%s", "issue-5", "--not", start).split("\n"),
    merged: w.git(w.origin, "log", "--format=%s", "main", "--not", start),
    files: w.git(w.origin, "diff", "--name-only", start, w.merged().length > 0 ? "main" : "issue-5").split("\n"),
  };
}

// OUTCOME: what one run of the issue leaves behind, however often the server died in it.
const OUTCOME = {
  sessions: { "builder build-5-s3-a1: succeeded": 1, "designer-v2 design-5-s2-a1: succeeded": 1, "factory: succeeded": 1, "helper: succeeded": 1, "reviewer review-5-s4-a1: succeeded": 1 },
  wakes: 1,
  answers: ["Recorded hold. No ANSWER block is needed."],
  ended: { "build done": 1, "design done": 1, "review done": 1, "wake done": 1 },
  steps: 4,
  // the write outside its slot was refused, and its gate sent it back once
  rules: { "gate-fail": 1, "gate-pass": 1, "guard:write": 1 },
  outside: false,
  claims: 1,
  comments: [[5, "## Design brief (designer, 2026-12-24)"]],
  prs: [["issue-5", "Add steps.txt", true]],
  commits: ["Add steps.txt", "Add steps.txt"],
  merged: "",
  files: ["checked.txt", "steps.txt"],
};

onServer("one issue goes from ready to its merge, and ends just the same when the server is killed in the middle", 420_000, async (h) => {
  const [calm, killed] = await Promise.all(["calm", "killed"].map((name) => factory(h, name, { merges: true })));
  const run = async (f, kills) => {
    assert.equal(await f.start(), null);
    for (const [what, isDue] of kills) {
      await until(what, isDue);
      // the helper's command has begun by then
      await sleep(500);
      await f.server.stop("SIGKILL");
      assert.equal(await f.start(), null);
    }
    await until("the end of the issue", f.isOver, 240_000);
    return whatCameOfIt(f);
  };
  const [once, again] = await Promise.all([
    run(calm, []),
    run(killed, [["the helper at work", () => killed.asked.includes("helper")], ["the gate", () => killed.gates() > 0]]),
  ]);
  const merged = { ...OUTCOME, merged: "Add steps.txt (#900)" };
  assert.deepEqual(once, merged);
  assert.deepEqual(again, merged);
  // the gate that was cut off is run once more
  assert.deepEqual([calm.gates(), killed.gates()], [2, 3]);
});

onServer("without the slot rules no agent starts, and one that was at work does nothing until they are back", 420_000, async (h) => {
  // broken: a copy of the plugins, whose rules load no more once one of the files they read is gone
  const broken = (name) => {
    const plugins = path.join(h.dir, `plugins-${name}`);
    fs.cpSync(PLUGINS, plugins, { recursive: true });
    const file = path.join(plugins, "fabriek", "hooks", "hooks.json");
    const text = fs.readFileSync(file);
    return { plugins, breakIt: () => fs.rmSync(file), mend: () => fs.writeFileSync(file, text) };
  };
  const OURS = /^(builder|designer-v2|factory|fixer|helper|intake|releaser|reviewer|triage)$/;
  // hasNothing: what OpenCode makes of the plugin there: no agent of the factory's
  const hasNothing = async (f, folder) => {
    const mine = (await f.server.plugins(folder)).filter((p) => p.id === "factory-loop");
    assert.deepEqual(mine.map((p) => p.state.status), ["failed"]);
    assert.deepEqual((await f.server.api("GET", `/api/agent?${at(folder)}`)).filter((a) => OURS.test(a.id)), []);
  };
  await Promise.all([
    (async () => {
      const { plugins, breakIt } = broken("first");
      breakIt();
      const f = await factory(h, "first", { plugins });
      assert.match(await f.start(), /hooks\.json/);
      await hasNothing(f, f.w.main);
      // longer than the loop would take to claim the issue and to wake its conversation
      await sleep(20_000);
      assert.deepEqual([f.asked, f.w.calls(), await f.sessions()], [[], [], []]);
    })(),
    (async () => {
      const { plugins, breakIt, mend } = broken("later");
      const f = await factory(h, "later", { plugins });
      assert.equal(await f.start(), null);
      await until("the gate", () => f.gates() > 0);
      await f.server.stop("SIGKILL");
      breakIt();
      const [asked, gates] = [f.asked.length, f.gates()];
      assert.match(await f.start(), /hooks\.json/);
      const builder = (await f.sessions()).find((s) => s.agent === "builder");
      // OpenCode takes the work of its sessions up again by itself, and finds no agent for this one
      await until("the end of its turn", async () => (await f.server.session(builder.id)).outcome === "failed");
      await hasNothing(f, builder.location.directory);
      await sleep(12_000);
      assert.deepEqual([f.asked.length, f.gates(), f.isDone("build")], [asked, gates, false]);

      await f.server.stop();
      mend();
      assert.equal(await f.start(), null);
      await until("the end of the review", () => f.isDone("review"), 150_000);
      assert.deepEqual(await whatCameOfIt(f), OUTCOME);
    })(),
  ]);
});
