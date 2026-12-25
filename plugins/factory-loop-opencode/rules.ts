// The slot rules inside an OpenCode server (#1411): the companion's answers (../factory-loop-workspace) put to
// OpenCode's events, the fabriek plugin's guard scripts (guards.ts) and the guard of the server itself
// (forbid-opencode.ts). The rules are the companion's own code; what is here is where OpenCode asks for them:
//
//   the start       `session.prompt`, which holds a session's first message until it returns: is this one of the
//                   loop's agents, and is its slot prepared for it. An agent's helper gets the agent's rules.
//   every call      `execute.before`: a call that the rules refuse, that nobody can judge, or whose judge fails,
//                   comes back to the agent as an error that says why.
//   its end         `experimental.idle`, which runs before a session's turn is over: the stop gate, whose
//                   refusal goes into the session as a message, so that the same turn goes on.
//   questions       `permission.evaluate` for a rule that asks, and `permission.asked` for what the server's
//                   `policies` ask all the same: refused, since nobody is there to answer.
//
// OpenCode loads a copy of the plugin for every folder, and a session's events reach the copy of its own folder:
// so each copy attaches the rules, and each must before it defines the factory's agents (agents.ts). A slot whose
// copy failed to load its rules then has no agent to start. The main checkout's copy also says that the rules are
// there (the handshake), without which the loop starts nothing.
//
// Whose session it is: the slot rules are for the loop's agents and their helpers alone. The main conversation
// and a person's own sessions, in a slot or not, meet the guard scripts and the server's guard, as every session
// does on Claude Code, and are asked what OpenCode asks.
import { readFile, readlink, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { CompanionEvents, CompanionHost, ToolCall } from '../factory-loop-workspace/hooks/host'
import { slotLine } from '../factory-loop-workspace/hooks/marker'
import { promptReason } from '../factory-loop-workspace/hooks/prompt'
import { ME, agentOf } from '../factory-loop-workspace/hooks/register'
import { REMOVED_TOOLS, agentDefinitions } from './agents'
import { ASKS, hookInputs, readCall } from './calls'
import { opencodeRefusal } from './forbid-opencode'
import type { Machine } from './forbid-opencode'
import { guardsOf, scriptRefusal } from './guards'
import { isSecret, messageOf, note, shared } from './shared'
import type { Ctx as SharedCtx } from './shared'

const PLUGINS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const FABRIEK = path.join(PLUGINS, 'fabriek')
// the engine, as a refusal names it
const ENGINE = 'OpenCode'
// a stopped command gets this long to end by itself
const GRACE_MS = 2_000
const AGAIN_MS = 1_000
// a larger script is not one that an agent wrote to get around a rule
const SCRIPT_MAX = 1024 * 1024
// as many links as the system follows
const LINKS_MAX = 40

// Ctx: what this uses of OpenCode's plugin context (Plugin.Context in @opencode/plugin 2.6.7).
export type Ctx = SharedCtx & {
  session: {
    get: (o: { sessionID: string }) => Promise<Session>
    context: (o: { sessionID: string }) => Promise<readonly { type: string; text?: string }[]>
    synthetic: (o: { sessionID: string; text: string }) => Promise<unknown>
    hook: {
      (event: 'prompt', fn: (e: { sessionID: string; prompt: { text: string } }) => Promise<void>): Promise<unknown>
      // background: what still runs, a command or a sub-agent, and the session that started it
      (event: 'experimental.idle', fn: (e: { sessionID: string; background: readonly { sessionID: string }[] }) => Promise<void>): Promise<unknown>
    }
  }
  tool: {
    hook: {
      (event: 'execute.before', fn: (e: Call) => Promise<void>): Promise<unknown>
      (event: 'execute.after', fn: (e: Call & { result?: Result }) => Promise<void>): Promise<unknown>
    }
    transform: (edit: (tools: { remove: (id: string) => void }) => void) => Promise<unknown>
  }
  permission: {
    hook: (event: 'evaluate', fn: (e: Asked & { effect: 'allow' | 'deny' | 'ask'; message?: string }) => Promise<void>) => Promise<unknown>
    list: (o: { sessionID: string }) => Promise<readonly (Asked & { id: string })[]>
    reply: (o: { sessionID: string; requestID: string; decision: 'reject'; message: string }) => Promise<unknown>
  }
  shell: { hook: (event: 'create.before', fn: (e: { env: Record<string, string | undefined> }) => void) => Promise<unknown> }
  event: { subscribe: (o: { types: Event['type'][]; signal: AbortSignal }) => AsyncIterable<Event> }
}
type Session = { agent?: string; title?: string; parentID?: string; location: { directory: string } }
type Call = { tool: string; sessionID: string; id: string; input: unknown }
type Result = { content?: unknown; metadata?: { status?: string; pid?: number } & Record<string, unknown> }
type Asked = { sessionID: string; action: string; resources: readonly string[]; source?: { id?: string } }
type Event = { location?: { directory: string } } & ({ type: 'permission.asked'; data: Asked & { id: string } } | { type: 'session.execution.interrupted'; data: { sessionID: string } })

// Who: whose session it is, by the agent that runs in it. ours: one of the loop's agents or a helper of one;
// refused: one that the companion does not let start, and why.
type Who = { agent: string; isChild: boolean } & ({ kind: 'ours' | 'other' } | { kind: 'refused'; why: string })

// Rules: detach undoes what OpenCode does not undo itself. vouch writes the handshake, now and every minute, until
// its answer is called. Only the copy that is about to run the loop calls it: another server on the same checkout
// has the same main conversation, so a copy that waits there would write over the file of the one that runs.
export type Rules = { detach: () => void; vouch: () => Promise<() => void> }

// attach: the rules, on this folder's copy of the plugin. It rejects when a guard is not there to load.
export async function attach(ctx: Ctx, companion: CompanionEvents): Promise<Rules> {
  const guards = guardsOf(FABRIEK)
  const loops = new Set(agentDefinitions().map(a => a.id))
  const { host: calls, close } = shared(ctx, path.join(PLUGINS, 'factory-loop-workspace'))
  // OpenCode ends no agent for being quiet, and one that a kill cut off carries on: by itself, or since the loop
  // tells it to (workers.ts)
  const host: CompanionHost = { ...calls, agent: { allowStall: async () => undefined, comesBack: true } }
  const folder = ctx.location.directory
  const home = process.env.HOME || homedir()
  const real = (file: string) => realpath(file).catch(() => file)
  const machine: Machine = {
    home,
    variable: name => process.env[name],
    // a pipe, or the server's own standard input, could keep the call waiting for ever
    text: async file => {
      const s = await stat(file).catch(() => null)
      return s === null || !s.isFile() || s.size > SCRIPT_MAX ? null : readFile(file, 'utf8').catch(() => null)
    },
    real,
    isFolder: file => stat(file).then(s => s.isDirectory(), () => false),
  }
  // landing: the file that a write makes. A link to a file that is not there yet has it made where the link leads,
  // and the rules follow only a link to what is there.
  async function landing(file: string): Promise<string> {
    for (let i = 0; i < LINKS_MAX; i++) {
      // null: it is there, or it is no link
      const to = await stat(file).then(() => null, () => readlink(file).catch(() => null))
      if (to === null) break
      const at = path.isAbsolute(to) ? to : `${path.dirname(file)}/${to}`
      file = path.join(await real(path.dirname(at)), path.basename(at))
    }
    return file
  }
  const over = new AbortController()

  // --- the start --------------------------------------------------------------------------------------------

  const sessions = new Map<string, Promise<Who>>()
  // whoIs: by the session's first message, which `text` is when it is not in the session yet.
  function whoIs(id: string, text = ''): Promise<Who> {
    const known = sessions.get(id)
    if (known !== undefined) return known
    const who = identify(id, text)
    sessions.set(id, who)
    who.catch(() => sessions.delete(id))
    return who
  }

  async function identify(id: string, text: string): Promise<Who> {
    const { agent = '', title, parentID, location } = await ctx.session.get({ sessionID: id })
    const who = { agent, isChild: parentID !== undefined }
    if ((await agentOf(host, id)) !== null) return { ...who, kind: 'ours' }
    const parent = parentID === undefined ? null : await whoIs(parentID)
    if (parent?.kind === 'refused') return { ...who, kind: 'refused', why: parent.why }
    const first = (await ctx.session.context({ sessionID: id })).find(m => m.type === 'user')?.text ?? text
    // nothing said yet: whose it is shows with its first message
    if (first === '') sessions.delete(id)
    const r = await companion.agentStarting(host, { type: loops.has(agent) ? `factory-loop:${agent}` : agent, prompt: first, name: title, parentAgentId: parentID })
    if (r === null) return { ...who, kind: 'other' }
    if ('deny' in r) return { ...who, kind: 'refused', why: r.deny }
    if (r.cwd !== undefined && (await real(r.cwd)) !== (await real(location.directory))) return { ...who, kind: 'refused', why: `${ME}: this agent was started in ${location.directory}, which is not its slot ${r.cwd}` }
    await r.started(id)
    return { ...who, kind: 'ours' }
  }

  await ctx.session.hook('prompt', async e => {
    const who = await whoIs(e.sessionID, e.prompt.text).catch((err: unknown) => {
      void note(`the start of ${e.sessionID} could not be judged: ${messageOf(err)}`)
      return slotLine(e.prompt.text) === null ? null : { kind: 'refused' as const, isChild: false, why: `${ME}: its spawn hook failed, so the agent was not started outside its slot` }
    })
    // a sub-agent is refused at its first call instead: an error here is no answer to its parent, and ends it
    if (who?.kind === 'refused' && !who.isChild) throw new Error(who.why)
  })

  // --- every call -------------------------------------------------------------------------------------------

  // the agents' calls under way, by their id: a question about one says what it is about in OpenCode's words alone
  const underWay = new Map<string, ToolCall>()

  // refusalOf: why a call may not go ahead, or null; the companion's own command and time limit are in the call
  // by then.
  async function refusalOf(e: Call): Promise<string | null> {
    const who = await whoIs(e.sessionID)
    if (who.kind === 'refused') return who.why
    const isOurs = who.kind === 'ours'
    const { call, cwd, unclear } = readCall(e.tool, e.input, isOurs ? e.sessionID : undefined, { folder, home })
    if (isOurs && unclear !== null) return `${ME}: ${unclear}`
    if (isOurs && e.tool === ASKS) return unanswered(call, 'this tool puts a question to a person')
    call.paths = await Promise.all(call.paths.map(landing))
    const r = isOurs ? await companion.toolCalling(host, call) : null
    if (r !== null && 'deny' in r) return r.deny
    const agent = isOurs || who.isChild ? { id: e.sessionID, type: who.agent } : undefined
    const refused = (await opencodeRefusal(call, cwd, machine)) ?? (await scriptRefusal(host.process.run, FABRIEK, guards, hookInputs({ call, cwd }, e.sessionID, agent), folder))
    if (refused !== null) return refused
    if (isOurs) underWay.set(e.id, call)
    if (r !== null) e.input = { ...(e.input as object), ...(r.command === undefined ? {} : { command: r.command }), ...(r.timeoutMs === undefined ? {} : { timeout: r.timeoutMs }) }
    return null
  }

  await ctx.tool.hook('execute.before', async e => {
    const refused = await refusalOf(e).catch((err: unknown) => {
      void note(`a call of ${e.tool} by ${e.sessionID} could not be judged: ${messageOf(err)}`)
      return `${ME}: its guard failed, so the call is refused`
    })
    if (refused !== null) throw new Error(refused)
  })

  // OpenCode moves a command that is past its time limit to the background, where nobody stops it: work that an
  // agent leaves running is what the rules refuse, so it ends here, as it does on Claude Code
  await ctx.tool.hook('execute.after', async e => {
    underWay.delete(e.id)
    const { status, pid } = e.result?.metadata ?? {}
    if (e.tool !== 'shell' || status !== 'running' || pid === undefined || (e.input as { background?: unknown }).background === true) return
    try {
      if ((await whoIs(e.sessionID)).kind !== 'ours') return
      const stop = (signal: NodeJS.Signals) => {
        try {
          process.kill(-pid, signal)
        } catch {
          // it has ended
        }
      }
      stop('SIGTERM')
      host.clock.after(GRACE_MS, () => stop('SIGKILL'))
      const text = 'The command ran past its time limit, so it was stopped, with everything it had started. What it printed until then comes to you as a message: do not wait for it. Run it again only in smaller parts, or with a longer `timeout` (up to 600000).'
      e.result = { ...e.result, content: [{ type: 'text', text }] }
    } catch (err) {
      void note(`a command of ${e.sessionID} past its time limit was not stopped: ${messageOf(err)}`)
    }
  })

  // for every command of every session; those that the plugin runs itself go without them as well (shared.ts)
  await ctx.shell.hook('create.before', e => {
    for (const name of Object.keys(e.env)) if (isSecret(name)) e.env[name] = undefined
  })
  await ctx.tool.transform(tools => REMOVED_TOOLS.forEach(id => tools.remove(id)))

  // --- questions --------------------------------------------------------------------------------------------

  // unanswered: what the agent is told, also when the companion cannot write the question down
  async function unanswered(call: ToolCall, reason: string): Promise<string> {
    const r = await companion.permissionAsked(host, call, { reason }).catch((err: unknown) => void note(`a question of ${call.agentId} was not written down: ${messageOf(err)}`))
    return r?.deny ?? promptReason(call, { reason }, ENGINE)
  }

  const askedAbout = (e: Asked): ToolCall => underWay.get(e.source?.id ?? '') ?? { tool: e.action, input: { resources: e.resources }, agentId: e.sessionID, kind: 'other', paths: [], isBackground: false }

  await ctx.permission.hook('evaluate', async e => {
    if (e.effect !== 'ask') return
    const reason = `a permission rule asks a person about ${e.action} on ${e.resources.join(', ')}`
    try {
      if ((await whoIs(e.sessionID)).kind === 'other') return
      e.message = await unanswered(askedAbout(e), reason)
    } catch (err) {
      void note(`a question of ${e.sessionID} could not be judged: ${messageOf(err)}`)
      e.message = promptReason(askedAbout(e), { reason }, ENGINE)
    }
    e.effect = 'deny'
  })

  // what the hook above cannot refuse: the server's `policies` turn a call that every rule allows into a question
  async function answer(q: Asked & { id: string }): Promise<void> {
    if ((await whoIs(q.sessionID)).kind === 'other') return
    const message = await unanswered(askedAbout(q), `the server's \`policies\` ask a person about ${q.action} on ${q.resources.join(', ')}`)
    try {
      await ctx.permission.reply({ sessionID: q.sessionID, requestID: q.id, decision: 'reject', message })
    } catch (err) {
      await companion.permissionWaiting(host, { agentId: q.sessionID, message: `${q.action}: ${messageOf(err)}` })
      throw err
    }
  }

  // the sessions that were interrupted while their gate ran
  const cut = new Set<string>()

  async function watch(): Promise<void> {
    const failed = (err: unknown) => void note(`a question was not answered: ${messageOf(err)}`)
    while (!over.signal.aborted) {
      try {
        for await (const e of ctx.event.subscribe({ types: ['permission.asked', 'session.execution.interrupted'], signal: over.signal })) {
          if (e.type === 'session.execution.interrupted') {
            cut.add(e.data.sessionID)
            for (const [id, call] of underWay) if (call.agentId === e.data.sessionID) underWay.delete(id)
          }
          // each folder's copy answers for its own
          else if (e.location?.directory === folder) void answer(e.data).catch(failed)
        }
      } catch (err) {
        if (!over.signal.aborted) void note(`OpenCode's events ended: ${messageOf(err)}`)
      }
      if (over.signal.aborted) return
      await new Promise(resolve => setTimeout(resolve, AGAIN_MS))
      // what was asked while nobody listened
      for (const id of new Set([...underWay.values()].flatMap(c => c.agentId ?? []))) await ctx.permission.list({ sessionID: id }).then(all => Promise.all(all.map(answer))).catch(failed)
    }
  }
  void watch()

  // --- its end ----------------------------------------------------------------------------------------------

  await ctx.session.hook('experimental.idle', async e => {
    const agentId = e.sessionID
    try {
      if ((await whoIs(agentId)).kind !== 'ours') return
      // its own command or helper still works, and its end starts the agent again. What a helper of its helper does
      // comes to that helper
      if (e.background.some(b => b.sessionID === agentId)) return
      cut.delete(agentId)
      const isCut = () => over.signal.aborted || cut.has(agentId)
      const r = await companion.agentStopping(host, { agentId, isCut })
      // a message would start an agent again that the loop has stopped
      if (r !== null && !isCut()) await ctx.session.synthetic({ sessionID: agentId, text: r.block })
    } catch (error) {
      void note(`the end of ${agentId} could not be judged: ${messageOf(error)}`)
      await companion.agentStopFailed(host, { agentId, error }).catch(() => undefined)
    }
  })

  return {
    detach: () => {
      over.abort()
      close()
    },
    vouch: async () => {
      let beat: { cancel: () => void } | undefined
      const every: CompanionHost['clock']['every'] = (ms, fn) => (beat = host.clock.every(ms, fn))
      // without it the loop starts no agent, and says why
      await companion.sessionStarted({ ...host, clock: { ...host.clock, every } }).catch((err: unknown) => note(`the handshake could not be written: ${messageOf(err)}`))
      return () => beat?.cancel()
    },
  }
}
