// Do the factory's OpenRouter settings reach the model service with every call, does OpenCode's own model list catch a wrong setting, and what does OpenCode count as the cost?
// See ../README.md. Takes the checkout whose plugins/factory-loop-opencode it proves: bun openrouter-settings.ts <repo>
import { resolve } from "node:path"
import { ROOT, answer, finish, log, serve, sleep, until, workspace } from "./lib"
const repo = resolve(process.argv[2] ?? "../../../.."), from = (p: string) => import(`${repo}/plugins/${p}`)
const { OPENROUTER, ceilingOf, openRouterProvider, routingOf } = await from("factory-loop-opencode/openrouter.ts")
const { nameOf, openCodeModels } = await from("factory-loop-opencode/models.ts")
const { costOf, spentOn } = await from("factory-loop-opencode/spent.ts")
const { loadConfigFor } = await from("factory-loop/hooks/config.ts")
const same = (a: unknown, b: unknown) => Bun.deepEquals(a, b, true), KIMI = "moonshotai/kimi-k3.1-pro", FLASH = "deepseek/deepseek-v4.1-flash-1214"

// ---- the scripted model service: keeps every request, and says what a call cost, as OpenRouter does, only when `charge` is set
// `account` is OpenRouter's list of what this account may use. OpenCode asks for it and drops every other model; no answer leaves OpenCode's built-in list whole.
type Seen = { path: string; body: any }; const seen: Seen[] = [], asked: string[] = []; let charge: number | undefined, account: string[] | undefined
const service = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 255, async fetch(req) {
  const text = await req.text(), path = new URL(req.url).pathname
  if (!text) { asked.push(path); return account ? Response.json({ data: account.map(id => ({ id })) }) : new Response("no list", { status: 404 }) }
  const body = JSON.parse(text); seen.push({ path, body })
  const base = { id: "c", object: "chat.completion.chunk", created: 1, model: body.model }, usage = { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100, ...(charge === undefined ? {} : { cost: charge }) }
  const chunks = [{ ...base, choices: [{ index: 0, delta: { role: "assistant", content: body.tools?.length ? "done" : "a title" }, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage }]
  return new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
} })
const w = workspace("openrouter-settings")
const provider = openRouterProvider({ baseURL: `http://127.0.0.1:${service.port}/v1`, apiKey: "none" })
const config = { model: `${OPENROUTER}/${KIMI}`, plugins: [{ package: `${ROOT}/openrouter-plugin`, options: { repo } }] }, at = `location%5Bdirectory%5D=${encodeURIComponent(w.main)}`
const s = await serve({ home: `${w.dir}/home`, cwd: w.main, model: "", config, providers: { [OPENROUTER]: provider } })
await s.wake(w.main); await sleep(1000)

// ---- the settings against the list the server gives
const list = (await s.api("GET", `/api/model?${at}`)).data as any[], models = openCodeModels(list)
log("models OpenCode offers:", list.filter(m => m.enabled).length, "| of OpenRouter:", list.filter(m => m.providerID === OPENROUTER).length)
const roles = { designerModel: KIMI, reviewerModel: KIMI, triageModel: KIMI, builderModel: FLASH, fixerModel: FLASH, intakeModel: FLASH }
const none = loadConfigFor(models, [])
answer("With no setting every role has its default, and the server offers each one", none.problems.length === 0 && Object.entries(roles).every(([k, v]) => none.config[k] === v), none.problems.join("; "))
const other = list.find(m => m.providerID === OPENROUTER && m.enabled && ceilingOf(m.id) === null && m.capabilities?.tools)!.id as string
const set = loadConfigFor(models, [{ designerModel: other, builderModel: KIMI }])
answer("A setting per role is taken", set.problems.length === 0 && set.config.designerModel === other && set.config.builderModel === KIMI, `designer ${other}`)
const wrong = loadConfigFor(models, [{ builderModel: "deepseek/deepseek-v4.1-flash-1241", fixerModel: "opus" }]); for (const p of wrong.problems) log("problem:", p)
answer("A wrong ID and a Claude name are both reported, and the default stands", wrong.problems.length === 2 && wrong.config.builderModel === FLASH && wrong.config.fixerModel === FLASH)
const early = loadConfigFor(openCodeModels(null), [{ builderModel: "deepseek/deepseek-v4.1-flash-1241" }]); for (const p of early.problems) log("problem with no server:", p)
answer("Without a server it says the IDs were not checked", early.problems.length === 1)

// ---- one session per model, then a second under the first, as an agent's helper is
const prompt = async (model: string, title: string | undefined, parentID?: string) => {
  const x = (await s.api("POST", "/api/session", { ...(title ? { title } : {}), ...(parentID ? { parentID } : {}), model: models.refOf(model), location: { directory: w.main } })).data
  await s.api("POST", `/api/session/${x.id}/prompt`, { text: "Say done." }); await until(async () => (await s.api("GET", `/api/session/${x.id}`)).data.outcome)
  return x.id as string
}
const get = async (id: string) => (await s.api("GET", `/api/session/${id}`)).data
const first = await prompt(KIMI, undefined)
await until(() => seen.some(r => !r.body.tools?.length), 5000)
const flash = await prompt(FLASH, "build #1"); await prompt(other, "design #1")
const calls = [...seen]
for (const c of calls) log("request:", c.body.model, c.body.tools?.length ? "(agent)" : "(title)", "provider:", c.body.provider ?? "none")
for (const id of [KIMI, FLASH, other]) { const own = calls.filter(c => c.body.model === id && c.body.tools?.length)
  answer(`A call to ${id} carries its own settings, nothing merged in or lost`, own.length > 0 && own.every(c => same(c.body.provider, routingOf(id)))) }
const titles = calls.filter(c => !c.body.tools?.length)
answer("So does the request that names a session", titles.length > 0 && titles.every(c => same(c.body.provider, routingOf(c.body.model))), titles.map(c => c.body.model).join(", "))
answer("Every request asks for no data retention and a price ceiling", calls.every(c => c.body.provider?.zdr === true && c.body.provider.data_collection === "deny" && c.body.provider.max_price?.completion > 0), `${calls.length} requests`)
answer("OpenCode sent nothing to a provider this config doesn't name", new Set((await s.api("GET", "/api/session?limit=50")).data.map((x: any) => x.model?.providerID)).size === 1)

// ---- the cost
const ceiling = ceilingOf(FLASH), byPrice = (1000 * ceiling.input + 100 * ceiling.output) / 1e6, f = await get(flash)
answer("A call that comes back without a cost is counted at the price ceiling", Math.abs(f.cost - byPrice) < 1e-9, `$${f.cost}`)
charge = 0.000123
const paid = await prompt(FLASH, "build #2"), p = await get(paid)
answer("A call that comes back with a cost is counted at that", Math.abs(p.cost - charge) < 1e-9, `$${p.cost}`)
const helper = await prompt(KIMI, "helper of build #2", paid)
const io = { get, children: async (id: string) => (await s.api("GET", `/api/session?parentID=${id}&limit=100`)).data, messages: (id: string) => s.messages(id), hasPrice: async (m: any) => models.hasPrice(m) }
const told = await until(async () => { const m = await s.messages(paid), at = m.findIndex(x => x.type === "synthetic"); return at > 0 && m.slice(at).some(x => x.type === "idle") ? m[at] : undefined })
answer("A finished helper makes the session above it call the model once more", told?.metadata?.childID === helper, `it gets ${told?.text?.split("\n")[0]}`)
answer("A session's own cost leaves its helper's out", Math.abs((await get(paid)).cost - 2 * charge) < 1e-9)
const used = await spentOn(io).byAgent(paid); log("byAgent:", used)
answer("The factory's reading of an agent adds its helper's", used.problem === null && used.fields.cost_usd === 0.000369 && used.fields.input_tokens === 3000 && used.fields.model === FLASH)
const spentIn = async (from: number, to: number) => (await spentOn(io).between({ session: paid, cwd: w.main }, { from, to })).fields.cost_usd
answer("A time window of a session is read from its messages", await spentIn(0, Date.now()) === 0.000246 && await spentIn(told!.time.created, Date.now()) === charge && await spentIn(0, 1) === 0)
const total = await costOf(io, [first, flash, paid]); log("factory total:", total, "helper", helper)
const each = (await Promise.all([first, flash, paid, helper].map(get))).reduce((n, x) => n + x.cost, 0)
answer("The factory's total is every session's cost, once", Math.abs(total - each) < 1e-6, `$${total}`)
await s.stop()

// ---- the account's own list: a model it lacks is not offered, one of the factory's defaults included
account = [KIMI, other]
const t = workspace("openrouter-settings-account"), u = await serve({ home: `${t.dir}/home`, cwd: t.main, model: "", config, providers: { [OPENROUTER]: provider } })
await u.wake(t.main)
const short = await until(async () => { const l = (await u.api("GET", `/api/model?location%5Bdirectory%5D=${encodeURIComponent(t.main)}`)).data.filter((m: any) => m.providerID === OPENROUTER); return l.length <= 2 ? l : undefined })
const lacks = loadConfigFor(openCodeModels(short ?? null), []); for (const p of lacks.problems) log("problem:", p)
answer("A default the account can't use is reported", lacks.problems.length === 3 && lacks.problems.every((p: string) => p.includes(FLASH)), `OpenCode asked ${[...new Set(asked)].join(", ")} and offers ${short?.map(nameOf).join(", ")}`)
await u.stop(); service.stop(true); finish()
