// Records what each tool call looks like to a plugin, and refuses writes outside the slot whoever makes them. See ../../README.md.
import { Plugin } from "@opencode/plugin"
import { appendFileSync } from "node:fs"
import { resolve } from "node:path"
/** Every file a patch names, including where it moves one to. */
export const patchFiles = (text: string) => [...text.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map(m => m[1].trim())
export default Plugin.define({ id: "guard-probe", async setup(ctx) {
  const o = ctx.options as { root: string; main: string; slot: string; out: string; hideEnv?: boolean; remove?: string[] }, dir = ctx.location.directory
  const log = (...a: unknown[]) => appendFileSync(o.out, a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ").replaceAll(o.root, ".") + "\n")
  await ctx.agent.transform(a => { for (const [name, mode] of [["builder", "primary"], ["helper", "subagent"]] as const) a.update(name, x => { x.mode = mode; x.description = name; x.system = `You are the ${name}.`; x.permissions = [{ action: "*", resource: "*", effect: "allow" }] as any }) })
  await ctx.tool.hook("execute.before", async e => {
    const s = await ctx.session.get({ sessionID: e.sessionID }) as any, input = e.input as any
    log("tool hook in", dir, "|", e.agent, e.tool, e.codemode ? "(from a script)" : "", "| session:", s.title, s.parentID ? "(has a parent)" : "", "| input keys:", Object.keys(input ?? {}))
    const files = e.tool === "patch" ? patchFiles(input.patchText) : ["write", "edit"].includes(e.tool) ? [input.path] : []
    if (e.tool === "patch") log("patch names", files)
    const bad = files.filter(f => !resolve(s.location.directory, f).startsWith(o.slot + "/"))
    if (bad.length) { log("refused", e.agent, e.tool, bad); throw new Error(`write guard: ${bad.join(", ")} is outside your slot`) }
  })
  await ctx.permission.hook("evaluate", e => { log("permission hook in", dir, "|", e.agent ?? "", e.action, e.resources, "->", e.effect) })
  if (o.remove) await ctx.tool.transform(t => o.remove!.forEach(id => t.remove(id)))
  if (o.hideEnv) await ctx.shell.hook("create.before", e => { for (const k of Object.keys(e.env)) if (/PASSWORD|KEY|TOKEN/.test(k)) delete e.env[k] })
} })
