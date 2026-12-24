// The loop under "opencode serve": does it start with nobody connected, can a client join it, and does it stay loaded? See ../README.md.
import { BIN, ROOT, answer, call, finish, lines, log, say, scriptedModel, serve, sleep, terminal, until, workspace } from "./lib"
const w = workspace("server-form", ["slot"])
const model = scriptedModel(t => t.text.includes("Build issue") ? (t.toolResults.length ? say("built") : call("write", { path: `${w.slot("slot")}/work.txt`, content: "ok" })) : say(`main session heard: ${t.last}`))
const plugins = [{ package: `${ROOT}/loop-plugin`, options: { root: ROOT, main: w.main, out: w.out, slots: { 1: w.slot("slot") } } }]
const s = await serve({ home: `${w.dir}/home`, cwd: w.main, model: model.url, config: { plugins } })
log("server started in the main checkout, no request sent")
await sleep(5000)
answer("The loop starts by itself when the server starts in the main checkout", lines(w.out).length > 0, `folders loaded after 5 s: ${(await s.loaded()).length}`)
await s.wake(w.main); log("one request sent, connection closed")
await until(() => lines(w.out).some(l => l.startsWith("agent 1 wait returned")))
for (const l of lines(w.out)) log("plugin:", l)
answer("After one request the loop runs with nobody connected, and its agent finishes", lines(w.out).includes("agent 1 wait returned | outcome: succeeded"))

const sessions = (await s.api("GET", `/api/session?directory=${encodeURIComponent(w.main)}`)).data, main = sessions.find((x: any) => x.title === "factory")
answer("A client finds the main session", !!main, sessions.map((x: any) => x.title).join(", "))
const run = Bun.spawn([BIN, "run", "--server", s.url, "--session", main.id, "hello from a second client"], { cwd: w.main, env: s.env, stdout: "pipe", stderr: "pipe", stdin: "ignore" })
const said = await new Response(run.stdout).text(); await run.exited; log("opencode run printed:", said.trim() || (await new Response(run.stderr).text()).slice(-400))
answer("A second client prompts it and gets the reply", said.includes("main session heard: hello from a second client"))

const tui = terminal(w.main, s.env, "--server", s.url, "--session", main.id), joined = await tui.shows("hello from a second client")
await tui.type("typed in the terminal"); const replied = await tui.shows("main session heard: typed in the terminal"); tui.print(); tui.close()
answer("The terminal app shows the main session's history", joined)
answer("A message typed there is answered", replied)
await sleep(3500); const ticks = () => lines(w.out).filter(l => l.startsWith("tick")).length, before = ticks(); await sleep(4000)
answer("The loop carries on after the client leaves", ticks() > before)

// OpenCode unloads a folder that has had no session activity for a while (60 minutes unless set). Its check runs once a minute.
const idle = async (name: string, limit: string | false) => {
  const d = workspace(name), v = await serve({ home: `${d.dir}/home`, cwd: d.main, model: model.url, config: { plugins: [{ package: `${ROOT}/loop-plugin`, options: { root: ROOT, main: d.main, out: d.out, slots: {} } }], experimental: { location_idle_timeout: limit } } })
  await v.wake(d.main); await sleep(130_000)
  const l = lines(d.out), n = l.filter(x => x.startsWith("tick")).length; await sleep(4000); const alive = lines(d.out).filter(x => x.startsWith("tick")).length > n
  log(name, "| cleanup ran:", l.some(x => x.startsWith("cleanup")), "| ticks:", n, "| still ticking:", alive); await v.stop(); return alive
}
const [short_, off] = await Promise.all([idle("idle-5s", "5 seconds"), idle("idle-off", false)])
answer("A loop with only a timer survives the idle limit (set to 5 seconds here)", short_)
answer("It survives with location_idle_timeout set to false", off)
log("server stopped in", await s.stop(), "ms"); model.stop(); finish()
