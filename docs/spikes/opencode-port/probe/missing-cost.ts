// What does OpenCode count for a model it has no price for, a service that gives no token counts, and a call that was cut off? Do the factory's readings and its budget notice?
// See ../README.md. Takes the checkout whose plugins/factory-loop-opencode it proves: bun missing-cost.ts <repo>
import { resolve } from "node:path"
import { answer, finish, log, serve, sleep, until, workspace } from "./lib"
const repo = resolve(process.argv[2] ?? "../../../.."), from = (p: string) => import(`${repo}/plugins/${p}`)
const { openCodeModels } = await from("factory-loop-opencode/models.ts"), { costOf, spentOn } = await from("factory-loop-opencode/spent.ts")
const { loadConfigFor } = await from("factory-loop/hooks/config.ts"), { tallyStep } = await from("factory-loop/hooks/spend.ts")

// ---- the scripted model service: `next` is how it treats the coming calls
type Next = "answers" | "answers and says the charge" | "answers without counts" | "keeps writing" | "keeps silent" | "refuses" | "breaks off" | "runs a command"; let next: Next = "answers", n = 0
const service = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 255, async fetch(req) {
  const body = JSON.parse(await req.text() || "{}"), how = next, base = { id: "c", object: "chat.completion.chunk", created: 1, model: body.model }
  if (how === "refuses") return Response.json({ error: { message: "bad request", code: 400 } }, { status: 400 })
  if (how === "keeps silent") { await sleep(20_000); return new Response("") }
  const usage = { prompt_tokens: 100_000, completion_tokens: 10_000, total_tokens: 110_000, ...(how === "answers and says the charge" ? { cost: 0.25 } : {}) }
  const delta = how === "runs a command" ? { role: "assistant", tool_calls: [{ index: 0, id: `call_${++n}`, type: "function", function: { name: "shell", arguments: JSON.stringify({ command: "sleep 20", description: "wait" }) } }] } : { role: "assistant", content: "word ".repeat(200) }
  const send = (c: ReadableStreamDefaultController, x: unknown) => c.enqueue(new TextEncoder().encode(`data: ${typeof x === "string" ? x : JSON.stringify(x)}\n\n`))
  return new Response(new ReadableStream({ async start(c) { try {
    send(c, { ...base, choices: [{ index: 0, delta, finish_reason: null }] })
    if (how === "breaks off") return c.close()
    for (let i = 0; how === "keeps writing" && i < 80; i++) { await sleep(250); send(c, { ...base, choices: [{ index: 0, delta, finish_reason: null }] }) }
    send(c, { ...base, choices: [{ index: 0, delta: {}, finish_reason: how === "runs a command" ? "tool_calls" : "stop" }], ...(how === "answers without counts" ? {} : { usage }) }); send(c, "[DONE]"); c.close()
  } catch {} } }), { headers: { "content-type": "text/event-stream" } })
} })
const w = workspace("missing-cost")
const providers = { paid: { package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${service.port}/v1`, apiKey: "none" }, models: { unpriced: {}, free: { cost: [{ input: 0, output: 0 }] }, priced: { cost: [{ input: 1, output: 2 }] } } } }
const options = { home: `${w.dir}/home`, cwd: w.main, model: "", config: { model: "paid/unpriced", permissions: [{ action: "*", resource: "*", effect: "allow" }] }, providers }
let s = await serve(options); await s.wake(w.main); await sleep(1000)

// ---- the settings
const models = openCodeModels((await s.api("GET", `/api/model?location%5Bdirectory%5D=${encodeURIComponent(w.main)}`)).data)
const cfg = loadConfigFor(models, [{ builderModel: "paid/unpriced", fixerModel: "paid/free", designerModel: "paid/priced" }]); for (const p of cfg.problems.filter((p: string) => p.includes("paid/"))) log("problem:", p)
answer("A model with no price is reported among the config's problems, a free one is not", cfg.problems.filter((p: string) => p.includes("paid/")).length === 1 && cfg.config.fixerModel === "paid/free")

// ---- the readings, of one agent per case
const get = async (id: string) => (await s.api("GET", `/api/session/${id}`)).data
const io = { get, children: async (id: string) => (await s.api("GET", `/api/session?parentID=${id}&limit=100`)).data, messages: (id: string) => s.messages(id), pricing: async (m: any) => models.pricing?.(m) ?? null }
const start = async (model: string | undefined, how: Next) => { next = how
  const x = (await s.api("POST", "/api/session", { title: how, ...(model ? { model: { providerID: "paid", id: model } } : {}), location: { directory: w.main } })).data
  await s.api("POST", `/api/session/${x.id}/prompt`, { text: "Say done." }); return x.id as string }
const ended = (id: string) => until(async () => (await get(id)).outcome, 40_000)
const read = async (what: string, id: string) => {
  const k = await get(id), last = (await s.messages(id)).filter(m => m.type === "assistant")[0], r = await spentOn(io).byAgent(id)
  const total = await costOf(io, [id]).catch(() => null), { usage } = tallyStep(null, { costUsd: total, process: "p", session: "s" }, Date.now(), { budgetUsd: "1", resetDay: "1" })
  log(what, "| OpenCode's session:", { model: k.model?.id ?? "not named", cost: k.cost, input: k.tokens.input, outcome: k.outcome }, "its first call:", { cost: last.cost ?? "absent", began: last.time.firstToken !== undefined, error: last.error?.type })
  log("  the factory's reading:", { cost_usd: r.fields.cost_usd, input_tokens: r.fields.input_tokens, problem: r.problem }, "budget:", usage.unavailable ? usage.reason : usage.spend)
  return { ...r.fields, problem: r.problem as string | null, held: usage.unavailable as boolean, spent: usage.spend?.usd as number | undefined }
}
const run = async (what: string, model: string | undefined, how: Next) => { const id = await start(model, how); await ended(id); return read(what, id) }
const stop = async (what: string, how: Next) => { const id = await start("priced", how); await sleep(2500); await s.api("POST", `/api/session/${id}/interrupt`); await ended(id); return read(what, id) }
const priced = await run("a model with a price", "priced", "answers"), free = await run("a free model", "free", "answers")
answer("A priced model's cost and a free one's $0 are taken as they are", priced.cost_usd! > 0 && priced.spent === priced.cost_usd && priced.problem === null && free.cost_usd === 0 && free.problem === null && free.spent === 0)
for (const [what, model, how] of [["a model without a price", "unpriced", "answers"], ["the same as the folder's default", undefined, "answers"], ["the same, and the service says what it charged", "unpriced", "answers and says the charge"]] as const) {
  const r = await run(what, model, how); answer(`${what[0]!.toUpperCase()}${what.slice(1)}: the cost is not known, and the budget holds new work`, r.cost_usd === null && r.input_tokens! > 0 && r.problem !== null && r.held) }
const bare = await run("a service that gives no token counts", "priced", "answers without counts"); answer("A service that gives no token counts: the cost is not known, and the budget holds new work", bare.cost_usd === null && bare.input_tokens === null && bare.problem !== null && bare.held)
const local = await run("the same with a free model", "free", "answers without counts"); answer("The same with a free model: it cost nothing, and the budget goes on", local.cost_usd === 0 && local.spent === 0)
for (const [what, how] of [["stopped while it wrote", "keeps writing"], ["stopped before its first word", "keeps silent"]] as const) {
  const r = await stop(what, how); answer(`A call ${what}: the cost is not known, and the budget goes on`, r.cost_usd === null && r.input_tokens === null && r.problem !== null && !r.held) }
const lost = await start("priced", "breaks off"); await until(async () => (await s.messages(lost)).some(m => m.time.completed)); next = "answers"; await ended(lost)
const l = await read("the answer broke off, and OpenCode called again", lost); answer("An answer that broke off: the cost is not known, and what was counted is kept", l.cost_usd === null && l.input_tokens! > 0 && l.problem !== null && l.spent! > 0)
const cmd = await stop("stopped while its command ran", "runs a command"); answer("A call stopped while its command ran was counted", cmd.cost_usd! > 0 && cmd.problem === null)
const no = await run("the service refused the call", "priced", "refuses"); answer("A refused call cost nothing", no.cost_usd === 0 && no.problem === null)
const killed = await start("priced", "keeps writing"); await sleep(2500); await s.stop("SIGKILL"); next = "answers"; s = await serve(options); await s.wake(w.main)
const k = await read("the server was killed while it wrote", killed); await s.api("POST", `/api/session/${killed}/prompt`, { text: "Carry on." }); await ended(killed)
const on = await read("and it carried on", killed); answer("A call that a killed server lost: the cost is not known, before and after the agent carries on", k.cost_usd === null && k.problem !== null && on.cost_usd === null && on.problem !== null && on.spent! > 0)
await s.stop(); service.stop(true); finish()
