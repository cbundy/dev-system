// The loop's OpenCode adapter: hostOf builds the Host that the loop runs on (../factory-loop/hooks/host.ts) from
// OpenCode's plugin context, and attach hands what happens in OpenCode to the loop's events.
//
// OpenCode sets up a copy of the plugin for every folder it opens. The loop runs in the main checkout's alone,
// while that one holds the lock (lock.ts). The others offer the loop's tools and its command in their folders,
// and pass each call on to it: they all live in one process.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { CommandSpec, Host, LoopEvents, ToolSpec } from '../factory-loop/hooks/host'
import { conversationOf } from './conversation'
import { holdLock } from './lock'
import { nameOf, openCodeModels } from './models'
import type { ListedModel, OpenCodeModels } from './models'
import { noteCalls, noteLeft, readsOf, works } from './sessions'
import type { Ctx as SessionCtx } from './sessions'
import { mainSession, messageOf, note, scoped, shared } from './shared'
import { costOf, spentOn } from './spent'
import { OPENCODE_WORDS, toolName } from './words'
import { workersOf } from './workers'

const LOOP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'factory-loop')

type Tool = { name: string; description: string; input: Record<string, unknown>; options: { codemode: boolean }; execute: (input: unknown, at: { sessionID: string }) => Promise<{ content: string }> }
type Command = { name: string; description: string; execute: (e: { sessionID: string; prompt: { text: string } }) => Promise<void> }

// Ctx: what this uses of OpenCode's plugin context besides (Plugin.Context in @opencode/plugin 2.6.7).
// options.mainModel: the model of the main conversation; absent: OpenCode's default.
export type Ctx = SessionCtx & {
  model: { list: () => Promise<{ data: readonly ListedModel[] }> }
  tool: { transform: (edit: (tools: { add: (tool: Tool) => void; remove: (name: string) => void }) => void) => Promise<unknown>; reload: () => Promise<void> }
  command: { transform: (edit: (commands: { add: (command: Command) => void }) => void) => Promise<unknown>; reload: () => Promise<void> }
}

// how often the loop's sessions are looked at
const LOOK_MS = 500
// how long it leaves a start that failed, before the next
const AGAIN_MS = 15_000
// how long the list of models holds: a server that has just started has a longer one than it can serve. And how
// long the loop waits at its start for one that stands, with the main conversation's model in it: OpenCode reads the
// providers of its own settings after it has set up its plugins, which on a slow machine takes a while
const MODELS_MS = 60_000
const LISTED_MS = 500
const PATIENCE_MS = 15_000

const NO_TIMER = { cancel: () => undefined }

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

// --- what every copy offers -------------------------------------------------------------------------------

type Loop = {
  toolCalled: (e: { tool: string; input: Record<string, unknown>; agentId?: string }) => Promise<{ ok: boolean; text: string; isLoading?: true }>
  commandRun: (args: string) => Promise<{ text: string }>
  isAgent: (session: string) => boolean
}

// Served: what the loop of one main checkout has registered, and the way to it while it runs. offers: for each
// copy of the plugin, to offer it all anew.
type Served = {
  tools: Map<string, ToolSpec>
  commands: Map<string, CommandSpec>
  offers: Set<() => Promise<void>>
  loop: Loop | null
}

// one for each main checkout, for the whole server: OpenCode gives every copy its own modules, and one globalThis
const everywhere = globalThis as { [at: symbol]: Map<string, Served> | undefined }
const AT = Symbol.for('factory-loop-opencode')

function servedAt(main: string): Served {
  const all = (everywhere[AT] ??= new Map())
  const served = all.get(main) ?? { tools: new Map(), commands: new Map(), offers: new Set(), loop: null }
  all.set(main, served)
  return served
}

const NOT_RUNNING = 'The factory loop is not running at the moment. Try again in a minute.'
// what the model is told below the loop's answer to a person's command
const RELAY = "(Above is the factory loop's answer to the command that the person has just given. They have not seen it. Your reply is that answer, word for word, in one code block, and nothing else: do not act on it, and add nothing to it.)"
// how long a call waits for a loop that is only just starting, and for it to have read its ledger
const STARTING_MS = 60_000

// registered: what the loop has registered, kept for the next time that the server starts
const registeredKey = (ctx: Ctx, what: 'tools' | 'commands') => scoped(ctx, `registered:${what}`)

// offer: the loop's tools and command in this copy's folder; the answer takes them out of the list again. They are
// there before the loop is, as it registered them last: OpenCode takes the work of a killed server up again at
// once, the main conversation's answer to a wake too.
async function offer(ctx: Ctx, served: Served): Promise<() => void> {
  for (const what of ['tools', 'commands'] as const) {
    const last = ((await ctx.storage.get(registeredKey(ctx, what))) ?? []) as (ToolSpec & CommandSpec)[]
    for (const spec of last) if (!served[what].has(spec.name)) served[what].set(spec.name, spec)
  }
  let isWithdrawn = false
  async function loop(): Promise<Loop> {
    for (const end = Date.now() + STARTING_MS; Date.now() < end && !isWithdrawn; await sleep(LOOK_MS / 2)) if (served.loop !== null) return served.loop
    throw new Error(NOT_RUNNING)
  }
  await ctx.tool.transform(tools => {
    for (const { name, description, inputSchema } of served.tools.values()) {
      tools.add({
        name: toolName(name),
        description,
        input: inputSchema,
        // a tool of its own to the model, not one inside a program it writes
        options: { codemode: false },
        execute: async (input, { sessionID }) => {
          const isMain = sessionID === (await mainSession(ctx))
          const call = { tool: name, input: input as Record<string, unknown>, ...(isMain ? {} : { agentId: sessionID }) }
          const end = Date.now() + STARTING_MS
          let r = await (await loop()).toolCalled(call)
          for (; r.isLoading === true && Date.now() < end; r = await (await loop()).toolCalled(call)) await sleep(LOOK_MS)
          if (!r.ok) throw new Error(r.text)
          return { content: r.text }
        },
      })
    }
  })
  await ctx.command.transform(commands => {
    for (const { name, description } of served.commands.values()) {
      commands.add({
        name,
        description,
        execute: async ({ sessionID, prompt }) => {
          const { commandRun, isAgent } = await loop()
          const { text } = await commandRun(prompt.text)
          // OpenCode shows a person nothing of a command's, and of a message no more than its description: only what
          // the model says reaches them in every client. An agent of the factory's is not to be disturbed for that,
          // and an error is shown as well
          if (isAgent(sessionID)) throw new Error(text)
          await ctx.session.synthetic({ sessionID, description: `/${name} ${prompt.text}`.trim(), text: `${text}\n\n${RELAY}` })
        },
      })
    }
  })
  const again = async () => {
    await ctx.tool.reload()
    await ctx.command.reload()
  }
  served.offers.add(again)
  return () => {
    isWithdrawn = true
    served.offers.delete(again)
  }
}

// --- the loop itself --------------------------------------------------------------------------------------

// run: the loop, from now until the answer is called. Nothing of it does anything after that: another copy may be
// at work.
function run(ctx: Ctx, events: LoopEvents, served: Served): () => Promise<void> {
  const main = ctx.location.directory
  const base = shared(ctx, LOOP)
  let isClosed = false
  const underWay = new Set<Promise<unknown>>()
  // live: a call that changes something, while this is the copy that runs the loop.
  const live = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    if (isClosed) throw new Error('OpenCode has unloaded this copy of the factory loop')
    const run = call(...args)
    underWay.add(run)
    return run.finally(() => underWay.delete(run))
  }

  const mainModel = typeof ctx.options.mainModel === 'string' && ctx.options.mainModel !== '' ? ctx.options.mainModel : undefined
  let models: { at: number; list: OpenCodeModels } | null = null
  async function modelsNow(): Promise<OpenCodeModels> {
    await listed
    if (models !== null && Date.now() - models.at < MODELS_MS) return models.list
    try {
      models = { at: Date.now(), list: openCodeModels((await ctx.model.list()).data) }
      return models.list
    } catch (err) {
      return openCodeModels(null, messageOf(err))
    }
  }
  async function modelsListed(): Promise<void> {
    let last: string | undefined
    for (const end = Date.now() + PATIENCE_MS; Date.now() < end && !isClosed; await sleep(LISTED_MS)) {
      const { data } = await ctx.model.list()
      const now = JSON.stringify(data.map(nameOf))
      const all = openCodeModels(data)
      if (data.length > 0 && now === last && (mainModel === undefined || all.pricing(all.refOf(mainModel)) !== null)) return
      last = now
    }
  }
  const listed = modelsListed().catch(() => undefined)
  const refOf = async (model: string) => (await modelsNow()).refOf(model)

  const workOf = works(ctx)
  const reads = readsOf(ctx, async model => (await modelsNow()).pricing(model))
  const conversation = conversationOf({
    ctx,
    model: mainModel,
    refOf,
    workOf,
    turnStarted: e => events.turnStarted(host, e),
    turnEnded: e => events.turnEnded(host, e),
  })
  const workers = workersOf({ ctx, workOf, refOf, held: () => (conversation.isStopped() ? OPENCODE_WORDS.stopped : null), turnEnded: e => events.turnEnded(host, e) })

  // cost: every session's, since the first.
  async function cost(): Promise<number> {
    let usd = await costOf(reads, [await mainSession(ctx)])
    for (const w of workers.all()) usd += await workers.cost(w, () => costOf(reads, [w.id]))
    return usd
  }

  const storeKey = (key: string) => scoped(ctx, `store:${key}`)
  const host: Host = {
    ...base.host,
    // OpenCode counts dollars and has no limits of an account
    engine: { name: 'opencode', isPaidPerToken: true, models: modelsNow },
    clock: {
      now: base.host.clock.now,
      after: (ms, fn) => (isClosed ? NO_TIMER : base.host.clock.after(ms, fn)),
      every: (ms, fn) => (isClosed ? NO_TIMER : base.host.clock.every(ms, fn)),
    },
    process: { run: live(base.host.process.run) },
    fs: { ...base.host.fs, write: live(base.host.fs.write) },
    store: {
      get: key => ctx.storage.get(storeKey(key)),
      set: live((key, value) => ctx.storage.set(storeKey(key), JSON.parse(JSON.stringify(value)))),
      delete: live(key => ctx.storage.remove(storeKey(key))),
    },
    session: {
      ...base.host.session,
      usage: async () => ({
        rateLimits: [],
        cost: {
          usd: await cost().catch(async (err: unknown) => {
            // the loop starts nothing new without it, and says no more than that it could not be read
            await note(`the cost of the factory's sessions could not be read: ${messageOf(err)}`)
            throw err
          }),
        },
      }),
      rename: live(conversation.rename),
      // the name that the event writer reads it by (images/base/fabriek-event)
      env: (id): Record<string, string> => (id === '' ? {} : { CLAUDE_SESSION_ID: id }),
      send: live(workers.send),
    },
    state: { get: base.host.state.get, set: live(base.host.state.set) },
    prompt: { ...conversation.prompt, submit: live(conversation.prompt.submit) },
    words: OPENCODE_WORDS,
    agent: { ...workers.agent, spawn: live(workers.agent.spawn), stop: live(workers.agent.stop) },
    spent: spentOn(reads),
    tool: {
      register: tool => register('tools', tool),
      nameOf: toolName,
    },
    command: { register: command => register('commands', command) },
  }

  async function register(what: 'tools' | 'commands', spec: ToolSpec | CommandSpec): Promise<void> {
    const all = served[what] as Map<string, ToolSpec | CommandSpec>
    all.set(spec.name, spec)
    await Promise.all([...served.offers].map(again => again()))
    await ctx.storage.set(registeredKey(ctx, what), JSON.parse(JSON.stringify([...all.values()])))
  }

  const begin = async (): Promise<void> => {
    if (isClosed) return
    await workers.load()
    await conversation.load()
    if (isClosed) return
    await events.sessionStarted(host, { cwd: main, isInteractive: true })
    if (isClosed) return
    const toolCalled = async (e: Parameters<Loop['toolCalled']>[0]) => {
      if (e.agentId === undefined) await conversation.caughtUp()
      return events.toolCalled(host, e)
    }
    served.loop = { toolCalled, commandRun: args => events.commandRun(host, args), isAgent: id => [...workers.all()].some(w => w.id === id) }
    host.clock.every(LOOK_MS, () => {
      // starts the loop when its start failed without a word, and does nothing else
      events.sessionActive(host)
      workers.look()
      conversation.look()
    })
    // this line, and `the loop waits`, tell the container how the loop does (images/base/opencode.sh)
    await note('the loop started')
  }
  const start = (): Promise<void> =>
    begin().catch(async err => {
      host.clock.after(AGAIN_MS, () => void start())
      await note(`the loop waits: it did not start, and tries again every ${AGAIN_MS / 1000} seconds: ${messageOf(err)}`)
    })
  void start()

  return async () => {
    isClosed = true
    served.loop = null
    base.close()
    await Promise.allSettled(underWay)
  }
}

// lockOf: where the lock of a main checkout lies: in its git folder, which every server that opens it shares.
function lockOf(main: string): string {
  const { status, stdout } = spawnSync('git', ['-C', main, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' })
  return path.join(status === 0 ? stdout.trim() : path.join(main, '.git'), 'factory-loop.lock')
}

// attach: the loop's part in this copy of the plugin. The answer undoes it. events: sessionStarted begins the
// loop anew, also when it comes a second time. vouch: has the slot rules say that they are in place, for as long as
// this copy runs the loop (rules.ts).
export async function attach(ctx: Ctx, events: LoopEvents, vouch: () => Promise<() => void> = async () => () => {}): Promise<() => Promise<void>> {
  events.loaded(ctx.options)
  const served = servedAt(String(ctx.options.main))
  await noteLeft(ctx)
  await noteCalls(ctx)
  const withdraw = await offer(ctx, served)
  if (ctx.location.directory !== ctx.options.main) return async () => withdraw()

  let stop = async () => {}
  let stopped = Promise.resolve()
  // which time it is that this copy has the lock; a new one while it does not
  let turn = Symbol()
  const release = holdLock(lockOf(ctx.location.directory), {
    held: () => {
      const own = turn
      // the lock may be gone again, or this copy, by the time that the loop from before has stopped
      void stopped.then(async () => {
        if (own !== turn) return
        const silence = await vouch()
        if (own !== turn) return silence()
        const end = run(ctx, events, served)
        stop = async () => {
          silence()
          await end()
        }
      })
    },
    lost: () => {
      void note('the loop lost its lock, and stops until it has it again')
      turn = Symbol()
      stopped = stop()
    },
    waits: why => void note(`the loop waits: ${why}`),
  })
  return async () => {
    turn = Symbol()
    withdraw()
    await stop()
    await release()
    await note('the loop has stopped: OpenCode has unloaded the main checkout, or is going down')
  }
}
