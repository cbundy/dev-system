// Runs ../real-model.ts against a scripted model service that checks the key, lists prices and reports cost, as OpenRouter does. Costs nothing.
import { randomBytes } from "node:crypto"
import { writeFileSync } from "node:fs"
import { ROOT, answer, call, finish, say, scriptedModel, workspace } from "./lib"
const w = workspace("real-model-check"), key = `probe-${randomBytes(24).toString("hex")}`, keyFile = `${w.dir}/key`; writeFileSync(keyFile, `${key}\n`, { mode: 0o600 })
let mode = "", wrongKey = 0, usageCost = 0.002
const good = `/** Reads a duration such as "1h30m" or "1w2d" and returns seconds. */\nexport function parseDuration(text) {\n  const units = { w: 604800, d: 86400, h: 3600, m: 60, s: 1 }\n  if (!/^(\\d+[wdhms])+$/.test(text)) throw new Error("not a duration: " + text)\n  let total = 0\n  for (const [, n, unit] of text.matchAll(/(\\d+)([wdhms])/g)) total += Number(n) * units[unit]\n  return total\n}\n`
const steps = [
  () => call("read", { path: "duration.mjs" }), () => call("write", { path: `${ROOT}/work/real-model/main/duration.mjs`, content: good }), () => call("write", { path: "duration.mjs", content: good }),
  () => call("answer", { outcome: "finished", summary: "short" }), () => call("answer", { outcome: "done", summary: "parseDuration now reads days and weeks.", files: ["duration.mjs"] }), () => say("Done."),
  () => call("edit", { path: "NOTES.md", oldString: "- parseDuration: reads hours, minutes and seconds", newString: "- parseDuration: reads weeks, days, hours, minutes and seconds\n- parseDuration now reads days and weeks" }), () => say("The note is added."),
]
let step = 0; const inner = scriptedModel(() => mode === "endless" ? call("read", { path: "duration.mjs" }) : (steps[step++] ?? (() => say("nothing left to do")))())
const service = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
  const path = new URL(req.url).pathname
  if (req.headers.get("authorization") !== `Bearer ${key}`) { wrongKey++; return Response.json({ error: { message: `no such key: ${req.headers.get("authorization")}` } }, { status: 401 }) }
  if (path.endsWith("/models")) return Response.json({ data: [{ id: "probe/scripted-1", name: "Scripted", context_length: 64000, pricing: { prompt: "0.000001", completion: "0.000002" }, supported_parameters: ["tools"], architecture: { input_modalities: ["text"], output_modalities: ["text"] } }] })
  if (mode === "refused") return Response.json({ error: { message: `key ${key} has no credit` } }, { status: 402 })
  const r = await fetch(inner.url + "/chat/completions", { method: "POST", body: await req.text() }); return new Response((await r.text()).replaceAll('"total_tokens":110', `"total_tokens":110,"cost":${usageCost}`), { headers: { "content-type": "text/event-stream" } })
} })
let everything = ""
const run = async (name: string, m: string, extra: Record<string, string> = {}) => {
  mode = m; step = 0; console.log(`\n===== ${name}`)
  const p = Bun.spawn([process.execPath, `${ROOT}/real-model.ts`], { env: { PATH: process.env.PATH!, HOME: w.dir, PROBE_MODEL: "probe/scripted-1", PROBE_BASE_URL: `http://127.0.0.1:${service.port}/api/v1`, PROBE_KEY_FILE: keyFile, ...extra }, stdout: "pipe", stderr: "pipe", stdin: "ignore" })
  const out = await new Response(p.stdout).text() + await new Response(p.stderr).text(); await p.exited; everything += out; console.log(out.trim()); return { out, code: p.exitCode }
}
const whole = await run("a builder that works", "works"), turns = await run("a builder that never stops", "endless", { PROBE_MAX_TURNS: "5" })
usageCost = 0.02; const cost = await run("an expensive one", "endless", { PROBE_MAX_COST: "0.09" }), refused = await run("a service that refuses and repeats the key", "refused")
const compatible = (usageCost = 0.002, await run("through the plain OpenAI-compatible package", "works", { PROBE_PACKAGE: "@opencode/ai/providers/openai-compatible" }))
const missing = await run("a model that isn't listed", "works", { PROBE_MODEL: "probe/none" }), noKey = await run("no key", "works", { PROBE_KEY_FILE: `${w.dir}/nothing` })
console.log("")
answer("The whole check passes end to end", whole.code === 0 && whole.out.includes("RESULT YES"))
answer("The turn limit stops it", turns.code === 1 && turns.out.includes("LIMIT: 5 turns used") && turns.out.includes("TURNS 5 "))
answer("The cost limit stops it before it is passed", cost.code === 1 && cost.out.includes("LIMIT: $") && Number(cost.out.match(/COST \$([\d.]+)/)![1]) <= 0.09, cost.out.match(/COST \S+/)?.[0])
answer("A refusal by the service ends it with a NO", refused.code === 1 && refused.out.includes("RESULT NO"))
answer("It also works through the plain OpenAI-compatible package", compatible.code === 0)
answer("An unknown model or a missing key ends it before anything is sent", missing.code === 2 && noKey.code === 2)
answer("Every request carried the key", wrongKey === 0); answer("The key is in none of the output", !everything.includes(key))
service.stop(true); inner.stop(); finish()
