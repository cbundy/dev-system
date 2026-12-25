// The engine calls that both parts of the OpenCode adapter use (../factory-loop/hooks/host.ts SharedHost): the
// loop's (loop.ts) and the slot rules' (rules.ts). OpenCode gives a plugin no clock, processes or files of its
// own, so these are the machine's, and its storage is what every folder's copy of the plugin shares.
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { appendFile, chmod, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { constants } from 'node:os'
import path from 'node:path'

import type { CompanionHost, Host, SharedHost } from '../factory-loop/hooks/host'

// Ctx: what this uses of OpenCode's plugin context (Plugin.Context in @opencode/plugin 2.6.7). options.main:
// the main checkout.
export type Ctx = {
  location: { directory: string }
  options: Readonly<Record<string, unknown>>
  storage: Storage
}

// Storage: OpenCode's plugin storage: JSON values that outlive the server, each written whole, and the same ones
// in every folder's copy of the plugin.
export type Storage = {
  get: (key: string) => Promise<unknown>
  set: (key: string, value: any) => Promise<void>
  remove: (key: string) => Promise<void>
  scan: (options: { prefix: string; after?: string; limit?: number }) => Promise<{ entries: readonly { key: string; value: unknown }[]; next?: string }>
}

// Shared: host: the calls, those on files with what each part adds to them. close: for when OpenCode unloads this
// copy of the plugin, which stops neither its timers nor its commands: a new copy may be at work already.
export type Shared = {
  host: SharedHost & { fs: Host['fs'] & CompanionHost['fs'] }
  close: () => void
}

type Run = SharedHost['process']['run']

// --- the environment --------------------------------------------------------------------------------------

// the server's own secrets, its password by both names that OpenCode reads: no command of the factory needs one,
// and those that an agent or a gate runs are not to see them
const SECRETS = /^(OPENCODE_(PASSWORD|SERVER_PASSWORD|API_KEY)|OPENROUTER_API_KEY)$/

export const isSecret = (variable: string): boolean => SECRETS.test(variable)

export const withoutSecrets = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([name]) => !isSecret(name)))

// configDir: where OpenCode keeps its own settings, and the factory its folder (../factory-loop/bin/factory-reconcile
// looks there too).
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  const dir = `${env.XDG_CONFIG_HOME || `${env.HOME || '~'}/.config`}/opencode`
  return dir.replace(/\/{2,}/g, '/')
}

// --- processes --------------------------------------------------------------------------------------------

// how long a command gets to end by itself once its time is up; git takes its locks away then
const GRACE_MS = 2_000
// how long the output of a command that has ended may still come: what it left running may hold it open for ever
const DRAIN_MS = 500
// the most that one command may print
const OUTPUT_LIMIT = 64 * 1024 * 1024

// signalGroup: tells a command and everything it started. A command leads a process group of its own.
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid !== undefined) process.kill(-child.pid, signal)
  } catch {
    // all of it has ended
  }
}

// runner: host.ts process.run. running: the commands under way.
function runner(running: Set<ChildProcess>): Run {
  return (argv, init = {}) =>
    new Promise((resolve, reject) => {
      const [program = '', ...args] = argv
      const { cwd, env, stdin, timeoutMs } = init
      const child = spawn(program, args, { cwd, env: { ...withoutSecrets(process.env), ...env }, stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], detached: true })
      running.add(child)
      const timers: NodeJS.Timeout[] = []
      // why it is being stopped: what the call rejects with, once none of it runs any more
      let stopped: string | null = null
      let hasExited = false
      const over = () => {
        timers.forEach(clearTimeout)
        running.delete(child)
      }
      const stop = (why: string) => {
        if (stopped !== null || hasExited) return
        stopped = why
        signalGroup(child, 'SIGTERM')
        timers.push(setTimeout(() => signalGroup(child, 'SIGKILL'), GRACE_MS))
      }

      const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] }
      let size = 0
      for (const name of ['stdout', 'stderr'] as const) {
        child[name]?.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > OUTPUT_LIMIT) stop(`printed more than ${OUTPUT_LIMIT / 1024 / 1024} MB`)
          else output[name].push(chunk)
        })
      }
      // a command may end without reading its input
      child.stdin?.on('error', () => undefined)
      child.stdin?.end(stdin)

      child.on('error', (err: NodeJS.ErrnoException) => {
        // an error after it started is a signal that did not reach it
        if (child.pid !== undefined) return
        over()
        reject(new Error(`${program} could not start: ${err.code ?? ''} ${err.message}`))
      })
      const ended = (code: number | null, signal: NodeJS.Signals | null) => {
        if (!running.has(child)) return
        over()
        child.stdout?.destroy()
        child.stderr?.destroy()
        if (stopped !== null) return reject(new Error(`${program} ${stopped}`))
        const text = (name: keyof typeof output) => Buffer.concat(output[name]).toString('utf8')
        resolve({ exitCode: code ?? 128 + (signal === null ? 0 : constants.signals[signal]), stdout: text('stdout'), stderr: text('stderr') })
      }
      child.on('exit', (code, signal) => {
        hasExited = true
        // its own end is the command's; what it started and is to stop with it may not have heard, or not listened
        if (stopped !== null) signalGroup(child, 'SIGKILL')
        timers.push(setTimeout(() => ended(code, signal), DRAIN_MS))
      })
      child.on('close', ended)
      if (timeoutMs !== undefined) timers.push(setTimeout(() => stop(`was still running after ${timeoutMs} ms`), timeoutMs))
    })
}

// --- files ------------------------------------------------------------------------------------------------

const kindOf = (s: { isFile: () => boolean; isDirectory: () => boolean }) => (s.isFile() ? 'file' : s.isDirectory() ? 'dir' : 'other')

// write: whole or not at all, so that a server that is killed leaves no half a file.
async function write(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  // a link stays one, and a file keeps its mode
  const target = await realpath(file).catch(() => file)
  const old = await stat(target).catch(() => null)
  if (old !== null && !old.isFile()) return writeFile(target, text)
  const draft = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomUUID()}.tmp`)
  try {
    await writeFile(draft, text)
    if (old !== null) await chmod(draft, old.mode)
    await rename(draft, target)
  } catch (err) {
    await rm(draft, { force: true })
    throw err
  }
}

const files: Shared['host']['fs'] = {
  read: file => readFile(file, 'utf8'),
  write,
  list: async folder =>
    Promise.all(
      (await readdir(folder)).map(async name => {
        // a link counts as what it leads to; one that leads nowhere, and a file that has just gone, as neither
        const s = await stat(path.join(folder, name)).catch(() => null)
        return { name, kind: s === null ? 'other' : kindOf(s), size: s?.size ?? 0 }
      }),
    ),
  exists: file => stat(file).then(() => true, () => false),
  stat: async file => ({ kind: kindOf(await stat(file)), realPath: await realpath(file) }),
}

// --- the main conversation --------------------------------------------------------------------------------

// scoped: a key of the plugin's storage for this factory alone. OpenCode has one storage for all that its server
// runs, and another main checkout is another factory.
export const scoped = (ctx: Pick<Ctx, 'options'>, key: string): string => `${String(ctx.options.main)}\n${key}`

let lastMs = 0
let count = 0

// newId: an id like OpenCode's own (@opencode/schema identifier.js), for a session or a message that is written
// down before it is made: made again under the same id, it is still one. OpenCode sorts messages by it (ascending)
// and gives a session the reverse.
export function newId(kind: 'ses' | 'msg'): string {
  const now = Date.now()
  count = now === lastMs ? count + 1 : 1
  lastMs = now
  const time = BigInt(now) * 0x1000n + BigInt(count)
  const hex = BigInt.asUintN(48, kind === 'ses' ? ~time : time).toString(16).padStart(12, '0')
  const letters = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
  return `${kind}_${hex}${Array.from(crypto.getRandomValues(new Uint8Array(14)), byte => letters[byte % 62]).join('')}`
}

const mains = new WeakMap<Ctx, Promise<string>>()

// mainSession: the id of the main conversation's session. The main checkout's copy chooses it, once and for good,
// before the loop makes the session (loop.ts); any other copy reads it, and rejects while there is none.
export function mainSession(ctx: Ctx): Promise<string> {
  const known = mains.get(ctx)
  if (known !== undefined) return known
  const key = scoped(ctx, 'main-session')
  const id = (async () => {
    const kept = await ctx.storage.get(key)
    if (typeof kept === 'string') return kept
    if (ctx.location.directory !== ctx.options.main) throw new Error('the factory has no main conversation yet')
    const chosen = newId('ses')
    await ctx.storage.set(key, chosen)
    return chosen
  })()
  mains.set(ctx, id)
  id.catch(() => mains.delete(ctx))
  return id
}

// --- the log ----------------------------------------------------------------------------------------------

const LOG_LIMIT = 5 * 1024 * 1024
let lastNote = ''

// note: a line in opencode.log in the factory's folder, for what goes wrong in the adapter itself and has nobody
// else to tell. The same again right after is not written twice. It never fails.
export async function note(text: string): Promise<void> {
  if (text === lastNote) return
  lastNote = text
  const file = `${configDir()}/factory-loop/opencode.log`
  try {
    await mkdir(path.dirname(file), { recursive: true })
    if (((await stat(file).catch(() => null))?.size ?? 0) > LOG_LIMIT) await rename(file, `${file}.old`)
    await appendFile(file, `${new Date().toISOString()} ${text.replace(/\s*\n\s*/g, ' | ')}\n`)
  } catch {
    // there is nowhere left to say it
  }
}

export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

// --- the calls --------------------------------------------------------------------------------------------

// shared: the calls, for one part in this copy of the plugin. root: the folder of the part whose code runs on
// them (../factory-loop or ../factory-loop-workspace), where it finds its scripts and its version.
export function shared(ctx: Ctx, root: string): Shared {
  const timers = new Set<{ cancel: () => void }>()
  const running = new Set<ChildProcess>()
  // a timer that throws would take the whole server down
  const safely = (fn: () => void) => () => {
    try {
      fn()
    } catch (err) {
      void note(`a timer failed: ${messageOf(err)}`)
    }
  }
  const stateKey = (key: string, id = '') => scoped(ctx, `state:${key}:${id}`)
  return {
    host: {
      clock: {
        now: async () => Date.now(),
        after: (ms, fn) => {
          const t = setTimeout(() => (timers.delete(timer), safely(fn)()), ms)
          const timer = { cancel: () => (clearTimeout(t), void timers.delete(timer)) }
          timers.add(timer)
          return timer
        },
        every: (ms, fn) => {
          const t = setInterval(safely(fn), ms)
          const timer = { cancel: () => (clearInterval(t), void timers.delete(timer)) }
          timers.add(timer)
          return timer
        },
      },
      env: { get: async name => process.env[name] },
      process: { run: runner(running) },
      fs: files,
      session: {
        id: () => mainSession(ctx),
        configDir: async () => configDir(),
        // OpenCode knows no limits of an account; the loop's part adds what the factory cost
        usage: async () => ({ rateLimits: [] }),
      },
      state: {
        get: (key, id) => ctx.storage.get(stateKey(key, id)),
        set: async (key, value, id) => (value === undefined ? ctx.storage.remove(stateKey(key, id)) : ctx.storage.set(stateKey(key, id), JSON.parse(JSON.stringify(value)))),
      },
      plugin: { root },
    },
    close: () => {
      for (const t of [...timers]) t.cancel()
      for (const child of running) signalGroup(child, 'SIGTERM')
    },
  }
}
