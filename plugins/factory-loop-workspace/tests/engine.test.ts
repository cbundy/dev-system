// The engine checks for the companion's rules (engine/rules-cases.ts): on the stand-in engine, where
// each fails once the one thing it is about is broken, and on Claude Code, with the plugin as it is
// loaded there. On OpenCode: tests/engine-checks-opencode.test.js at the repository's root.
import { expect, test } from 'claude-code/testing'

import { companionOf } from '../hooks/register'
import { RULES_NOT_RUN, claude } from './engine/claude'
import { faults, rulesCases } from './engine/rules-cases'
import { standIn } from './engine/stand-in'
import type { StandIn } from './engine/stand-in'
import { failures, patience, report, split } from './engine/suite'

async function rig(breakIt?: (s: StandIn) => void) {
  const s = standIn({ companion: companionOf('The stand-in') })
  breakIt?.(s)
  await s.load()
  return s.rig
}

test('the rules hold on the stand-in engine', { timeoutMs: 60_000 }, async () => {
  const failed = await failures(rulesCases, () => rig())
  expect(failed).toEqual(Object.fromEntries(rulesCases.map(c => [c.id, null])))
})

test('each check of a rule fails on an engine that breaks what it is about', { timeoutMs: 60_000 }, async () => {
  expect(Object.keys(faults).sort()).toEqual(rulesCases.map(c => c.id).sort())
  const { ms } = patience
  patience.ms = 1500
  const failed = await failures(rulesCases, c => rig(faults[c.id])).finally(() => (patience.ms = ms))
  // `Error: ...` is a check's own word; any other error would be the check itself that broke
  for (const c of rulesCases) expect(`${c.id}: ${failed[c.id]}`).toMatch(/^[a-z-]+: Error: /)
})

const { run, named } = split(rulesCases, RULES_NOT_RUN)

for (const c of run) {
  test(`Claude Code: ${c.id}: ${c.what}`, { timeoutMs: 60_000 }, async ($, on) => {
    const e = claude($, on)
    await $.session.start({ cwd: e.main, surface: null, isInteractive: false })
    await c.run(e)
  })
}

test('Claude Code: the checks that do not run are named', () => {
  report('Claude Code', 'the slot rules', run.length, named)
})
