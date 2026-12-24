// Runs each case of ../wait.ts from inside the server, as the loop would.
import { Plugin } from "@opencode/plugin"
import { appendFileSync } from "node:fs"
export default Plugin.define({ id: "wait-probe", async setup(ctx) {
  const o = ctx.options as { root: string; main: string; slot: string; out: string }
  const log = (...a: unknown[]) => appendFileSync(o.out, a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ").replaceAll(o.root, ".") + "\n")
  await ctx.agent.transform(a => { for (const [name, mode] of [["builder", "primary"], ["helper", "subagent"]] as const) a.update(name, x => { x.mode = mode; x.description = name; x.system = `You are the ${name}.`; x.permissions = [{ action: "*", resource: "*", effect: "allow" }] as any }) })
  await ctx.session.hook("retry", e => { log("retry hook | attempt", e.attempt, "|", (e.error as any).type, "| planned:", e.decision); if (e.attempt > 2) e.decision = { retry: false }; else if (e.decision.retry) e.decision = { retry: true, delay: 200 } })
  await ctx.session.hook("experimental.idle", async e => { const s = await ctx.session.get({ sessionID: e.sessionID }) as any; if (!s.title.startsWith("race")) log("idle hook |", s.title, "| background:", e.background.map(b => b.kind)) })
  if (ctx.location.directory !== o.main) return
  const start = async (title: string, text: string) => { const s = await ctx.session.create({ title, agent: "builder", model: { providerID: "fake", id: "coder" }, location: { directory: o.slot } } as any) as any; await ctx.session.prompt({ sessionID: s.id, text } as any); return s.id as string }
  const text = async (id: string) => ((await ctx.session.context({ sessionID: id } as any)) as any[]).filter(m => m.type === "assistant").at(-1)?.content.findLast((c: any) => c.type === "text")?.text
  const run = async (name: string, during?: (id: string) => Promise<unknown>) => {
    const id = await start(name, `CASE ${name}`), t = Date.now(); let how = "resolved"; const w = ctx.session.wait({ sessionID: id } as any).catch((e: any) => { how = `rejected (${e?.message ?? e})` })
    if (during) { await new Promise(r => setTimeout(r, 1000)); await during(id) }
    await w; const s = await ctx.session.get({ sessionID: id }) as any
    const err = ((await ctx.session.context({ sessionID: id } as any)) as any[]).findLast(m => m.error)?.error
    log(`${name} | wait ${how} after`, `${((Date.now() - t) / 1000).toFixed(1)} s | outcome ${s.outcome ?? "none"}${err ? ` | error ${JSON.stringify(err)}` : ""} | said ${await text(id)}`)
    return id
  }
  void (async () => { for await (const e of ctx.event.subscribe({ types: ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"] } as any)) { const s = await ctx.session.get({ sessionID: (e as any).data.sessionID }) as any; if (!s.title.startsWith("race")) log("event in the main checkout |", s.title, "|", e.type) } })().catch(e => log("event stream ended:", String(e).slice(0, 80)))
  setTimeout(async () => { try {
    await run("refused"); await run("overloaded"); await run("hang", id => ctx.session.interrupt({ sessionID: id } as any))
    for (const name of ["helper", "shell"]) { const id = await run(name); await new Promise(r => setTimeout(r, 5000)); log(`${name} | 5 s later it said`, await text(id)) }
    let early = 0; await Promise.all(Array.from({ length: 40 }, async (_, i) => { const id = await start(`race ${i}`, "quick"); await ctx.session.wait({ sessionID: id } as any); if (((await ctx.session.get({ sessionID: id })) as any).outcome !== "succeeded") early++ })); log(`race | early returns: ${early} of 40`)
  } catch (e: any) { log("error", e?.message ?? String(e)) } log("DONE") }, 300)
} })
