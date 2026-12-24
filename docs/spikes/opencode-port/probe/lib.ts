// Shared by the server probes: a scripted model, an "opencode serve" with its own HOME, and small helpers. See ../README.md.
import { spawnSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"

export const ROOT = import.meta.dir
export const BIN = `${ROOT}/node_modules/@opencode/cli-linux-${process.arch}/bin/opencode`
export const short = (s: unknown) => (typeof s === "string" ? s : JSON.stringify(s)).replaceAll(ROOT, ".")
export const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 23), ...a.map(short))
export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
export async function until<T>(what: () => T | Promise<T>, ms = 20_000): Promise<T | undefined> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await what(); if (v) return v }
}
const answers: string[] = []
export const answer = (question: string, yes: boolean, detail = "") => { const l = `${yes ? "YES" : "NO "} ${question}${detail ? ` | ${detail}` : ""}`; answers.push(short(l)); log("ANSWER", l) }
export const finish = () => { console.log("\nRESULT\n" + answers.join("\n")); process.exit(0) }

/** A fresh folder ./work/<name> holding a git repo "main" and one worktree per slot. */
export function workspace(name: string, slots: string[] = []) {
  const dir = `${ROOT}/work/${name}`; rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true })
  const git = (cwd: string, ...a: string[]) => { const r = spawnSync("git", ["-c", "user.name=probe", "-c", "user.email=probe@example.com", ...a], { cwd, encoding: "utf8" }); if (r.status) throw new Error(r.stderr) }
  git(dir, "init", "-q", "main"); git(`${dir}/main`, "commit", "-q", "--allow-empty", "-m", "init")
  for (const s of slots) git(`${dir}/main`, "worktree", "add", "-q", `${dir}/${s}`, "-b", s)
  return { dir, main: `${dir}/main`, slot: (s: string) => `${dir}/${s}`, out: `${dir}/plugin.out`, git }
}
/** What the plugin wrote. It runs inside the server, so a file is how the probe sees it. */
export const lines = (file: string) => existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : []

// ---- the scripted model: OpenAI-compatible and streaming
let n = 0
const base = { id: "c", object: "chat.completion.chunk", created: 1, model: "fake" }, usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 }
const sse = (c: unknown[]) => new Response(c.map(x => `data: ${JSON.stringify(x)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
export const say = (t: string) => sse([{ ...base, choices: [{ index: 0, delta: { role: "assistant", content: t }, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage }])
export const call = (name: string, args: unknown) => sse([{ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_${++n}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage }])
export type Turn = { body: any; system: string; text: string; last: string; lastRole: string; toolResults: string[]; toolNames: string[]; signal: AbortSignal }
const flat = (c: unknown): string => typeof c === "string" ? c : Array.isArray(c) ? c.map(p => (p as any).text ?? JSON.stringify(p)).join("\n") : JSON.stringify(c ?? "")
export function scriptedModel(reply: (t: Turn) => Response | Promise<Response>) {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 255, async fetch(req) {
    const body = await req.json() as any, m = body.messages as any[]
    if (!body.tools?.length) return say("a title") // OpenCode names a new session with a separate request
    return reply({ body, signal: req.signal, system: m.filter(x => x.role === "system").map(x => flat(x.content)).join("\n"), text: m.map(x => flat(x.content)).join("\n"),
      last: flat(m.at(-1).content), lastRole: m.at(-1).role, toolResults: m.filter(x => x.role === "tool").map(x => flat(x.content)), toolNames: body.tools.map((t: any) => t.function.name) })
  } })
  return { url: `http://127.0.0.1:${server.port}/v1`, stop: () => server.stop(true) }
}

// ---- the server
export const freePort = () => { const s = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }); const p = s.port; s.stop(true); return p }
export type Server = Awaited<ReturnType<typeof serve>>
/** Starts "opencode serve". `service` starts it as OpenCode's managed server ("--service") instead. */
export async function serve(o: { home: string; cwd: string; model: string; config?: object; env?: Record<string, string>; port?: number; service?: boolean; extraModels?: object; providers?: object }) {
  mkdirSync(`${o.home}/.config/opencode`, { recursive: true })
  writeFileSync(`${o.home}/.config/opencode/opencode.json`, JSON.stringify({ update: "disable", model: "fake/coder", ...o.config, providers: o.providers ?? { fake: { package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: o.model, apiKey: "none" }, models: { coder: { cost: [{ input: 1, output: 2 }] }, ...o.extraModels } } } }, null, 1))
  const port = o.port ?? freePort(), url = `http://127.0.0.1:${port}`
  let password = `probe-${crypto.randomUUID()}` // unlike anything else on disk, so finding it means something. The managed form makes its own
  const env = { PATH: process.env.PATH!, HOME: o.home, TERM: "xterm-256color", OPENCODE_DISABLE_MODELS_FETCH: "1", ...(o.service ? {} : { OPENCODE_SERVER_PASSWORD: password }), ...o.env }
  const proc = Bun.spawn([BIN, "serve", "--port", String(port), ...(o.service ? ["--service"] : [])], { cwd: o.cwd, env, stdin: "ignore", stdout: Bun.file(`${o.home}/server.out`), stderr: Bun.file(`${o.home}/server.err`) })
  const api = async (method: string, path: string, body?: unknown, signal?: AbortSignal) => {
    const r = await fetch(url + path, { method, signal, headers: { authorization: "Basic " + btoa(`opencode:${password}`), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })
    const t = await r.text(); if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${t.slice(0, 300)}`)
    return t ? JSON.parse(t) : undefined
  }
  const up = await until(async () => {
    if (o.service) { const f = findService(o.home); if (f) password = f }
    return api("GET", "/api/info").then(() => true, () => false)
  }, 30_000)
  if (!up) throw new Error("server did not start: " + readFileSync(`${o.home}/server.err`, "utf8").slice(-800))
  const at = (dir: string) => `location%5Bdirectory%5D=${encodeURIComponent(dir)}`
  const plugins = async (dir: string) => (await api("GET", `/api/plugin?${at(dir)}`)).data as any[]
  return { url, port, password, env, proc, pid: proc.pid, api,
    get: async (p: string) => { const r = await api("GET", p); return r?.data ?? r },
    /** The one request that makes the server load a folder and its plugins. It returns before they have loaded, and until then the plugin list is empty. A plugin that fails to load is only reported in that list. */
    wake: async (dir: string) => {
      await api("GET", `/api/agent?${at(dir)}`); const all = await until(async () => { const l = await plugins(dir); return l.length ? l : undefined }, 30_000)
      const bad = all?.filter(p => p.state?.status === "failed"); if (!bad || bad.length) throw new Error("plugins not loaded: " + JSON.stringify(bad ?? "the list stayed empty"))
    },
    plugins,
    loaded: async () => (await api("GET", "/api/debug/location")).map((l: any) => l.directory) as string[],
    active: async () => { const r = await api("GET", "/api/session/active"); return Object.keys(r.data ?? r) },
    messages: async (id: string) => (await api("GET", `/api/session/${id}/message?order=asc&limit=200`)).data as any[],
    stop: async (signal: "SIGTERM" | "SIGKILL" = "SIGTERM") => { const t = Date.now(); proc.kill(signal); await proc.exited; return Date.now() - t } }
}
function findService(home: string): string | undefined {
  const dir = `${home}/.local/state/opencode`; if (!existsSync(dir)) return
  for (const f of readdirSync(dir)) if (/^service.*\.json$/.test(f)) try { const j = JSON.parse(readFileSync(`${dir}/${f}`, "utf8")); if (j.password) return j.password } catch {}
}
/** Processes whose command line holds `mark`, except this probe. */
export function processes(mark: string) {
  return readdirSync("/proc").filter(p => /^\d+$/.test(p) && Number(p) !== process.pid).flatMap(p => { try { const c = readFileSync(`/proc/${p}/cmdline`, "utf8").replaceAll("\0", " ").trim(); const ppid = Number(readFileSync(`/proc/${p}/stat`, "utf8").split(") ")[1].split(" ")[1]); return c.includes(mark) ? [{ pid: Number(p), ppid, cmd: c }] : [] } catch { return [] } })
}
export const note = (file: string, ...a: unknown[]) => appendFileSync(file, a.map(short).join(" ") + "\n")
/** The terminal app in a tmux of its own, for what a person would see and type. */
export function terminal(cwd: string, env: Record<string, string>, ...args: string[]) {
  const tmux = (...a: string[]) => spawnSync("tmux", ["-L", `probe-${process.pid}`, ...a], { env, encoding: "utf8" })
  tmux("-f", "/dev/null", "new-session", "-d", "-x", "110", "-y", "32", "-c", cwd, [BIN, ...args].join(" "))
  const screen = () => tmux("capture-pane", "-p").stdout ?? ""
  return { screen, shows: (text: string, ms = 20_000) => until(() => screen().includes(text), ms).then(Boolean), close: () => { tmux("kill-server") },
    type: async (text: string) => { tmux("send-keys", "-l", text); await sleep(700); tmux("send-keys", "Enter") },
    print: () => console.log(short(screen()).replace(/\S*…\S*(?=\/work\/)/, ".").split("\n").map(l => l.trimEnd()).filter(Boolean).map(l => `  | ${l}`).join("\n")) }
}
