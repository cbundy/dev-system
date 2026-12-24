// A stand-in for the factory, loaded by "opencode serve" from a path in its config. It keeps a main session and a ledger in the main
// checkout, starts one agent per slot from a timer, and after a restart reports what it finds. See ../../README.md.
import { Plugin } from "@opencode/plugin"
import { appendFileSync } from "node:fs"
type Options = { root: string; main: string; out: string; slots: Record<string, string>; repair?: boolean }
type Entry = { issue: string; sessionID: string }
export default Plugin.define({ id: "factory-loop-probe", async setup(ctx) {
  const o = ctx.options as unknown as Options, dir = ctx.location.directory
  const log = (...a: unknown[]) => appendFileSync(o.out, a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ").replaceAll(o.root, ".") + "\n")
  let ledger = (await ctx.storage.get("ledger") ?? []) as Entry[]
  log("setup", dir, "| ledger from storage:", ledger.length, "agents")
  await ctx.agent.transform(a => { for (const name of ["judge", "builder"]) a.update(name, x => { x.mode = "primary"; x.system = `You are the ${name}.`; x.permissions = [{ action: "*", resource: "*", effect: "allow" }] as any }) })
  await ctx.tool.hook("execute.before", e => { log("tool hook in", dir, "|", e.agent, e.tool) })
  await ctx.session.hook("experimental.idle", async e => { log("idle hook in", dir, "|", ((await ctx.session.get({ sessionID: e.sessionID })) as any).title) })
  if (dir !== o.main) return () => log("cleanup", dir)

  const create = (title: string, agent: string, directory: string) => ctx.session.create({ title, agent, model: { providerID: "fake", id: "coder" }, location: { directory } } as any) as Promise<any>
  const report = async (e: Entry) => { // what the loop can learn about an agent it knows from the ledger
    const s = await ctx.session.get({ sessionID: e.sessionID }) as any, t = Date.now()
    log("ledger agent", e.issue, "| outcome:", s.outcome ?? "none", "| last run ended:", s.time.idle !== undefined && s.time.idle >= s.time.busy)
    await ctx.session.wait({ sessionID: e.sessionID } as any)
    const d = await ctx.session.get({ sessionID: e.sessionID }) as any, ended = d.time.idle !== undefined && d.time.idle >= d.time.busy
    log("ledger agent", e.issue, "| wait returned", Date.now() - t < 1000 ? "at once" : "after it ran", "| outcome:", d.outcome ?? "none", "| last run ended:", ended)
    if (ended || !o.repair) return
    log("loop sends", e.issue, "a message to carry on")
    await ctx.session.prompt({ sessionID: e.sessionID, text: "CARRY ON: the server restarted. Check what is already done, then finish." } as any); await ctx.session.wait({ sessionID: e.sessionID } as any)
    log("ledger agent", e.issue, "| after the message, outcome:", ((await ctx.session.get({ sessionID: e.sessionID })) as any).outcome)
  }
  let ticks = 0
  const timer = setInterval(async () => {
    if (++ticks % 10 === 0) log("tick", String(ticks))
    if (ticks !== 1) return
    try {
      if (!await ctx.storage.get("main-session")) { const s = await create("factory", "judge", o.main); await ctx.storage.set("main-session", s.id); log("main session created") } else log("main session known from storage")
      if (ledger.length) { await Promise.all(ledger.map(report)); return }
      for (const [issue, slot] of Object.entries(o.slots)) { const s = await create(`build #${issue}`, "builder", slot); ledger = [...ledger, { issue, sessionID: s.id }]; await ctx.storage.set("ledger", ledger); await ctx.session.prompt({ sessionID: s.id, text: `Build issue ${issue}` } as any) }
      log("loop started", ledger.length, "agents")
      await Promise.all(ledger.map(async e => { await ctx.session.wait({ sessionID: e.sessionID } as any); log("agent", e.issue, "wait returned | outcome:", ((await ctx.session.get({ sessionID: e.sessionID })) as any).outcome ?? "none") }))
    } catch (e: any) { log("loop error:", String(e?.message ?? e).split("\n")[0].slice(0, 60)) }
  }, 300)
  return () => { clearInterval(timer); log("cleanup", dir) }
} })
