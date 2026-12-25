// The factory's main conversation as an OpenCode session (../factory-loop/hooks/host.ts `prompt`, and the title):
// the loop wakes it with a prompt when it needs a decision, and the owner types there. OpenCode keeps the session
// over a restart. This keeps, in one record, the prompts that have not had their turn yet and the end that the
// loop was told of last, each written down before OpenCode or the loop hears of it.
import type { Host, TurnEnded } from '../factory-loop/hooks/host'
import type { ModelRef } from './models'
import { CARRY_ON, QUIET_MS, find, isOver, saidLast } from './sessions'
import type { Ctx, Session, Work } from './sessions'
import { mainSession, messageOf, newId, note, scoped } from './shared'
import { OPENCODE_WORDS } from './words'

// MAIN_AGENT: the agent that answers there (agents/).
export const MAIN_AGENT = 'factory'

type Prompt = { id: string; text: string }

// Talk: turn: the prompt that is on its way to the session, or whose turn it is; hasBegun: the loop was told so.
// queue: those after it. told: when the last end was that the loop was told of. model: the setting that the
// session was last put on, so that the owner's own choice there stands.
type Turn = Prompt & { at: number; hasBegun: boolean; nudges: number }
type Talk = { turn: Turn | null; queue: Prompt[]; told: number; model?: string }

export type Conversation = {
  load: () => Promise<void>
  prompt: Host['prompt']
  rename: Host['session']['rename']
  look: () => void
  // resolves once the loop knows of the turn that the session is in: its model may call a tool before a look has
  // found the turn, and the loop knows no wake whose turn it has not heard of
  caughtUp: () => Promise<void>
  // the owner stopped it, and has not typed there since: nothing starts until they do
  isStopped: () => boolean
}

type Needs = {
  ctx: Ctx
  // the setting of the model it runs on; undefined: OpenCode's default
  model: string | undefined
  refOf: (model: string) => Promise<ModelRef>
  workOf: (s: Session) => Promise<Work>
  turnStarted: (e: { turnId: string; text: string }) => Promise<void>
  turnEnded: (e: TurnEnded) => Promise<void>
}

const NUDGES = 3
// how long a call of the loop's tools waits for the turn that it was made in to show
const TURN_MS = 5_000

export function conversationOf({ ctx, model, refOf, workOf, turnStarted, turnEnded }: Needs): Conversation {
  const key = scoped(ctx, 'conversation')
  const loadedAt = Date.now()
  const talk: Talk = { turn: null, queue: [], told: 0 }
  // the prompts that somebody waits for: resolved once their turn starts, or with why it never will
  const waiting = new Map<string, (r: { drop?: string }) => void>()
  let saving = Promise.resolve()
  let isStopped = false
  let sentAt = 0

  const save = (): Promise<void> => {
    const value = JSON.parse(JSON.stringify(talk))
    const saved = saving.then(() => ctx.storage.set(key, value))
    saving = saved.catch(() => undefined)
    return saved
  }
  const settle = (id: string, r: { drop?: string } = {}) => {
    waiting.get(id)?.(r)
    waiting.delete(id)
  }

  // session: the conversation, made when there is none, also when somebody removed it.
  async function session(): Promise<Session> {
    const id = await mainSession(ctx)
    const at = await find(ctx, id)
    if (at === null || (model !== undefined && talk.model !== model)) {
      const ref = model === undefined ? undefined : await refOf(model)
      if (at !== null && ref !== undefined) await ctx.session.switchModel({ sessionID: id, model: ref })
      const made = at ?? (await ctx.session.create({ id, title: 'Factory', agent: MAIN_AGENT, ...(ref === undefined ? {} : { model: ref }), location: { directory: ctx.location.directory } }))
      talk.model = model
      await save()
      return made
    }
    return at
  }

  // deliver: the same prompt twice is one.
  async function deliver(p: Prompt): Promise<void> {
    sentAt = Date.now()
    await ctx.session.prompt({ sessionID: await mainSession(ctx), id: p.id, text: p.text })
  }
  const unstarted = (): Prompt[] => [...(talk.turn === null || talk.turn.hasBegun ? [] : [talk.turn]), ...talk.queue]

  async function look(): Promise<void> {
    const s = await session()
    const { busy = 0, idle = 0 } = s.time
    // its turn is over once it stops, also when it left a sub-agent at work, whose report starts another. One that
    // has never worked has nothing to do either
    const work = busy === 0 || isOver(s) ? 'over' : await workOf(s)
    isStopped = isOver(s) && s.outcome === 'interrupted' && idle > loadedAt
    if (talk.turn !== null) return lookAt(talk.turn, s, work)
    if (work === 'working') return
    // a turn of the owner's own
    if (isOver(s) && idle > talk.told) {
      await end(s, idle)
      await save()
    }
    if (isStopped) {
      for (const p of talk.queue.splice(0)) settle(p.id, { drop: OPENCODE_WORDS.stopped })
      await save()
    }
    const next = talk.queue.shift()
    if (next === undefined) return
    talk.turn = { ...next, at: Math.max(Date.now(), idle + 1), hasBegun: false, nudges: 0 }
    await save()
    await deliver(next)
  }

  // lookAt: the loop's own turn. It may have come into one of the owner's, which then is that turn too.
  async function lookAt(turn: Turn, s: Session, work: Work): Promise<void> {
    const { busy = 0, idle = 0 } = s.time
    if (!turn.hasBegun) {
      const isThere = busy >= turn.at || (!isOver(s) && (await ctx.session.context({ sessionID: s.id })).some(m => m.id === turn.id))
      if (!isThere) return Date.now() - sentAt > QUIET_MS ? deliver(turn) : undefined
      await turnStarted({ turnId: turn.id, text: turn.text })
      turn.hasBegun = true
      await save()
      settle(turn.id)
    }
    if (work === 'cut' && turn.nudges < NUDGES) {
      turn.nudges++
      await save()
      await note('the main conversation is told to carry on: its work was cut off')
      return deliver({ id: newId('msg'), text: CARRY_ON })
    }
    if (work === 'working' || !isOver(s) || idle < turn.at) return
    await end(s, idle, turn.id)
    talk.turn = null
    await save()
  }

  async function end(s: Session, at: number, turnId = `${s.id}@${at}`): Promise<void> {
    const how = s.outcome ?? 'interrupted'
    const answer = saidLast(how, await ctx.session.context({ sessionID: s.id }))
    await turnEnded({ turnId, endId: `${s.id}@${at}`, answer, reason: how === 'succeeded' ? 'answer' : how === 'failed' ? 'error' : 'aborted' })
    talk.told = at
  }

  let isLooking = false
  const lookOnce = () => {
    if (isLooking) return
    isLooking = true
    const done = () => void (isLooking = false)
    look().catch(err => note(`the main conversation: ${messageOf(err)}`)).then(done, done)
  }
  return {
    load: async () => {
      Object.assign(talk, (await ctx.storage.get(key)) ?? {})
      await session()
      // it may not have left before the server was killed
      if (talk.turn !== null && !talk.turn.hasBegun) await deliver(talk.turn)
    },
    prompt: {
      submit: ({ text }) => {
        if (isStopped) return Promise.resolve({ drop: OPENCODE_WORDS.stopped })
        // a reminder that is on its way already, from before the server was killed
        const same = unstarted().find(p => p.text === text)
        const p = same ?? { id: newId('msg'), text }
        if (same === undefined) talk.queue.push(p)
        const started = new Promise<{ drop?: string }>(resolve => waiting.set(p.id, resolve))
        return save().then(() => {
          lookOnce()
          return started
        })
      },
      unstarted: async () => unstarted().map(p => p.text),
    },
    rename: async title => void (await ctx.session.update({ sessionID: (await session()).id, title })),
    look: lookOnce,
    caughtUp: async () => {
      for (const end = Date.now() + TURN_MS; talk.turn?.hasBegun === false && Date.now() < end; await new Promise(resolve => setTimeout(resolve, 20))) lookOnce()
    },
    isStopped: () => isStopped,
  }
}
