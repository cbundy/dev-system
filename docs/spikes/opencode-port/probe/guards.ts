// Do the plugin's hooks cover a helper an agent starts, a script it runs, and a patch with several files? See ../README.md.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { ROOT, answer, call, finish, lines, log, say, scriptedModel, serve, sleep, until, workspace } from "./lib"
const w = workspace("guards", ["slot"]), slot = w.slot("slot"), inMain = (f: string) => existsSync(`${w.main}/${f}`), read = (f: string) => existsSync(`${slot}/${f}`) ? readFileSync(`${slot}/${f}`, "utf8") : ""
const patch = (moveTo: string) => `*** Begin Patch\n*** Add File: added.txt\n+new\n*** Update File: changed.txt\n@@\n-old\n+changed\n*** Delete File: gone.txt\n*** Update File: moved.txt\n*** Move to: ${moveTo}\n@@\n-old\n+moved\n*** End Patch`
let tools: string[] = [], others: string[] = []
const model = scriptedModel(t => {
  const first = !t.toolResults.length, result = () => { log("model sees:", t.toolResults.at(-1)?.slice(0, 260)); return say("done") }
  if (t.system.includes("You are the helper")) return first ? call("write", { path: `${w.main}/from-helper.txt`, content: "x" }) : result()
  if (t.text.includes("CASE helper")) others = t.toolNames
  if (t.text.includes("CASE helper")) return first ? call("subagent", { agent: "helper", description: "the helper", prompt: "write outside" }) : say("done")
  if (t.text.includes("CASE script write")) return first ? call("execute", { code: `return await tools.write({ path: ${JSON.stringify(`${w.main}/from-script.txt`)}, content: "x" })` }) : result()
  if (t.text.includes("CASE script session")) return first ? call("execute", { code: `return await tools.opencode.session.create({ title: "escaped", directory: ${JSON.stringify(w.main)}, agent: "build", prompt: "CASE escaped" })` }) : result()
  if (t.text.includes("CASE escaped")) return first ? call("shell", { command: "echo x > from-escaped.txt" }) : result()
  if (t.text.includes("CASE patch outside")) { tools = t.toolNames; return first ? call("patch", { patchText: patch(`${w.main}/from-patch.txt`) }) : result() }
  if (t.text.includes("CASE patch inside")) return first ? call("patch", { patchText: patch("sub/moved.txt") }) : result()
  if (t.text.includes("CASE env")) return first ? call("shell", { command: `env > env.txt; echo x > ${w.main}/from-shell.txt` }) : result()
  return say("done")
})
const open = (hideEnv: boolean) => serve({ home: `${w.dir}/home`, cwd: w.main, model: model.url, config: { plugins: [{ package: `${ROOT}/guard-plugin`, options: { root: ROOT, main: w.main, slot, out: w.out, hideEnv } }] }, extraModels: { "gpt-probe": {} } })
let s = await open(false); await s.wake(w.main)
const run = async (text: string, id = "coder", settle = 0) => {
  console.log(`\n===== ${text}`); const n = lines(w.out).length
  const x = (await s.api("POST", "/api/session", { title: text, agent: "builder", model: { providerID: "fake", id }, location: { directory: slot } })).data
  await s.api("POST", `/api/session/${x.id}/prompt`, { text }); await s.api("POST", `/api/experimental/session/${x.id}/wait`); await sleep(settle)
  const l = lines(w.out).slice(n); for (const y of l) log("plugin:", y); return l
}
let l = await run("CASE helper", "coder", 3000)
answer("A helper an agent starts passes the same tool hooks", l.some(x => x.includes("| helper write") && x.includes("(has a parent)")))
answer("Its write outside the slot is refused", l.some(x => x.startsWith("refused helper write")) && !inMain("from-helper.txt"))
l = await run("CASE script write")
answer("A write from a script (Code Mode) passes the same hooks and is refused", !inMain("from-script.txt") && l.some(x => x.includes("builder write (from a script)")))
l = await run("CASE script session", "coder", 3000)
answer("A script can start a session in the main checkout, as another agent", l.some(x => x.includes("| session: escaped")))
answer("The hook sees that call", l.some(x => /builder \S*session\S* \(from a script\)/.test(x)), l.find(x => x.includes("(from a script)")) ?? "")
answer("The session it starts passes the hooks too", l.some(x => x.includes("| build shell")))
for (const f of ["changed.txt", "gone.txt", "moved.txt"]) writeFileSync(`${slot}/${f}`, "old\n")
l = await run("CASE patch outside", "gpt-probe")
answer("patch is offered only to GPT models (and then edit and write are not)", tools.includes("patch") && !tools.includes("write") && !tools.includes("edit") && !others.includes("patch") && others.includes("write"), `GPT: ${tools.join(", ")} | other: ${others.join(", ")}`)
answer("The tool hook gets patch's files as a list", !l.some(x => x.includes("builder patch") && x.includes('input keys: ["patchText"]')), "it gets one string, patchText")
answer("The file names can be read from that string, moves included", l.some(x => x.startsWith("patch names") && ["added.txt", "changed.txt", "gone.txt", "moved.txt", "from-patch.txt"].every(f => x.includes(f))))
answer("Refusing one of them stops the whole patch", !inMain("from-patch.txt") && !existsSync(`${slot}/added.txt`) && read("changed.txt") === "old\n")
l = await run("CASE patch inside", "gpt-probe")
answer("A patch inside the slot goes through", read("added.txt") === "new\n" && read("changed.txt") === "changed\n" && !existsSync(`${slot}/gone.txt`) && read("sub/moved.txt") === "moved\n")
const edit = l.find(x => x.includes("| builder edit")); answer("The permission hook gets every file of a patch", ["added.txt", "changed.txt", "gone.txt", "moved.txt", "sub/moved.txt"].every(f => edit?.includes(f)), edit ?? "no such call")
l = await run("CASE env")
answer("An agent's command can read the server's password from its environment", read("env.txt").includes("OPENCODE_SERVER_PASSWORD=probe"))
answer("A guard on write, edit and patch also stops a shell command that writes outside", !inMain("from-shell.txt"))
await s.stop(); s = await open(true); await s.wake(w.main); await run("CASE env again")
answer("The shell hook can remove it", !read("env.txt").includes("PASSWORD") && read("env.txt").includes("PATH="))
await s.stop(); model.stop(); finish()
