// The loop at the moment of a recorded state (states.ts): its clock stands still there, it plans at once, and its
// slot rules are at work (the handshake of ../../../factory-loop/hooks/v2/workspace.ts), so that it plans agents'
// steps too. Both engines' adapters run it like this (claude.ts, index.ts).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { FIRST_PASS_AFTER_MS } from '../../../factory-loop/hooks/driver-state'
import type { Host, LoopEvents } from '../../../factory-loop/hooks/host'

export function frozenAt(loop: LoopEvents, at: string): LoopEvents {
  const frozen = ($: Host): Host => ({ ...$, clock: { ...$.clock, now: async () => Date.parse(at), after: (ms, fn) => $.clock.after(ms === FIRST_PASS_AFTER_MS ? 0 : ms, fn) } })
  return {
    ...loop,
    sessionStarted: async ($, e) => {
      const [session, dir] = [await $.session.id(), await $.session.configDir()]
      const [pid, start] = ((stat: string) => [stat.split(' ', 1)[0], stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[19]])(readFileSync('/proc/self/stat', 'utf8'))
      const file = path.join(dir, 'factory-loop', 'workspace', `${session}.json`)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify({ v: 1, session, process: `${pid}:${start}`, version: 'test', at }))
      await loop.sessionStarted(frozen($), e)
    },
    turnStarted: ($, e) => loop.turnStarted(frozen($), e),
    turnEnded: ($, e) => loop.turnEnded(frozen($), e),
  }
}
