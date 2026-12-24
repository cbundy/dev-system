"use strict";

// What the factory takes from OpenCode instead of Claude Code (#1408, plugins/factory-loop-opencode/): a
// model per role checked against the server's own list, the OpenRouter settings each call carries, and the
// tokens and cost of its sessions. The loop's own config loader does the checking. That the settings reach
// a request of a real OpenCode is proven by docs/spikes/opencode-port/probe/openrouter-settings.ts.
const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { register } = require("node:module");
const path = require("node:path");

// The plugin's modules import each other without a file extension; plain Node needs the ".ts"
// (tests/factory-loop-prune.test.js does the same).
register(
  "data:text/javascript," +
    encodeURIComponent(`export async function resolve(specifier, context, next) {
  try { return await next(specifier, context) } catch (err) {
    if (/^\\.\\.?\\//.test(specifier) && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + ".ts", context)
    throw err
  }
}`),
);

const PLUGINS = path.join(__dirname, "..", "plugins");
const KIMI = "moonshotai/kimi-k3.1-pro";
const FLASH = "deepseek/deepseek-v4.1-flash-1214";

let models;
let openrouter;
let spent;
let config;
let spend;

before(async () => {
  models = await import(path.join(PLUGINS, "factory-loop-opencode", "models.ts"));
  openrouter = await import(path.join(PLUGINS, "factory-loop-opencode", "openrouter.ts"));
  spent = await import(path.join(PLUGINS, "factory-loop-opencode", "spent.ts"));
  config = await import(path.join(PLUGINS, "factory-loop", "hooks", "config.ts"));
  spend = await import(path.join(PLUGINS, "factory-loop", "hooks", "spend.ts"));
});

// A server's answer to `GET /api/model`, cut down to what is read of it.
const listed = (id, input, output, over = {}) => ({ providerID: "openrouter", id, enabled: true, cost: [{ input, output }], ...over });
const LIST = [
  listed(KIMI, 1.5, 7),
  listed(FLASH, 0.1, 0.4),
  listed("deepseek/deepseek-v4.1", 0.3, 1.2),
  listed("deepseek/deepseek-old", 0.3, 1.2, { enabled: false }),
  listed("z-ai/glm-6", 0.5, 2),
  listed("z-ai/glm-6-max", 3, 12, { cost: [{ input: 6, output: 24, tier: { size: 200000 } }, { input: 3, output: 12 }] }),
  listed("some/unpriced", 0, 0, { cost: [] }),
  listed("openrouter/auto", 0, 0),
  listed("local-coder", 0.2, 0.8, { providerID: "ollama" }),
  listed("local-free", 0, 0, { providerID: "ollama" }),
];

// The test config for OpenCode, as a `.claude/factory-loop.json` holds it: a model for every role.
const PER_ROLE = `{
  "designerModel": "z-ai/glm-6",
  "builderModel": "ollama/local-coder",
  "fixerModel": "deepseek/deepseek-v4.1",
  "reviewerModel": "moonshotai/kimi-k3.1-pro",
  "triageModel": "z-ai/glm-6",
  "intakeModel": "openrouter/deepseek/deepseek-v4.1-flash-1214"
}`;

const load = (raw, list = LIST) => config.loadConfigFor(models.openCodeModels(list), [raw]);

test("a config that sets a model for each role loads, and each role gets it", () => {
  const raw = JSON.parse(PER_ROLE);
  const { problems, config: cfg } = load(raw);
  assert.deepEqual(problems, []);
  for (const [key, model] of Object.entries(raw)) assert.equal(cfg[key], model, key);
});

test("with no setting Kimi designs, reviews and triages, and Flash builds, fixes and reads intake", () => {
  const { problems, config: cfg } = load({});
  assert.deepEqual(problems, []);
  for (const key of ["designerModel", "reviewerModel", "triageModel"]) assert.equal(cfg[key], KIMI, key);
  for (const key of ["builderModel", "fixerModel", "intakeModel"]) assert.equal(cfg[key], FLASH, key);
});

test("a wrong ID is reported among the config's problems, with what the server does offer, and the default stands", () => {
  const { problems, config: cfg } = load({ builderModel: "deepseek/deepseek-v4.1-flash-1241", fixerModel: "deepseek/deepseek-old", designerModel: "nobody/nothing", reviewerModel: "opus" });
  assert.deepEqual(problems.sort(), [
    'builderModel: "deepseek/deepseek-v4.1-flash-1241" is not a model OpenCode offers (it offers deepseek/deepseek-v4.1, deepseek/deepseek-v4.1-flash-1214)',
    'designerModel: "nobody/nothing" is not a model OpenCode offers (none of its 10 starts with nobody/)',
    'fixerModel: "deepseek/deepseek-old" is not a model OpenCode offers (it offers deepseek/deepseek-v4.1, deepseek/deepseek-v4.1-flash-1214)',
    'reviewerModel: "opus" is not a full model ID (like moonshotai/kimi-k3.1-pro)',
  ]);
  assert.deepEqual([cfg.builderModel, cfg.fixerModel, cfg.designerModel, cfg.reviewerModel], [FLASH, FLASH, KIMI, KIMI]);
});

test("a model OpenCode has no price for is reported, and a free one is taken", () => {
  const { problems, config: cfg } = load({ builderModel: "some/unpriced", fixerModel: "ollama/local-free", designerModel: "some/other" });
  assert.deepEqual(problems, [
    'builderModel: "some/unpriced" is not a model OpenCode has a price for, which the budget needs (OpenCode\'s config can give it a cost, 0 when it\'s free)',
    'designerModel: "some/other" is not a model OpenCode offers (none of its 10 starts with some/)',
  ]);
  assert.deepEqual([cfg.builderModel, cfg.fixerModel], [FLASH, "ollama/local-free"]);
  const { pricing } = models.openCodeModels(LIST);
  assert.deepEqual(
    [["openrouter", "some/unpriced"], ["ollama", "local-free"], ["openrouter", FLASH], ["openrouter", "not/listed"], ["openrouter", "openrouter/auto"]].map(([providerID, id]) => pricing({ providerID, id })),
    ["none", "free", "paid", null, null],
  );
});

test("a name that lets OpenRouter pick the model is refused for that, in either spelling", () => {
  for (const name of ["openrouter/auto", "openrouter/openrouter/auto"]) {
    const { problems, config: cfg } = load({ builderModel: name });
    assert.deepEqual(problems, [`builderModel: "${name}" is not one model: OpenRouter picks one for each call, each at its own price`]);
    assert.equal(cfg.builderModel, FLASH);
  }
  // a wrong ID with the provider before it is compared with its own maker's models
  assert.deepEqual(load({ builderModel: "openrouter/z-ai/glm-9" }).problems, ['builderModel: "openrouter/z-ai/glm-9" is not a model OpenCode offers (it offers z-ai/glm-6, z-ai/glm-6-max)']);
});

test("a default the server does not offer is reported for every role that has it", () => {
  const { problems } = load({}, LIST.filter((m) => m.id !== FLASH));
  assert.deepEqual(problems.map((p) => p.split(":")[0]).sort(), ["builderModel", "fixerModel", "intakeModel"]);
  assert.match(problems[0], /its default deepseek\/deepseek-v4\.1-flash-1214 is not a model OpenCode offers/);
});

test("with no list, or an empty one, only the shape is checked, and the config says so", () => {
  for (const [list, why] of [[null, "the server did not answer"], [[], undefined]]) {
    const { problems, config: cfg } = config.loadConfigFor(models.openCodeModels(list, why), [{ builderModel: "deepseek/not-checked", fixerModel: "sonnet" }]);
    assert.equal(problems.length, 2);
    assert.match(problems[0], /^fixerModel: "sonnet" is not a full model ID/);
    assert.equal(problems[1], `models: OpenCode's own list could not be read (${why ?? "no OpenCode server has given it"}), so no model is checked against it`);
    assert.equal(cfg.builderModel, "deepseek/not-checked");
  }
});

test("the ranking is by price, a pinned model's ceiling first, and it caps the intake model", () => {
  const { isLarger } = models.openCodeModels(LIST);
  assert.equal(isLarger(KIMI, FLASH), true);
  assert.equal(isLarger(FLASH, KIMI), false);
  assert.equal(isLarger(KIMI, KIMI), false);
  // Kimi is listed at $7, and may cost its ceiling of $10; the long-prompt price ($24) is not the one compared
  assert.equal(isLarger(KIMI, "z-ai/glm-6"), true);
  assert.equal(isLarger("z-ai/glm-6-max", KIMI), true);
  assert.equal(isLarger("some/unpriced", "z-ai/glm-6-max"), true);
  const { problems, config: cfg } = load({ intakeModel: "z-ai/glm-6-max" });
  assert.deepEqual(problems, [`intakeModel: z-ai/glm-6-max is larger than triageModel ${KIMI}; ${KIMI} used`]);
  assert.equal(cfg.intakeModel, KIMI);
});

test("a setting's text becomes the provider and ID that OpenCode starts an agent on", () => {
  const { refOf } = models.openCodeModels(LIST);
  assert.deepEqual(refOf(KIMI), { providerID: "openrouter", id: KIMI });
  assert.deepEqual(refOf(`openrouter/${FLASH}`), { providerID: "openrouter", id: FLASH });
  assert.deepEqual(refOf("ollama/local-coder"), { providerID: "ollama", id: "local-coder" });
  assert.deepEqual(models.openCodeModels(null).refOf(KIMI), { providerID: "openrouter", id: KIMI });
  for (const m of LIST.filter((x) => x.enabled)) assert.deepEqual(refOf(models.nameOf(m)), { providerID: m.providerID, id: m.id });
});

test("a model label names a model the server offers, or nothing", () => {
  const { fromLabel } = models.openCodeModels(LIST);
  assert.equal(fromLabel("z-ai/glm-6"), "z-ai/glm-6");
  assert.equal(fromLabel("opus"), null);
  assert.equal(fromLabel("z-ai/glm-9"), null);
});

test("every model's calls carry the allowed providers, a price ceiling, a compression floor and no data retention", () => {
  for (const id of [KIMI, FLASH, "z-ai/glm-6", ""]) {
    const r = openrouter.routingOf(id);
    assert.deepEqual(Object.keys(r).sort(), ["data_collection", "max_price", "only", "quantizations", "zdr"], id);
    assert.equal(r.zdr, true);
    assert.equal(r.data_collection, "deny");
    assert.ok(r.only.length > 0);
    for (const low of ["int4", "fp4", "fp6", "unknown"]) assert.ok(!r.quantizations.includes(low), `${id} ${low}`);
  }
  assert.deepEqual(openrouter.routingOf(KIMI).max_price, { prompt: 2, completion: 10 });
  assert.deepEqual(openrouter.routingOf(FLASH).max_price, { prompt: 0.15, completion: 0.6 });
  // only Kimi's own maker serves it in mxfp4
  assert.deepEqual([KIMI, FLASH, "z-ai/glm-6"].map((id) => openrouter.routingOf(id).quantizations.includes("mxfp4")), [true, false, false]);
  // the provider's entry holds for every model, keeps what it is given, and names no model
  const entry = openrouter.openRouterProvider({ baseURL: "http://127.0.0.1:1/v1" });
  assert.deepEqual(entry.settings, { baseURL: "http://127.0.0.1:1/v1", provider: openrouter.routingOf("") });
  assert.equal("models" in entry, false);
});

test("pinModels sets the pinned models that OpenCode offers, and adds none that it does not", () => {
  const catalog = new Map([[KIMI, { settings: { reasoning: { effort: "high" }, provider: { sort: "price" } }, cost: [{ input: 1, output: 5, cache: { read: 0, write: 0 } }] }]]);
  openrouter.pinModels({
    get: (provider, id) => (provider === "openrouter" ? catalog.get(id) : undefined),
    // like OpenCode's: an update of a model it lacks creates it
    update: (provider, id, edit) => edit(catalog.get(id) ?? catalog.set(id, { cost: [] }).get(id)),
  });
  assert.deepEqual([...catalog.keys()], [KIMI]);
  assert.deepEqual(catalog.get(KIMI), {
    settings: { reasoning: { effort: "high" }, provider: openrouter.routingOf(KIMI) },
    cost: [{ input: 2, output: 10, cache: { read: 0.2, write: 0 } }],
  });
});

// ---- tokens and cost

const tokens = (input, output, reasoning = 0, read = 0, write = 0) => ({ input, output, reasoning, cache: { read, write } });
const at = { session: "main", cwd: "/repo" };

const answer = (created, id, cost, used) => ({ time: { created, firstToken: created + 1 }, model: { providerID: "openrouter", id }, cost, tokens: used });

// A server with a main session, and a builder that has a helper, which has one of its own.
function server() {
  const sessions = {
    main: { id: "main", model: { providerID: "openrouter", id: KIMI }, cost: 0.5, tokens: tokens(1000, 100) },
    build: { id: "build", model: { providerID: "openrouter", id: FLASH }, cost: 0.01, tokens: tokens(100, 20, 5, 7, 3) },
    helper: { id: "helper", parent: "build", model: { providerID: "openrouter", id: KIMI }, cost: 0.02, tokens: tokens(10, 2) },
    nested: { id: "nested", parent: "helper", model: { providerID: "openrouter", id: KIMI }, cost: 0.0000004, tokens: tokens(1, 1) },
  };
  const messages = [
    { time: { created: 100 } },
    answer(200, KIMI, 0.2, tokens(400, 40)),
    answer(300, KIMI, 0.3, tokens(600, 60)),
  ];
  // a session's messages; of the ones not here, one answer that holds all the session's figures
  const byId = { main: messages };
  const io = {
    get: async (id) => sessions[id] ?? Promise.reject(new Error(`no session ${id}`)),
    children: async (id) => Object.values(sessions).filter((s) => s.parent === id),
    messages: async (id) => byId[id] ?? [{ time: { created: 100, firstToken: 101 }, model: sessions[id].model, cost: sessions[id].cost, tokens: sessions[id].tokens }],
    pricing: async (model) => models.openCodeModels(LIST).pricing(model),
  };
  return { io, sessions, messages, byId };
}

// what OpenCode 2.6.7 leaves of a call that was stopped, that lost its connection, and that was refused
// (docs/spikes/opencode-port/evidence/missing-cost.txt)
const model = { providerID: "openrouter", id: FLASH };
const stopped = { time: { created: 150, firstToken: 151 }, model, error: { type: "aborted" } };
const stoppedEarly = { time: { created: 150 }, model, error: { type: "aborted" } };
const dropped = { time: { created: 150, firstToken: 151 }, model, error: { type: "provider.transport" } };
const refused = { time: { created: 150 }, model, error: { type: "provider.invalid-request" } };
const UNPRICED = { providerID: "openrouter", id: "some/unpriced" };

test("an agent's tokens and cost include every helper under it, and name the agent's own model", async () => {
  const { io } = server();
  assert.deepEqual(await spent.spentOn(io).byAgent("build"), {
    fields: { input_tokens: 111, output_tokens: 28, cache_read_tokens: 7, cache_creation_tokens: 3, model: FLASH, cost_usd: 0.03 },
    problem: null,
  });
});

test("the main session's minute is what was added since the last one, and the first starts at the given time", async () => {
  const { io, sessions, messages } = server();
  const read = spent.spentOn(io);
  const minute = async (since) => {
    const { fields, problem } = await read.sinceLast(at, { since });
    assert.equal(problem, null);
    return [fields.input_tokens, fields.output_tokens, fields.cost_usd];
  };
  assert.deepEqual(await minute(250), [600, 60, 0.3]); // the loop loaded at 250: the answer at 200 is not its own
  assert.deepEqual(await minute(250), [0, 0, 0]);
  messages.push(answer(400, KIMI, 0.1, tokens(50, 5)));
  sessions.main = { ...sessions.main, cost: 0.6, tokens: tokens(1050, 105) };
  assert.deepEqual(await minute(250), [50, 5, 0.1]);
});

test("a time window of the main session is read from its messages", async () => {
  const { fields } = await spent.spentOn(server().io).between(at, { from: 150, to: 250 });
  assert.deepEqual([fields.input_tokens, fields.cost_usd, fields.model], [400, 0.2, null]);
});

test("a server that does not answer gives no figures and a problem, never zero", async () => {
  const reading = await spent.spentOn(server().io).byAgent("gone");
  assert.equal(reading.problem, "OpenCode did not say what was used: no session gone");
  assert.deepEqual(new Set(Object.values(reading.fields)), new Set([null]));
});

test("the budget's figure counts every session once, helpers included", async () => {
  const { io } = server();
  assert.equal(await spent.costOf(io, ["main", "build"]), 0.53);
  assert.equal(await spent.costOf(io, ["main", "build", "helper", "build"]), 0.53);
  await assert.rejects(spent.costOf(io, ["main", "gone"]), /no session gone/);
});

// ---- what OpenCode counts as nothing, and may have cost something

const budgetOn = (costUsd) => spend.tallyStep(null, { costUsd, process: "p", session: "main" }, Date.UTC(2026, 11, 24), { budgetUsd: "1", resetDay: "1" }).usage;

test("a model OpenCode has no price for leaves the cost unknown, and stops the budget from counting on", async () => {
  const { io, sessions } = server();
  // a helper that its agent started on such a model: OpenCode says 0, as it does for a free one
  sessions.helper = { ...sessions.helper, model: UNPRICED, cost: 0, tokens: tokens(6000000, 1500000) };
  const { fields, problem } = await spent.spentOn(io).byAgent("build");
  assert.deepEqual([fields.cost_usd, fields.input_tokens, fields.model], [null, 6000101, FLASH]);
  assert.equal(problem, "unpriced model some/unpriced; OpenCode counted $0.01");
  await assert.rejects(spent.costOf(io, ["main", "build"]), /^Error: unpriced model some\/unpriced$/);
  assert.equal(budgetOn(null).unavailable, true);
  // the same helper on a free model
  sessions.helper = { ...sessions.helper, model: { providerID: "ollama", id: "local-free" } };
  assert.deepEqual((await spent.spentOn(io).byAgent("build")).problem, null);
  assert.equal(budgetOn(await spent.costOf(io, ["main", "build"])).spend.usd, 0.51);
});

test("answers that come without token counts leave the cost unknown, and stop the budget too", async () => {
  const { io, sessions, byId } = server();
  sessions.build = { ...sessions.build, cost: 0, tokens: tokens(0, 0) };
  delete sessions.helper;
  byId.build = [answer(200, FLASH, 0, tokens(0, 0))];
  const why = `unpriced model ${FLASH} (its provider gives no token counts)`;
  assert.deepEqual(await spent.spentOn(io).byAgent("build"), {
    fields: { input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_creation_tokens: null, model: FLASH, cost_usd: null },
    problem: `${why}; OpenCode counted $0`,
  });
  await assert.rejects(spent.costOf(io, ["main", "build"]), { message: why });
  // a free model, such as a local server's, cost nothing with or without counts
  byId.build = [{ ...byId.build[0], model: { providerID: "ollama", id: "local-free" } }];
  assert.equal((await spent.spentOn(io).byAgent("build")).fields.cost_usd, 0);
  assert.equal(await spent.costOf(io, ["main", "build"]), 0.5);
  // nor did a session that has not answered yet
  byId.build = [{ time: { created: 200 } }, { time: { created: 201 }, model }];
  assert.equal(await spent.costOf(io, ["main", "build"]), 0.5);
});

test("a main session that moves to a model without a price is noticed, also when it names no model", async () => {
  for (const named of [true, false]) {
    const { io, sessions, messages } = server();
    if (!named) delete sessions.main.model;
    const read = spent.spentOn(io);
    assert.equal((await read.sinceLast(at, { since: 0 })).fields.cost_usd, 0.5);
    assert.equal(await spent.costOf(io, ["main"]), 0.5);
    messages.push(answer(400, UNPRICED.id, 0, tokens(5000, 500)));
    sessions.main = { ...sessions.main, ...(named ? { model: UNPRICED } : {}), tokens: tokens(6000, 600) };
    const minute = await read.sinceLast(at, { since: 0 });
    assert.deepEqual([minute.fields.cost_usd, minute.fields.input_tokens, minute.problem], [null, 5000, "unpriced model some/unpriced; OpenCode counted $0"]);
    assert.deepEqual((await read.sinceLast(at, { since: 0 })).fields.cost_usd, 0, "a minute with no call cost nothing");
    assert.equal((await read.between(at, { from: 350, to: 450 })).problem, "unpriced model some/unpriced; OpenCode counted $0");
    assert.equal((await read.between(at, { from: 0, to: 350 })).fields.cost_usd, 0.5);
    await assert.rejects(spent.costOf(io, ["main"]), /unpriced model some\/unpriced/);
  }
});

test("a model that has left the list keeps the cost it had, unless that is nothing", async () => {
  const { io, sessions } = server();
  sessions.build = { ...sessions.build, model: { providerID: "openrouter", id: "gone/model" } };
  assert.equal(await spent.costOf(io, ["build"]), 0.03);
  assert.equal((await spent.spentOn(io).byAgent("build")).problem, null);
  sessions.build = { ...sessions.build, cost: 0 };
  await assert.rejects(spent.costOf(io, ["build"]), /unpriced model gone\/model/);
});

test("a call that was cut off leaves the cost unknown and says so, and the budget goes on without it", async () => {
  const { io, sessions, messages, byId } = server();
  const counted = await io.messages("build");
  for (const [calls, n] of [[[stopped], "1 call"], [[stoppedEarly], "1 call"], [[dropped, dropped], "2 calls"]]) {
    byId.build = [...counted, ...calls];
    const { fields, problem } = await spent.spentOn(io).byAgent("build");
    assert.deepEqual([fields.cost_usd, fields.input_tokens], [null, 111]);
    assert.equal(problem, `${n} cut off before OpenCode counted what was used, which the budget leaves out too; OpenCode counted $0.03`);
  }
  assert.equal(await spent.costOf(io, ["main", "build"]), 0.53);
  messages.push(stopped);
  assert.equal((await spent.spentOn(io).between(at, { from: 0, to: 175 })).fields.cost_usd, null);
  assert.equal((await spent.spentOn(io).between(at, { from: 175, to: 400 })).fields.cost_usd, 0.5);
  // nothing counted at all: no zeros
  sessions.alone = { id: "alone", model, cost: 0, tokens: tokens(0, 0) };
  byId.alone = [stopped];
  const alone = await spent.spentOn(io).byAgent("alone");
  assert.deepEqual(alone.fields, { input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_creation_tokens: null, model: FLASH, cost_usd: null });
  assert.match(alone.problem, /^1 call cut off/);
});

test("a call that the provider refused cost nothing", async () => {
  const { io, sessions, byId } = server();
  sessions.alone = { id: "alone", model, cost: 0, tokens: tokens(0, 0) };
  byId.alone = [refused];
  const { fields, problem } = await spent.spentOn(io).byAgent("alone");
  assert.deepEqual([fields.cost_usd, fields.input_tokens, problem], [0, 0, null]);
});

test("a session that comes without a cost is an error, not $0", async () => {
  for (const cost of [null, undefined]) {
    const { io, sessions } = server();
    sessions.helper = { ...sessions.helper, cost };
    await assert.rejects(spent.costOf(io, ["build"]), /session helper has no cost/);
    const { fields, problem } = await spent.spentOn(io).byAgent("build");
    assert.deepEqual([fields.cost_usd, problem], [null, "OpenCode did not say what was used: session helper has no cost"]);
  }
});
