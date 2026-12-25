// The engine checks' rig for OpenCode: each case on a real server of its own (harness.ts), whose model
// plays the case's scripts and whose one plugin is the adapter under test (bench/index.ts). What a case
// asks for goes over the server's own API, by file, or through the adapter. engine.ts says which cases
// run, and ../README.md what an adapter must offer to be put here.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { lines, marker, stepAgent } from '../../factory-loop/tests/engine/stand-in.ts'
import { farFolders, farHost, pause, scriptLine, scriptOf, until } from '../../factory-loop/tests/engine/suite.ts'
import type { Heard, HostAnswer, HostCall, LoopRig, Move, Result, Rig, RulesRig, Script } from '../../factory-loop/tests/engine/suite.ts'
import type { BenchOptions } from './bench/index.ts'
import { MODELS } from './harness.ts'
import type { Answer, Harness, Json, Server, Turn } from './harness.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))

// agentOf: the agent as OpenCode names it, for the type the loop starts. The definitions made for
// OpenCode (issue #1412) have the names; change this one line if they turn out otherwise.
const agentOf = (type: string) => type.replace(/^factory-loop:/, '')

// answerTo: what the model does for a move, in the tools it is offered.
function answerTo(m: Move, t: Turn): Answer {
  switch (m.do) {
    case 'say':
      return { say: m.text }
    case 'fail':
      return { fail: 'the script fails here' }
    case 'hang':
      return { hang: true }
    case 'write':
      return { call: 'write', input: { path: m.path, content: m.text } }
    case 'patch':
      return { call: 'patch', input: { patchText: ['*** Begin Patch', ...Object.entries(m.files).flatMap(([file, text]) => [`*** Add File: ${file}`, ...text.replace(/\n$/, '').split('\n').map(l => `+${l}`)]), '*** End Patch'].join('\n') } }
    case 'command':
      return { call: 'shell', input: { command: m.command } }
    case 'leave':
      return { call: 'shell', input: { command: m.command, background: true } }
    case 'helper':
      return { call: 'subagent', input: { agent: 'helper', description: 'helps', prompt: `${scriptLine(m.script.name)}\nHelp.` } }
    case 'program':
      return { call: 'execute', input: { code: `return await tools.write(${JSON.stringify({ path: m.call.path, content: m.call.text })})` } }
    case 'ask':
      return { call: 'webfetch', input: { url: 'https://example.com', format: 'text' } }
    case 'tool':
      // the adapter chooses what the model calls the loop's tool (host.ts tool.nameOf)
      return { call: t.tools.find(name => name === m.name || name.endsWith(`_${m.name}`)) ?? m.name, input: m.input }
  }
}

// resultOf: what a call came to, from its part of a message; null while it is under way. A refusal, or a
// failure, inside a program of the agent's own comes back as the program's text.
function resultOf(part: Json): Result | null {
  const { status, content, error } = part.state
  if (status === 'error') return { ok: false, text: String(error?.message) }
  if (status !== 'completed') return null
  const text = (content ?? []).map((c: Json) => c.text ?? '').join('\n')
  return { ok: !(part.name === 'execute' && text.startsWith('Error:')), text }
}

async function engine(h: Harness, part: BenchOptions['part'], adapter: string) {
  const repo = h.repo(['slot'])
  const [main, slot] = [repo.main, repo.folder('slot')]
  const files = { far: path.join(h.dir, 'far'), shells: path.join(h.dir, 'shells.jsonl') }
  const far = farFolders(files.far)

  // the scripts, how many moves each has made, and what its agent's requests showed. A move counts as
  // made once the model has answered with it, so an agent goes on from there after a restart
  const scripts = new Map<string, Script>()
  const played = new Map<string, { moves: number; user: string[]; model: string }>()
  const model = await h.model(t => {
    const name = t.user.map(scriptOf).find(n => n !== undefined) ?? ''
    const p = played.get(name) ?? { moves: 0, user: [], model: '' }
    const m = scripts.get(name)?.moves[p.moves] ?? { do: 'say', text: 'done' }
    played.set(name, { moves: p.moves + 1, user: t.user, model: `scripted/${t.model}` })
    if (m.do === 'helper') scripts.set(m.script.name, m.script)
    return answerTo(m, t)
  })

  const options: BenchOptions = { main, part, adapter, ...files }
  const serve = (again?: Server, isBroken = false) => h.serve({ cwd: main, model, again, plugins: [isBroken ? { package: path.join(HERE, 'broken') } : { package: path.join(HERE, 'bench'), options } as { package: string; options: Record<string, unknown> }] })
  const clean = () => [far.calls, far.answers].forEach(dir => (rmSync(dir, { recursive: true, force: true }), mkdirSync(dir, { recursive: true })))
  clean()
  mkdirSync(far.heard, { recursive: true })
  let server = await serve()
  await server.wake(main)

  // sessionOf: the session whose first message names the script.
  const known = new Map<string, string>()
  async function sessionOf(script: string): Promise<string | undefined> {
    if (known.has(script)) return known.get(script)
    for (const s of await server.api('GET', '/api/session?order=asc')) {
      const first = (await server.messages(s.id)).find((m: Json) => typeof m.text === 'string' && scriptOf(m.text) !== undefined)
      if (first !== undefined) known.set(scriptOf(first.text) ?? '', s.id)
    }
    return known.get(script)
  }

  const rig: Rig = {
    main,
    slot,
    script: s => {
      scripts.set(s.name, s)
      return scriptLine(s.name)
    },
    results: async script => {
      const id = await sessionOf(script)
      const parts = id === undefined ? [] : (await server.messages(id)).flatMap((m: Json) => (m.type === 'assistant' ? m.content : []))
      return parts.filter((p: Json) => p.type === 'tool').map(resultOf).filter((r: Result | null) => r !== null)
    },
    told: async script => played.get(script)?.user ?? [],
    read: async file => (existsSync(file) ? readFileSync(file, 'utf8') : null),
    restart: async (how, o = {}) => {
      await server.stop(how === 'kill' ? 'SIGKILL' : 'SIGTERM')
      // a call that nobody answered is not made again by the next copy of the bench
      clean()
      server = await serve(server, o.broken)
      await o.meanwhile?.()
      return server.wake(main).then(() => null, (err: Error) => err.message)
    },
  }
  return { rig, far, files, model, scripts, played, server: () => server }
}

export async function loopRig(h: Harness, adapter: string): Promise<LoopRig> {
  const { rig, far, files, model, played, server } = await engine(h, 'loop', adapter)
  let calls = 0

  const ask = async (call: HostCall): Promise<HostAnswer> => {
    const name = String(++calls).padStart(6, '0')
    // moved into place, so that it is never read half written
    writeFileSync(path.join(files.far, name), JSON.stringify(call))
    renameSync(path.join(files.far, name), path.join(far.calls, name))
    const answer = await until(`the answer to ${call.path}`, () => read<HostAnswer>(path.join(far.answers, name)))
    rmSync(path.join(far.calls, name), { force: true })
    return answer
  }
  const read = <T>(file: string): T | null => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as T
    } catch {
      // it is not there, or half written
      return null
    }
  }
  // the sessions a person finds in the main checkout, the newest last
  const mine = async () => (await server().api('GET', '/api/session?order=asc')).filter((s: Json) => s.location.directory === rig.main && s.parentID === undefined)

  return {
    ...rig,
    host: () => farHost(ask),
    get heard() {
      // without the drafts of what is being written, whose names begin with a dot
      return readdirSync(far.heard).filter(name => !name.startsWith('.')).sort().map(name => read<Heard>(path.join(far.heard, name))).filter(h => h !== null)
    },
    model: MODELS.other,
    ranOn: async script => played.get(script)?.model,
    // OpenCode's answer to a command says nothing: what a person sees of it is what the command put in the
    // conversation
    person: async args => {
      const id = (await mine()).at(-1)?.id ?? (await server().api('POST', '/api/session', { agent: agentOf('factory-loop:builder'), location: { directory: rig.main } })).id
      const before = (await server().messages(id)).length
      await server().api('POST', `/api/session/${id}/command`, { name: 'factory', text: args })
      return until('what the command showed', async () => (await server().messages(id)).slice(before).map((m: Json) => m.text).find((t: unknown) => typeof t === 'string' && t !== ''))
    },
    title: async () => (await mine()).at(-1)?.title,
    spent: model.spent,
    tokens: model.tokens,
    interrupt: async agentId => void (await server().api('POST', `/api/session/${agentId}/interrupt`)),
  }
}

export async function rulesRig(h: Harness, adapter: string): Promise<RulesRig> {
  const { rig, files, scripts, server } = await engine(h, 'rules', adapter)
  const loopDir = path.join(h.dir, 'loop')

  // quietAt: when the agent's last run ended well, with none of its own work still running; else null
  async function quietAt(id: string): Promise<number | null> {
    const { outcome, time } = await server().session(id)
    if (outcome !== 'succeeded' || !(time.idle >= time.busy)) return null
    const [jobs, active] = [await server().api('GET', '/api/experimental/job'), await server().api('GET', '/api/session/active')]
    return jobs.length === 0 && Object.keys(active).length === 0 ? time.idle : null
  }

  return {
    ...rig,
    // as the loop's adapter starts one: a session in the slot, on the step's agent, with the name that the
    // loop gave it as its title, and then its prompt
    start: async a => {
      writeFileSync(path.join(rig.main, '.git', 'worktrees', 'slot', 'factory-step.json'), JSON.stringify(marker(a, 'slot', loopDir)))
      const { type, name } = stepAgent(a.role)
      const model = a.script.moves.some(m => m.do === 'patch') ? MODELS.patch : MODELS.default
      return server().start({ agent: agentOf(type), folder: rig.slot, title: name, model, text: `factory-slot: ${rig.slot}\n${rig.script(a.script)}` })
    },
    // seen twice: work that has just finished brings its agent back a moment later
    ended: async id => {
      const at = await quietAt(id)
      if (at === null) return false
      await pause(150)
      return (await quietAt(id)) === at
    },
    limits: async script => {
      const commands = scripts.get(script)?.moves.flatMap(m => (m.do === 'command' ? [m.command] : [])) ?? []
      const ran = lines<{ command: string; timeoutMs: number }>(await rig.read(files.shells))
      return ran.filter(r => commands.some(c => r.command.includes(c))).map(r => r.timeoutMs)
    },
    log: async () => lines(await rig.read(path.join(loopDir, 'companion.jsonl'))),
    // wherever the adapter keeps the companion's folder, as long as it is the server's own
    handshake: async () => {
      const file = readdirSync(server().home, { recursive: true, encoding: 'utf8' }).find(f => /(^|\/)factory-loop\/workspace\/[^/]+\.json$/.test(f))
      return file === undefined ? null : rig.read(path.join(server().home, file))
    },
  }
}
