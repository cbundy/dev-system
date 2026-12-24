// The companion's Claude Code adapter, and the module hooks.json loads: the one file of the
// companion that imports claude-code, and the only one that spells a name Claude Code alone has.
// hostOf builds the CompanionHost the companion runs on (host.ts) from a hook's $, callOf puts a
// tool call in the companion's own words, and register hands the engine's events to the companion's
// (register.ts) and turns each answer into the engine's. What `claude plugin validate` asks of this
// file's text: factory-loop's hooks/claude.ts.
import type { EngineInterface, Register } from 'claude-code'

import type { WorkspaceAgent } from '../types'
import type { CompanionHost, ToolCall } from './host'
import { slotLine } from './marker'
import { promptReason } from './prompt'
import { ME, agentOf, companionOf } from './register'

// the engine as a refusal names it
const ENGINE = 'Claude Code'
const companion = companionOf(ENGINE)

const agentsRef = { plugin: 'factory-loop-workspace', key: 'agents' } as const

// what each tool the rules know does; any other tool is `other`
const KINDS = new Map<string, ToolCall['kind']>([
  ['Edit', 'write'],
  ['Write', 'write'],
  ['MultiEdit', 'write'],
  ['NotebookEdit', 'write'],
  ['Bash', 'command'],
  ['Agent', 'agent'],
])

// the notification types that mean a prompt waits on a person
const PROMPT_NOTIFICATIONS: readonly string[] = ['permission_prompt', 'worker_permission_prompt']

// Claude Code ends an async agent that makes no progress for CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS,
// aborting the signal of its stop hook. What it uses when the variable is unset (as of 2.1.304)
const STALL_DEFAULT_MS = 600_000

// every variable the companion reads
function variables($: EngineInterface): Record<string, () => Promise<string | undefined>> {
  return {
    DEV_CONTEXT_WINDOW_DIR: () => $.env.get('DEV_CONTEXT_WINDOW_DIR'),
    FACTORY_GATE_CGROUP_DIR: () => $.env.get('FACTORY_GATE_CGROUP_DIR'),
  }
}

const unlisted = (what: string) => Promise.reject(new Error(`${what} is not listed in hooks/claude.ts`))

// configDir: CLAUDE_CONFIG_DIR, else ~/.claude, as the loop's adapter answers it.
async function configDir($: EngineInterface): Promise<string> {
  const dir = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${(await $.env.get('HOME')) || '~'}/.claude`
  return dir.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1')
}

export function hostOf($: EngineInterface): CompanionHost {
  const env = variables($)
  return {
    clock: { now: () => $.clock.now(), after: (ms, fn) => $.clock.after(ms, fn), every: (ms, fn) => $.clock.every(ms, fn) },
    env: { get: name => env[name]?.() ?? unlisted(`the variable ${name}`) },
    process: { run: (argv, init) => $.process.run(argv, init) },
    fs: {
      read: path => $.fs.read(path),
      write: (path, text) => $.fs.write(path, text),
      list: path => $.fs.list(path),
      stat: (path, options) => $.fs.stat(path, options),
    },
    session: { id: () => $.session.id(), configDir: () => configDir($), usage: () => $.session.usage() },
    state: {
      get: async (key, id) => (key === 'agents' && id !== undefined ? (await $.state.get({ ...agentsRef, id })).value : unlisted(`the state ${key}`)),
      set: async (key, value, id) => {
        if (key !== 'agents' || id === undefined) return unlisted(`the state ${key}`)
        await $.state.set({ ...agentsRef, id }, value as WorkspaceAgent)
      },
    },
    agent: {
      // the engine reads the variable as an agent starts. It is the session's, so a later agent that
      // needs less leaves it as it is
      allowStall: async ms => {
        const now = Number(await $.env.get('CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS'))
        if (ms <= Math.max(STALL_DEFAULT_MS, Number.isFinite(now) ? now : 0)) return
        await $.env.set('CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS', String(ms))
      },
    },
    plugin: { root: $.plugin.root },
  }
}

// invocations the .catch has seen fail, by event: a handler the engine cut off still gets its turn later
const cut = new WeakSet<object>()
// cutOff: the engine's budget for this handler ran out (its signal aborted or no budget left), or the catch marked it
function cutOff(e: object, next: unknown): boolean {
  const n = next as { signal?: { aborted?: boolean }; budget?: { remainingMs?: number } } | undefined
  return cut.has(e) || n?.signal?.aborted === true || n?.budget?.remainingMs === 0
}

// toolInput: a tool.call event's own arguments, without the envelope the engine adds.
function toolInput(e: Record<string, unknown>): Record<string, unknown> {
  const { tool: _tool, tool_use_id: _id, agentId: _agent, requestMeta: _meta, ...input } = e
  return input
}

// callOf: a tool call in the companion's own words. The model writes the arguments, so any of them
// may be missing or of the wrong type: a path or a command that is no text is left out.
export function callOf(tool: string, input: unknown, agentId?: string): ToolCall {
  const a = (input ?? {}) as Record<string, unknown>
  const path = typeof a.file_path === 'string' ? a.file_path : a.notebook_path
  return {
    tool,
    input,
    agentId,
    kind: KINDS.get(tool) ?? 'other',
    paths: typeof path === 'string' ? [path] : [],
    command: typeof a.command === 'string' ? a.command : undefined,
    // as the call has it, whatever its type: only a call that sets none gets the companion's
    timeoutMs: a.timeout as ToolCall['timeoutMs'],
    isBackground: a.run_in_background === true,
    isolation: a.isolation,
  }
}

// transcriptOf: an agent's own transcript, beside the session's:
// <session transcript without .jsonl>/subagents/agent-<id>.jsonl. null: the session's is not known.
export function transcriptOf(sessionTranscript: unknown, agentId: string): string | null {
  if (typeof sessionTranscript !== 'string' || sessionTranscript === '') return null
  return `${sessionTranscript.replace(/\.jsonl$/, '')}/subagents/agent-${agentId}.jsonl`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await companion.sessionStarted(hostOf($))
    return r
  })

  // session.start does not fire for a plugin a /reload-plugins adds to a running session: the
  // first row or turn after such a load is its sign of life instead
  on('session.append', async ($, e, next) => {
    companion.sessionActive(hostOf($))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    companion.sessionActive(hostOf($))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('agent.spawn', async ($, e, next) => {
    const r = await companion.agentStarting(hostOf($), { type: e.subagentType, prompt: e.prompt, name: e.name, parentAgentId: e.parentAgentId })
    if (r === null) return next(e)
    if ('deny' in r) return { deny: r.deny }
    const spawned = await next(r.cwd === undefined ? e : { ...e, cwd: r.cwd })
    if (spawned.agentId !== undefined) await r.started(spawned.agentId)
    return spawned
  }).catch(($, e, next) => (next.called ? next(e) : slotLine(e.prompt) !== null ? { deny: `${ME}: its spawn hook failed, so the agent was not started outside its slot` } : next(e)))

  on('tool.call', async ($, e, next) => {
    const r = await companion.toolCalling(hostOf($), callOf(e.tool, toolInput(e), e.agentId))
    if (r === null) return next(e)
    if ('deny' in r) return { deny: r.deny }
    return next({ ...e, ...(r.command === undefined ? {} : { command: r.command }), ...(r.timeoutMs === undefined ? {} : { timeout: r.timeoutMs }) } as unknown as typeof e)
  }).catch(($, e, next) => (next.called || e.agentId === undefined ? next(e) : { deny: `${ME}: its guard failed, so the call is refused` }))

  // `ask`: the call would wait on a person
  on('tool.check', async ($, e, next) => {
    const r = await next(e)
    if (r.decision !== 'ask') return r
    const answer = await companion.permissionAsked(hostOf($), callOf(e.tool, e.input, e.agentId), r)
    return answer === null ? r : { decision: 'deny', reason: answer.deny }
  }).catch(async ($, e, next) => {
    // a failure after `ask` came back, for a mapped agent, is still a deny
    const r = await next(e)
    if (r.decision !== 'ask' || e.agentId === undefined) return r
    const a = await agentOf(hostOf($), e.agentId).catch(() => null)
    return a === null ? r : { decision: 'deny', reason: promptReason(callOf(e.tool, e.input, e.agentId), r, ENGINE) }
  })

  // a subagent's transcript is beside the session's: the hook's transcript_path is the session's
  on('classic.SubagentStart', async ($, e, next) => {
    const path = transcriptOf((e as { transcript_path?: unknown }).transcript_path, e.agent_id)
    if (path !== null) await companion.agentTranscript(hostOf($), { agentId: e.agent_id, path })
    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.Notification', async ($, e, next) => {
    const agentId = (e as { agent_id?: unknown }).agent_id
    if (typeof agentId === 'string' && PROMPT_NOTIFICATIONS.includes(e.notification_type)) await companion.permissionWaiting(hostOf($), { agentId, message: e.message })
    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.SubagentStop', async ($, e, next) => {
    cut.delete(e)
    const r = await companion.agentStopping(hostOf($), { agentId: e.agent_id, isCut: () => cutOff(e, next) })
    return r === null ? next(e) : { block: r.block }
  }).catch(async ($, e, next) => {
    cut.add(e)
    // the engine hands the catch the error on its next
    await companion.agentStopFailed(hostOf($), { agentId: e.agent_id, error: (next as unknown as { error?: unknown }).error })
    return next(e)
  })
}
