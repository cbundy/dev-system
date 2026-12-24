// The engine checks for the loop (engine/loop-cases.ts) on the stand-in engine: it does all that the
// loop asks of an engine, and each check fails once the one thing it is about is broken. The same
// checks on Claude Code: tests/engine-checks-claude.test.js at the repository's root; on OpenCode:
// tests/engine-checks-opencode.test.js there.
import { expect, test } from 'claude-code/testing'

import { bench } from './engine/bench'
import { faults, loopCases } from './engine/loop-cases'
import { standIn } from './engine/stand-in'
import type { StandIn } from './engine/stand-in'
import { failures, patience } from './engine/suite'
import type { Heard } from './engine/suite'

async function rig(breakIt?: (s: StandIn) => void) {
  const heard: Heard[] = []
  const s = standIn({ heard, loop: bench((_, h) => void heard.push(h)) })
  breakIt?.(s)
  await s.load()
  return s.rig
}

test('the stand-in engine passes every check for the loop', { timeoutMs: 60_000 }, async () => {
  const failed = await failures(loopCases, () => rig())
  expect(failed).toEqual(Object.fromEntries(loopCases.map(c => [c.id, null])))
})

test('each check for the loop fails on an engine that breaks what it is about', { timeoutMs: 60_000 }, async () => {
  expect(Object.keys(faults).sort()).toEqual(loopCases.map(c => c.id).sort())
  const { ms } = patience
  patience.ms = 1500
  const failed = await failures(loopCases, c => rig(faults[c.id])).finally(() => (patience.ms = ms))
  // `Error: ...` is a check's own word; any other error would be the check itself that broke
  for (const c of loopCases) expect(`${c.id}: ${failed[c.id]}`).toMatch(/^[a-z-]+: Error: /)
})
