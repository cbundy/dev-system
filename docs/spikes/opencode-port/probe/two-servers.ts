// What typing plain "opencode" does in the workspace of a running factory, for each form of the server. See ../README.md.
// Plain "opencode" uses OpenCode's managed server, and starts one when it finds none.
import { readFileSync, readdirSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { BIN, ROOT, answer, finish, freePort, log, say, scriptedModel, serve, sleep, terminal, until, workspace } from "./lib"
const servers = (home: string) => readdirSync("/proc").filter(p => /^\d+$/.test(p)).filter(p => { try { return readFileSync(`/proc/${p}/cmdline`, "utf8").includes("\0serve\0") && readFileSync(`/proc/${p}/environ`, "utf8").split("\0").includes(`HOME=${home}`) } catch { return false } }).map(Number)
for (const form of ["plain", "managed"] as const) {
  console.log(`\n===== the factory runs as ${form === "plain" ? "opencode serve" : "opencode serve --service"}`)
  const w = workspace(`two-servers-${form}`, ["slot1"]), home = `${w.dir}/home`; let calls = 0
  const model = scriptedModel(async t => { if (!t.text.includes("Build issue")) return say(`heard: ${t.last}`); log("model: call", ++calls, "for the one agent, last message:", t.last.slice(0, 110)); await new Promise(r => { t.signal.addEventListener("abort", r); setTimeout(r, calls > 1 ? 500 : 60_000) }); return say("finished") })
  const s = await serve({ home, cwd: w.main, model: model.url, service: form === "managed", config: { plugins: [{ package: `${ROOT}/loop-plugin`, options: { root: ROOT, main: w.main, out: w.out, slots: { 1: w.slot("slot1") } } }] } })
  await s.wake(w.main); await until(() => calls === 1); const main = (await s.get("/api/session")).find((x: any) => x.title === "factory").id
  const { OPENCODE_SERVER_PASSWORD: _, ...env } = s.env as Record<string, string>
  if (form === "plain") spawnSync(BIN, ["service", "set", "port", String(freePort())], { env, cwd: w.main }) // so a started server can't meet another one on this machine
  const tui = terminal(w.main, env, "--session", main); await tui.shows("factory"); await sleep(1500); await tui.type("hello from the workspace"); const replied = await tui.shows("heard: hello from the workspace"); await sleep(4000); tui.close()
  const running = servers(home); log("servers running for this home:", running.length, running.includes(s.pid) ? "(the factory's is one of them)" : "")
  answer(`${form}: typing "opencode" joins the factory's own server`, running.length === 1 && replied)
  answer(`${form}: the agent that was at work is left alone`, calls === 1, `model calls for it: ${calls}`)
  if (running.length > 1) spawnSync(BIN, ["service", "stop"], { env, cwd: w.main })
  await s.stop(); await until(() => !servers(home).length, 12_000); log("servers left:", servers(home).length); model.stop()
}
finish()
