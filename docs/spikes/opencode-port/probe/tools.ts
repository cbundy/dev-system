// Which tools an agent is offered, by its permission rules. See ../README.md.
import { ROOT, answer, call, finish, log, say, scriptedModel, serve, workspace } from "./lib"
const w = workspace("tools"), offered: Record<string, string[]> = {}, skills: Record<string, string> = {}; let result = ""
const model = scriptedModel(t => {
  const who = t.system.match(/You are agent (\w+)/)?.[1] ?? "?"
  if (t.toolResults.length) { result = t.toolResults.at(-1)!; return say("done") }
  offered[who] = t.toolNames; skills[who] = [...t.system.matchAll(/<id>(.*?)<\/id>/g)].map(m => m[1]).join(", ")
  return t.last === "list" ? call("execute", { code: `return (await search({ query: "session automation worktree image", limit: 80 })).items.map(i => i.path.replace("tools.", ""))` }) : say("done")
})
const rule = (action: string, effect: string) => ({ action, resource: "*", effect }), allow = (...a: string[]) => a.map(x => rule(x, "allow"))
const permissions: Record<string, object[]> = {
  everything: [rule("*", "allow")],
  noscripts: [rule("*", "allow"), rule("execute", "deny")],
  writer: [rule("*", "deny"), ...allow("read", "glob", "grep", "edit", "shell")],
  writer2: [rule("*", "deny"), ...allow("read", "glob", "grep", "edit", "shell"), rule("opencode_worktree_remove", "deny")],
  reader: [rule("*", "deny"), ...allow("read", "glob", "grep")],
}
const agents = Object.fromEntries(Object.entries(permissions).map(([k, v]) => [k, { mode: "primary", system: `You are agent ${k}.`, permissions: v }]))
const serveWith = (plugins: object[]) => serve({ home: `${w.dir}/home`, cwd: w.main, model: model.url, config: { agents, plugins } })
let s = await serveWith([])
const run = async (agent: string) => {
  const x = (await s.api("POST", "/api/session", { title: agent, agent, location: { directory: w.main } })).data
  await s.api("POST", `/api/session/${x.id}/prompt`, { text: agent === "everything" ? "list" : "hi" }); await s.api("POST", `/api/experimental/session/${x.id}/wait`)
  log(agent.padEnd(10), "| tools:", offered[agent]?.join(", "), "| skills:", skills[agent] || "none")
}
for (const agent of Object.keys(permissions)) await run(agent)
log("everything, through scripts:", result.replace(/\s+/g, " "))
const risky = /session_create|session_prompt|session_interrupt|session_move|worktree_remove|automation_create|generate_video/
answer("An agent allowed everything can start, prompt and stop other sessions through a script", /session\.create/.test(result) && /session\.prompt/.test(result) && /session\.interrupt/.test(result))
answer("Denying the script tool (execute) takes those away", !offered.noscripts!.some(t => risky.test(t)), `instead ${offered.noscripts!.filter(t => risky.test(t)).length} of them become ordinary tools`)
answer("Deny everything, then allow by name, leaves only what was named", offered.writer!.every(t => ["read", "glob", "grep", "edit", "write", "shell"].includes(t)), `also offered: ${offered.writer!.filter(t => !["read", "glob", "grep", "edit", "write", "shell"].includes(t)).join(", ") || "nothing"}`)
answer("Naming opencode_worktree_remove in a deny rule removes it", !offered.writer2!.includes("opencode_worktree_remove"), offered.writer2!.join(", "))
answer("An agent allowed only read, glob and grep has no tool that writes", offered.reader!.every(t => ["read", "glob", "grep"].includes(t)), offered.reader!.join(", "))
await s.stop(); s = await serveWith([{ package: `${ROOT}/guard-plugin`, options: { root: ROOT, main: w.main, slot: w.main, out: w.out, remove: ["opencode_worktree_remove"] } }]); await s.wake(w.main); await run("writer")
answer("A plugin can remove it for every agent", !offered.writer!.includes("opencode_worktree_remove"), offered.writer!.join(", "))
await s.stop(); model.stop(); finish()
