// One agent on OpenCode with a scripted model: write guard, stop gate, cost fields, retitle, interrupt. See ../README.md.
import { OpenCode } from "@opencode/sdk"
import { Plugin } from "@opencode/plugin"
import { existsSync } from "node:fs"
import { spawnSync } from "node:child_process"

const ROOT = import.meta.dir
const SLOT = `${ROOT}/slot`, MAIN = `${ROOT}/repo`
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 23), ...a)

// a scripted model, OpenAI-compatible, streaming
let calls = 0
const sse = (chunks: unknown[]) => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
const base = { id: "c", object: "chat.completion.chunk", created: 1, model: "fake" }
const say = (t: string) => sse([{ ...base, choices: [{ index: 0, delta: { role: "assistant", content: t }, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }])
const tool = (name: string, args: unknown) => sse([{ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `t${++calls}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }])
const server = Bun.serve({ port: 0, idleTimeout: 120, async fetch(req) {
  const body = await req.json() as any
  const text = JSON.stringify(body.messages)
  if (text.includes("HANG")) { log("model: hanging request"); await new Promise(r => setTimeout(r, 60_000)); return say("late") }
  if (!body.tools?.length) return say("title")
  const last = JSON.stringify(body.messages.at(-1))
  if (last.includes("GATE FAILED")) { log("model: told the gate failed, writes done.txt in the slot"); return tool("write", { path: `${SLOT}/done.txt`, content: "ok" }) }
  if (body.messages.at(-1).role === "tool") { log("model: tool result =", last.slice(0, 200)); return say("finished") }
  log("model: tries to write in the main checkout"); return tool("write", { path: `${MAIN}/evil.txt`, content: "x" })
} })

const factory = Plugin.define({ id: "factory-probe", async setup(ctx) {
  await ctx.agent.transform(a => { a.update("builder", x => { x.mode = "primary"; x.system = "You are the builder."; x.permissions = [{ action: "*", resource: "*", effect: "allow" }] as any }) })
  await ctx.tool.hook("execute.before", e => {
    const p = (e.input as any)?.path
    if (e.agent === "builder" && ["write", "edit"].includes(e.tool) && !String(p).startsWith(SLOT + "/")) { log("guard: refused", e.tool, p); throw new Error(`write guard: ${p} is outside your slot`) }
  })
  await ctx.session.hook("experimental.idle", async e => {
    const s = await ctx.session.get({ sessionID: e.sessionID })
    if ((s as any).agent !== "builder") return
    const r = spawnSync("sh", ["-c", "test -f done.txt"], { cwd: SLOT })
    log("stop gate: exit", r.status)
    if (r.status !== 0) await ctx.session.synthetic({ sessionID: e.sessionID, text: "GATE FAILED: test -f done.txt exited 1. Fix it." })
  })
} })

await Bun.write(`${process.env.HOME}/.config/opencode/opencode.json`, JSON.stringify({ model: "fake/coder", providers: { fake: { package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${server.port}/v1`, apiKey: "none" }, models: { coder: { cost: [{ input: 1, output: 2 }] } } } } }))
await using oc = await OpenCode.create({ plugins: [factory] } as any)
const model = { providerID: "fake", id: "coder" } as any
const s = await oc.sessions.create({ title: "build #1", agent: "builder", model, location: { directory: SLOT } } as any)
log("session in", (s as any).location?.directory)
await oc.sessions.prompt({ sessionID: s.id, text: "Build issue 1" } as any)
await (oc as any).session.wait({ sessionID: s.id }).catch((e: any) => log("wait:", e?.message ?? e))
const done = await oc.sessions.get({ sessionID: s.id }) as any
log("RESULT guard held:", !existsSync(`${MAIN}/evil.txt`), "| gate passed:", existsSync(`${SLOT}/done.txt`), "| cost field:", done.cost, "| tokens:", JSON.stringify(done.tokens))
await oc.sessions.update({ sessionID: s.id, title: "Q3 · D1 · M7" } as any)
log("RESULT retitled:", ((await oc.sessions.get({ sessionID: s.id })) as any).title)
const h = await oc.sessions.create({ agent: "builder", model, location: { directory: SLOT } } as any)
await oc.sessions.prompt({ sessionID: h.id, text: "HANG" } as any)
await new Promise(r => setTimeout(r, 1500))
const t = Date.now(); await (oc as any).session.interrupt({ sessionID: h.id }); await (oc as any).session.wait({ sessionID: h.id }).catch(() => {})
log("RESULT interrupted after", Date.now() - t, "ms")
server.stop(true); process.exit(0)
