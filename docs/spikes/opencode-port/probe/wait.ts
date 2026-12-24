// What session.wait does when an agent errors, is stopped, or leaves work in the background. See ../README.md.
import { ROOT, answer, call, finish, lines, log, processes, say, scriptedModel, serve, sleep, until, workspace } from "./lib"
const w = workspace("wait", ["slot"]); let tries = 0, childDone = 0
const fail = (status: number, message: string) => new Response(JSON.stringify({ error: { message, type: "x" } }), { status, headers: { "content-type": "application/json" } })
const model = scriptedModel(async t => {
  if (t.system.includes("You are the helper")) { await sleep(3000); childDone = Date.now(); return say("the helper's report") }
  if (t.text.includes("CASE refused")) return fail(400, "bad request from the scripted model")
  if (t.text.includes("CASE overloaded")) { tries++; return fail(503, "overloaded") }
  if (t.text.includes("CASE hang")) { await new Promise(r => { t.signal.addEventListener("abort", r); setTimeout(r, 60_000) }); return say("late") }
  if (t.text.includes("CASE helper")) return t.last.includes("the helper's report") ? say("PARENT READ THE REPORT") : t.toolResults.length ? say("waiting for the helper") : call("subagent", { agent: "helper", description: "help", prompt: "help me" })
  if (t.text.includes("CASE shell")) return t.last.includes("<background-result") || t.last.includes("shell-output") ? say("PARENT READ THE COMMAND'S OUTPUT") : t.toolResults.length ? say("left it running") : call("shell", { command: "sleep 3; echo shell-output", background: true })
  return say("done")
})
const s = await serve({ home: `${w.dir}/home`, cwd: w.main, model: model.url, config: { plugins: [{ package: `${ROOT}/wait-plugin`, options: { root: ROOT, main: w.main, slot: w.slot("slot"), out: w.out } }] } })
await s.wake(w.main); await until(() => lines(w.out).includes("DONE"), 110_000)
for (const l of lines(w.out)) log("plugin:", l)
const case_ = (k: string) => lines(w.out).find(l => l.startsWith(`${k} | wait`)) ?? "missing"
answer("wait returns when the model refuses the request", case_("refused").includes("resolved"), case_("refused"))
answer("wait returns when the model stays overloaded (the retry hook allows one retry here)", case_("overloaded").includes("resolved"), `${case_("overloaded")} | model calls ${tries}`)
answer("wait returns when the agent is stopped", case_("hang").includes("resolved"), case_("hang"))
answer("wait rejects on any of these, so the caller learns of the failure from it", lines(w.out).some(l => l.includes("| wait rejected")))
answer("session.get says how it ended (outcome)", case_("refused").includes("outcome failed") && case_("hang").includes("outcome interrupted"))
answer("the event stream in the main checkout's copy reports an agent's end in another folder, by kind", ["refused | session.execution.failed", "hang | session.execution.interrupted", "helper | session.execution.succeeded"].every(x => lines(w.out).includes(`event in the main checkout | ${x}`)))
answer("wait never returns early right after prompt (40 tries)", lines(w.out).some(l => l === "race | early returns: 0 of 40"), lines(w.out).find(l => l.startsWith("race")))
answer("wait covers a helper the agent started", case_("helper").includes("said PARENT READ"), case_("helper"))
answer("wait covers a command the agent left in the background", case_("shell").includes("said PARENT READ"), case_("shell"))
answer("the idle hook names that background work", lines(w.out).some(l => l.startsWith("idle hook") && l.includes('"subagent"')) && lines(w.out).some(l => l.startsWith("idle hook") && l.includes('"shell"')))
await s.stop(); model.stop(); finish()
