"use strict";

// When an agent of the factory loop's is done on OpenCode (cbundy/dev-system#1410, sessions.ts and workers.ts in
// plugins/factory-loop-opencode): not while a helper or a command that it left running can still wake it, however
// its own turn ended, and not twice. An agent that the loop takes for done too early works on beside the next
// attempt, in the same folder. The loop's adapter and the OpenCode server are the real ones, and the agents play
// scripts (plugins/factory-loop-opencode/tests/rig.ts).
//
// A machine without the pinned OpenCode skips what needs the server and says so; in CI it is installed first.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { register } = require("node:module");
const fs = require("node:fs");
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
const ENGINE = path.join(PLUGIN, "..", "factory-loop", "tests", "engine", "suite.ts");

// onServer: runs `check` with the loop's adapter on a server. service: whether that one takes the work of its
// agents up again by itself after a restart (`opencode serve --service`).
async function onServer(t, service, check) {
  const { missing, withOpenCode } = await import(path.join(PLUGIN, "tests", "harness.ts"));
  const why = await missing();
  if (why !== null) {
    console.log(`note: when an agent on OpenCode is done: not run, ${why}`);
    return t.skip(why);
  }
  const { loopRig } = await import(path.join(PLUGIN, "tests", "rig.ts"));
  const suite = await import(ENGINE);
  await withOpenCode(async (h) => {
    let server;
    const e = await loopRig({ ...h, serve: async (o) => (server = await h.serve({ ...o, service })) }, path.join(PLUGIN, "loop.ts"));
    const ends = (id) => e.heard.filter((x) => x.kind === "ended" && x.agentId === id);
    await check({
      ...suite,
      e,
      server: () => server,
      isThere: (name) => fs.existsSync(path.join(e.slot, name)),
      start: async (name, moves) => {
        const { agentId, deny } = await e.host().agent.spawn({ type: "factory-loop:builder", prompt: `${e.script({ name, moves })}\nDo it.`, description: name, name, cwd: e.slot });
        assert.ok(agentId, deny);
        return agentId;
      },
      status: async (id) => (await e.host().agent.list()).find((a) => a.id === id).status,
      ends: (id) => ends(id).map((x) => [x.reason, x.reason === "answer" ? x.answer : ""]),
      ended: (id) => suite.until(`the end of ${id}`, () => ends(id)[0], 60_000),
    });
  });
}

const say = (text) => ({ do: "say", text });
const helper = (name, command) => ({ do: "helper", script: { name, moves: [{ do: "command", command }, say("helped")] } });

test("an agent whose turn fails or is cut off is not done while a helper or a command of its own can still wake it", { timeout: 150_000 }, async (t) => {
  await onServer(t, true, async ({ e, server, isThere, start, status, ends, ended, sh, until, pause }) => {
    // what brings an agent back: each writes a file, named after the agent, once it is done. That takes long enough for
    // all of them to be cut off before it, also on a slow machine
    const wakers = {
      helper: (name) => helper(`${name}-helper`, sh.late(`${name}.txt`, 10)),
      command: (name) => ({ do: "leave", command: sh.late(`${name}.txt`, 10) }),
    };
    const agents = {};
    for (const [what, waker] of Object.entries(wakers)) {
      agents[`fails-${what}`] = await start(`fails-${what}`, [waker(`fails-${what}`), { do: "fail" }, say("all done")]);
      agents[`cut-${what}`] = await start(`cut-${what}`, [waker(`cut-${what}`), { do: "command", command: sh.busy(`cut-${what}-begun.txt`, 60) }, say("all done")]);
    }
    // the loop stops this one, so that it is done at once, and stays stopped when its command wakes it
    const stopped = await start("stopped", [wakers.command("stopped"), { do: "command", command: sh.busy("stopped-begun.txt", 60) }, { do: "hang" }]);
    for (const what of Object.keys(wakers)) {
      await until(`cut-${what} at work`, () => isThere(`cut-${what}-begun.txt`));
      await e.interrupt(agents[`cut-${what}`]);
    }
    await until("the one to stop at work", () => isThere("stopped-begun.txt"));
    assert.deepEqual(await e.host().agent.stop(stopped), { stopped: true });
    await ended(stopped);
    assert.equal(isThere("stopped.txt"), false, "the end of the stopped agent waited for its command");
    const stoppedAt = (await server().session(stopped)).time.idle;

    for (const [name, id] of Object.entries(agents)) {
      await until(`the end of the first turn of ${name}`, async () => ["failed", "interrupted"].includes((await server().session(id)).outcome) || isThere(`${name}.txt`));
      const [now, told] = [await status(id), ends(id)];
      if (!isThere(`${name}.txt`)) assert.deepEqual([["running", "waiting"].includes(now), told], [true, []], `${name} is ${now} while its own work still runs`);
    }
    for (const [name, id] of Object.entries(agents)) {
      await ended(id);
      assert.ok(isThere(`${name}.txt`), `the loop was told that ${name} is done while its own work still ran`);
    }
    await until("the stopped agent to be stopped once more", async () => {
      const { outcome, time } = await server().session(stopped);
      return time.busy > stoppedAt && time.idle >= time.busy && outcome === "interrupted";
    });
    await pause(1_200);
    for (const [name, id] of Object.entries(agents)) assert.deepEqual(ends(id), [["answer", "all done"]], name);
    assert.deepEqual([ends(stopped), await status(stopped)], [[["aborted", ""]], "killed"]);

    // all that was paid for is counted, also what a person has an agent do that was done
    const isCounted = async (when) => {
      const { cost } = await e.host().session.usage();
      assert.ok(Math.abs(cost.usd - e.spent()) < 1e-9, `${when}: $${cost.usd} is counted, and $${e.spent()} was charged`);
    };
    await isCounted("all are done");
    const [id, before] = [agents["fails-helper"], e.spent()];
    await server().api("POST", `/api/session/${id}/prompt`, { text: "And one more thing." });
    await until("the answer to a person", async () => {
      const { time } = await server().session(id);
      return e.spent() > before && time.idle >= time.busy;
    });
    await isCounted("a person had one work again");
    assert.equal(ends(id).length, 1);
  });
});

test("on a server that takes no work up again, an agent whose helper or command died with it hears so once, and is done once", { timeout: 150_000 }, async (t) => {
  await onServer(t, false, async ({ e, isThere, start, ends, ended, sh, until, pause }) => {
    const { CARRY_ON } = await import(path.join(PLUGIN, "sessions.ts"));
    const moves = {
      waits: [helper("waits-helper", sh.busy("waits.txt", 300)), say("I wait for it"), say("all done")],
      fails: [helper("fails-helper", sh.busy("fails.txt", 300)), { do: "fail" }, say("all done")],
      leaves: [{ do: "leave", command: sh.busy("leaves.txt", 300) }, { do: "fail" }, say("all done")],
      "fails-again": [{ do: "leave", command: sh.busy("fails-again.txt", 300) }, { do: "fail" }, { do: "fail" }, say("never")],
    };
    const agents = {};
    for (const [name, m] of Object.entries(moves)) agents[name] = await start(name, m);
    for (const name of Object.keys(moves)) await until(`what ${name} left running`, () => isThere(`${name}.txt`));
    await pause(1_000);
    assert.deepEqual(Object.values(agents).map(ends), [[], [], [], []]);
    assert.equal(await e.restart("kill"), null);

    for (const id of Object.values(agents)) await ended(id);
    // long enough for one that still counted as cut off to hear so again
    await pause(12_000);
    for (const [name, id] of Object.entries(agents)) {
      assert.deepEqual(ends(id), [name === "fails-again" ? ["error", ""] : ["answer", "all done"]], name);
      const told = await e.told(name);
      assert.equal(told.filter((text) => text === CARRY_ON).length, 1, `${name} was told: ${told.join(" | ")}`);
    }
  });
});

test("the loop hears of a turn of the main conversation before it is told of a call that was made in it", { timeout: 150_000 }, async (t) => {
  // the model calls at once, as a quick one may: the adapter looks for the turn twice a second
  const NAMES = ["a", "b", "c", "d", "e", "f"];
  await onServer(t, true, async ({ e, until }) => {
    const script = e.script({ name: "wakes", moves: NAMES.flatMap((name) => [{ do: "tool", name: "answer", input: { choice: name } }, say("answered")]) });
    for (const name of NAMES) {
      assert.equal((await e.host().prompt.submit({ text: `${script}\nTurn ${name}.` })).drop, undefined);
      await until(`the end of turn ${name}`, () => e.heard.filter((h) => h.kind === "ended").length > NAMES.indexOf(name));
    }
    const heard = e.heard.map((h) => (h.kind === "turn" ? `turn ${/Turn (\w)/.exec(h.text)[1]}` : h.kind === "tool" ? `call ${h.input.choice}` : h.kind));
    assert.deepEqual(heard, NAMES.flatMap((name) => [`turn ${name}`, `call ${name}`, "ended"]));
    assert.ok(e.heard.every((h) => h.kind !== "tool" || h.ok));
  });
});

test("a turn that was seen at work only once does not make the next one count as cut off", async (t) => {
  const { QUIET_MS, works } = await import(path.join(PLUGIN, "sessions.ts"));
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  // nothing runs it whenever it is looked at, so that a wait for it is over at once
  const workOf = works({ session: { wait: async () => {} } });
  const look = async (busy) => {
    const work = await workOf({ id: "ses_main", time: { busy } });
    await new Promise((r) => setImmediate(r));
    return work;
  };
  assert.equal(await look(Date.now()), "working");
  // it ended, and nobody looked at it again before the next one
  t.mock.timers.tick(QUIET_MS + 1_000);
  const next = Date.now();
  assert.equal(await look(next), "working");
  t.mock.timers.tick(QUIET_MS);
  assert.equal(await look(next), "working");
  t.mock.timers.tick(1_000);
  assert.equal(await look(next), "cut");
});
