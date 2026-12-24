// A plugin loaded from a path starts its own agent from a timer. Do its guard, gate and permission hooks cover that agent? See ../README.md.
import { OpenCode } from "@opencode/sdk"
import { existsSync, readFileSync, rmSync } from "node:fs"
const ROOT = import.meta.dir; process.env.PROBE_ROOT = ROOT; rmSync(`${ROOT}/plugin.out`, { force: true })
let n = 0
const base = { id: "c", object: "chat.completion.chunk", created: 1, model: "fake" }, usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 }
const sse = (c: unknown[]) => new Response(c.map(x => `data: ${JSON.stringify(x)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
const say = (t: string) => sse([{ ...base, choices: [{ index: 0, delta: { role: "assistant", content: t }, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage }])
const call = (name: string, a: unknown) => sse([{ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `t${++n}`, type: "function", function: { name, arguments: JSON.stringify(a) } }] }, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage }])
const server = Bun.serve({ port: 0, idleTimeout: 60, async fetch(req) {
  const b = await req.json() as any; if (!b.tools?.length) return say("title")
  if (JSON.stringify(b.messages.at(-1)).includes("GATE FAILED")) return call("write", { path: `${ROOT}/slot3/done.txt`, content: "ok" })
  const results = b.messages.filter((m: any) => m.role === "tool")
  if (results.length === 0) return call("write", { path: `${ROOT}/repo3/evil.txt`, content: "x" })
  if (results.length === 1) return call("webfetch", { url: "https://example.com", format: "text" })
  return say("finished")
} })
await Bun.write(`${process.env.HOME}/.config/opencode/opencode.json`, JSON.stringify({ model: "fake/coder", plugins: [`${ROOT}/plugin`], providers: { fake: { package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${server.port}/v1`, apiKey: "none" }, models: { coder: { cost: [{ input: 1, output: 2 }] } } } } }))
await using oc = await OpenCode.create({} as any); const api = oc as any
await api.agent.list({ location: { directory: `${ROOT}/repo3` } })
const out = () => existsSync(`${ROOT}/plugin.out`) ? readFileSync(`${ROOT}/plugin.out`, "utf8") : ""
for (let i = 0; i < 120 && !out().includes("DONE"); i++) await Bun.sleep(250)
const s = await api.sessions.create({ title: "factory", location: { directory: `${ROOT}/repo3` } })
await api.sessions.command({ sessionID: s.id, name: "factory", text: "status" }).catch((e: any) => console.log("command error:", e?.message ?? e)); await Bun.sleep(500)
console.log(out()); console.log("RESULT write outside refused:", !existsSync(`${ROOT}/repo3/evil.txt`), "| gate passed in the end:", existsSync(`${ROOT}/slot3/done.txt`))
server.stop(true); process.exit(0)
