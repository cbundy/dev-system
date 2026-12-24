// The managed server comes back after a kill, but the plugin no longer loads. What does the agent that was at work do? See ../README.md.
// Once with the agent defined by the plugin, and once with it defined in OpenCode's config. Before that: what happens while a plugin is still loading.
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { ROOT, answer, call, finish, lines, log, note, say, scriptedModel, serve, sleep, until, workspace } from "./lib"
{
  console.log("\n===== a plugin that takes 3 seconds to load")
  const w = workspace("slow-plugin", ["slot"]), slot = w.slot("slot"), plugin = `${w.dir}/plugin`; mkdirSync(plugin)
  const model = scriptedModel(t => { if (t.toolResults.length) return say("done"); note(w.out, "model called"); return call("write", { path: `${slot}/early.txt`, content: "x" }) })
  writeFileSync(`${plugin}/package.json`, `{ "name": "slow-plugin", "version": "0.0.1", "type": "module", "exports": { ".": "./index.ts" } }`)
  writeFileSync(`${plugin}/index.ts`, `import { Plugin } from "@opencode/plugin"
import { appendFileSync } from "node:fs"
const log = (x: string) => appendFileSync(${JSON.stringify(w.out)}, x + "\\n")
export default Plugin.define({ id: "slow-plugin", async setup(ctx) {
  await new Promise(r => setTimeout(r, 3000)); await ctx.tool.hook("execute.before", e => { log("guard " + e.tool); throw new Error("write guard") }); log("loaded " + ctx.location.directory.split("/").at(-1))
} })
`)
  const s = await serve({ home: `${w.dir}/home`, cwd: w.main, model: model.url, service: true, config: { plugins: [plugin] } })
  await s.api("GET", `/api/agent?location%5Bdirectory%5D=${encodeURIComponent(w.main)}`); const listed = (await s.plugins(w.main)).length
  const x = (await s.api("POST", "/api/session", { title: "early", location: { directory: slot } })).data; await s.api("POST", `/api/session/${x.id}/prompt`, { text: "go" })
  await until(() => lines(w.out).some(l => l.startsWith("guard")) || existsSync(`${slot}/early.txt`)); await s.wake(w.main); for (const l of lines(w.out)) log("in order:", l)
  answer("The request that wakes a folder returns only when its plugins have loaded", listed > 0, `plugins listed right after it: ${listed}, a moment later: ${(await s.plugins(w.main)).length}`)
  const at = (l: string) => lines(w.out).indexOf(l)
  answer("An agent prompted while they load waits for them, and meets the guard", at("loaded slot") >= 0 && at("model called") > at("loaded slot") && !existsSync(`${slot}/early.txt`))
  await s.stop(); model.stop()
}
for (const where of ["plugin", "config"] as const) {
  console.log(`\n===== the agent is defined in the ${where}`)
  const w = workspace(`broken-${where}`, ["slot"]), slot = w.slot("slot"), plugin = `${w.dir}/loop-plugin`, good = () => cpSync(`${ROOT}/loop-plugin`, plugin, { recursive: true }); good()
  let waiting = false, restarted = false
  const model = scriptedModel(async t => {
    if (!t.text.includes("Build issue")) return say("ok")
    if (restarted) return t.toolResults.at(-1)?.includes("step2.txt") ? say("finished") : call("write", { path: `${slot}/step2.txt`, content: "x" })
    if (!t.toolResults.length) return call("write", { path: `${slot}/step1.txt`, content: "x" })
    waiting = true; await new Promise(r => { t.signal.addEventListener("abort", r); setTimeout(r, 60_000) }); return say("too late")
  })
  const agents = where === "config" ? { builder: { mode: "primary", system: "You are the builder.", permissions: [{ action: "*", resource: "*", effect: "allow" }] } } : {}
  const start = (port?: number) => serve({ home: `${w.dir}/home`, cwd: w.main, model: model.url, port, service: true, config: { agents, plugins: [{ package: plugin, options: { root: ROOT, main: w.main, out: w.out, slots: { 1: slot } } }] } })
  let s = await start(); await s.wake(w.main); await until(() => waiting); await sleep(500)
  const id = (await s.get("/api/session")).find((x: any) => x.title === "build #1").id, session = () => s.get(`/api/session/${id}`)
  const guarded = () => lines(w.out).filter(l => l === `tool hook in ./work/broken-${where}/slot | builder write`).length
  const before = guarded(); await s.stop("SIGKILL"); writeFileSync(`${plugin}/index.ts`, "export default {{{"); restarted = true
  s = await start(s.port); const x = await until(async () => { const v = await session(); return v.outcome && v }, 20_000)
  const error = (await s.messages(id)).findLast((m: any) => m.error)?.error; log("the server is back, the agent's session:", x?.outcome ?? "not ended", "| last error:", error?.message ?? "none")
  answer(`${where}: the plugin list shows the failure`, (await s.plugins(slot)).some(p => p.state?.status === "failed"))
  answer(`${where}: the agent carries on without the plugin's hooks`, existsSync(`${slot}/step2.txt`) && guarded() === before, `its session: ${x?.outcome ?? "not ended"}${x?.outcome === "failed" ? `, ${error?.message}` : ""}`)
  if (x?.outcome === "failed") {
    await s.stop(); good(); s = await start(s.port); await s.wake(w.main); await sleep(3000); log("plugin repaired and server restarted, the agent's session:", (await session()).outcome)
    answer(`${where}: it carries on by itself once the plugin loads again`, existsSync(`${slot}/step2.txt`))
    await s.api("POST", `/api/session/${id}/prompt`, { text: "CARRY ON: the server restarted. Check what is already done, then finish." }); await s.api("POST", `/api/experimental/session/${id}/wait`)
    const writes = (await s.messages(id)).flatMap((m: any) => m.type === "assistant" ? m.content : []).filter((c: any) => c.type === "tool" && c.name === "write" && c.state.status === "completed").length
    answer(`${where}: one message then brings it to its end, with its history and under the hooks`, (await session()).outcome === "succeeded" && existsSync(`${slot}/step2.txt`) && writes === 2 && guarded() === before + 1)
  }
  await s.stop(); model.stop()
}
finish()
