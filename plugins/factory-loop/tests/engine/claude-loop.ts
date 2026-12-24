// The engine checks for the loop on the Claude Code adapter. tests/engine-checks-claude.test.js at the
// repository's root runs this as a test file of a copy of the plugin, whose loop is the bench
// (far-bench.ts).
import { test } from 'claude-code/testing'

import { LOOP_NOT_RUN, claude } from './claude.ts'
import { loopCases } from './loop-cases.ts'
import { patience, report, split } from './suite.ts'

// shorter than elsewhere: the cases run one after another here, and the test that runs this file stops it
// after a while. If the adapter breaks so that every case waits in vain, each must still get to say so
patience.ms = 10_000

const { run, named } = split(loopCases, LOOP_NOT_RUN)

for (const c of run) {
  test(`${c.id}: ${c.what}`, { timeoutMs: 60_000 }, async ($, on) => {
    const e = claude($, on)
    await $.session.start({ cwd: e.main, surface: null, isInteractive: false })
    await c.run(e)
  })
}

test('the checks that do not run are named', () => {
  report('Claude Code', 'the loop', run.length, named)
})
