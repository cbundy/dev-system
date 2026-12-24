// Loaded by OpenCode from a path in its config, as the factory would be. See ../../README.md.
import { Plugin } from "@opencode/plugin"
import { spawnSync } from "node:child_process"
import { appendFileSync } from "node:fs"
const ROOT = process.env.PROBE_ROOT!, MAIN = `${ROOT}/repo3`, SLOT = `${ROOT}/slot3`
const log = (...a: unknown[]) => appendFileSync(`${ROOT}/plugin.out`, a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ") + "\n")
let loads = 0 // module state: 2 after both folders load if they share one module
export default Plugin.define({ id: "factory-probe", async setup(ctx) {
  const here = ctx.location.directory.replace(ROOT, "."); loads++
  log("setup", here, "| module loads seen:", loads, "| storage from main:", await ctx.storage.get("from-main") ?? "none")
  await ctx.agent.transform(a => { a.update("builder", x => { x.mode = "primary"; x.system = "You are the builder."; x.permissions = [{ action: "*", resource: "*", effect: "allow" }, { action: "webfetch", resource: "*", effect: "ask" }] as any }) })
  await ctx.command.transform(c => { c.add({ name: "factory", description: "Factory controls", execute: async i => { log("command /factory in", here, "text:", i.prompt.text) } }) })
  await ctx.tool.hook("execute.before", e => {
    const p = (e.input as any)?.path
    if (e.agent === "builder" && e.tool === "write" && !String(p).startsWith(SLOT + "/")) { log("guard refused", e.tool, "| hook ran in", here); throw new Error(`write guard: ${p} is outside your slot`) }
  })
  await ctx.permission.hook("evaluate", e => { if (e.effect === "ask") { log("permission", e.action, "ask -> deny | hook ran in", here); e.effect = "deny"; e.message = "nobody can answer; find another way" } })
  await ctx.session.hook("experimental.idle", async e => {
    const s = await ctx.session.get({ sessionID: e.sessionID }) as any
    if (s.agent !== "builder") return
    const r = spawnSync("sh", ["-c", "test -f done.txt"], { cwd: SLOT }); log("stop gate exit", r.status, "| hook ran in", here)
    if (r.status !== 0) await ctx.session.synthetic({ sessionID: e.sessionID, text: "GATE FAILED: test -f done.txt exited 1. Fix it." })
  })
  if (ctx.location.directory !== MAIN) return
  await ctx.storage.set("from-main", "yes")
  const t = setTimeout(async () => {
    try {
      const s = await ctx.session.create({ title: "build #1", agent: "builder", model: { providerID: "fake", id: "coder" }, location: { directory: SLOT } } as any)
      await ctx.session.prompt({ sessionID: s.id, text: "Build issue 1" } as any); await ctx.session.wait({ sessionID: s.id } as any)
      const d = await ctx.session.get({ sessionID: s.id }) as any; log("agent finished | cost", d.cost, "| tokens", d.tokens); log("DONE")
    } catch (e: any) { log("ERR", e?.message ?? String(e)); log("DONE") }
  }, 300)
  return () => clearTimeout(t)
} })
