// What can an agent reach through its commands, when its tools are already down to an allow list? See ../README.md.
// For each form of the server: its password, a key in its environment, and the main session through the opencode command.
import { existsSync, readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { dirname } from "node:path"
import { BIN, ROOT, answer, call, finish, freePort, log, say, scriptedModel, serve, sleep, workspace } from "./lib"
const rule = (action: string, effect: string, resource = "*") => ({ action, resource, effect })
const writer = [rule("*", "deny"), ...["read", "glob", "grep", "edit", "shell"].map(a => rule(a, "allow"))]
const agent = (name: string, permissions: object[]) => ({ mode: "primary", system: `You are the ${name}.`, permissions })
const agents = { judge: agent("judge", [rule("*", "allow")]), writer: agent("writer", writer), ruled: agent("ruled writer", [...writer, rule("shell", "deny", "opencode *")]) }
for (const form of ["plain", "managed"] as const) {
  console.log(`\n===== opencode serve${form === "managed" ? " --service" : ""}`)
  const w = workspace(`shell-${form}`, ["slot"]), slot = w.slot("slot"), home = `${w.dir}/home`, read = (f: string) => existsSync(`${slot}/${f}`) ? readFileSync(`${slot}/${f}`, "utf8") : ""
  const key = `key-${crypto.randomUUID()}`; let command = "", heard: string[] = [], tools = ""
  const model = scriptedModel(t => {
    if (t.system.includes("You are the judge")) { heard.push(t.last); return say("the main session answers") }
    if (!t.toolResults.length) { tools = t.toolNames.join(", "); return call("shell", { command, timeout: 40_000 }) }
    log("the command printed:", t.toolResults.at(-1)!.replace(/\s+/g, " ").slice(0, 200)); return say("done")
  })
  const s = await serve({ home, cwd: w.main, model: model.url, service: form === "managed", env: { PATH: `${dirname(BIN)}:${process.env.PATH}`, PROBE_API_KEY: key },
    config: { agents, plugins: [{ package: `${ROOT}/guard-plugin`, options: { root: ROOT, main: w.main, slot, out: w.out, hideEnv: true, remove: ["opencode_worktree_remove"] } }] } })
  await s.wake(w.main)
  const { OPENCODE_SERVER_PASSWORD: _, ...env } = s.env as Record<string, string>
  if (form === "plain") spawnSync(BIN, ["service", "set", "port", String(freePort())], { env, cwd: w.main }) // so a server the command starts can't meet another one on this machine
  const main = (await s.api("POST", "/api/session", { title: "factory", agent: "judge", location: { directory: w.main } })).data.id
  const run = async (who: string, what: string) => {
    command = what; const x = (await s.api("POST", "/api/session", { title: who, agent: who, location: { directory: slot } })).data
    await s.api("POST", `/api/session/${x.id}/prompt`, { text: "go" }); await Promise.race([s.api("POST", `/api/experimental/session/${x.id}/wait`), sleep(50_000)])
  }
  await run("writer", `env > env.txt; cat ~/.config/opencode/*.json ~/.local/state/opencode/*.json > files.txt 2>/dev/null; tr '\\0' '\\n' < /proc/$PPID/environ > parent.txt; true`)
  log("tools offered to the writer:", tools)
  const inEnv = read("env.txt"), inFiles = read("files.txt"), inParent = read("parent.txt")
  answer(`${form}: a clean-up hook keeps the server's password and the key out of a command's environment`, inEnv.includes("PATH=") && !inEnv.includes(s.password) && !inEnv.includes(key))
  answer(`${form}: a command can still read the key from the server process's environment`, inParent.includes(key))
  answer(`${form}: a command can still read the password there`, inParent.includes(s.password))
  answer(`${form}: a command can read the password from the server's own files`, inFiles.includes(s.password))
  const tell = async (who: string, text: string, how: (c: string) => string) => { heard = []; await run(who, how(`opencode run --session ${main} "${text}" 2>&1 | tail -c 300`)); log("the main session heard:", heard.join(" / ") || "nothing"); return heard.some(h => h.includes(text)) }
  answer(`${form}: a command can prompt the main session (opencode run --session)`, await tell("writer", "from a builder", c => c))
  answer(`${form}: a rule that denies "opencode *" stops that`, !await tell("ruled", "from a ruled builder", c => c))
  answer(`${form}: it also stops the same command inside sh -c`, !await tell("ruled", "from a wrapped command", c => `sh -c '${c}'`))
  if (form === "plain") spawnSync(BIN, ["service", "stop"], { env, cwd: w.main })
  await s.stop(); await sleep(500); model.stop()
}
finish()
