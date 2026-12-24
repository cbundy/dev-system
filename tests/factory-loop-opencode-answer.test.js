"use strict";

// The tool that an agent of the factory records its answer with on OpenCode (cbundy/dev-system#1410,
// plugins/factory-loop-opencode/answer.ts). It is the answer script (tests/factory-loop-answer.test.js) in another
// place, over the same code: every case of the shared table must come out here as it does there, down to the file.
// That an agent's call reaches it in a real server is what tests/factory-loop-opencode-kills.test.js shows.
const { test, before, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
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

const LOOP = path.join(__dirname, "..", "plugins", "factory-loop");
const OPENCODE = path.join(__dirname, "..", "plugins", "factory-loop-opencode");
const MAIN = "/repos/main";
const AGENT = "ses_agent";

// GH: every commit, issue and PR is there but these, and PR 913 is the table's merged one. SEEN gets each call.
const GH = `#!/bin/sh
echo "$*" >> "$SEEN"
case "$*" in
  *deadbee*) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
  "pr view 913 "*) echo '{"state":"MERGED","mergedAt":"2026-01-01T00:00:00Z"}' ;;
  "pr view "*) echo '{"state":"OPEN","mergedAt":null}' ;;
  "release view"*) echo '{"tagName":"v1.0.0"}' ;;
  *compare*) echo behind ;;
  *) echo main ;;
esac
`;
const READ = `#!/bin/sh
echo '{"issue":{"body":"Do the thing."},"comments":[]}'
`;

let load;
let dir;
let storage;
const env = { ...process.env };

before(async () => {
  load = {
    ...(await import(path.join(OPENCODE, "answer.ts"))),
    ...(await import(path.join(OPENCODE, "workers.ts"))),
    ...(await import(path.join(LOOP, "tests", "answer-cases.mjs"))),
    contract: await import(path.join(LOOP, "hooks", "contract.mjs")),
  };
});
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-answer-"));
  storage = new Map();
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "gh"), GH, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "fabriek-issue-read"), READ, { mode: 0o755 });
  delete process.env.XDG_CONFIG_HOME;
  Object.assign(process.env, { HOME: dir, PATH: `${bin}:${env.PATH}`, SEEN: path.join(dir, "gh.log") });
});
afterEach(() => {
  for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
  Object.assign(process.env, env);
  fs.rmSync(dir, { recursive: true, force: true });
});

// tool: the tool as OpenCode is given it, in a folder that is not the main checkout.
async function tool() {
  const ctx = {
    location: { directory: "/pool/1/repo" },
    options: { main: MAIN },
    storage: { get: async (key) => storage.get(key) },
    tool: { transform: async (edit) => edit({ add: (t) => (ctx.offered = t) }) },
  };
  await load.offerStepAnswer(ctx);
  return ctx.offered;
}

// issue: the loop's own file for an answer to `job`, and the record of the agent that is to give it.
let seq = 0;
function issue(job, more = {}) {
  const answers = path.join(dir, ".config", "opencode", "factory-loop", job.repo.replace("/", "__"), "answers");
  fs.mkdirSync(answers, { recursive: true });
  const file = path.join(answers, `step.a1.${++seq}.answer.json`);
  fs.writeFileSync(load.contract.jobPathOf(file), load.contract.jobText(job));
  storage.set(load.workerKey({ options: { main: MAIN } }, AGENT), { id: AGENT, answerFile: file, ...more });
  return file;
}
const give = async (input, sessionID = AGENT) => (await tool()).execute(input, { sessionID });

const problemsOf = (err) => err.message.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2));
const VALID = { verdict: "approve", findings: [], summary: "it does what the brief asks", bump: "patch" };

test("every case of the shared table: recorded as the script records it, or refused with exactly its problems", async () => {
  assert.ok(load.CASES.length >= 10);
  for (const c of load.CASES) {
    const job = load.JOBS[c.job];
    const file = issue(job);
    if (c.problems.length === 0) {
      const { content } = await give(c.input);
      assert.match(content, new RegExp(`^Recorded your ${job.contract} answer \\(.*\\. End your turn now`), c.name);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { v: 1, contract: job.contract, answer: c.input }, c.name);
    } else {
      await assert.rejects(give(c.input), (err) => (assert.deepEqual(problemsOf(err), c.problems, c.name), true));
      assert.equal(fs.existsSync(file), false, `${c.name}: nothing is written`);
    }
  }
});

test("an answer is read against GitHub, as the script's is", async () => {
  const file = issue(load.JOBS.designV2);
  const waits = (sha) => ({ kind: "wait", conditions: [{ kind: "tag-contains", sha }], reason: "Waits on the release that carries it", brief: null });
  await assert.rejects(give(waits("deadbee")), /this problem:\n- .*deadbee/);
  assert.equal(fs.existsSync(file), false);
  assert.match(fs.readFileSync(process.env.SEEN, "utf8"), /deadbee/);
  await give(waits("35bb655"));
  assert.equal(fs.existsSync(file), true);
});

test("an answer that is refused can be given again, and a later one takes the place of the first", async () => {
  const file = issue(load.JOBS.review);
  await assert.rejects(give({ ...VALID, verdict: "perhaps" }), /call factory_step_answer again\.$/);
  for (const summary of ["the first", "the second"]) {
    await give({ ...VALID, summary });
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).answer.summary, summary);
  }
});

test("nobody else's answer is taken: not one of a session that the loop did not start, nor of an agent that it stopped or asks no answer of", async () => {
  const file = issue(load.JOBS.review);
  await assert.rejects(give(VALID, "ses_other"), /waits for no answer of yours/);
  issue(load.JOBS.review, { answerFile: undefined });
  await assert.rejects(give(VALID), /waits for no answer of yours/);
  const stopped = issue(load.JOBS.review, { stoppedAt: 1 });
  await assert.rejects(give(VALID), /has stopped this step/);
  for (const f of [file, stopped]) assert.equal(fs.existsSync(f), false);
});

test("the tool lists every field that an answer to any step may have", async () => {
  const listed = Object.keys((await tool()).input.properties).sort();
  const taken = Object.values(load.contract.V2_CONTRACTS).flatMap(({ check }) =>
    [{}, { kind: "brief" }, { result: "built" }].flatMap((answer) => {
      const job = { ...load.JOBS.review, data: { round: 2 } };
      const named = check({ ...answer, stray: 1 }, job).problems.map((p) => /^stray is not a field of .* \(only (.*)\)$/.exec(p)?.[1]);
      return named.filter((n) => n !== undefined).flatMap((n) => n.split(", "));
    }),
  );
  assert.ok(taken.length > 0);
  assert.deepEqual(listed, [...new Set(taken)].sort());
});
