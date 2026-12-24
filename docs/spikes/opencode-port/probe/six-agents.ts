// A loop plugin starts six agents from a timer, each in its own worktree, with a schema-checked answer tool. See ../README.md.
import { OpenCode } from "@opencode/sdk"
import { Plugin } from "@opencode/plugin"
const ROOT = import.meta.dir, MAIN = `${ROOT}/repo2`
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 23), ...a)
let n = 0, live = 0, peak = 0
const base = { id: "c", object: "chat.completion.chunk", created: 1, model: "fake" }, usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 }
const sse = (c: unknown[]) => new Response(c.map(x => `data: ${JSON.stringify(x)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
const say = (t: string) => sse([{ ...base, choices: [{ index: 0, delta: { role: "assistant", content: t }, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage }])
const call = (name: string, a: unknown) => sse([{ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `t${++n}`, type: "function", function: { name, arguments: JSON.stringify(a) } }] }, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage }])
const server = Bun.serve({ port: 0, idleTimeout: 60, async fetch(req) {
  const b = await req.json() as any; if (!b.tools?.length) return say("title")
  live++; peak = Math.max(peak, live); await new Promise(r => setTimeout(r, 400)); live--
  log("model call", b.messages.length, b.messages.at(-1).role); const issue = JSON.stringify(b.messages).match(/issue (\d)/)?.[1]
  const tools = b.messages.filter((m: any) => m.role === "tool")
  if (tools.length === 0) return call("verdict", { issue: Number(issue), decision: "maybe" })        // breaks the schema
  if (tools.length === 1) { if (issue === "1") log("model sees:", JSON.stringify(tools[0].content).slice(0, 260)); return call("verdict", { issue: Number(issue), decision: "approve" }) }
  return say("done")
} })
await Bun.write(`${process.env.HOME}/.config/opencode/opencode.json`, JSON.stringify({ model: "fake/coder", providers: { fake: { package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${server.port}/v1`, apiKey: "none" }, models: { coder: {} } } } }))
const got: any[] = []; let setups: string[] = []; let finished!: () => void; const all = new Promise<void>(r => finished = r)
const loop = Plugin.define({ id: "loop-probe", async setup(ctx) {
  setups.push(ctx.location.directory.replace(ROOT, ".")); log("setup", ctx.location.directory.replace(ROOT, "."))
  await ctx.agent.transform(a => { a.update("reviewer", x => { x.mode = "primary"; x.system = "Review."; x.permissions = [{ action: "*", resource: "*", effect: "allow" }] as any }) })
  await ctx.tool.transform(t => { t.add({ name: "verdict", description: "Record the verdict", options: { codemode: false },
    input: { type: "object", properties: { issue: { type: "integer" }, decision: { type: "string", enum: ["approve", "changes"] } }, required: ["issue", "decision"], additionalProperties: false },
    execute: async (input: any, c: any) => { got.push({ ...input, session: c.sessionID }); return { content: "recorded" } } } as any) })
  if (ctx.location.directory !== MAIN) return
  setTimeout(async () => {  // the loop's own timer starts every agent
    await Promise.all([1, 2, 3, 4, 5, 6].map(async i => {
      const s = await ctx.session.create({ title: `review #${i}`, agent: "reviewer", model: { providerID: "fake", id: "coder" }, location: { directory: `${ROOT}/slots/${i}` } } as any)
      log("created", i); await ctx.session.prompt({ sessionID: s.id, text: `Review issue ${i}` } as any)
      await ctx.session.wait({ sessionID: s.id } as any)
    })).catch(e => log("ERR", e?.message ?? e)); finished()
  }, 500)
} })
log("creating host"); await using oc = await OpenCode.create({ plugins: [loop] } as any); log("host up")
await oc.sessions.create({ title: "factory", location: { directory: MAIN } } as any); log("factory session up"); await (oc as any).agent.list({ location: { directory: MAIN } }).then((r: any) => log("agents listed"), (e: any) => log("list err", e?.message ?? e))
await all
log("RESULT answers recorded:", got.length, "| all valid:", got.every(g => g.decision === "approve"), "| from separate sessions:", new Set(got.map(g => g.session)).size, "| peak parallel model calls:", peak)
log("RESULT plugin set up once per folder:", setups.sort().join(" "), "| RSS MB:", Math.round(process.memoryUsage().rss / 1e6))
server.stop(true); process.exit(0)
