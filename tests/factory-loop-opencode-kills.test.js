"use strict";

// The whole factory loop on a real OpenCode server that is killed (cbundy/dev-system#1410): one issue goes from the
// queue to its pull request while the server dies by SIGKILL at each point where work could be lost or done twice,
// and with agents at work. The loop, its plugin and OpenCode are the real ones, and so are git, the slots and the
// answers' checks; the model plays a script, and GitHub, the event store and the pool are stand-ins that write down
// what they are asked (plugins/factory-loop-opencode/tests/world.ts).
//
// A machine without the pinned OpenCode skips this and says so; in CI it is installed first.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const TESTS = path.join(__dirname, "..", "plugins", "factory-loop-opencode", "tests");
const harness = import(path.join(TESTS, "harness.ts"));
const world = import(path.join(TESTS, "world.ts"));

const BRIEF = ["## Design brief (designer, 2026-12-24)", "Add steps.txt.", "## Rollout", "merge", "## Observability", "none - no new decision", "## Compatibility", "none - no schema, event or reader change", ""].join("\n\n");

// KILLS: where the server dies, in the order that the work gets there (plugins/factory-loop-opencode/tests/whole).
const KILLS = [
  // the main conversation's wake: written down and not sent; sent and not known to be; answered through the loop's
  // tool, of which it never hears
  { call: "session.prompt", when: "before", match: "TASK release" },
  { call: "session.prompt", when: "after", match: "TASK release" },
  { call: "tool.factory_answer", when: "after", match: "hold" },
  // the designer: written down and not started; its session made, and no prompt in it; its prompt sent, and not
  // known to be
  { call: "storage.set", when: "after", match: "agent:.*factory-loop:designer-v2" },
  { call: "session.create", when: "after", match: "design-5" },
  { call: "session.prompt", when: "after", match: "factory loop's designer" },
  // its answer recorded, of which it never hears; its end told to the loop, and not noted
  { call: "tool.factory_step_answer", when: "after", match: "brief" },
  { call: "storage.set", when: "before", match: 'designer-v2.*"told":[1-9]' },
];

const isRunning = (pid) => {
  try {
    return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch {
    return false;
  }
};

const count = (list) => Object.fromEntries([...new Set(list)].sort().map((x) => [x, list.filter((y) => y === x).length]));

test("the server is killed at every point between two things, and with agents at work: nothing is lost or done twice", { timeout: 330_000 }, async (t) => {
  const { MODELS, missing, sleep, withOpenCode } = await harness;
  const { worldIn, DEVICE, RELEASE } = await world;
  const why = await missing();
  if (why !== null) {
    console.log(`note: the factory loop on a killed OpenCode server: not run, ${why}`);
    return t.skip(why);
  }
  await withOpenCode(async (h) => {
    const models = Object.fromEntries(["designer", "builder", "fixer", "reviewer", "triage", "intake"].map((role) => [`${role}Model`, MODELS.default]));
    const w = worldIn(path.join(h.dir, "world"), {
      queue: [5],
      issues: { 5: { title: "The work" } },
      milestone: RELEASE.ready,
      config: { mode: "act", passEvery: "5s", queueEvery: "5s", ...models },
    });
    const kills = path.join(h.dir, "kills.json");
    fs.writeFileSync(kills, JSON.stringify(KILLS));

    // the agents. A call that a kill cut off comes back as an error, and they make it again, as a model would
    const wasCut = (result) => result !== undefined && !/^(Recorded|ok|noted|head=|first|second)/m.test(result) && /interrupt|abort|cancel|restart/i.test(result);
    const steps = {
      designer: [{ call: "factory_step_answer", input: { kind: "brief", brief: BRIEF } }],
      builder: [
        { call: "shell", input: { command: "echo first >> steps.txt && echo first" } },
        { call: "shell", input: { command: `touch ${h.dir}/building && sleep 3 && echo second >> steps.txt && echo second` } },
        { call: "shell", input: { command: "git add -A && git commit -qm 'Add steps.txt' && git push -q origin HEAD:issue-5 && echo head=$(git rev-parse HEAD)" } },
        (last) => ({ call: "factory_step_answer", input: { result: "built", head: /head=(\w+)/.exec(last)[1], title: "Add steps.txt", summary: "Adds steps.txt.", evidence: null } }),
      ],
      reviewer: [{ call: "factory_step_answer", input: { verdict: "approve", findings: [], summary: "It adds steps.txt, as the brief says.", bump: "patch" } }],
    };
    const seen = [];
    const model = await h.model((turn) => {
      const first = turn.user[0];
      const wake = turn.user.findLast((text) => /^TASK release id=/m.test(text));
      const done = turn.toolResults.filter((r) => !wasCut(r));
      const last = turn.toolResults.at(-1);
      seen.push({ who: /factory loop's (\w+)/.exec(first)?.[1] ?? "main", last });
      if (wake !== undefined && done.length === 0) return { call: "factory_answer", input: { id: /id=(\S+)/.exec(wake)[1], decision: "hold" } };
      if (wake !== undefined) {
        // the loop would ask again in the next hour, which may come at any moment
        w.set({ milestone: RELEASE.none });
        return { say: "It is answered." };
      }
      const step = steps[/factory loop's (\w+)/.exec(first)?.[1]]?.[done.length];
      return step === undefined ? { say: "done" } : typeof step === "function" ? step(last) : step;
    });

    const options = { cwd: w.main, model, env: { ...w.env, OPENCODE_DISABLE_PROJECT_CONFIG: "1" }, plugins: [{ package: path.join(TESTS, "whole"), options: { main: w.main, mainModel: MODELS.default, kills } }] };
    let server;
    let starts = 0;
    const start = async () => {
      starts++;
      server = await h.serve({ ...options, ...(server === undefined ? {} : { again: server }) });
      const folder = path.join(server.home, ".config", "opencode", "factory-loop");
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "config.json"), JSON.stringify(w.config));
      // a kill may come while it loads
      await server.wake(w.main).catch((err) => assert.equal(isRunning(server.pid), false, err.message));
    };
    const events = (type) => w.calls().filter((c) => c.program === "fabriek-event" && c.args[1] === type).map((c) => JSON.parse(c.args[c.args.indexOf("--data") + 1]));
    const done = (step) => events("loop_entry").some((e) => e.kind === "agent-step" && e.status === "done" && e.key.includes(`/${step}/`));

    await start();
    let isKilled = false;
    while (!done("review")) {
      await sleep(100);
      // and once more, from the outside, while the builder is halfway through a command
      if (!isKilled && fs.existsSync(path.join(h.dir, "building"))) {
        isKilled = true;
        await sleep(500);
        await server.stop("SIGKILL");
      }
      if (!isRunning(server.pid)) await start();
    }

    assert.deepEqual(JSON.parse(fs.readFileSync(kills, "utf8")), [], "every kill came");
    assert.equal(starts, KILLS.length + 2);

    // one conversation, and one agent for each step, each asked once
    const sessions = await server.api("GET", "/api/session?limit=100");
    const agents = sessions.filter((s) => s.agent !== "factory");
    assert.deepEqual(count(agents.map((s) => `${s.agent} ${s.title}`)), { "builder build-5-s3-a1": 1, "designer-v2 design-5-s2-a1": 1, "reviewer review-5-s4-a1": 1 });
    assert.equal(sessions.length, agents.length + 1);
    for (const s of agents) {
      assert.equal(s.outcome, "succeeded");
      const asked = (await server.messages(s.id)).filter((m) => m.type === "user");
      assert.equal(asked.length, 1, `${s.title} was sent: ${asked.map((m) => m.text.slice(0, 80)).join(" | ")}`);
    }
    const wakes = (await server.messages(sessions.find((s) => s.agent === "factory").id)).filter((m) => m.type === "user" && m.text.includes("TASK release"));
    assert.equal(wakes.length, 1, wakes.map((m) => m.text).join(" | "));

    // the loop took each answer once: nothing was lost, and no step had a second attempt. (Its event log may miss a
    // start: one that it had saved and not logged yet when it died)
    const entries = events("loop_entry").filter((e) => ["agent-step", "task"].includes(e.kind));
    const named = (e) => (e.kind === "task" ? "wake" : /\/(design|build|review)\//.exec(e.key)[1]);
    assert.deepEqual(count(entries.filter((e) => e.status !== "running").map((e) => `${named(e)} ${e.status}`)), { "build done": 1, "design done": 1, "review done": 1, "wake done": 1 });
    assert.equal(new Set(entries.map((e) => e.key)).size, 4);
    for (const n of Object.values(count(entries.map((e) => `${e.key} ${e.status}`)))) assert.equal(n, 1);

    // and what came of it is there once
    assert.deepEqual(w.comments().filter((c) => c.issue === 5 && c.body.includes("## Design brief")).length, 1);
    assert.deepEqual(w.prs().map((p) => p.branch), ["issue-5"]);
    assert.equal(w.calls().filter((c) => c.program === "fabriek-claim" && c.args[0] === "5").length, 1);
    assert.equal(w.git(w.origin, "log", "--format=%s", "main..issue-5"), "Add steps.txt");
    assert.equal(w.git(w.origin, "show", "issue-5:steps.txt"), "first\nsecond");
    assert.equal(events("transition").filter((e) => e.device !== undefined && e.device !== DEVICE).length, 0);
  }, 300_000);
});
