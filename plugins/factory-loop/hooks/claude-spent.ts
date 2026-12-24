// What Claude Code's agents and main conversation used (host.ts `spent`): read from the transcripts
// it keeps on disk and priced at Anthropic's public prices (v2/prices.ts). hooks/claude.ts hands it to
// the loop; nothing else imports this or the three readers below it.
import type { Host, TokenReading } from './host'
import { newSessionTokenState, readSessionTokens } from './session-tokens'
import { NO_TOKENS } from './tokens'
import { readStepTokens } from './v2/step-tokens'
import { readWakeCost } from './wake-cost'

// the main conversation's transcript, read this far; a new process starts over
const main = newSessionTokenState(-1)

// forgetMain: start over as a new process would (for tests).
export function forgetMain(): void {
  main.state = null
  main.cutoffMs = -1
}

// noThrow: a reading that threw, as one that says why.
const noThrow = (read: Promise<TokenReading>): Promise<TokenReading> =>
  read.catch(err => ({ fields: NO_TOKENS, problem: `transcript unreadable: ${err instanceof Error ? err.message : String(err)}` }))

// spentIn: the readings of the transcripts under Claude Code's config folder.
export function spentIn(configDir: () => Promise<string>): Host['spent'] {
  return {
    byAgent: (agentId, at, via) => noThrow(configDir().then(dir => readStepTokens(via, via.run, { configDir: dir, sessionCwd: at.cwd, session: at.session, agentId }))),
    sinceLast: (at, time, via) =>
      noThrow(
        configDir().then(async dir => {
          if (main.cutoffMs < 0) main.cutoffMs = time.since
          const read = await readSessionTokens(via.run, main, { configDir: dir, sessionCwd: at.cwd, session: at.session }, time.now)
          if (read.tokens === null) return { fields: NO_TOKENS, problem: read.problem }
          const { input, output, cacheRead, cacheCreation } = read.tokens
          const fields = { input_tokens: input, output_tokens: output, cache_read_tokens: cacheRead, cache_creation_tokens: cacheCreation, model: null, cost_usd: read.cost }
          return { fields, problem: read.unpriced === undefined ? read.problem : `unpriced model ${read.unpriced.join(', ')}` }
        }),
      ),
    between: (at, time, via) =>
      noThrow(
        configDir().then(async dir => {
          const { cost, problem } = await readWakeCost(via.run, { configDir: dir, sessionCwd: at.cwd, session: at.session }, time.from, time.to)
          return { fields: { ...NO_TOKENS, cost_usd: cost }, problem }
        }),
      ),
  }
}
