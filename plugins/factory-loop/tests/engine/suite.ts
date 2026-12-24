// What an engine must do for the factory, checked the same way on every engine (issue #1409). A case
// (loop-cases.ts, and the companion's rules-cases.ts) starts agents whose every step is written down
// (a Script), lets them work, and looks at what the factory was told and at what is on disk. It names
// no engine: each engine brings a rig, which plays the scripts on it. The rigs are the stand-in's
// (stand-in.ts), Claude Code's (each plugin's tests/engine/claude.ts) and OpenCode's
// (plugins/factory-loop-opencode/tests/rig.ts).
//
// The companion (plugins/factory-loop-workspace) carries this file, machine.ts, stand-in.ts and claude.ts byte
// for byte, since a plugin cannot import from another plugin's folder: change each two together.

import type { Host, TurnEnded } from '../../hooks/host'

// every engine and node have these; the types Claude Code gives a plugin do not
declare function setTimeout(fn: () => void, ms?: number): unknown
declare const console: { log: (line: string) => void }

// --- what a scripted agent does -------------------------------------------------------------------

// A call the agent makes with one of its engine's own tools, or of the loop's.
export type Call =
  | { do: 'write'; path: string; text: string }
  // several files in one call
  | { do: 'patch'; files: Record<string, string> }
  | { do: 'command'; command: string }
  // a command it leaves running in the background
  | { do: 'leave'; command: string }
  // an agent of its own, a "helper", which plays another script
  | { do: 'helper'; script: Script }
  // the call made from a small program the agent writes, on an engine that offers that
  | { do: 'program'; call: { do: 'write'; path: string; text: string } }
  // one of the loop's own tools
  | { do: 'tool'; name: string; input: Record<string, unknown> }
  // a call that the engine would ask a person about
  | { do: 'ask' }

// What it does next: a call, or an end of its turn. After `say` it goes on with its next move when
// something brings it back: a message, the stop gate, or work of its own that finished. Past its last
// move it says "done".
export type Move = Call | { do: 'say'; text: string } | { do: 'fail' } | { do: 'hang' }

export type Script = { name: string; moves: Move[] }

// what came back to the agent from a call
export type Result = { ok: boolean; text: string }

// the line of a prompt that says which script its agent plays; a rig's script() answers it
export const scriptLine = (name: string) => `engine-check: ${name}`
export const scriptOf = (text: string) => /^engine-check: (\S+)$/m.exec(text)?.[1]

// The commands the cases use, spelled for a real shell. The machine beneath the stand-in and Claude
// Code's rig (machine.ts) knows these forms and no other.
export const sh = {
  // writes the file, but only after `seconds`
  late: (file: string, seconds: number) => `sleep ${seconds}; echo late > ${file}`,
  // writes the file at once and then goes on for `seconds`
  busy: (file: string, seconds: number) => `echo begun > ${file}; sleep ${seconds}`,
  // fails, saying so, while the file is missing
  needs: (file: string) => `test -f ${file} || { echo "${file} is missing"; exit 1; }`,
}

// --- the rigs ---------------------------------------------------------------------------------------

export type Rig = {
  // the main checkout, which the loop runs in, and an agent's own folder: a worktree of it, beside it
  main: string
  slot: string
  // makes a script known; the answer is the line that a prompt needs for its agent to play it
  script: (s: Script) => string
  // what came back from each call of the agent that plays the script, in order
  results: (script: string) => Promise<Result[]>
  // every text that agent was given: its prompt, then each message
  told: (script: string) => Promise<string[]>
  // a file on disk, null when it is not there
  read: (path: string) => Promise<string | null>
  // the engine goes down with all it runs, in good order or killed, and comes back. meanwhile: done
  // after the engine is back and before the loop is loaded again. broken: the factory's plugin cannot
  // be loaded this time. The answer: null once the plugin is loaded, else how the engine says it is not
  restart: (how: 'stop' | 'kill', o?: { meanwhile?: () => Promise<void>; broken?: boolean }) => Promise<string | null>
}

// what the adapter told the loop (bench.ts writes it down). ended: a turn's end; tool: a call of one
// of the loop's tools, and whether the loop took it; person: the loop's command
export type Heard =
  | ({ kind: 'ended' } & TurnEnded)
  | { kind: 'turn'; text: string }
  | { kind: 'tool'; tool: string; input: Record<string, unknown>; agentId?: string; ok: boolean }
  | { kind: 'person'; args: string }

// Counted: the call of the Host that says what an agent used, with every agent under it, null for what is
// not known and `problem` for why. The interface (hooks/host.ts `spent`) gets it with #1418, and this type
// can go then. `via` is for an engine that reads its counts from disk, and empty in a check.
export type Counted = { spent: { byAgent: (agentId: string, at: { session: string; cwd: string }, via: object) => Promise<{ fields: Used; problem: string | null }> } }
type Used = { input_tokens: number | null; output_tokens: number | null; cache_read_tokens: number | null; cache_creation_tokens: number | null; model: string | null; cost_usd: number | null }

export type Tokens = { input: number; output: number }

export type LoopRig = Rig & {
  // the Host the adapter hands the loop, as it stands: a restart makes a new one
  host: () => Host & Counted
  heard: Heard[]
  // a model to start agents on that is not the engine's default, and the one a script's agent ran on
  model: string
  ranOn: (script: string) => Promise<string | undefined>
  // the person runs the loop's command; the text they are shown
  person: (args: string) => Promise<string>
  title: () => Promise<string | undefined>
  // what the engine's model service has charged so far, in dollars, and the tokens it did so for
  spent: () => number
  tokens: () => Tokens
  // an agent's turn is stopped, but not by the loop
  interrupt: (agentId: string) => Promise<void>
}

// farHost: a Host in another process or module, whose every call is asked of `ask` and made by the
// bench loop there (far-bench.ts). What cannot travel as JSON, a timer's function, cannot be called so.
export type HostCall = { path: string; args: unknown[] }
export type HostAnswer = { answer?: unknown; error?: string }
export function farHost(ask: (call: HostCall) => Promise<HostAnswer>): Host & Counted {
  const made = async (path: string, args: unknown[]) => {
    const { answer, error } = await ask({ path, args })
    if (error !== undefined) throw new Error(error)
    return answer
  }
  const at = (path: string[]): unknown =>
    new Proxy(() => undefined, { get: (_, name) => at([...path, String(name)]), apply: (_, __, args: unknown[]) => made(path.join('.'), args) })
  return at([]) as Host & Counted
}
// farFolders: where such calls, their answers and what that loop heard are kept, a file each, and how
// often it looks for a call
export const farFolders = (far: string) => ({ calls: `${far}/calls`, answers: `${far}/answers`, heard: `${far}/heard` })
export const FAR_BEAT_MS = 50

export type AgentStart = { role: 'writer' | 'reader'; script: Script; gate?: string[]; gateTimeoutMs?: number }

export type RulesRig = Rig & {
  // starts an agent in the slot as the loop does, with its step's marker written there first
  start: (a: AgentStart) => Promise<string>
  // the agent ended its turn and nothing sent it back
  ended: (agentId: string) => Promise<boolean>
  // the time limit each command of the script's agent ran with
  limits: (script: string) => Promise<(number | undefined)[]>
  // the companion's log
  log: () => Promise<Record<string, unknown>[]>
  // the file in which the companion says that it is loaded, for the session the loop runs in
  handshake: () => Promise<string | null>
}

export type Case<R extends Rig> = { id: string; what: string; run: (e: R) => Promise<void> }

// --- the tools of a case ----------------------------------------------------------------------------

export function check(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(what)
}

export function same(got: unknown, want: unknown, what: string): void {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)]
  if (g !== w) throw new Error(`${what}: got ${g}, not ${w}`)
}

export const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

// how long `until` waits: long, because a loaded machine is slow. A case that passes never waits it out
export const patience = { ms: 20_000 }

// until: what `look` finds, once it finds something.
export async function until<T>(what: string, look: () => T | Promise<T>, ms = patience.ms): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; await pause(10)) {
    const found = await look()
    if (found !== undefined && found !== null && found !== false) return found as NonNullable<T>
    if (Date.now() > end) throw new Error(`waited ${ms / 1000} s and never saw this: ${what}`)
  }
}

// --- which cases run on an engine, and how the rest are reported --------------------------------------

export type NotRun = Record<string, string>

// split: the cases that run here, and the ones that do not with the reason each has in `notRun`. A
// reason for a case that does not exist is an error, so that a renamed case cannot drop out unseen.
export function split<C extends { id: string }>(cases: readonly C[], notRun: NotRun): { run: C[]; named: [string, string][] } {
  const unknown = Object.keys(notRun).filter(id => !cases.some(c => c.id === id))
  if (unknown.length > 0) throw new Error(`no such engine check: ${unknown.join(', ')}`)
  return { run: cases.filter(c => notRun[c.id] === undefined), named: cases.filter(c => notRun[c.id] !== undefined).map(c => [c.id, notRun[c.id] ?? '']) }
}

// report: prints how many cases ran and, by reason, the names of those that did not, so none can be
// taken for passed. `npm test` shows a line that opens with "note: " also when all is well
// (scripts/test-job.sh).
export function report(engine: string, part: string, ran: number, named: readonly [string, string][]): void {
  const why = new Map<string, string[]>()
  for (const [id, reason] of named) why.set(reason, [...(why.get(reason) ?? []), id])
  console.log(`note: engine checks, ${engine}, ${part}: ${ran} of ${ran + named.length} ran`)
  for (const [reason, ids] of why) console.log(`note:   not run, ${reason}: ${ids.join(', ')}`)
}

// failures: the cases run at once, each on a rig of its own; what went wrong, by case, null for one
// that passed.
export async function failures<R extends Rig>(cases: readonly Case<R>[], rig: (c: Case<R>) => Promise<R>): Promise<Record<string, string | null>> {
  const ran = cases.map(async c => [c.id, await rig(c).then(c.run).then(() => null, (err: unknown) => String(err))] as const)
  return Object.fromEntries(await Promise.all(ran))
}
