// Kill the server while one agent runs a command and another waits for the model, then start it again. What comes back? See ../README.md.
// Plain "serve" and "serve --service" (OpenCode's managed form), each stopped with SIGTERM and with SIGKILL.
import { existsSync, readFileSync, rmSync } from "node:fs"
import { ROOT, answer, call, finish, lines, log, processes, say, scriptedModel, serve, short, sleep, until, workspace } from "./lib"
// The last case is a control: it deletes OpenCode's data before the restart, so every answer about what came back must be NO.
type Case = { form: "plain" | "service"; signal: "SIGTERM" | "SIGKILL"; atOnce?: boolean; wipe?: boolean }
const cases: Case[] = [{ form: "plain", signal: "SIGTERM" }, { form: "plain", signal: "SIGKILL" }, { form: "service", signal: "SIGTERM" }, { form: "service", signal: "SIGKILL" }, { form: "service", signal: "SIGKILL", atOnce: true }, { form: "service", signal: "SIGKILL", wipe: true }]
for (const [i, { form, signal, atOnce, wipe }] of cases.entries()) {
  const name = `${form} ${signal}${atOnce ? " woken at once" : ""}${wipe ? ", data deleted (control)" : ""}`, w = workspace(`restart-${i + 1}`, ["slot1", "slot2"]), mark = `20.${process.pid}${i}`, home = `${w.dir}/home`
  const file = (slot: number, f: string) => { const p = `${w.slot(`slot${slot}`)}/${f}`; return existsSync(p) ? readFileSync(p, "utf8").trim().split("\n") : [] }
  const running = (end: number) => processes(`sleep ${mark}${end}`).filter(p => p.cmd.startsWith("sleep"))
  console.log(`\n===== ${name}`)
  let restarted = 0; const waiting: number[] = [], heard = { 1: 0, 2: 0 } as Record<number, number>
  const model = scriptedModel(async t => {
    const issue = Number(t.text.match(/Build issue (\d)/)?.[1]); if (!issue) return say("ok")
    if (restarted) {
      if (!heard[issue]++) { log(`model: agent ${issue} is back, last message (${t.lastRole}):`, t.last.slice(0, 200)); if (issue === 1) log("model: agent 1 sees its cut-off command as:", t.toolResults.at(-1)?.slice(0, 200) ?? "nothing") }
      if (atOnce) await sleep(1500)
      return t.toolResults.at(-1)?.includes("step2.txt") ? say("finished") : call("write", { path: `${w.slot(`slot${issue}`)}/step2.txt`, content: "done after the restart" })
    }
    if (!t.toolResults.length) return call("write", { path: `${w.slot(`slot${issue}`)}/step1.txt`, content: "done before the kill" })
    if (issue === 1) return call("shell", { command: `setsid sleep ${mark}9 & echo start >> shell.log; sleep ${mark}1; echo end >> shell.log`, timeout: 60000 })
    waiting.push(issue); await new Promise(r => { t.signal.addEventListener("abort", r); setTimeout(r, 60_000) }); return say("too late")
  })
  const start = (port?: number) => serve({ home, cwd: w.main, model: model.url, port, service: form === "service", config: { plugins: [{ package: `${ROOT}/loop-plugin`, options: { root: ROOT, main: w.main, out: w.out, repair: true, slots: { 1: w.slot("slot1"), 2: w.slot("slot2") } } }] } })
  let s = await start(); await s.wake(w.main)
  await until(() => waiting.length === 1 && running(1).length && running(9).length); await sleep(500)
  const before = await s.get("/api/session?order=asc"), ids: Record<string, string> = Object.fromEntries(before.map((x: any) => [x.title, x.id]))
  log("before:", before.map((x: any) => x.title).join(", "), "| agents running:", (await s.active()).length, "| command running:", running(1).length === 1)
  const n = lines(w.out).length, took = await s.stop(signal); restarted = Date.now()
  log(`${signal}: server gone after`, took, "ms"); await sleep(1000)
  const old = lines(w.out).slice(n); for (const l of old) log("plugin in the old server:", l)
  const cut = running(1), detached = running(9)
  answer(`${name}: the running command stops with the server`, !cut.length)
  answer(`${name}: a command the agent detached (setsid) stops too`, !detached.length)
  for (const p of detached) process.kill(p.pid)
  if (old.some(l => l.includes("wait returned"))) answer(`${name}: in the old server, wait returns only for an agent that finished`, !old.some(l => l.includes("wait returned | outcome: none")))

  if (wipe) { rmSync(`${home}/.local`, { recursive: true, force: true }); log("OpenCode's data deleted") }
  s = await start(s.port)
  if (atOnce) log("server up again, main checkout woken at once"); else {
    const hooked = () => lines(w.out).slice(n).filter(l => l.startsWith("tool hook") && l.endsWith("builder write")).length === 2
    log("server up again, no request sent"); await until(() => heard[1] + heard[2], 15_000); if (heard[1] + heard[2]) await until(hooked)
    answer(`${name}: agents carry on by themselves, before anything wakes the loop`, heard[1] + heard[2] > 0, `folders loaded: ${(await s.loaded()).map(d => d.split("/").at(-1)).join(", ") || "none"}`)
    if (heard[1] + heard[2]) answer(`${name}: their tool calls still pass the plugin's hooks`, hooked())
    const after = await s.get("/api/session?order=asc")
    answer(`${name}: every session is still there`, before.every((b: any) => after.some((a: any) => a.id === b.id)), after.map((x: any) => `${x.title}: ${x.outcome ?? "no outcome"}`).join(", "))
  }
  const m = lines(w.out).length; await s.wake(w.main); if (!atOnce) log("one request sent for the main checkout")
  await until(() => ["build #1", "build #2"].every(k => lines(w.out).slice(m).some(l => l.startsWith(`ledger agent ${k.at(-1)}`) && l.endsWith("last run ended: true") && l.includes("wait returned") || l.startsWith(`ledger agent ${k.at(-1)} | after the message`))), 20_000); await sleep(500)
  for (const l of lines(w.out).slice(n + old.length)) log("plugin:", l)
  // Only the main checkout's copy counts: a loop that lost everything starts two new agents, and the slots' copies then read a new ledger of 2.
  const back = lines(w.out).slice(n + old.length), setup = back.find(l => l.startsWith(`setup ${short(w.main)} |`))
  answer(`${name}: ctx.storage is kept`, !!setup?.endsWith("ledger from storage: 2 agents") && back.includes("main session known from storage"), `main checkout: ${setup?.split(" | ")[1] ?? "not loaded"}`)
  if (atOnce) { // the loop and OpenCode race here: wait may return before OpenCode has started an agent again, and then the loop sends its message as well
    const says = (issue: number, text: string) => back.some(l => l.startsWith(`ledger agent ${issue} | `) && l.includes(text)), followed = [1, 2].filter(x => says(x, "wait returned after it ran | outcome: succeeded")), sent = [1, 2].filter(x => says(x, "after the message, outcome: succeeded"))
    answer(`${name}: the loop sees each agent to its end, with wait or with one message`, followed.length + sent.length === 2, `with wait: ${followed.length}, with a message: ${sent.length}`)
  }
  // Looked up by the ids from before the kill, never by title: a new session has the same title.
  const done = await s.get("/api/session?order=asc"), agents = ["build #1", "build #2"].map(k => ({ k, id: ids[k], outcome: done.find((x: any) => x.id === ids[k])?.outcome }))
  const fresh = done.filter((x: any) => !before.some((b: any) => b.id === x.id))
  const history = Object.fromEntries(await Promise.all(agents.map(async a => [a.k, (await s.messages(a.id).catch(() => [])).filter(x => x.type !== "system")]))) as Record<string, any[]>
  const writes = (k: string) => history[k].flatMap(x => x.type === "assistant" ? x.content : []).filter((c: any) => c.type === "tool" && c.name === "write" && c.state.status === "completed").length
  answer(`${name}: both agents reach their end in their own sessions, keeping their history`, agents.every(a => a.outcome === "succeeded" && writes(a.k) === 2) && file(1, "step2.txt").length + file(2, "step2.txt").length === 2)
  answer(`${name}: no second session is started for the same work`, !fresh.length, `new sessions: ${fresh.length}`)
  for (const { k } of agents) log(k, "history:", history[k].map(x => x.type === "assistant" ? `assistant[${[...x.content.map((c: any) => c.type === "tool" ? `${c.name}:${c.state.status}` : c.type), ...(x.error ? [`error:${x.error.type}`] : [])].join(",")}]` : x.type === "idle" ? `idle:${x.outcome}` : x.type).join(" ") || "the session is gone")
  log("shell.log:", file(1, "shell.log").join(", ")); await s.stop(); model.stop()
}
finish()
