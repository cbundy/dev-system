// The stand-in engine: an engine written for the interface (hooks/host.ts) and nothing else, so what
// the interface asks can be shown, and tested, without Claude Code or OpenCode. Beneath it is a
// machine in memory with scripted agents (machine.ts); this file is its adapter: the Host and the
// CompanionHost it builds, and the engine's events it hands to the loop and to the companion.
//
// `adapter` holds every point where an adapter could go wrong, each a function that a test may
// replace: that is how each case is shown to fail when the behaviour it is about is gone (the
// `faults` beside the cases).
//
// Carried byte for byte by both plugins: suite.ts.
import type { AgentStarting, CompanionEvents, CompanionHost, CommandSpec, EngineWords, Host, LoopEvents, SharedHost, TokenReading, ToolCall, ToolSpec } from '../../hooks/host'
import { BRANCH, CONFIG, GIT_DIR, MAIN, SLOT, machine } from './machine.ts'
import type { Agent } from './machine'
import { scriptLine } from './suite.ts'
import type { Call, Heard, LoopRig, Result, RulesRig } from './suite'

// as in suite.ts: what the types Claude Code gives a plugin leave out
declare function setTimeout(fn: () => void, ms: number): number
declare function clearTimeout(timer: number): void
declare function setInterval(fn: () => void, ms: number): number
declare function clearInterval(timer: number): void

const SESSION = 'stand-in-session'
const LOOP_DIR = `${CONFIG}/factory-loop/o__r`
// the agent types it can start, and the model it uses when none is asked for
const TYPES = ['factory-loop:builder', 'factory-loop:reviewer', 'helper']
const MODEL = 'stand-in/default'
// what the loop's texts would call the machine's own things
const WORDS: EngineWords = {
  judge: 'judge',
  shell: 'shell',
  subagents: 'agent',
  sessions: 'the stand-in engine itself',
  waiting: 'Wait for every agent you start.',
  foreground: 'command',
  background: 'the background',
  otherScratch: '',
  stopped: 'the stand-in engine was stopped',
  companion: 'the companion',
  loadCompanion: 'Load the companion.',
  answer: { by: 'script', at: ({ file }) => file, how: ({ file }, json) => [`write your answer to ${file}:`, json], then: 'End your turn.', brief: ({ file }) => [`Write the brief to ${file}.`], longTexts: '' },
}

// what the main conversation used by itself, which no check asks yet
const UNCOUNTED: TokenReading = {
  fields: { input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_creation_tokens: null, model: null, cost_usd: null },
  problem: 'the stand-in does not count the main conversation by itself',
}

export type StandIn = ReturnType<typeof standIn>

// marker: the step marker that says whose the slot is (factory-slot prepare writes it; hooks/marker.ts
// of the companion reads it).
export function marker(a: { role: 'writer' | 'reader'; gate?: string[]; gateTimeoutMs?: number }, branch: string, loopDir: string) {
  const step = a.role === 'writer' ? 'build' : 'review'
  return { v: 1, repo: 'o/r', issue: 1, life: 'l1', seq: 1, step, role: a.role, branch, gateCommands: a.gate ?? [], gateTimeoutMs: a.gateTimeoutMs ?? 600_000, loopDir }
}

// stepAgent: how the loop starts that step's agent (hooks/v2/steps.ts of the loop).
export const stepAgent = (role: 'writer' | 'reader') =>
  role === 'writer' ? { type: 'factory-loop:builder', name: 'build-1-s1-a1' } : { type: 'factory-loop:reviewer', name: 'review-1-s1-a1' }

// lines: a log of JSON lines, read.
export const lines = <T>(text: string | null | undefined): T[] => (text ?? '').split('\n').filter(l => l !== '').map(l => JSON.parse(l) as T)

// standIn: a rig with the loop's half, the companion's, or both, and `heard` for what a bench loop
// (bench.ts) writes down.
export function standIn(o: { loop?: LoopEvents; companion?: CompanionEvents; heard?: Heard[] }) {
  const m = machine(() => adapter, 'background')
  const store = new Map<string, string>()
  const state = new Map<string, unknown>()
  const tools = new Map<string, ToolSpec>()
  const commands = new Map<string, CommandSpec>()
  const heard = o.heard ?? []
  // ends that came while the loop was not loaded
  const missed: Parameters<LoopEvents['turnEnded']>[1][] = []
  let title: string | undefined
  let turns = 0
  let isLoaded = false

  const shared: SharedHost = {
    clock: {
      now: async () => Date.now(),
      after: (ms, fn) => {
        const t = setTimeout(fn, ms)
        return { cancel: () => clearTimeout(t) }
      },
      every: (ms, fn) => {
        const t = setInterval(fn, ms)
        return { cancel: () => clearInterval(t) }
      },
    },
    env: { get: async () => undefined },
    process: { run: (argv, init) => m.run(argv, init) },
    fs: m.fs,
    session: {
      id: async () => SESSION,
      configDir: async () => CONFIG,
      usage: async () => ({ rateLimits: [], cost: { usd: m.spent() } }),
    },
    state: {
      get: async (key, id = '') => state.get(`${key} ${id}`),
      set: async (key, value, id = '') => void state.set(`${key} ${id}`, value),
    },
    plugin: { root: '/plugin' },
  }

  const host: Host = {
    ...shared,
    // it takes any model, and has no opinion on them
    engine: {
      name: 'stand-in',
      isPaidPerToken: true,
      models: async () => ({
        defaults: { designerModel: null, builderModel: null, fixerModel: null, reviewerModel: null, triageModel: null, intakeModel: null },
        wrong: () => null,
        isLarger: () => false,
        fromLabel: text => text,
        unchecked: null,
      }),
    },
    fs: m.fs,
    store: {
      get: async key => (store.has(key) ? JSON.parse(store.get(key) ?? '') : undefined),
      set: async (key, value) => void store.set(key, JSON.stringify(value)),
      delete: async key => void store.delete(key),
    },
    session: {
      ...shared.session,
      rename: async t => void (title = t),
      env: (id): Record<string, string> => (id === '' ? {} : { STAND_IN_SESSION: id }),
      send: async ({ to, text }) => {
        const a = m.agents.find(x => x.id === to.agentId)
        if (a === undefined) return { isDelivered: false, reason: `there is no agent ${to.agentId}` }
        m.message(a, text)
        return { isDelivered: true }
      },
    },
    prompt: {
      // the main conversation is an agent of the machine too, one that nobody guards
      submit: async ({ text }) => {
        const main = m.agents.find(a => a.type === 'main')
        await adapter.loop.turnStarted(host, { turnId: `turn-${++turns}`, text })
        if (main === undefined) void m.play(m.add({ type: 'main', id: 'main', prompt: text, cwd: MAIN }))
        else m.message(main, text)
        return {}
      },
    },
    words: WORDS,
    agent: {
      list: async () => m.agents.filter(a => a.type !== 'main').map(({ id, type, status }) => ({ id, type, status })),
      spawn: async ({ type, prompt, name, model, cwd }) => {
        if (!TYPES.includes(type)) return { deny: `there is no agent ${type}` }
        const agent = await adapter.start({ type, prompt, name }, { model, cwd })
        if ('deny' in agent) return agent
        void m.play(agent)
        return { agentId: agent.id }
      },
      stop: async agentId => {
        const a = m.agents.find(x => x.id === agentId)
        if (a === undefined) return { stopped: false, error: `there is no agent ${agentId}` }
        await m.interrupt(a)
        return { stopped: true }
      },
    },
    spent: {
      byAgent: async agentId => {
        const all = adapter.family(agentId)
        const { input, output } = m.used(all)
        return { fields: { input_tokens: input, output_tokens: output, cache_read_tokens: 0, cache_creation_tokens: 0, model: all[0]?.model ?? null, cost_usd: m.spent(all) }, problem: null }
      },
      sinceLast: async () => UNCOUNTED,
      between: async () => UNCOUNTED,
    },
    tool: { register: async tool => void tools.set(tool.name, tool), nameOf: name => `factory_${name}` },
    command: { register: async command => void commands.set(command.name, command) },
  }

  const companionHost: CompanionHost = { ...shared, fs: m.fs, agent: { allowStall: async () => undefined } }

  // callOf: an agent's call in the companion's words.
  function callOf(a: Agent, c: Call): ToolCall {
    const base = { tool: c.do, input: c, agentId: a.id, paths: [], isBackground: false }
    if (c.do === 'write') return { ...base, kind: 'write', paths: [c.path] }
    if (c.do === 'patch') return { ...base, kind: 'write', paths: Object.keys(c.files) }
    if (c.do === 'command' || c.do === 'leave') return { ...base, kind: 'command', command: c.command, isBackground: c.do === 'leave' }
    return { ...base, kind: c.do === 'helper' ? 'agent' : 'other' }
  }

  const nothing = async () => undefined
  const adapter = {
    host,
    companionHost,
    // the loop and the companion, as the engine's events reach them
    loop: o.loop ?? { loaded: () => undefined, sessionStarted: nothing, sessionActive: () => undefined, sessionEnding: nothing, turnStarted: nothing, turnEnded: nothing, commandRun: async () => ({ text: '' }), toolCalled: async () => ({ ok: false, text: 'no loop' }) } satisfies LoopEvents,
    companion: o.companion,

    // start: an agent, once the companion lets it
    start: async (e: AgentStarting, at: { model?: string; cwd?: string }): Promise<Agent | { deny: string }> => {
      const r = await adapter.companion?.agentStarting(companionHost, e)
      if (r && 'deny' in r) return r
      const parent = m.agents.find(a => a.id === e.parentAgentId)
      const agent = m.add({ type: e.type, prompt: e.prompt, name: e.name, model: at.model ?? parent?.model ?? MODEL, parent: parent?.id, cwd: r?.cwd ?? at.cwd ?? parent?.cwd ?? MAIN })
      await r?.started(agent.id)
      return agent
    },
    // family: whose use counts as the agent's: its own, and that of every agent under it
    family: (id: string): Agent[] => m.agents.filter(a => a.id === id).concat(m.agents.filter(a => a.parent === id).flatMap(a => adapter.family(a.id))),
    helper: async (parent: Agent, prompt: string): Promise<Agent> => {
      const agent = await adapter.start({ type: 'helper', prompt, parentAgentId: parent.id }, {})
      if ('deny' in agent) throw new Error(agent.deny)
      return agent
    },
    call: async (a: Agent, c: Call, go: (over?: { command?: string; timeoutMs?: number }) => Promise<Result>): Promise<Result> => {
      if (c.do === 'tool') {
        if (!tools.has(c.name)) return { ok: false, text: `there is no tool ${c.name}` }
        return adapter.loop.toolCalled(host, { tool: c.name, input: c.input, agentId: a.id })
      }
      const said = await adapter.companion?.toolCalling(companionHost, callOf(a, c))
      if (said && 'deny' in said) return { ok: false, text: said.deny }
      return go(said ?? {})
    },
    asked: async (a: Agent, c: Call): Promise<Result | null> => {
      const said = await adapter.companion?.permissionAsked(companionHost, callOf(a, c), { reason: 'a person must allow it' })
      return said ? { ok: false, text: said.deny } : null
    },
    // stopping: an agent with work of its own still running is not at its end yet, so the companion is
    // not asked
    stopping: async (a: Agent): Promise<string | null> => {
      if (a.left > 0) return null
      return (await adapter.companion?.agentStopping(companionHost, { agentId: a.id, isCut: () => false }))?.block ?? null
    },
    // ended: as said there, a turn's end while its work still runs is told to nobody
    ended: async (a: Agent, reason: 'answer' | 'aborted' | 'error'): Promise<void> => {
      if (a.left > 0 && reason === 'answer') return
      const end = { turnId: `turn-${++turns}`, answer: reason === 'answer' ? a.answer : '', reason, agentId: a.type === 'main' ? undefined : a.id }
      if (isLoaded) await adapter.loop.turnEnded(host, end)
      else missed.push(end)
    },

    // load: the plugins start, in an engine that just did
    load: async () => {
      isLoaded = true
      adapter.loop.loaded({})
      await adapter.loop.sessionStarted(host, { cwd: MAIN, isInteractive: false })
      await adapter.companion?.sessionStarted(companionHost)
      for (const end of missed.splice(0)) await adapter.loop.turnEnded(host, end)
    },
    // unload: the engine goes down with all it runs
    unload: async (how: 'stop' | 'kill') => {
      if (how === 'stop') await adapter.loop.sessionEnding(host, { sessionId: SESSION })
      isLoaded = false
      m.down()
    },
    // back: the engine starts again. The agents are the plugin's own, so without it none works on
    back: async (isBroken: boolean) => {
      if (isBroken) for (const a of m.agents.filter(x => x.status === 'running' || x.status === 'waiting')) a.status = 'failed'
      m.resume()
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
    restart: async (how, at = {}) => {
      await adapter.unload(how)
      await adapter.back(at.broken === true)
      if (at.broken === true) return 'the plugin could not be loaded'
      await at.meanwhile?.()
      await adapter.load()
      return null
    },

    host: () => adapter.host,
    heard,
    model: 'stand-in/other',
    ranOn: async name => m.playing(name)?.model,
    person: async args => (await adapter.loop.commandRun(host, args)).text,
    title: async () => title,
    spent: m.spent,
    tokens: m.used,
    interrupt: async agentId => {
      const a = m.agents.find(x => x.id === agentId)
      if (a !== undefined) await m.interrupt(a)
    },

    start: async a => {
      m.files.set(`${GIT_DIR}/factory-step.json`, JSON.stringify(marker(a, BRANCH, LOOP_DIR)))
      const agent = await adapter.host.agent.spawn({ ...stepAgent(a.role), description: 'an engine check', prompt: `factory-slot: ${SLOT}\n${rig.script(a.script)}` })
      if (agent.agentId === undefined) throw new Error(`the agent did not start: ${agent.deny}`)
      return agent.agentId
    },
    ended: async agentId => m.agents.find(a => a.id === agentId)?.status === 'completed',
    limits: async name => m.playing(name)?.limits ?? [],
    log: async () => lines(m.files.get(`${LOOP_DIR}/companion.jsonl`)),
    handshake: async () => m.files.get(`${CONFIG}/factory-loop/workspace/${SESSION}.json`) ?? null,
  }
  return { rig, adapter, machine: m, store, state, load: () => adapter.load() }
}
