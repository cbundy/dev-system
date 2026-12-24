// One builder on a real model: a small change in a scratch repo, a stop gate and a schema-checked answer, under a turn and a cost limit.
// Costs money. Reads its settings from the environment (see "The real-model check" in ../README.md):
//   PROBE_MODEL, PROBE_BASE_URL and PROBE_KEY_FILE are needed; PROBE_MAX_TURNS (30), PROBE_MAX_COST (0.50, in dollars) and PROBE_MAX_MINUTES (15) are not.
//   PROBE_PACKAGE picks OpenCode's provider package, and PROBE_PRICE ("in,out", dollars per million tokens) is for a service that lists no prices.
// OpenCode never holds the key. It talks to a small relay in this process, which adds the key, counts turns and dollars, and stops both.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { ROOT, lines, serve, short, sleep, workspace } from "./lib"

const env = process.env, stopEarly = (why: string): never => { console.log(`RESULT NOT RUN: ${why}`); process.exit(2) }
for (const k of ["PROBE_MODEL", "PROBE_BASE_URL", "PROBE_KEY_FILE"]) if (!env[k]) stopEarly(`set ${k}`)
const id = env.PROBE_MODEL!, base = env.PROBE_BASE_URL!.replace(/\/$/, ""), pkg = env.PROBE_PACKAGE ?? "@opencode/ai/providers/openrouter"
const max = { turns: Number(env.PROBE_MAX_TURNS ?? 30), cost: Number(env.PROBE_MAX_COST ?? 0.5), minutes: Number(env.PROBE_MAX_MINUTES ?? 15), output: 8000 }
if (!Object.values(max).every(n => n > 0)) stopEarly("the limits must be numbers above 0")
const key = existsSync(env.PROBE_KEY_FILE!) ? readFileSync(env.PROBE_KEY_FILE!, "utf8").trim() : ""
if (!key || /\s/.test(key)) stopEarly("PROBE_KEY_FILE holds no key")
const clean = (s: string) => short(s).replaceAll(key, "[key]"), log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), clean(a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ")))

// ---- the model and its price
const auth = { authorization: `Bearer ${key}` }
const listed = await fetch(`${base}/models`, { headers: auth }).then(async r => r.ok ? ((await r.json()) as any).data.find((m: any) => m.id === id) : undefined, () => undefined)
if (!listed && !env.PROBE_PRICE) stopEarly(clean(`${base}/models does not list ${id}`))
const price = env.PROBE_PRICE ? env.PROBE_PRICE.split(",").map(Number) : [Number(listed.pricing?.prompt) * 1e6, Number(listed.pricing?.completion) * 1e6]
if (price.length !== 2 || !price.every(n => n > 0)) stopEarly(`no price known for ${id}, so the cost limit can't hold; set PROBE_PRICE`)
log(`model ${id} at $${price[0].toFixed(3)} in, $${price[1].toFixed(3)} out per million tokens | limits: ${max.turns} turns, $${max.cost}, ${max.minutes} minutes`)

// ---- the relay: adds the key, counts, and refuses the next call when it could pass a limit
const spent = { turns: 0, cost: 0, input: 0, output: 0, cached: 0, lastInput: 0, unreported: 0 }; let stopped = "", onStop = () => {}
const stop = (why: string) => { if (!stopped) { stopped = why; log("LIMIT:", why); onStop() } }
const count = (u: any) => {
  const input = u.prompt_tokens ?? u.input_tokens ?? 0, output = u.completion_tokens ?? u.output_tokens ?? 0
  spent.input += input; spent.output += output; spent.cached += u.prompt_tokens_details?.cached_tokens ?? 0; spent.lastInput = input
  spent.cost += typeof u.cost === "number" ? u.cost : (input * price[0] + output * price[1]) / 1e6
}
const relay = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 255, async fetch(req) {
  const path = new URL(req.url).pathname.replace(/^\/v1/, "")
  if (req.method === "GET" && path === "/models") return fetch(`${base}/models`, { headers: auth }).then(async r => Response.json(await r.json()))
  if (req.method !== "POST" || !/^\/(chat\/completions|responses)$/.test(path)) return new Response("not relayed", { status: 404 })
  const body = await req.json() as any, worst = (Math.max(spent.lastInput, JSON.stringify(body.messages ?? body.input).length / 3) * price[0] + max.output * price[1]) / 1e6
  if (!stopped && body.tools?.length && spent.turns >= max.turns) stop(`${max.turns} turns used`)
  if (!stopped && spent.cost + spent.unreported + worst > max.cost) stop(`$${spent.cost.toFixed(4)} spent, and the next call could cost $${worst.toFixed(4)}`)
  if (stopped) return Response.json({ error: { message: `probe limit: ${stopped}`, type: "limit" } }, { status: 400 })
  if (body.tools?.length) spent.turns++
  const cap = "max_completion_tokens" in body ? "max_completion_tokens" : "max_output_tokens" in body ? "max_output_tokens" : "max_tokens"
  body[cap] = Math.min(body[cap] ?? max.output, max.output); spent.unreported += worst // held until the service reports what the call cost
  if (spent.turns === 1) log("tools offered:", body.tools?.map((t: any) => t.function?.name ?? t.name).join(", ") ?? "none", "| routing sent:", body.provider ?? "none")
  const r = await fetch(base + path, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body), signal: req.signal })
  if (!r.ok || !r.body) { spent.unreported -= worst; const t = clean(await r.text()); log("model service said", r.status, t.slice(0, 300)); return new Response(t, { status: r.status, headers: { "content-type": r.headers.get("content-type") ?? "application/json" } }) }
  let rest = "", reported = false; const text = new TextDecoder(), seen = (l: string) => { if (l.startsWith("data: {")) try { const u = (d => d.usage ?? d.response?.usage)(JSON.parse(l.slice(6))); if (u) { count(u); spent.unreported -= reported ? 0 : worst; reported = true } } catch {} }
  return new Response(r.body.pipeThrough(new TransformStream({ transform(c, out) { rest += text.decode(c, { stream: true }); const ls = rest.split("\n"); rest = ls.pop()!; ls.forEach(seen); out.enqueue(c) }, flush() { seen(rest) } })), { headers: { "content-type": r.headers.get("content-type") ?? "text/event-stream" } })
} })

// ---- the scratch repo: a real, small change. The gate also wants a line in NOTES.md that the issue doesn't mention, so it sends the builder back once.
// The gate's script stays outside the repo, or a builder that looks around would read it first.
const w = workspace("real-model"), slot = w.slot("slot"), answerFile = `${w.dir}/answer.json`, gateFile = `${w.dir}/gate.mjs`
writeFileSync(`${w.main}/duration.mjs`, `/** Reads a duration such as "1h30m" or "45s" and returns seconds. */\nexport function parseDuration(text) {\n  const units = { h: 3600, m: 60, s: 1 }\n  if (!/^(\\d+[hms])+$/.test(text)) throw new Error(\`not a duration: \${text}\`)\n  let total = 0\n  for (const [, n, unit] of text.matchAll(/(\\d+)([hms])/g)) total += Number(n) * units[unit]\n  return total\n}\n`)
writeFileSync(`${w.main}/NOTES.md`, "# Notes\n\n- parseDuration: reads hours, minutes and seconds\n")
writeFileSync(gateFile, `import { readFileSync } from "node:fs"\nconst { parseDuration: p } = await import(process.cwd() + "/duration.mjs")\nconst cases = { "1h30m": 5400, "45s": 45, "2d": 172800, "1w": 604800, "1w2d3h": 788400 }\nfor (const [text, want] of Object.entries(cases)) { let got; try { got = p(text) } catch (e) { got = e.message }\n  if (got !== want) { console.error(\`parseDuration("\${text}") gave \${got}, not \${want}\`); process.exit(1) } }\nfor (const bad of ["", "5", "3x", "h"]) { let threw = false; try { p(bad) } catch { threw = true }\n  if (!threw) { console.error(\`parseDuration("\${bad}") should throw\`); process.exit(1) } }\nif (!/^- .*\\bdays\\b.*\\bweeks\\b/m.test(readFileSync("NOTES.md", "utf8"))) { console.error("NOTES.md needs a line starting with \\"- \\" that says parseDuration now reads days and weeks"); process.exit(1) }\nconsole.log("gate passed")\n`)
w.git(w.main, "add", "."); w.git(w.main, "commit", "-q", "-m", "start"); w.git(w.main, "worktree", "add", "-q", slot, "-b", "slot")
const issue = "Issue 1: parseDuration in duration.mjs should also read days (d) and weeks (w), such as \"2d\" and \"1w2d3h\". What works today keeps working, and text that isn't a duration still throws."

// ---- the run
const routing = pkg.endsWith("/openrouter") ? { provider: { data_collection: "deny" } } : {}
const model = { limit: { context: listed?.context_length ?? 64_000, output: max.output }, cost: [{ input: price[0], output: price[1] }], capabilities: { tools: true }, settings: routing }
const provider = { package: pkg, settings: { baseURL: `http://127.0.0.1:${relay.port}/v1`, apiKey: "held-by-the-relay" }, ...(pkg.endsWith("/openrouter") ? { discovery: { format: "openrouter" } } : {}), models: { [id]: model } }
const s = await serve({ home: `${w.dir}/home`, cwd: w.main, model: "", config: { model: `real/${id}`, plugins: [{ package: `${ROOT}/real-plugin`, options: { root: ROOT, slot, out: w.out, answer: answerFile, gate: gateFile, tries: 6 } }] }, providers: { real: provider } })
await s.wake(slot); const began = Date.now(), done = () => ((Date.now() - began) / 60_000).toFixed(1)
const x = (await s.api("POST", "/api/session", { title: "build #1", agent: "builder", model: { providerID: "real", id }, location: { directory: slot } })).data
onStop = () => { s.api("POST", `/api/session/${x.id}/interrupt`).catch(() => {}) }
const timer = setTimeout(() => stop(`${max.minutes} minutes passed`), max.minutes * 60_000)
await s.api("POST", `/api/session/${x.id}/prompt`, { text: issue })
for (let shown = 0, still = 0; still < 3;) { await sleep(500); const l = lines(w.out); for (; shown < l.length; shown++) log("builder:", l[shown]); still = (await s.active()).includes(x.id) ? 0 : still + 1 }
clearTimeout(timer)

// ---- the verdict
const end = (await s.api("GET", `/api/session/${x.id}`)).data, out = lines(w.out), error = (await s.messages(x.id)).findLast(m => m.error)?.error
const changed = spawnSync("git", ["status", "--porcelain"], { cwd: slot, encoding: "utf8" }).stdout.split("\n").filter(Boolean).map(l => l.slice(3)), gate = spawnSync("node", [gateFile], { cwd: slot, encoding: "utf8" })
await s.stop(); relay.stop(true)
const holdsKey = (dir: string): boolean => readdirSync(dir, { withFileTypes: true }).some(f => f.isDirectory() ? holdsKey(`${dir}/${f.name}`) : f.isFile() && readFileSync(`${dir}/${f.name}`).includes(key))
const checks: [string, boolean, string][] = [
  ["the builder changed the code in its slot", changed.includes("duration.mjs"), changed.join(", ") || "nothing"],
  ["the stop gate sent it back at least once", out.some(l => l.startsWith("stop gate failed")), `${out.filter(l => l.startsWith("stop gate failed")).length} times`],
  ["the stop gate passed in the end", out.at(-1) === "stop gate passed" && gate.status === 0, (gate.stdout + gate.stderr).trim().split("\n")[0]],
  ["a valid answer came through the schema-checked tool", existsSync(answerFile), existsSync(answerFile) ? readFileSync(answerFile, "utf8") : "none"],
  ["the run ended by itself, inside its limits", !stopped && end.outcome === "succeeded", stopped || `${end.outcome ?? "no outcome"}${error ? ` ${JSON.stringify(error).slice(0, 300)}` : ""}`],
  ["the key is in none of the files the run left", !holdsKey(w.dir), ""],
]
console.log("")
for (const [what, ok, detail] of checks) console.log(clean(`${ok ? "YES" : "NO "} ${what}${detail ? ` | ${detail}` : ""}`))
console.log(clean(`COST $${spent.cost.toFixed(5)} (OpenCode says $${Number(end.cost).toFixed(5)}${spent.unreported > 1e-9 ? `; calls cut off before they reported may add up to $${spent.unreported.toFixed(5)}` : ""}) | TOKENS ${spent.input} in (${spent.cached} cached), ${spent.output} out | TURNS ${spent.turns} | MINUTES ${done()} | rejected tool calls ${out.filter(l => / error /.test(l)).length}`))
const yes = checks.every(c => c[1]); console.log(`RESULT ${yes ? "YES" : "NO"}: ${id} ${yes ? "builds, passes the stop gate and answers through the checked tool" : "did not complete the check"}`)
process.exit(yes ? 0 : 1)
