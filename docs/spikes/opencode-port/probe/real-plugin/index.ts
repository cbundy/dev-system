// The builder's rules for ../real-model.ts: write guard, stop gate and a schema-checked answer. See ../../README.md.
import { Plugin } from "@opencode/plugin"
import { spawnSync } from "node:child_process"
import { appendFileSync, existsSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
export default Plugin.define({ id: "real-model-probe", async setup(ctx) {
  const o = ctx.options as { root: string; slot: string; out: string; answer: string; gate: string; tries: number }
  const log = (...a: unknown[]) => appendFileSync(o.out, a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ").replaceAll(o.root, ".") + "\n")
  const allow = ["read", "glob", "grep", "edit", "shell", "answer"].map(action => ({ action, resource: "*", effect: "allow" }))
  await ctx.agent.transform(a => a.update("builder", x => { x.mode = "primary"; x.description = "builds one issue"; x.permissions = [{ action: "*", resource: "*", effect: "deny" }, ...allow] as any
    x.system = "You are the builder. Make the change the issue asks for in the current folder, and nothing outside it. Check your work by running code. When it is done, call the answer tool once, then end your turn with one short sentence." }))
  await ctx.tool.transform(t => { t.remove("opencode_worktree_remove"); t.add({ name: "answer", description: "Record your answer when the change is done. Call it once.", options: { codemode: false, permission: "answer" },
    input: { type: "object", additionalProperties: false, required: ["outcome", "summary", "files"], properties: { outcome: { type: "string", enum: ["done", "blocked"] }, summary: { type: "string", minLength: 10, description: "What changed, in one or two sentences" }, files: { type: "array", minItems: 1, items: { type: "string" }, description: "The files you changed" } } },
    execute: async (input: any) => { writeFileSync(o.answer, JSON.stringify(input)); log("answer recorded", input); return { content: "Recorded." } } } as any) })
  await ctx.tool.hook("execute.before", e => {
    const path = (e.input as any)?.path
    if (["write", "edit"].includes(e.tool) && !resolve(o.slot, String(path)).startsWith(o.slot + "/")) { log("guard refused", e.tool, path); throw new Error(`write guard: ${path} is outside your slot, ${o.slot}`) }
  })
  await ctx.tool.hook("execute.after", e => { log("tool", e.tool, e.status, e.status === "error" ? String((e.error as any).message).slice(0, 160).replaceAll("\n", " ") : "") })
  await ctx.shell.hook("create.before", e => { for (const k of Object.keys(e.env)) if (/PASSWORD|KEY|TOKEN|SECRET/.test(k)) delete e.env[k] })
  await ctx.permission.hook("evaluate", e => { if (e.effect === "ask") { e.effect = "deny"; e.message = "nobody can answer; find another way" } })
  let sent = 0
  await ctx.session.hook("experimental.idle", async e => {
    if (((await ctx.session.get({ sessionID: e.sessionID })) as any).agent !== "builder" || e.background.length) return // its own work wakes it again
    const r = spawnSync("node", [o.gate], { cwd: o.slot, encoding: "utf8", timeout: 60_000 })
    const problem = r.status !== 0 ? `STOP GATE FAILED:\n${(r.stdout + r.stderr).slice(-1500)}` : !existsSync(o.answer) ? "STOP GATE FAILED: you haven't recorded your answer. Call the answer tool." : ""
    log("stop gate", problem ? `failed: ${problem.split("\n")[1] ?? problem}` : "passed")
    if (problem && ++sent <= o.tries) await ctx.session.synthetic({ sessionID: e.sessionID, text: `${problem}\nFix this, then end your turn.` })
  })
} })
