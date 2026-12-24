// What the factory's sessions used (host.ts `spent`, and the cost of `session.usage`), as OpenCode counts it.
// OpenCode keeps each session's tokens and its cost in dollars, so nothing is read from disk and no price
// table is needed: the cost is what the provider says it charged, else the price in OpenCode's model list.
import type { Host, TokenFields, TokenReading } from '../factory-loop/hooks/host'
import { nameOf } from './models'
import type { ModelRef } from './models'

// Usage: OpenCode's own shape (TokenUsage.Info in @opencode/schema 2.6.7).
export type Usage = { input: number; output: number; reasoning: number; cache: { read: number; write: number } }

// UsedSession, UsedMessage: what is read here of a session (`GET /api/session/<id>`) and of one of its
// messages. time.created: milliseconds since the epoch; cost and tokens: on an answer of the model.
export type UsedSession = { id: string; model?: ModelRef; cost: number; tokens: Usage }
export type UsedMessage = { time: { created: number }; cost?: number; tokens?: Usage }

// SessionReads: the calls of OpenCode's that this needs. children: every session with that parent;
// messages: every message of the session, however many pages OpenCode gives them in.
export type SessionReads = {
  get: (id: string) => Promise<UsedSession>
  children: (id: string) => Promise<readonly UsedSession[]>
  messages: (id: string) => Promise<readonly UsedMessage[]>
}

type Part = { cost: number; tokens: Usage }

const NOTHING: Part = { cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }

// combine: b's figures added to a's, or taken from them (sign -1).
const combine = (a: Part, b: Part, sign: 1 | -1 = 1): Part => ({
  cost: a.cost + sign * b.cost,
  tokens: {
    input: a.tokens.input + sign * b.tokens.input,
    output: a.tokens.output + sign * b.tokens.output,
    reasoning: a.tokens.reasoning + sign * b.tokens.reasoning,
    cache: { read: a.tokens.cache.read + sign * b.tokens.cache.read, write: a.tokens.cache.write + sign * b.tokens.cache.write },
  },
})

const micros = (usd: number) => Math.round(usd * 1e6) / 1e6

// fieldsOf: the events' names for it. Thinking is billed as output and counted there, as Claude Code does.
const fieldsOf = (p: Part, model: ModelRef | undefined): TokenFields => ({
  input_tokens: p.tokens.input,
  output_tokens: p.tokens.output + p.tokens.reasoning,
  cache_read_tokens: p.tokens.cache.read,
  cache_creation_tokens: p.tokens.cache.write,
  model: model === undefined ? null : nameOf(model),
  cost_usd: micros(p.cost),
})

const UNKNOWN: TokenFields = { input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_creation_tokens: null, model: null, cost_usd: null }

const reading = (read: Promise<TokenFields>): Promise<TokenReading> =>
  read.then(
    fields => ({ fields, problem: null }),
    err => ({ fields: UNKNOWN, problem: `OpenCode did not say what was used: ${err instanceof Error ? err.message : String(err)}` }),
  )

// family: a session and every session under it. An OpenCode session's own figures leave its helpers' out.
async function family(io: Pick<SessionReads, 'get' | 'children'>, id: string): Promise<UsedSession[]> {
  const all = [await io.get(id)]
  const seen = new Set([id])
  for (let i = 0; i < all.length; i++) {
    for (const child of await io.children((all[i] as UsedSession).id)) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      all.push(child)
    }
  }
  return all
}

// costOf: what the sessions and every session under them cost, for `session.usage`. Given each session the
// factory started, and the main one, it only goes up, also across a restart of the server, which keeps its
// sessions; so the loop's session id must then stay the same too, or the budget counts it twice
// (../factory-loop/hooks/spend.ts).
export async function costOf(io: Pick<SessionReads, 'get' | 'children'>, ids: readonly string[]): Promise<number> {
  const cost = new Map<string, number>()
  for (const id of ids) for (const s of await family(io, id)) cost.set(s.id, s.cost)
  return micros([...cost.values()].reduce((sum, c) => sum + c, 0))
}

// spentOn: the loop's three readings. The agent's id and the main conversation's are session ids.
export function spentOn(io: SessionReads): Host['spent'] {
  // the main session's figures at the last sinceLast; the first takes off what was used before its time
  let last: { session: string; total: Part } | null = null
  const inWindow = async (id: string, from: number, to: number): Promise<Part> =>
    (await io.messages(id))
      .filter(m => m.time.created >= from && m.time.created <= to)
      .reduce<Part>((sum, m) => combine(sum, { cost: m.cost ?? 0, tokens: m.tokens ?? NOTHING.tokens }), NOTHING)
  return {
    byAgent: agentId =>
      reading(
        family(io, agentId).then(all => {
          const total = all.reduce<Part>((sum, s) => combine(sum, s), NOTHING)
          return fieldsOf(total, all[0]?.model)
        }),
      ),
    sinceLast: (at, time) =>
      reading(
        io.get(at.session).then(async s => {
          const before = last !== null && last.session === s.id ? last.total : await inWindow(s.id, 0, time.since - 1)
          last = { session: s.id, total: { cost: s.cost, tokens: s.tokens } }
          return fieldsOf(combine(s, before, -1), undefined)
        }),
      ),
    between: (at, time) => reading(inWindow(at.session, time.from, time.to).then(p => fieldsOf(p, undefined))),
  }
}
