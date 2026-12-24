// The loop's agents as OpenCode sessions, each in its slot (../factory-loop/hooks/host.ts `agent`, and
// `session.send`). OpenCode keeps the sessions and their work over a restart, however it came; this keeps what
// it does not know, a record for each agent in the plugin's storage:
//
// - The agent and every message to it, before OpenCode is asked for them, under ids of our own. OpenCode makes
//   one session, and one message, of an id that it is given twice, so what a killed server left undone is done
//   again as it was.
// - The last end that the loop was told of, by its time, once the loop has taken it. An end that is newer than
//   the last message is one to tell.
import { existsSync } from 'node:fs'

import type { AgentStatus, Host, TurnEnded } from '../factory-loop/hooks/host'
import type { ModelRef } from './models'
import { CARRY_ON, QUIET_MS, find, isOver, listed, saidLast } from './sessions'
import type { Ctx, Outcome, Session, Work } from './sessions'
import { messageOf, newId, note, scoped } from './shared'

type Spawn = Parameters<Host['agent']['spawn']>[0]
type Start = { title: string; agent: string; model?: ModelRef; key?: string }

// Worker: an agent's record. answerFile: where the loop reads its answer (answer.ts). start: how to make its
// session, until that is made. message: the last one to it, its prompt included; isSent: OpenCode has it. nudges:
// how often it had to be told to carry on since the loop's own last message; goneAt: when that was last, and it heard
// that whatever it had running is gone. told: when the last end was that the loop was told of, by OpenCode's clock,
// and how it ended. usd: what it had cost when that was last read; paidAt: the end that this counts up to, once it
// has no work left.
export type Worker = {
  id: string
  type: string
  key?: string
  answerFile?: string
  folder: string
  start?: Start
  message: { id: string; text: string; at: number; isSent: boolean }
  nudges: number
  goneAt?: number
  told: number
  how?: Outcome
  stoppedAt?: number
  usd?: number
  paidAt?: number
}

export type Workers = {
  load: () => Promise<void>
  agent: Host['agent']
  send: Host['session']['send']
  // looks at every agent that has work to do, and tells the loop of those that are done
  look: () => void
  all: () => Iterable<Worker>
  // what an agent cost, asked with `read` until it is over
  cost: (w: Worker, read: () => Promise<number>) => Promise<number>
}

type Needs = {
  ctx: Ctx
  workOf: (s: Session, toldGone?: number) => Promise<Work>
  refOf: (model: string) => Promise<ModelRef>
  // why no agent may start now; null: one may
  held: () => string | null
  turnEnded: (e: TurnEnded) => Promise<void>
}

export const workerKey = (ctx: Pick<Ctx, 'options'>, id: string): string => scoped(ctx, `agent:${id}`)

// how long an agent that was stopped is watched, at least: what it left running, and a message that was on its way,
// could wake it
const STOPPED_MS = 10 * 60_000
// how long an agent that is done stays on the loop's list, and its cost is looked at
const LISTED_MS = 7 * 24 * 60 * 60_000
// how often in a row an agent is told to carry on, before its end is the loop's to deal with
const NUDGES = 3

// agentOf: OpenCode's name for a type of the loop's, `factory-loop:builder`.
const agentOf = (type: string) => type.replace(/^factory-loop:/, '')

const isOpen = (w: Worker) => w.message.at > w.told

export function workersOf({ ctx, workOf, refOf, held, turnEnded }: Needs): Workers {
  const all = new Map<string, Worker>()
  // agents that wait on a helper, or on a command of their own
  const waiting = new Set<string>()
  const isWatched = (w: Worker) => isOpen(w) || waiting.has(w.id) || (w.stoppedAt !== undefined && Date.now() - w.stoppedAt < STOPPED_MS)
  // the end that the loop is being told of, for each agent that is being looked at
  const telling = new Map<string, number>()
  // when each last message went out
  const sentAt = new Map<string, number>()
  let saving = Promise.resolve()

  const save = (w: Worker): Promise<void> => {
    const text = JSON.stringify(w)
    const saved = saving.then(() => ctx.storage.set(workerKey(ctx, w.id), JSON.parse(text)))
    saving = saved.catch(() => undefined)
    return saved
  }

  // deliver: makes the session, if it is not there yet, and sends the last message to it. Doing it twice changes
  // nothing.
  async function deliver(w: Worker): Promise<void> {
    if (w.start !== undefined) {
      const { key, ...start } = w.start
      await ctx.session.create({ id: w.id, ...start, location: { directory: w.folder }, ...(key === undefined ? {} : { metadata: { factory: key } }) })
      if (w.stoppedAt !== undefined) throw new Error('it was stopped before it began')
    }
    sentAt.set(w.id, Date.now())
    await ctx.session.prompt({ sessionID: w.id, id: w.message.id, text: w.message.text })
    delete w.start
    w.message.isSent = true
    await save(w)
  }

  // write: the next message to an agent, on its record before it goes. It is newer than any end so far.
  async function write(w: Worker, text: string, nudges: number): Promise<void> {
    w.message = { id: newId('msg'), text, at: Math.max(Date.now(), (telling.get(w.id) ?? w.told) + 1), isSent: false }
    w.nudges = nudges
    await save(w)
    await deliver(w)
  }

  // close: takes an end as told.
  function close(w: Worker, at: number, how: Outcome): Promise<void> {
    w.told = Math.max(w.told, at)
    w.how = how
    // OpenCode has the text, and nobody asks for it again
    if (!isOpen(w)) w.message.text = ''
    return save(w)
  }

  // interrupt: the agent and the helpers under it.
  async function interrupt(id: string): Promise<void> {
    await ctx.session.interrupt({ sessionID: id })
    for (const child of await listed(ctx, { parentID: id })) if (!isOver(child)) await interrupt(child.id)
  }

  // unrecorded: a session that was made for this very step while its record is gone. Its name alone is not
  // enough: a step has the same one again in an issue's next life.
  const unrecorded = async (folder: string, { title, key }: Start) =>
    key === undefined ? undefined : (await listed(ctx, { directory: folder, search: title })).find(s => s.title === title && s.metadata?.factory === key && !all.has(s.id))

  async function spawn({ type, prompt, description, name, model, cwd, key, answerFile }: Spawn): Promise<{ agentId?: string; deny?: string }> {
    const why = held()
    if (why !== null) return { deny: why }
    // the loop asks again for a step whose agent it lost sight of
    const same = key === undefined ? undefined : [...all.values()].find(w => w.key === key && isOpen(w) && w.stoppedAt === undefined)
    if (same !== undefined) return { agentId: same.id }
    const [role, folder] = [agentOf(type), cwd ?? ctx.location.directory]
    // OpenCode makes a session of either all the same, which then fails
    if (!(await ctx.agent.list()).data.some(a => a.id === role)) return { deny: `OpenCode has no agent ${role}` }
    if (!existsSync(folder)) return { deny: `there is no folder ${folder}` }
    const start: Start = { title: name ?? description, agent: role, ...(model === undefined ? {} : { model: await refOf(model) }), ...(key === undefined ? {} : { key }) }
    const old = await unrecorded(folder, start)
    const w: Worker = { id: old?.id ?? newId('ses'), type, folder, start, message: { id: newId('msg'), text: prompt, at: Date.now(), isSent: false }, nudges: 0, told: 0, ...(key === undefined ? {} : { key }), ...(answerFile === undefined ? {} : { answerFile }) }
    if (old !== undefined && (await ctx.session.context({ sessionID: old.id })).some(m => m.type === 'user')) {
      // it has its prompt, and may have done its work by now
      delete w.start
      Object.assign(w.message, { at: 1, isSent: true })
    }
    all.set(w.id, w)
    await save(w)
    if (w.message.isSent) return { agentId: w.id }
    try {
      await deliver(w)
      return { agentId: w.id }
    } catch (err) {
      // it must not begin after all
      await agent.stop(w.id)
      await close(w, w.message.at, 'interrupted')
      return { deny: messageOf(err) }
    }
  }

  const agent: Host['agent'] = {
    list: async () =>
      [...all.values()].filter(w => isOpen(w) || Date.now() - w.told < LISTED_MS).map(w => {
        const ended: Record<Outcome, AgentStatus> = { succeeded: 'idle', failed: 'failed', interrupted: 'killed' }
        return { id: w.id, type: w.type, status: isOpen(w) ? (waiting.has(w.id) ? 'waiting' : 'running') : ended[w.how ?? 'interrupted'] }
      }),
    spawn,
    startedFor: async key => [...all.values()].findLast(w => w.key === key && w.stoppedAt === undefined)?.id,
    stop: async id => {
      const w = all.get(id)
      if (w === undefined) return { stopped: false, error: `the factory started no agent ${id}` }
      w.stoppedAt = Date.now()
      await save(w)
      await interrupt(id).catch(err => note(`agent ${id} could not be stopped yet: ${messageOf(err)}`))
      return { stopped: true }
    },
  }

  const nudge = async (w: Worker, why: string): Promise<void> => {
    await note(`agent ${w.id} is told to carry on: ${why}`)
    w.goneAt = Date.now()
    await write(w, CARRY_ON, w.nudges + 1)
  }

  async function tell(w: Worker, at: number, how: Outcome, answer: string): Promise<void> {
    telling.set(w.id, at)
    const endId = `${w.id}@${at}`
    try {
      await turnEnded({ turnId: endId, endId, answer, reason: how === 'succeeded' ? 'answer' : how === 'failed' ? 'error' : 'aborted', agentId: w.id })
    } finally {
      telling.delete(w.id)
    }
    await close(w, at, how)
  }

  async function lookAt(w: Worker): Promise<void> {
    if (isOpen(w) && !w.message.isSent) return deliver(w)
    const s = await find(ctx, w.id)
    if (s === null) {
      waiting.delete(w.id)
      return isOpen(w) ? tell(w, w.message.at, 'interrupted', 'its session was removed') : undefined
    }
    let work = await workOf(s, w.goneAt)
    if (work === 'working' && isOver(s)) waiting.add(w.id)
    else waiting.delete(w.id)
    if (w.stoppedAt !== undefined) {
      // it stays stopped, whatever wakes it. A command that it left running cannot be stopped, and holds up nobody
      if (work === 'working') await interrupt(w.id)
      if (isOver(s)) work = 'over'
    }
    if (!isOpen(w) || work === 'working') return

    const canNudge = w.stoppedAt === undefined && w.nudges < NUDGES
    if (work === 'cut') return canNudge ? nudge(w, 'its work was cut off') : tell(w, Math.max(Date.now(), w.message.at), 'failed', 'its work was cut off, and it did not carry on')
    const { idle = 0, busy = 0 } = s.time
    // the message is about to wake it
    if (idle < w.message.at) return Date.now() - (sentAt.get(w.id) ?? 0) > QUIET_MS ? deliver(w) : undefined
    const messages = await ctx.session.context({ sessionID: w.id })
    // it ended just as the message came, which wakes it again
    if (busy < w.message.at && messages[0]?.type !== 'compaction' && !messages.some(m => m.id === w.message.id) && Date.now() - idle < QUIET_MS) return
    const how = s.outcome ?? 'interrupted'
    const said = saidLast(how, messages)
    // the plugin had not loaded in its folder, so its session had no agent to run on
    if (how === 'failed' && said.includes('Agent not found') && canNudge && w.nudges === 0) return nudge(w, said)
    // read again: it may have gone on while this looked at the rest
    const now = await find(ctx, w.id)
    if (now !== null && now.time.idle === s.time.idle && isOver(now)) await tell(w, idle, how, said)
  }

  const looking = new Set<string>()
  return {
    load: async () => {
      for (let after: string | undefined, isMore = true; isMore; isMore = after !== undefined) {
        const page = await ctx.storage.scan({ prefix: workerKey(ctx, ''), limit: 100, ...(after === undefined ? {} : { after }) })
        for (const { value } of page.entries) all.set((value as Worker).id, value as Worker)
        after = page.next
      }
    },
    agent,
    send: async ({ to, text }) => {
      const w = all.get(to.agentId)
      if (w === undefined) return { isDelivered: false, reason: `the factory started no agent ${to.agentId}` }
      if (w.stoppedAt !== undefined) return { isDelivered: false, reason: 'the factory stopped this agent' }
      const { message, nudges } = w
      try {
        await write(w, text, 0)
        return { isDelivered: true }
      } catch (err) {
        Object.assign(w, { message, nudges })
        await save(w)
        return { isDelivered: false, reason: messageOf(err) }
      }
    },
    look: () => {
      for (const w of all.values()) {
        if (!isWatched(w) || looking.has(w.id)) continue
        looking.add(w.id)
        const done = () => void looking.delete(w.id)
        lookAt(w).catch(err => note(`agent ${w.id}: ${messageOf(err)}`)).then(done, done)
      }
    },
    all: () => all.values(),
    cost: async (w, read) => {
      if (w.usd !== undefined && !isWatched(w) && Date.now() - w.told > LISTED_MS) return w.usd
      const s = await find(ctx, w.id)
      // a session that somebody removed keeps what it had cost: the sum must not go down (host.ts usage)
      if (s === null) return w.usd ?? 0
      // a person can have one that is done work again
      const paidAt = isOver(s) && !isWatched(w) ? s.time.idle : undefined
      if (w.usd !== undefined && paidAt !== undefined && paidAt === w.paidAt) return w.usd
      const usd = await read()
      if (usd === w.usd && paidAt === w.paidAt) return usd
      Object.assign(w, { usd, paidAt })
      await save(w)
      return usd
    },
  }
}
