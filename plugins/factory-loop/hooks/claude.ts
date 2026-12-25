// The loop's Claude Code adapter, and the module hooks.json loads: the one file of the loop that
// imports claude-code. hostOf builds the Host the loop runs on (host.ts) from a hook's $, and
// register hands the engine's events to the loop's (register.ts).
//
// `claude plugin validate` reads what the module does from this file's text, and refuses what it
// cannot list. So every call is spelled $.noun.event(...), `$` and its nouns are never a value or a
// spread and are passed only to a function declaration, and a variable's name, a state reference
// and an event's name are literals here: hence the table of variables and one state reference per key.
import type { EngineInterface, Register } from 'claude-code'

import type { PassSummary } from '../types'
import { CLAUDE_MODELS } from './claude-models'
import { spentIn } from './claude-spent'
import { resuming } from './driver-state'
import type { Host } from './host'
import { CLAUDE_WORDS } from './claude-words'
import { loop } from './register'
import { INTAKE_AGENT } from './v2/intake'
import { STEP_AGENT } from './v2/types'
import { BASH_TIMEOUT_MS } from './v2/workspace'

const lastPassRef = { plugin: 'factory-loop', key: 'lastPass' } as const

// every variable the loop reads
function variables($: EngineInterface): Record<string, () => Promise<string | undefined>> {
  return {
    CALLUM_FLOW_DESIGN_SESSION_PCT: () => $.env.get('CALLUM_FLOW_DESIGN_SESSION_PCT'),
    CALLUM_FLOW_IMPLEMENTER_OPUS_PCT: () => $.env.get('CALLUM_FLOW_IMPLEMENTER_OPUS_PCT'),
    DEV_CLAUDE_AUTH: () => $.env.get('DEV_CLAUDE_AUTH'),
    DEV_CLAUDE_BUDGET_RESET_DAY: () => $.env.get('DEV_CLAUDE_BUDGET_RESET_DAY'),
    DEV_CLAUDE_BUDGET_USD: () => $.env.get('DEV_CLAUDE_BUDGET_USD'),
    DEV_CODER_WORKSPACE: () => $.env.get('DEV_CODER_WORKSPACE'),
    DEV_FACTORY_DB_MIGRATE_STATUS: () => $.env.get('DEV_FACTORY_DB_MIGRATE_STATUS'),
    DEV_MACHINE_NAME: () => $.env.get('DEV_MACHINE_NAME'),
    DEV_ROLE: () => $.env.get('DEV_ROLE'),
    FABRIEK_BUDGET_RESET_DAY: () => $.env.get('FABRIEK_BUDGET_RESET_DAY'),
    FABRIEK_BUDGET_USD: () => $.env.get('FABRIEK_BUDGET_USD'),
    FABRIEK_DESIGN_SESSION_PCT: () => $.env.get('FABRIEK_DESIGN_SESSION_PCT'),
    FABRIEK_IMPLEMENTER_OPUS_PCT: () => $.env.get('FABRIEK_IMPLEMENTER_OPUS_PCT'),
    FABRIEK_MODEL_AUTH: () => $.env.get('FABRIEK_MODEL_AUTH'),
    FABRIEK_NAME: () => $.env.get('FABRIEK_NAME'),
    ORCHESTRATOR_WATCH_LOCK_DIR: () => $.env.get('ORCHESTRATOR_WATCH_LOCK_DIR'),
    PATH: () => $.env.get('PATH'),
    TMPDIR: () => $.env.get('TMPDIR'),
    XDG_RUNTIME_DIR: () => $.env.get('XDG_RUNTIME_DIR'),
  }
}

const unlisted = (what: string) => Promise.reject(new Error(`${what} is not listed in hooks/claude.ts`))

// configDir: CLAUDE_CONFIG_DIR, else ~/.claude. Every path the loop issues is built on it, and the
// answer script refuses a path that is not plain.
async function configDir($: EngineInterface): Promise<string> {
  const dir = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${(await $.env.get('HOME')) || '~'}/.claude`
  return dir.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1')
}

export function hostOf($: EngineInterface): Host {
  const env = variables($)
  return {
    // a subscription, unless the environment says that an API key pays (driver-io.ts apiKeySettings)
    engine: { name: 'claude-code', isPaidPerToken: false, models: async () => CLAUDE_MODELS },
    clock: { now: () => $.clock.now(), after: (ms, fn) => $.clock.after(ms, fn), every: (ms, fn) => $.clock.every(ms, fn) },
    env: { get: name => env[name]?.() ?? unlisted(`the variable ${name}`) },
    process: { run: (argv, init) => $.process.run(argv, init) },
    fs: { read: path => $.fs.read(path), write: (path, text) => $.fs.write(path, text), list: path => $.fs.list(path), exists: path => $.fs.exists(path) },
    store: { get: key => $.store.get(key), set: (key, value) => $.store.set(key, value), delete: key => $.store.delete(key) },
    session: {
      id: () => $.session.id(),
      configDir: () => configDir($),
      usage: () => $.session.usage(),
      rename: async title => void (await $.command.run({ command: 'rename', args: title })),
      env: (id): Record<string, string> => (id === '' ? {} : { CLAUDE_SESSION_ID: id }),
      send: message => $.session.send(message),
    },
    state: {
      get: async key => (key === 'lastPass' ? (await $.state.get(lastPassRef)).value : unlisted(`the state ${key}`)),
      set: async (key, value) => {
        if (key !== 'lastPass') return unlisted(`the state ${key}`)
        await $.state.set(lastPassRef, value as PassSummary)
      },
    },
    prompt: { submit: prompt => $.prompt.submit(prompt) },
    words: CLAUDE_WORDS,
    agent: {
      list: () => $.agent.list(),
      // an agent ends with its session here, so the loop's key for it has no use, and it records its answer
      // with a command that its prompt names
      spawn: ({ type, key: _key, answerFile: _file, ...agent }) => $.agent.spawn({ subagentType: type, ...agent }),
      stop: async agentId => {
        const r = await $.tool.call({ tool: 'TaskStop', task_id: agentId })
        if (r.deny !== undefined) return { stopped: false, error: r.deny }
        if (r.isError === true) return { stopped: false, error: r.text ?? 'TaskStop reported an error' }
        return { stopped: true }
      },
    },
    spent: spentIn(() => configDir($)),
    tool: { register: async tool => void (await $.tool.register(tool)), nameOf: name => `mcp__factory-loop__${name}` },
    command: {
      // the loop's one command, each field written out, so the validator reads the hook below as one
      // that answers its own command
      register: async command => void (await $.command.register({ name: 'factory', description: command.description, argumentHint: command.argumentHint, immediate: command.immediate })),
    },
    plugin: { root: $.plugin.root },
  }
}

export const register: Register = (on, options) => {
  loop.loaded(options)

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    // the 10-minute Bash timeout for every agent the loop starts (v2 SPEC 10.5)
    await $.env.set('BASH_DEFAULT_TIMEOUT_MS', BASH_TIMEOUT_MS).catch(() => undefined)
    await $.env.set('BASH_MAX_TIMEOUT_MS', BASH_TIMEOUT_MS).catch(() => undefined)
    await loop.sessionStarted(hostOf($), { cwd: e.cwd, isInteractive: e.isInteractive })
    return result
  })

  // The note /rename leaves for the model is blanked as it is stored, so a title costs the
  // conversation about 3 tokens (FINDINGS check 3). Any row also starts the loop if needed.
  on('session.append', async ($, e, next) => {
    loop.sessionActive(hostOf($))
    const isRenameNote =
      e.door === 'prompt' && e.origin.kind === 'plugin' && JSON.stringify(e.message.content ?? '').includes('named this session')
    return next(isRenameNote ? { ...e, message: { ...e.message, content: [] } } : e)
  }).catch(($, e, next) => next(e))

  // Turns feed the ledger after they are answered; what any turn returns is never changed.
  on('turn.start', async ($, e, next) => {
    const result = await next(e)
    await loop.turnStarted(hostOf($), { turnId: e.turnId, text: e.text })
    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    await loop.turnEnded(hostOf($), { turnId: e.turnId, answer: e.answer, reason: e.reason, agentId: e.agentId })
    return result
  }).catch(($, e, next) => next(e))

  // session.end has one short bound for every hook: the lease goes first
  on('session.end', async ($, e, next) => {
    await loop.sessionEnding(hostOf($), { sessionId: e.sessionId })
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'factory' }, async ($, e) => loop.commandRun(hostOf($), e.args)).catch(() => ({
    text: 'factory-loop: the op could not run; nothing was changed.',
  }))

  on('tool.call', { tool: 'mcp__factory-loop__control' }, async ($, e) => {
    const r = await loop.toolCalled(hostOf($), { tool: 'control', input: toolInput(e), agentId: e.agentId })
    return r.ok ? { result: r.text } : { deny: r.text }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'factory-loop: the op could not run; nothing was changed.' }))

  on('tool.call', { tool: 'mcp__factory-loop__answer' }, async ($, e) => {
    const r = await loop.toolCalled(hostOf($), { tool: 'answer', input: toolInput(e), agentId: e.agentId })
    return r.ok ? { result: r.text } : { deny: r.text }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'factory-loop: the answer could not be recorded.' }))

  // the loop's own agent types (agents/) are its spawns alone: the model is
  // never offered them, so it keeps to the callum-flow agents it knows. The engine asks too when a
  // message resumes an agent, and resumes none of a type it does not offer: while the loop's own
  // repair message to one is on its way (repairTo), its type is offered (#559)
  // the loop's agent types (v2/types.ts STEP_AGENT and the intake agent), hidden as above
  for (const agent of new Set([...Object.values(STEP_AGENT), INTAKE_AGENT])) {
    on('agent.offer', { agent }, ($, e, next) => (resuming.has(e.agent) ? next(e) : { isOffered: false })).catch(($, e, next) => (next.called ? next(e) : { isOffered: false }))
  }
}

// toolInput: a tool call's own arguments, without the envelope the engine adds.
function toolInput(e: Record<string, unknown>): Record<string, unknown> {
  const { tool: _tool, tool_use_id: _id, agentId: _agent, requestMeta: _meta, ...input } = e
  return input
}
