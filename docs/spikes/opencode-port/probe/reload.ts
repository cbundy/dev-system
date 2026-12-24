// What happens to a running server when a local plugin's files change, and when the plugin is broken. See ../README.md.
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { answer, call, finish, lines, log, say, scriptedModel, serve, sleep, until, workspace } from "./lib"
const w = workspace("reload", ["slot"]), plugins = `${w.dir}/plugins`
const put = (file: string, text: string) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
// Laid out as the factory would be: an entry folder that imports from a sibling plugin's folder.
const entry = (v: number) => `import { Plugin } from "@opencode/plugin"
import { appendFileSync } from "node:fs"
import { helper } from "./helper"
import { shared } from "../shared/rules"
const log = (x: string) => appendFileSync(${JSON.stringify(w.out)}, x + "\\n")
export default Plugin.define({ id: "reload-probe", async setup(ctx) {
  const v = "entry${v} helper" + helper + " shared" + shared, where = ctx.location.directory.split("/").at(-1)
  log("setup " + where + " " + v)
  await ctx.agent.transform(a => a.update("builder", x => { x.mode = "primary"; x.system = "You are the builder."; x.permissions = [{ action: "*", resource: "*", effect: "allow" }] as any }))
  await ctx.tool.hook("execute.before", e => { log("guard " + where + " " + v + " " + e.tool); if (e.tool === "write") throw new Error("write guard") })
  if (where === "main") setInterval(() => log("timer nobody cleared " + v), 500)
  return () => log("cleanup " + where + " " + v)
} })
`
const helper = (v: number) => put(`${plugins}/entry/helper.ts`, `export const helper = ${v}\n`), shared = (v: number) => put(`${plugins}/shared/rules.ts`, `export const shared = ${v}\n`)
put(`${plugins}/entry/package.json`, `{ "name": "reload-probe", "version": "0.0.1", "type": "module", "exports": { ".": "./index.ts" } }`); put(`${plugins}/entry/index.ts`, entry(1)); helper(1); shared(1)
let release = () => {}; const model = scriptedModel(async t => {
  if (t.text.includes("SLOW")) { if (!t.toolResults.length) return call("shell", { command: "sleep 6; echo slept" }); return t.toolResults.length === 1 ? call("write", { path: "from-slow.txt", content: "x" }) : say(`slow agent saw: ${t.toolResults.map(r => r.slice(0, 40)).join(" then ")}`) }
  return t.toolResults.length ? say(t.toolResults.at(-1)!.slice(0, 80)) : call("write", { path: "from-quick.txt", content: "x" })
})
const config = { plugins: [`${plugins}/entry`], agents: {} }, open = (env?: Record<string, string>) => serve({ home: `${w.dir}/home`, cwd: w.main, model: model.url, config, env })
let s = await open(); await s.wake(w.main)
const setups = () => lines(w.out).filter(l => l.startsWith("setup main"))
const change = async (what: string, edit: () => void, expect: string) => { const n = setups().length, t = Date.now(); edit(); await until(() => setups().length > n, 6000); await sleep(300); const last = setups().at(-1)!; log(what, "->", setups().length > n ? `set up again after ${Date.now() - t - 300} ms:` : "nothing:", last); return setups().length > n && last.includes(expect) }
const start = async (text: string) => { const x = (await s.api("POST", "/api/session", { title: text, agent: "builder", location: { directory: w.slot("slot") } })).data; await s.api("POST", `/api/session/${x.id}/prompt`, { text }); return x.id as string }
const wait = (id: string) => s.api("POST", `/api/experimental/session/${id}/wait`), final = async (id: string) => (await s.messages(id)).filter(m => m.type === "assistant").at(-1)?.content.at(-1)?.text ?? "no answer"

answer("Editing the plugin's entry file reloads it in a running server", await change("entry", () => put(`${plugins}/entry/index.ts`, entry(2)), "entry2"))
answer("The old copy is told to clean up", lines(w.out).includes("cleanup main entry1 helper1 shared1"))
await sleep(1500); answer("A timer the old copy doesn't clear stops by itself", !lines(w.out).slice(-3).some(l => l.startsWith("timer") && l.includes("entry1")))
answer("Editing another file in its folder reloads it", await change("helper", () => helper(2), "helper2"))
answer("Editing a file it imports from a sibling folder reloads it", await change("shared", () => shared(2), "shared2"))
const slow = await start("SLOW"); await sleep(2500); await change("entry, with an agent at work", () => put(`${plugins}/entry/index.ts`, entry(3)), "entry3"); await wait(slow)
const said = await final(slow); log("the agent ended with:", said)
answer("An agent at work carries on through a reload", said.includes("slept")); answer("Its next call meets the new rules", lines(w.out).some(l => l.startsWith("guard slot entry3") && l.endsWith("write")), lines(w.out).findLast(l => l.startsWith("guard")) ?? "")
const state = async () => (await s.plugins(w.main)).filter(p => JSON.stringify(p).includes(plugins) || p.id === "reload-probe").map(p => p.state)
await change("entry broken", () => put(`${plugins}/entry/index.ts`, "export default {{{"), "never"); log("plugin list says:", await state())
const quick = await start("quick"); await wait(quick); answer("A broken edit leaves the old copy, and its guard, in place", (await final(quick)).includes("write guard"), await final(quick))
await s.stop(); s = await open(); await s.api("GET", `/api/agent?location%5Bdirectory%5D=${encodeURIComponent(w.main)}`); await until(async () => (await state()).length, 30_000); log("started with a broken plugin, list says:", await state())
answer("A server that starts with a broken plugin says so when asked for its plugins", (await state()).some(x => x.status === "failed"))
const y = (await s.api("POST", "/api/session", { title: "unguarded", location: { directory: w.slot("slot") } })).data; await s.api("POST", `/api/session/${y.id}/prompt`, { text: "quick" }); await wait(y.id)
answer("It then refuses to run agents", !(await final(y.id)).includes("Created"), `an agent's write: ${await final(y.id)}`)
await s.stop(); put(`${plugins}/entry/index.ts`, entry(4)); s = await open({ OPENCODE_DISABLE_FILEWATCHER: "1" }); await s.wake(w.main)
answer("OPENCODE_DISABLE_FILEWATCHER=1 turns the reload off", !await change("entry, watcher off", () => put(`${plugins}/entry/index.ts`, entry(5)), "entry5"))
await s.stop(); model.stop(); finish()
