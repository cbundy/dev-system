// The engine checks' rig for Claude Code: the plugin's real adapter (hooks/claude.ts), loaded by
// Claude Code's own test kit, with the scripted machine (machine.ts) in the place of Claude Code
// itself: it answers what the adapter asks of Claude Code, and raises Claude Code's events for what its
// agents do. So a check that passes here has shown the adapter. A check of something that Claude Code
// alone decides, such as what is left after a restart, would only show this file: those are not run,
// and named (LIVE).
//
// The loop's half needs the bench loop in the loop's place: tests/engine-checks-claude.test.js at the
// repository's root makes that copy of the plugin (far-bench.ts), and runs it.
//
// Carried byte for byte by both plugins: suite.ts.
import { mock } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { BRANCH, CONFIG, GIT_DIR, MAIN, SLOT, machine } from './machine.ts'
import type { Above, Agent } from './machine'
import { lines, marker, stepAgent } from './stand-in.ts'
import { FAR_BEAT_MS, farFolders, farHost, pause, scriptLine, until } from './suite.ts'
import type { Call, Heard, HostAnswer, LoopRig, NotRun, Result, RulesRig } from './suite'

const LIVE = 'only a live session of Claude Code can show it'
const NO_TOOL = 'Claude Code has no such tool'
// the checks that this rig cannot run, each with the reason
export const LOOP_NOT_RUN: NotRun = {
  'helper-running': LIVE,
  'command-running': LIVE,
  // it reads them from the transcripts that Claude Code keeps
  tokens: LIVE,
  'store-stop': LIVE,
  'store-kill': LIVE,
  'work-stop': LIVE,
  'work-kill': LIVE,
  'end-unwatched': LIVE,
  'end-told': LIVE,
  'broken-plugin': LIVE,
}
export const RULES_NOT_RUN: NotRun = { 'after-restart': LIVE, 'program-outside': NO_TOOL, 'patch-inside': NO_TOOL, 'patch-outside': NO_TOOL }

const SESSION = 'claude-session'
const LOOP_DIR = `${CONFIG}/factory-loop/o__r`
// where the bench loop there and its case meet
const FAR = farFolders('/far')
const TYPES = ['factory-loop:builder', 'factory-loop:reviewer', 'general-purpose']

type ToolInput = Parameters<Engine['tool']['call']>[0]
type Spawn = Parameters<Engine['agent']['spawn']>[0]

export function claude($: Engine, on: On): LoopRig & RulesRig {
  const m = machine(() => above, 'wait')
  const store = new Map<string, unknown>()
  const state = new Map<string, unknown>()
  // the calls under way, by the id Claude Code gives each: what makes the call, once every hook let it
  const under = new Map<string, { call: Call; go: (over: { command?: string; timeoutMs?: number }) => Promise<Result>; result?: Result }>()
  let title: string | undefined
  let ids = 0

  // --- what Claude Code answers the adapter ---------------------------------------------------------

  const clock = mock.clock(on, { now: Date.UTC(2026, 9, 15, 12, 0) })
  mock.env(on, { CLAUDE_CONFIG_DIR: CONFIG, HOME: '/home/node' })
  on('env.set', () => ({ value: undefined }) as never)
  on('fs.exists', async (_, e) => ({ value: await m.fs.exists(e.path) }))
  on('fs.read', async (_, e) => ({ value: await m.fs.read(e.path) }))
  on('fs.write', async (_, e) => ({ value: await m.fs.write(e.path, e.text) }))
  on('fs.list', async (_, e) => ({ value: (await m.fs.list(e.path)).map(f => ({ ...f, mtimeMs: 0, isLink: false })) }))
  on('fs.stat', async (_, e) => ({ value: { ...(await m.fs.stat(e.path)), size: 0, mtimeMs: 0, isLink: false } }))
  on('process.run', async (_, e) => ({ value: { ...(await m.run(e.argv, e.init)), isStdoutTruncated: false, isStderrTruncated: false } }))
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => ({ value: void store.set(e.key, JSON.parse(JSON.stringify(e.value))) }))
  on('store.delete', (_, e) => ({ value: void store.delete(e.key) }))
  on('session.id', () => ({ value: SESSION }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000, tokens: 1, percent: 1 }, rateLimits: [], cost: { usd: m.spent() } } }))
  on('session.send', (_, e) => {
    const a = m.agents.find(x => x.id === e.to)
    if (a === undefined) return { isDelivered: false, reason: `No agent ${e.to}` }
    m.message(a, e.text)
    return { isDelivered: true }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.list', () => ({ value: m.agents.filter(a => a.type !== 'main').map(({ id, type, status }) => ({ id, type, status, description: '' })) }) as never)
  on('agent.spawn', (_, e) => {
    // the event has the type under Claude Code's own spelling of it
    const type = e.subagentType ?? (e as unknown as { subagent_type?: string }).subagent_type ?? ''
    if (!TYPES.includes(type)) return { deny: `Agent type '${type}' not found` }
    const parent = m.agents.find(a => a.id === e.parentAgentId)
    const agent = m.add({ type, prompt: e.prompt, name: e.name, model: e.model, parent: parent?.id, cwd: e.cwd ?? parent?.cwd ?? MAIN })
    // it is at work once every hook has seen that it started
    if (parent === undefined) void pause(0).then(() => m.play(agent))
    // a plugin's own spawn reads the id from the Agent tool's result, every other from the answer
    return { model: e.model ?? 'opus', agentId: agent.id, result: { agentId: agent.id } }
  })
  on('prompt.submit', (_, e) => {
    const main = m.add({ type: 'main', prompt: e.text, cwd: MAIN })
    void $.turn.start({ turnId: 'turn-main', text: e.text }).then(() => m.play(main))
    return { text: e.text }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('command.run', (_, e) => {
    if (e.command === 'rename') title = e.args
    return {}
  })
  on('tool.register', (_, e) => ({ value: { tool: `mcp__factory-loop__${e.name}` } }))
  on('tool.check', (_, e) => (e.tool === 'WebFetch' ? { decision: 'ask', reason: 'WebFetch needs a person to allow it' } : { decision: 'allow' }) as never)
  on('tool.call', async (_, raw) => {
    const e = raw as unknown as Record<string, unknown>
    if (e.tool === 'TaskStop') {
      const a = m.agents.find(x => x.id === e.task_id)
      if (a === undefined) return { result: '', text: `No task found with ID: ${String(e.task_id)}`, isError: true }
      await m.interrupt(a)
      return { result: 'stopped', text: 'stopped' }
    }
    const c = under.get(String(e.tool_use_id))
    if (c === undefined) throw new Error(`nobody made this call: ${String(e.tool)}`)
    c.result = await c.go({ command: e.command as string | undefined, timeoutMs: e.timeout as number | undefined })
    return { result: c.result.text, text: c.result.text }
  })
  on('classic.SubagentStop', () => ({}))

  // --- what Claude Code tells the adapter -----------------------------------------------------------

  // inputOf: a call as Claude Code's own tools spell it.
  function inputOf(c: Call): Record<string, unknown> {
    switch (c.do) {
      case 'write':
        return { tool: 'Write', file_path: c.path, content: c.text }
      case 'command':
        return { tool: 'Bash', command: c.command }
      case 'leave':
        return { tool: 'Bash', command: c.command, run_in_background: true }
      case 'helper':
        return { tool: 'Agent', subagent_type: 'general-purpose', description: 'helps', prompt: scriptLine(c.script.name) }
      case 'tool':
        return { tool: `mcp__factory-loop__${c.name}`, ...c.input }
      case 'ask':
        return { tool: 'WebFetch', url: 'https://example.com', prompt: 'read it' }
      default:
        throw new Error(`Claude Code has no tool for ${c.do}`)
    }
  }

  const spawnInput = (id: string) => ({ tool_use_id: id, provider: { plugin: 'factory-loop', tier: 'user' as const }, parentModel: 'opus', background: false, fork: false })

  const above: Above = {
    call: async (a, call, go) => {
      const id = `toolu_${++ids}`
      const c: Parameters<typeof under.set>[1] = { call, go }
      under.set(id, c)
      const r = await $.tool.call({ ...inputOf(call), tool_use_id: id, agentId: a.id } as unknown as ToolInput)
      if (r.deny !== undefined) return { ok: false, text: r.deny }
      // no result: a hook or a permission rule answered, and the call was never made
      return c.result ?? { ok: r.isError !== true, text: r.text ?? String((r as { result?: unknown }).result) }
    },
    asked: async () => null,
    helper: async (parent, prompt) => {
      const r = await $.agent.spawn({ ...spawnInput(`toolu_${++ids}`), subagentType: 'general-purpose', description: 'helps', prompt, parentAgentId: parent.id } as Spawn)
      return m.agents.find(a => a.id === r.agentId) as Agent
    },
    stopping: async a => {
      if (a.type === 'main') return null
      return (await $.classic.SubagentStop({ agent_id: a.id, agent_type: a.type, agent_transcript_path: '', stop_hook_active: false })).block ?? null
    },
    ended: async (a, reason) => {
      await $.turn.complete({ turnId: `turn-${a.id}`, answer: reason === 'answer' ? a.answer : '', reason, durationMs: 1, isAborted: reason === 'aborted', ...(a.type === 'main' ? {} : { agentId: a.id }) })
    },
  }

  const rig: LoopRig & RulesRig = {
    main: MAIN,
    slot: SLOT,
    script: s => {
      m.scripts.set(s.name, s)
      return scriptLine(s.name)
    },
    results: async name => m.playing(name)?.results ?? [],
    told: async name => m.playing(name)?.told ?? [],
    read: async path => m.files.get(path) ?? null,
    restart: async () => {
      throw new Error(LIVE)
    },

    host: () =>
      farHost(async call => {
        const name = `${++ids}`
        m.files.set(`${FAR.calls}/${name}`, JSON.stringify(call))
        await clock.advance(FAR_BEAT_MS)
        return JSON.parse(await until(`the answer to ${call.path}`, () => m.files.get(`${FAR.answers}/${name}`))) as HostAnswer
      }),
    get heard() {
      return [...m.files].filter(([path]) => path.startsWith(`${FAR.heard}/`)).map(([, text]) => JSON.parse(text) as Heard)
    },
    model: 'haiku',
    ranOn: async name => m.playing(name)?.model,
    person: async args => (await $.command.run({ command: 'factory', args } as Parameters<Engine['command']['run']>[0])).text ?? '',
    title: async () => title,
    spent: m.spent,
    tokens: m.used,
    interrupt: async agentId => {
      const a = m.agents.find(x => x.id === agentId)
      if (a !== undefined) await m.interrupt(a)
    },

    start: async a => {
      m.files.set(`${GIT_DIR}/factory-step.json`, JSON.stringify(marker(a, BRANCH, LOOP_DIR)))
      const { type, name } = stepAgent(a.role)
      const r = await $.agent.spawn({ ...spawnInput(`toolu_${++ids}`), subagentType: type, name, description: 'an engine check', prompt: `factory-slot: ${SLOT}\n${rig.script(a.script)}` } as Spawn)
      if (r.agentId === undefined) throw new Error(`the agent did not start: ${r.deny}`)
      return r.agentId
    },
    ended: async agentId => m.agents.find(a => a.id === agentId)?.status === 'completed',
    limits: async name => m.playing(name)?.limits ?? [],
    log: async () => lines(m.files.get(`${LOOP_DIR}/companion.jsonl`)),
    handshake: async () => m.files.get(`${CONFIG}/factory-loop/workspace/${SESSION}.json`) ?? null,
  }
  return rig
}
