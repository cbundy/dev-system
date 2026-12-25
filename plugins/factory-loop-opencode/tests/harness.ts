// Runs the real, pinned OpenCode server with a scripted model, for a test: no key, no model service, and
// nothing of the person's own OpenCode. Every server has a HOME, a password and a free port of its own.
//
//   await withOpenCode(async h => {
//     const model = await h.model(turn => (turn.toolResults.length === 0 ? { call: 'write', input: { path: 'a.txt', content: 'a' } } : { say: 'done' }))
//     const repo = h.repo(['slot'])
//     const server = await h.serve({ cwd: repo.main, model, plugins: [{ package: '/path/to/a/plugin', options: {} }] })
//     await server.wake(repo.main)   // loads the plugins, and throws when one did not load
//     ...
//   })
//
// All that was started inside is stopped, and the temp folder is gone, once the function settles, however
// it does, once it has taken two minutes, and also when the test process is told to stop. It needs only
// node and the binary, which bin/opencode.mjs installs. docs/spikes/opencode-port/probe is where this
// comes from, and its README.md says what OpenCode was seen to do.
import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer as createSocket } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { INSTALL, VERSION, install, installed } from '../bin/opencode.mjs'

// missing: null when the server is installed, else what a test that needs it says when it is skipped. With
// TEST_REQUIRE_OPENCODE=1, as in CI, it is installed instead, and a test never goes without it.
export async function missing(): Promise<string | null> {
  if (installed() !== null) return null
  if (process.env.TEST_REQUIRE_OPENCODE !== '1') return `OpenCode ${VERSION} is not installed (install it with: ${INSTALL})`
  await install()
  return null
}

// how long a server gets to start, to load its plugins and to stop
const PATIENCE_MS = 60_000

export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

// until: what `look` finds, once it finds something; null when it did not within ms.
async function until<T>(look: () => T | Promise<T>, ms = PATIENCE_MS): Promise<NonNullable<T> | null> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) {
    const found = await look()
    if (found !== undefined && found !== null && found !== false) return found as NonNullable<T>
  }
  return null
}

// --- the scripted model -----------------------------------------------------------------------------

// Turn: one request that an agent makes of its model.
export type Turn = {
  model: string
  system: string
  // the texts that are not the model's own: prompts, messages, and notices from OpenCode
  user: string[]
  // what the calls of tools answered, in order, and the tools it is offered
  toolResults: string[]
  tools: string[]
}

// Answer: what the model does. fail: the service refuses the request, which OpenCode does not try again;
// hang: no answer until OpenCode gives up on it.
export type Answer = { say: string } | { call: string; input: unknown } | { fail: string } | { hang: true }

export type Model = {
  url: string
  // what it has charged so far, in dollars, and the tokens it did so for
  spent: () => number
  tokens: () => { input: number; output: number }
}

// the models of the provider "scripted". OpenCode offers a model named gpt-* the tool `patch`, in the
// place of `write` and `edit`
export const MODELS = { default: 'scripted/default', other: 'scripted/other', patch: 'scripted/gpt-patch' }
// dollars for a million tokens, and the tokens of every answer
const PRICE = { input: 1, output: 2 }
const TOKENS = { input: 100, output: 10 }

type Message = { role: string; content: unknown }
const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map(p => (p as { text?: string }).text ?? '').join('\n') : ''

async function scriptedModel(reply: (t: Turn) => Answer | Promise<Answer>) {
  let answers = 0
  const answerTo = async (req: IncomingMessage, res: ServerResponse) => {
    let text = ''
    for await (const chunk of req) text += String(chunk)
    const body = JSON.parse(text) as { model: string; messages: Message[]; tools?: { function: { name: string } }[] }
    const of = (role: string) => body.messages.filter(m => m.role === role).map(m => textOf(m.content))
    const tools = (body.tools ?? []).map(t => t.function.name)
    // a request without tools is OpenCode asking for a new session's name. It is free here, since OpenCode
    // does not count it either
    const isAgent = tools.length > 0
    const answer: Answer = isAgent ? await reply({ model: body.model, system: of('system').join('\n'), user: of('user'), toolResults: of('tool'), tools }) : { say: 'a title' }
    if ('hang' in answer) return
    if ('fail' in answer) return void res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: answer.fail, type: 'scripted' } }))
    if (isAgent) answers++
    const usage = isAgent ? { prompt_tokens: TOKENS.input, completion_tokens: TOKENS.output, total_tokens: TOKENS.input + TOKENS.output } : { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
    const delta = 'say' in answer ? { role: 'assistant', content: answer.say } : { role: 'assistant', tool_calls: [{ index: 0, id: `call_${answers}_${Date.now()}`, type: 'function', function: { name: answer.call, arguments: JSON.stringify(answer.input) } }] }
    const chunk = (c: object) => `data: ${JSON.stringify({ id: 'scripted', object: 'chat.completion.chunk', created: 1, model: body.model, ...c })}\n\n`
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`${chunk({ choices: [{ index: 0, delta, finish_reason: null }] })}${chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'say' in answer ? 'stop' : 'tool_calls' }], usage })}data: [DONE]\n\n`)
  }
  const server = createServer((req, res) => {
    // a script that throws fails its agent, and says why
    answerTo(req, res).catch((err: Error) => (res.headersSent ? res.destroy() : res.writeHead(400).end(JSON.stringify({ error: { message: `the script failed: ${err.message}` } }))))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    spent: () => (answers * (TOKENS.input * PRICE.input + TOKENS.output * PRICE.output)) / 1_000_000,
    tokens: () => ({ input: answers * TOKENS.input, output: answers * TOKENS.output }),
    close: () => (server.close(), server.closeAllConnections()),
  }
}

// --- the server -------------------------------------------------------------------------------------

export type ServeOptions = {
  // the folder it is started in, and the model that answers: without one, those that `config` names (real-run.ts)
  cwd: string
  model?: Model
  // each loaded from its folder
  plugins?: { package: string; options?: Record<string, unknown> }[]
  // more of opencode.json, and more of its environment
  config?: Record<string, unknown>
  env?: Record<string, string>
  // `opencode serve --service`, the form the factory runs in: after a restart its agents carry on by
  // themselves. Default true; false is the plain form
  service?: boolean
  // a server that comes back: the one that was stopped, whose HOME and port it takes over
  again?: Server
}

// what OpenCode's API answers: read by a test for the fields it is about
export type Json = any

export type Server = {
  pid: number
  home: string
  port: number
  url: string
  // a request of its API, and the `data` of the answer
  api: (method: string, path: string, body?: unknown) => Promise<Json>
  // loads a folder and its plugins, which nothing else does. Rejects when a plugin did not load, saying why
  wake: (folder: string) => Promise<void>
  plugins: (folder: string) => Promise<Json[]>
  // starts a session with its first message; the answer is its id
  start: (s: { agent: string; folder: string; text: string; title?: string; model?: string }) => Promise<string>
  session: (id: string) => Promise<Json>
  messages: (id: string) => Promise<Json[]>
  // until the session has nothing left to do, its background work included
  settled: (id: string) => Promise<Json>
  // SIGTERM is a stop in good order, SIGKILL a crash
  stop: (signal?: 'SIGTERM' | 'SIGKILL') => Promise<void>
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const socket = createSocket()
    socket.on('error', reject)
    socket.listen(0, '127.0.0.1', () => {
      const { port } = socket.address() as AddressInfo
      socket.close(() => resolve(port))
    })
  })

const at = (folder: string) => `location%5Bdirectory%5D=${encodeURIComponent(folder)}`

// passwordOf: the managed form makes its own password, and keeps it in its HOME while it runs.
function passwordOf(home: string): string | undefined {
  const dir = path.join(home, '.local', 'state', 'opencode')
  if (!existsSync(dir)) return undefined
  for (const file of readdirSync(dir).filter(f => /^service.*\.json$/.test(f))) {
    try {
      const { password } = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as { password?: string }
      if (password !== undefined) return password
    } catch {
      // it is being written
    }
  }
  return undefined
}

async function startServer(binary: string, dir: string, o: ServeOptions, started: (child: ChildProcess) => void): Promise<Server> {
  const home = o.again?.home ?? mkdtempSync(path.join(dir, 'home-'))
  const service = o.service !== false
  const models = Object.fromEntries(Object.values(MODELS).map(m => [m.split('/')[1], { cost: [PRICE] }]))
  const config = {
    update: 'disable',
    model: MODELS.default,
    // a folder with nothing to do is unloaded after a while otherwise, the loop's with it
    experimental: { location_idle_timeout: false },
    ...o.config,
    plugins: o.plugins ?? [],
    ...(o.model === undefined ? {} : { providers: { scripted: { package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: o.model.url, apiKey: 'none' }, models } } }),
  }
  mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true })
  mkdirSync(path.join(home, 'tmp'), { recursive: true })
  writeFileSync(path.join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify(config, null, 1))
  const port = o.again?.port ?? (await freePort())
  let password: string | undefined = service ? undefined : crypto.randomUUID()
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: home,
    TMPDIR: path.join(home, 'tmp'),
    // where the plugin's rules write an event is a folder of the machine's own otherwise
    CALLUM_EVENTS_DIR: path.join(home, 'events'),
    TERM: 'xterm-256color',
    ...(o.model === undefined ? {} : { OPENCODE_DISABLE_MODELS_FETCH: '1' }),
    OPENCODE_DISABLE_FILEWATCHER: '1',
    // OpenCode reads its password under either name
    ...(password === undefined ? {} : { OPENCODE_PASSWORD: password, OPENCODE_SERVER_PASSWORD: password }),
    ...o.env,
  }
  const out = openSync(path.join(home, 'server.log'), 'a')
  const child = spawn(binary, ['serve', '--port', String(port), ...(service ? ['--service'] : [])], { cwd: o.cwd, env, stdio: ['ignore', out, out] })
  closeSync(out)
  let ended: string | null = null
  const exited = new Promise<void>(resolve => {
    child.on('error', err => ((ended = err.message), resolve()))
    child.on('exit', (code, signal) => ((ended = `exit ${code ?? signal}`), resolve()))
  })
  started(child)

  const url = `http://127.0.0.1:${port}`
  const api: Server['api'] = async (method, where, body) => {
    const r = await fetch(url + where, { method, headers: { authorization: `Basic ${btoa(`opencode:${password}`)}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await r.text()
    if (!r.ok) throw new Error(`${method} ${where}: HTTP ${r.status} ${text.slice(0, 300)}`)
    const json = text === '' ? undefined : (JSON.parse(text) as Json)
    return json?.data ?? json
  }
  const isUp = await until(async () => {
    if (ended !== null) return 'no'
    if (service) password = passwordOf(home)
    return password !== undefined && (await api('GET', '/api/info').then(() => 'yes', () => null))
  })
  if (isUp !== 'yes') throw new Error(`OpenCode did not start (${ended ?? 'no answer'}): ${readFileSync(path.join(home, 'server.log'), 'utf8').slice(-1500)}`)

  const server: Server = {
    pid: child.pid ?? 0,
    home,
    port,
    url,
    api,
    plugins: folder => api('GET', `/api/plugin?${at(folder)}`),
    wake: async folder => {
      await api('GET', `/api/agent?${at(folder)}`)
      // the list stays empty until every plugin has loaded, or failed to
      const all = await until(async () => (l => (l.length > 0 ? l : null))(await server.plugins(folder)))
      if (all === null) throw new Error(`OpenCode loaded no plugins in ${folder}`)
      const failed = all.filter(p => p.state?.status === 'failed')
      if (failed.length === 0) return
      // of one that could not be read at all, the list has no more than a reference to the reason, which is in
      // OpenCode's own log
      const log = readFileSync(path.join(home, '.local', 'share', 'opencode', 'log', 'opencode.log'), 'utf8').split('\n')
      throw new Error(`a plugin did not load: ${failed.map(p => `${p.source?.path}: ${log.find(l => p.state.ref !== undefined && l.includes(p.state.ref)) ?? p.state.error}`).join('; ')}`)
    },
    start: async s => {
      const [providerID, id] = (s.model ?? MODELS.default).split('/')
      const session = await api('POST', '/api/session', { title: s.title ?? s.agent, agent: s.agent, model: { providerID, id }, location: { directory: s.folder } })
      await api('POST', `/api/session/${session.id}/prompt`, { text: s.text })
      return session.id
    },
    session: id => api('GET', `/api/session/${id}`),
    messages: id => api('GET', `/api/session/${id}/message?order=asc&limit=200`),
    settled: async id => {
      await api('POST', `/api/experimental/session/${id}/wait`)
      return server.session(id)
    },
    stop: async (signal = 'SIGTERM') => {
      if (ended !== null) return
      child.kill(signal)
      const late = setTimeout(() => child.kill('SIGKILL'), PATIENCE_MS)
      await exited
      clearTimeout(late)
    },
  }
  return server
}

// --- what a test starts, and its end ----------------------------------------------------------------

export type Harness = {
  // a temp folder of the test's own
  dir: string
  model: (reply: (t: Turn) => Answer | Promise<Answer>) => Promise<Model>
  // a git repository with one commit, and a worktree beside it for each name, on a branch of that name
  repo: (worktrees?: string[]) => { main: string; folder: (name: string) => string }
  serve: (o: ServeOptions) => Promise<Server>
}

// left: the processes that run with one of these folders as their HOME: the servers, and what an agent's
// command left behind. Linux alone can tell.
function left(homesIn: string): number[] {
  if (!existsSync('/proc/self/environ')) return []
  return readdirSync('/proc').filter(p => /^\d+$/.test(p)).map(Number).filter(pid => {
    try {
      return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').some(v => v.startsWith(`HOME=${homesIn}/`))
    } catch {
      return false
    }
  })
}

// the ends of the tests at work, for when this process is stopped before they are done
const atWork = new Set<() => void>()
let isWatched = false

function whenStopped(end: () => void): void {
  atWork.add(end)
  if (isWatched) return
  isWatched = true
  process.once('exit', () => atWork.forEach(e => e()))
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) process.once(signal, () => process.exit(code))
}

// withOpenCode: ms is the most it may take: a function that waits for ever would keep its servers, and
// the test process with them.
export async function withOpenCode<T>(run: (h: Harness) => Promise<T>, ms = 120_000): Promise<T> {
  const binary = installed()
  if (binary === null) throw new Error(`OpenCode ${VERSION} is not installed. Install it with: ${INSTALL}`)
  const dir = mkdtempSync(path.join(tmpdir(), 'opencode-test-'))
  const children: ChildProcess[] = []
  const models: { close: () => void }[] = []
  const servers: Server[] = []
  let isOver = false
  const end = () => {
    isOver = true
    atWork.delete(end)
    // a child that has exited is not signalled: its pid may be another's by now
    for (const child of children) child.kill('SIGKILL')
    for (const pid of left(dir)) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // it has ended
      }
    }
    for (const m of models) m.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
  whenStopped(end)
  let late: NodeJS.Timeout | undefined
  const tooLate = new Promise<never>((_, reject) => (late = setTimeout(() => reject(new Error(`it was stopped after ${ms / 1000} s`)), ms)))
  try {
    const ran = run({
      dir,
      model: async reply => {
        const m = await scriptedModel(reply)
        models.push(m)
        return m
      },
      repo: (worktrees = []) => {
        const root = mkdtempSync(path.join(dir, 'repo-'))
        const main = path.join(root, 'main')
        const git = (...args: string[]) => {
          const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd: root, encoding: 'utf8' })
          if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
        }
        git('init', '-q', 'main')
        git('-C', main, 'commit', '-q', '--allow-empty', '-m', 'init')
        for (const name of worktrees) git('-C', main, 'worktree', 'add', '-q', path.join(root, name), '-b', name)
        return { main, folder: name => path.join(root, name) }
      },
      serve: async o => {
        if (isOver) throw new Error('the test is over')
        const server = await startServer(binary, dir, o, child => (isOver ? child.kill('SIGKILL') : children.push(child)))
        servers.push(server)
        return server
      },
    })
    return await Promise.race([ran, tooLate])
  } finally {
    clearTimeout(late)
    // in good order first, so that a server has written what it must before its folder goes
    await Promise.all(servers.map(s => s.stop()))
    end()
  }
}
