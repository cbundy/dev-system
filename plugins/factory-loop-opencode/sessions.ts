// What the loop's part reads of OpenCode's sessions, for the agents (workers.ts) and the main conversation
// (conversation.ts): whether one is at work, how its last run ended and what it said.
import { scoped } from './shared'
import type { Ctx as SharedCtx } from './shared'
import type { ModelRef } from './models'
import type { SessionReads, UsedMessage, UsedSession } from './spent'

export type Outcome = 'succeeded' | 'failed' | 'interrupted'

// Session, Message: what is read here of OpenCode's own (SessionInfo and SessionMessageInfo in @opencode/client
// 2.6.7). busy: when it last began to work, idle: when it last stopped, after the end of all it was asked;
// outcome: how. An `idle` message marks each such end, with the error of one that failed.
export type Session = UsedSession & {
  parentID?: string
  title?: string
  outcome?: Outcome
  time: { busy?: number; idle?: number }
  metadata?: Record<string, unknown>
}
export type Message = Omit<UsedMessage, 'error'> & {
  id: string
  type: string
  text?: string
  content?: readonly { type: string; text?: string; time?: { created: number }; state?: { status: string; metadata?: Ids & { status?: string } } }[]
  metadata?: Ids
  error?: { type: string; message?: string; status?: number }
}

type At = { sessionID: string }

// Ids: what OpenCode calls a piece of background work, a command or a helper: in what the tool answered that
// started it, in the idle hook, and in the message that tells its session of its end.
type Ids = { shellID?: string; jobID?: string; childSessionID?: string; childID?: string; sessionID?: string }

// Ctx: what the loop's part uses of OpenCode's plugin context (Plugin.Context in @opencode/plugin 2.6.7).
export type Ctx = SharedCtx & {
  session: {
    list: (o: { parentID?: string; directory?: string; search?: string; limit?: number; cursor?: string }) => Promise<{ data: readonly Session[]; cursor: { next?: string | null } }>
    // the same id twice is one session, and one message
    create: (o: { id: string; title: string; agent: string; model?: ModelRef; location: { directory: string }; metadata?: Record<string, string> }) => Promise<Session>
    prompt: (o: At & { id: string; text: string }) => Promise<unknown>
    synthetic: (o: At & { text: string; description?: string }) => Promise<unknown>
    get: (o: At) => Promise<Session>
    // the messages since it was last compacted
    context: (o: At) => Promise<readonly Message[]>
    interrupt: (o: At) => Promise<unknown>
    // resolves once nothing runs the session, however its record reads
    wait: (o: At) => Promise<void>
    update: (o: At & { title: string }) => Promise<unknown>
    switchModel: (o: At & { model: ModelRef }) => Promise<unknown>
    hook: {
      (event: 'experimental.idle', fn: (e: At & { background: readonly (At & Ids & { kind: string })[] }) => Promise<void>): Promise<unknown>
      (event: 'compaction', fn: (e: At) => Promise<void>): Promise<unknown>
    }
  }
  agent: { list: () => Promise<{ data: readonly { id: string }[] }> }
}

// isOver: OpenCode writes both times down, so that a server that was killed does not make it one.
export const isOver = (s: Session): boolean => s.time.idle !== undefined && s.time.idle >= (s.time.busy ?? 0)

const isMissing = (err: unknown) => /SessionNotFound/.test(`${(err as { _tag?: string } | null)?._tag} ${(err as Error | null)?.name}`)

// find: a session, or null when somebody removed it.
export const find = (ctx: Ctx, sessionID: string): Promise<Session | null> =>
  ctx.session.get({ sessionID }).catch(err => {
    if (isMissing(err)) return null
    throw err
  })

export async function listed(ctx: Ctx, filter: { parentID?: string; directory?: string; search?: string }): Promise<Session[]> {
  const all: Session[] = []
  for (let cursor: string | undefined, isMore = true; isMore; isMore = cursor !== undefined) {
    const page = await ctx.session.list({ ...filter, limit: 100, cursor })
    all.push(...page.data)
    cursor = page.data.length === 0 ? undefined : (page.cursor.next ?? undefined)
  }
  return all
}

// saidLast: how the session's last run ended, in words: its last answer, or its error, as the loop looks for a
// rate limit in it (../factory-loop/hooks/v2/steps.ts lostTurn).
export function saidLast(outcome: Outcome | undefined, messages: readonly Message[]): string {
  if (outcome === 'succeeded') return (messages.findLast(m => m.type === 'assistant')?.content ?? []).flatMap(c => (c.type === 'text' ? [c.text] : [])).join('\n')
  const error = messages.findLast(m => m.type === 'idle')?.error
  return outcome === 'failed' && error !== undefined ? `${error.status === undefined ? '' : `${error.status} `}${error.type}: ${error.message}` : ''
}

// --- what a session left running ----------------------------------------------------------------------------

// Left: a command or a helper that runs on behind its session, and brings it back when it is done. at: when it
// was seen to run.
type Left = { id: string; at: number }

// the kinds that do; the rest of OpenCode's background work wakes nobody
const WAKES = ['shell', 'subagent', 'codemode']

const idOf = ({ shellID, jobID, childSessionID, childID, sessionID }: Ids) => shellID ?? jobID ?? childSessionID ?? childID ?? sessionID ?? ''

const leftKey = (ctx: Ctx, id: string) => scoped(ctx, `left:${id}`)
const noted = async (ctx: Ctx, id: string): Promise<{ at: number; left: Left[] }> => ((await ctx.storage.get(leftKey(ctx, id))) as { at: number; left: Left[] } | undefined) ?? { at: 0, left: [] }

// leftSince: what was noted last, with what its messages say of since then: OpenCode's idle hook does not run for
// a run that failed or was interrupted, and what that one left running goes on all the same.
async function leftSince(ctx: Ctx, id: string): Promise<Left[]> {
  const last = await noted(ctx, id)
  const messages = await ctx.session.context({ sessionID: id })
  const begun = messages.flatMap(m => (m.type === 'assistant' ? (m.content ?? []) : [])).flatMap(({ time, state }): Left[] => (state?.status === 'completed' && state.metadata?.status === 'running' ? [{ id: idOf(state.metadata), at: time?.created ?? 0 }] : []))
  const isDone = (l: Left) => messages.some(m => m.type === 'synthetic' && m.metadata !== undefined && idOf(m.metadata) === l.id && m.time.created >= l.at)
  return [...last.left, ...begun.filter(l => l.at > last.at)].filter(l => !isDone(l))
}

// noteLeft: keeps it for every session of this copy's folder: when one ends its work, and before a compaction
// hides the messages that say so. It needs a copy in each folder, since OpenCode tells only that one.
export async function noteLeft(ctx: Ctx): Promise<void> {
  const keep = (id: string, left: Left[]) => ctx.storage.set(leftKey(ctx, id), { at: Date.now(), left })
  await ctx.session.hook('experimental.idle', e => keep(e.sessionID, e.background.filter(b => b.sessionID === e.sessionID && WAKES.includes(b.kind)).map(b => ({ id: idOf(b), at: Date.now() }))))
  await ctx.session.hook('compaction', async e => keep(e.sessionID, await leftSince(ctx, e.sessionID)))
}

// --- at work or not ---------------------------------------------------------------------------------------

// how long work may seem to have stopped halfway before it counts as cut off: a server that comes back takes it
// up again by itself (`opencode serve --service`), or never does
export const QUIET_MS = 10_000

// Work: working: it has work under way, its helpers' included; over: it has none; cut: it had, and nothing will
// carry on with it.
export type Work = 'working' | 'over' | 'cut'

// works: keeps an eye on the sessions it is asked about, over and over. toldGone: when that session was last told
// that whatever it had running is gone (CARRY_ON): what it had from before, and nothing runs, is over then.
export function works(ctx: Ctx): (s: Session, toldGone?: number) => Promise<Work> {
  // the sessions that a wait is out for, and since when the others have had nothing to wait for, in the run that
  // began then
  const waited = new Set<string>()
  const quiet = new Map<string, { began: number; since: number }>()

  function stopped({ id, time: { busy: began = 0 } }: Session, toldGone: number): Work {
    const last = quiet.get(id)
    const isSame = last?.began === began
    if (isSame && began < toldGone) return 'over'
    const since = isSame ? last.since : Date.now()
    quiet.set(id, { began, since })
    if (Date.now() - since <= QUIET_MS) return 'working'
    // whoever asked does something about it now, which takes a while to show
    quiet.delete(id)
    return 'cut'
  }

  // runs: a session that says it works. OpenCode does not tell a plugin which ones do; a wait for one that does
  // not is over at once
  function runs(s: Session, toldGone: number): Work {
    if (waited.has(s.id)) {
      quiet.delete(s.id)
      return 'working'
    }
    waited.add(s.id)
    const back = () => void waited.delete(s.id)
    ctx.session.wait({ sessionID: s.id }).then(back, back)
    return stopped(s, toldGone)
  }

  // under: a session's helpers, and theirs, and what each left running
  async function under(s: Session, toldGone: number): Promise<Work> {
    const children = await Promise.all((await listed(ctx, { parentID: s.id })).map(c => (isOver(c) ? under(c, toldGone) : runs(c, toldGone))))
    if (children.includes('working')) return 'working'
    if (children.includes('cut')) return 'cut'
    const left = s.outcome === 'succeeded' ? (await noted(ctx, s.id)).left : await leftSince(ctx, s.id)
    if (left.some(l => l.at >= performance.timeOrigin)) return 'working'
    // the rest ended with the server that ran it, and the word of that wakes nobody
    return left.some(l => l.at >= toldGone) ? stopped(s, 0) : 'over'
  }

  return async (s, toldGone = 0) => (isOver(s) ? under(s, toldGone) : runs(s, 0))
}

// CARRY_ON: for a session whose work was cut off for good.
export const CARRY_ON = 'You were cut off while you were working: the OpenCode server that you run in was restarted. Commands and sub-agents that you had running in the background are gone. Look at what is done, carry on where you left off, and finish as you were asked to.'

// --- what they used ---------------------------------------------------------------------------------------

const callsKey = (ctx: Ctx, id: string) => scoped(ctx, `calls:${id}`)

const kept = async (ctx: Ctx, id: string): Promise<Message[]> => ((await ctx.storage.get(callsKey(ctx, id))) as Message[] | undefined) ?? []

async function calls(ctx: Ctx, id: string): Promise<Message[]> {
  const now = (await ctx.session.context({ sessionID: id })).filter(m => m.type === 'assistant')
  const seen = new Set(now.map(m => m.id))
  return [...(await kept(ctx, id)).filter(m => !seen.has(m.id)), ...now]
}

// noteCalls: keeps the figures of a session's calls before a compaction hides them, for each session of this
// copy's folder.
export const noteCalls = (ctx: Ctx): Promise<unknown> =>
  ctx.session.hook('compaction', async e => {
    const all = await calls(ctx, e.sessionID)
    await ctx.storage.set(callsKey(ctx, e.sessionID), JSON.parse(JSON.stringify(all.map(({ id, type, time, model, cost, tokens, error }) => ({ id, type, time, model, cost, tokens, error })))))
  })

export const readsOf = (ctx: Ctx, pricing: SessionReads['pricing']): SessionReads => ({
  get: sessionID => ctx.session.get({ sessionID }),
  children: parentID => listed(ctx, { parentID }),
  messages: id => calls(ctx, id),
  pricing,
})
