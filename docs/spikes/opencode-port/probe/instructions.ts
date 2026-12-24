// Do CLAUDE.md and .claude/skills reach an agent? Judged by what the model receives. See ../README.md.
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { answer, call, finish, log, say, scriptedModel, serve, workspace } from "./lib"
const w = workspace("instructions"), home = `${w.dir}/home`
const put = (file: string, text: string) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
const skill = (name: string, body: string) => `---\nname: ${name}\ndescription: Use for ${name}\n---\n${body}\n`
put(`${w.main}/CLAUDE.md`, "RULE-REPO from the main checkout\n\n@docs/imported.md\n"); put(`${w.main}/docs/imported.md`, "RULE-IMPORTED\n"); put(`${w.main}/sub/CLAUDE.md`, "RULE-SUBFOLDER\n"); put(`${w.main}/sub/file.txt`, "text\n")
put(`${w.main}/.claude/skills/repo-skill/SKILL.md`, skill("repo-skill", "BODY-REPO-SKILL")); put(`${w.main}/.claude/agents/claude-agent.md`, `---\nname: claude-agent\ndescription: an agent file in Claude's format\n---\nhello\n`)
w.git(w.main, "add", "."); w.git(w.main, "commit", "-q", "-m", "instructions"); w.git(w.main, "worktree", "add", "-q", w.slot("slot"), "-b", "slot"); put(`${w.slot("slot")}/CLAUDE.md`, "RULE-REPO as changed in the slot\n")
put(`${home}/.claude/CLAUDE.md`, "RULE-USER\n"); put(`${home}/.claude/skills/user-skill/SKILL.md`, skill("user-skill", "BODY-USER-SKILL")); put(`${w.dir}/plugin-skills/factory-skill/SKILL.md`, skill("factory-skill", "BODY-FACTORY-SKILL"))
let seen = { first: "", all: "" }, folder = ""
const model = scriptedModel(t => {
  seen.first ||= t.text; seen.all = t.text
  if (t.toolResults.length < 2) return call("skill", { id: ["repo-skill", "factory-skill"][t.toolResults.length] })
  if (t.toolResults.length === 2) return call("read", { path: `${folder}/sub/file.txt` })
  return say("done")
})
const config = { skills: [`${w.dir}/plugin-skills`], agents: { builder: { mode: "primary", system: "You are the builder.", permissions: [{ action: "*", resource: "*", effect: "allow" }] } } }
const run = async (directory: string, env?: Record<string, string>) => {
  const s = await serve({ home, cwd: w.main, model: model.url, config, env }); seen = { first: "", all: "" }; folder = directory
  const x = (await s.api("POST", "/api/session", { title: "t", agent: "builder", location: { directory } })).data
  await s.api("POST", `/api/session/${x.id}/prompt`, { text: "go" }); await s.api("POST", `/api/experimental/session/${x.id}/wait`)
  const agents = (await s.get(`/api/agent?location%5Bdirectory%5D=${encodeURIComponent(directory)}`)).map((a: any) => a.id); await s.stop(); return { ...seen, agents }
}
const main = await run(w.main), slot = await run(w.slot("slot")), off = await run(w.main, { OPENCODE_DISABLE_CLAUDE_CODE: "1" })
for (const l of main.first.split("\n")) if (/RULE-|CLAUDE\.md|-skill<|Use for/.test(l)) log("the model receives:", l.trim())
answer("CLAUDE.md in the repo reaches an agent with its own system prompt", main.first.includes("RULE-REPO from the main checkout"))
answer("In a worktree it is the worktree's own CLAUDE.md", slot.first.includes("RULE-REPO as changed in the slot") && !slot.first.includes("from the main checkout"))
answer("A file it imports with @ is included", main.all.includes("RULE-IMPORTED"))
answer("The user's ~/.claude/CLAUDE.md is included", main.first.includes("RULE-USER"))
answer("A subfolder's CLAUDE.md is added once a file there is read", !main.first.includes("RULE-SUBFOLDER") && main.all.includes("RULE-SUBFOLDER"))
answer("Skills in the repo's .claude/skills are listed", main.first.includes("repo-skill"))
answer("Skills in ~/.claude/skills are listed", main.first.includes("user-skill"))
answer("Skills from a folder named in the config are listed", main.first.includes("factory-skill"))
answer("The skill tool loads a skill's text", main.all.includes("BODY-FACTORY-SKILL") && main.all.includes("BODY-REPO-SKILL"))
answer("Agent files in .claude/agents are loaded", main.agents.includes("claude-agent"), `agents: ${main.agents.join(", ")}`)
answer("OPENCODE_DISABLE_CLAUDE_CODE=1 turns CLAUDE.md and .claude/skills off", !off.first.includes("RULE-REPO") && !off.first.includes("repo-skill"))
model.stop(); finish()
