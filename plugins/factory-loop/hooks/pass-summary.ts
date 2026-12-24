// The pass summary's running half (#680): the book of passes, whether the last pass held the act
// lock and the minute timer. passes.ts does the arithmetic and the note; this keeps the module
// state and asks register.ts, through SummaryHost, for what only it knows.
import type { Host } from './host'

import { MINUTE_MS, closeMinute, minuteOf, notePass, passesEventArgv } from './passes'
import type { PassBook } from './passes'

import type { ObserveSplit } from './observe-clock'
import type { Tier } from './types'
import type { Runtime } from './observe'
import type { RunInit, RunResult } from './exec'

export type SummaryHost = {
  // the last runtime the loop resolved
  rt: () => Runtime | null
  killed: () => Promise<boolean>
  // the process load time (epoch ms): a baseline token read counts requests since then
  loadedAt: () => number
  // runs the event's argv, best-effort (one try, 60 s)
  send: (rt: Runtime, argv: string[]) => Promise<unknown>
  // runs an argv, for an engine that reads what the session used from disk (stat, dd, find), best-effort
  run: (rt: Runtime, argv: string[], init: RunInit) => Promise<RunResult>
}

const book: PassBook = new Map()
let lockHeld = false
let timer: { cancel: () => void } | null = null

// recordPass: a pass ended now and took ms.
export function recordPass(at: number, ms: number, acted: boolean, error: boolean, split: ObserveSplit | null = null, tier: Tier | null = null, overridden: boolean | null = null): void {
  notePass(book, at, ms, acted, error, split, tier, overridden)
}

// holdsLock: the last pass this session finished did (or did not) hold the act lock.
export function holdsLock(held: boolean): void {
  lockHeld = held
}

// flushMinute: close the minute that just ended and send its one event, once and without retry.
// Nothing is sent, and the minute dropped, unless the loop runs in act mode with a repo, the kill
// switch is off and the last pass finished held the act lock.
export async function flushMinute($: Host, host: SummaryHost): Promise<void> {
  const minute = minuteOf(await $.clock.now()) - MINUTE_MS
  const rt = host.rt()
  if (rt === null) return
  const summary = closeMinute(book, minute, { mode: rt.mode, passEveryMs: rt.config.passEveryMs })
  // read every minute, sent or not, so no tokens fall to a later minute
  if (rt.sessionCwd !== undefined && rt.workspace !== undefined) {
    const now = await $.clock.now()
    const read = await $.spent
      .sinceLast({ session: rt.workspace.session, cwd: rt.sessionCwd }, { since: host.loadedAt(), now }, { run: (argv, init) => host.run(rt, argv, init) })
      .catch(() => null)
    if (read !== null) {
      summary.inputTokens = read.fields.input_tokens
      summary.outputTokens = read.fields.output_tokens
      summary.cacheReadTokens = read.fields.cache_read_tokens
      summary.cacheCreationTokens = read.fields.cache_creation_tokens
      summary.costUsd = read.fields.cost_usd
    }
  }
  if (rt.mode !== 'act' || rt.repo === '' || !lockHeld || (await host.killed())) return
  await host.send(rt, passesEventArgv(summary, rt.engine)).catch(() => undefined)
}

// armSummary: the timer, aligned to the next UTC minute boundary and re-armed from the clock at
// each, so a minute in which a pass hangs, or none ends, still reports.
export function armSummary($: Host, host: SummaryHost): void {
  timer?.cancel()
  void $.clock.now().then(
    now => {
      const t = $.clock.after(minuteOf(now) + MINUTE_MS - now, () => {
        void flushMinute($, host).catch(() => undefined)
        armSummary($, host)
      })
      timer = { cancel: () => t.cancel() }
    },
    () => undefined,
  )
}
