// What the factory's sessions used (host.ts `spent`, and the cost of `session.usage`), as OpenCode counts it.
// OpenCode keeps each session's tokens and its cost in dollars, so nothing is read from disk and no price
// table is needed: the cost is what the provider says it charged, else the price in OpenCode's model list.
//
// OpenCode adds nothing for a call to a model it has no price for, for an answer that came without token
// counts, or for a call that was cut off. Each may have cost something, so a cost with one in it is not known.
import type { Host, TokenFields, TokenReading } from '../factory-loop/hooks/host'
import { nameOf } from './models'
import type { ModelRef, Pricing } from './models'

// Usage: OpenCode's own shape (TokenUsage.Info in @opencode/schema 2.6.7).
export type Usage = { input: number; output: number; reasoning: number; cache: { read: number; write: number } }

// UsedSession, UsedMessage: what is read here of a session (`GET /api/session/<id>`) and of one of its
// messages. time: milliseconds since the epoch, firstToken when the model began to answer; cost and tokens:
// on an answer of the model that OpenCode counted.
export type UsedSession = { id: string; model?: ModelRef; cost: number; tokens: Usage }
export type UsedMessage = { time: { created: number; firstToken?: number }; model?: ModelRef; cost?: number; tokens?: Usage; error?: { type: string } }

// SessionReads: the calls of OpenCode's that this needs. children: every session with that parent;
// messages: every message of the session, however many pages OpenCode gives them in; pricing: as
// OpenCodeModels has it (models.ts), from the list as it is now.
export type SessionReads = {
  get: (id: string) => Promise<UsedSession>
  children: (id: string) => Promise<readonly UsedSession[]>
  messages: (id: string) => Promise<readonly UsedMessage[]>
  pricing: (model: ModelRef) => Promise<Pricing>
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

const sum = (calls: readonly UsedMessage[]): Part =>
  calls.reduce<Part>((all, m) => combine(all, { cost: m.cost ?? 0, tokens: m.tokens ?? NOTHING.tokens }), NOTHING)

const isNothing = (t: Usage) => t.input + t.output + t.reasoning + t.cache.read + t.cache.write === 0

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

const noThrow = (read: Promise<TokenReading>): Promise<TokenReading> =>
  read.catch(err => ({ fields: UNKNOWN, problem: `OpenCode did not say what was used: ${err instanceof Error ? err.message : String(err)}` }))

// unpriced: names the models in this work, sessions or calls, that OpenCode could not price; null: none. A
// session's cost is one sum over all its calls, so with such a model it is not known, whatever it says. A
// model that the list says nothing about was counted at the price it had, unless that came to nothing.
async function unpriced(io: SessionReads, work: readonly (Pick<UsedMessage, 'model' | 'cost' | 'tokens'> & { time?: UsedMessage['time'] })[]): Promise<string | null> {
  const names = new Set<string>()
  for (const { model, cost, tokens, time } of work) {
    if (model === undefined || tokens === undefined) continue
    const price = await io.pricing(model)
    if (isNothing(tokens)) {
      if (cost === 0 && price !== 'free' && time?.firstToken !== undefined) names.add(`${nameOf(model)} (its provider gives no token counts)`)
    } else if (price === 'none' || (price === null && cost === 0)) names.add(nameOf(model))
  }
  return names.size === 0 ? null : `unpriced model ${[...names].join(', ')}`
}

// cutOff: says how many of the calls ended before the provider told what they used: the loop or a person
// stopped the agent, or the connection or the server went away. A call that the provider refused has no
// figures either, and cost nothing. One that was stopped while its command ran has them. null: none.
function cutOff(calls: readonly UsedMessage[]): string | null {
  const n = calls.filter(m => m.cost === undefined && (m.time.firstToken !== undefined || m.error?.type === 'aborted')).length
  return n === 0 ? null : `${n === 1 ? '1 call' : `${n} calls`} cut off before OpenCode counted what was used, which the budget leaves out too`
}

// told: the reading, given what may be wrong with it. The tokens stay as OpenCode counted them, where it
// counted any.
function told(fields: TokenFields, ...problems: (string | null)[]): TokenReading {
  const problem = problems.filter(p => p !== null).join('; ')
  if (problem === '') return { fields, problem: null }
  const isCounted = fields.input_tokens !== 0 || fields.output_tokens !== 0
  return { fields: { ...(isCounted ? fields : UNKNOWN), model: fields.model, cost_usd: null }, problem: `${problem}; OpenCode counted $${fields.cost_usd}` }
}

// known: a session as OpenCode gave it, with the model it runs on. One that was started without naming a
// model runs on its folder's default, and only its answers say which that is.
async function known(io: SessionReads, s: UsedSession): Promise<UsedSession> {
  if (!Number.isFinite(s.cost)) throw new Error(`session ${s.id} has no cost`)
  if (s.model !== undefined || isNothing(s.tokens)) return s
  return { ...s, model: (await io.messages(s.id)).filter(m => m.model !== undefined).at(-1)?.model }
}

// family: a session and every session under it. An OpenCode session's own figures leave its helpers' out.
async function family(io: SessionReads, id: string): Promise<UsedSession[]> {
  const all = [await known(io, await io.get(id))]
  const seen = new Set([id])
  for (let i = 0; i < all.length; i++) {
    for (const child of await io.children((all[i] as UsedSession).id)) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      all.push(await known(io, child))
    }
  }
  return all
}

// costOf: what the sessions and every session under them cost, for `session.usage`. Given each session the
// factory started, and the main one, it only goes up, also across a restart of the server, which keeps its
// sessions; so the loop's session id must then stay the same too, or the budget counts it twice
// (../factory-loop/hooks/spend.ts).
//
// It rejects when a model in it could not be priced, since the budget would never fill up; the loop then
// starts no new work. A call that was cut off is only left out, and the reading of its agent says so (cutOff):
// it is one call each time, where holding new work after every stopped agent would stop the factory for good.
export async function costOf(io: SessionReads, ids: readonly string[]): Promise<number> {
  const sessions = new Map<string, UsedSession>()
  for (const id of ids) for (const s of await family(io, id)) sessions.set(s.id, s)
  const all = [...sessions.values()]
  // where nothing was counted, only the answers say whether there was something to count
  const answers = await Promise.all(all.filter(s => isNothing(s.tokens)).map(s => io.messages(s.id)))
  const problem = await unpriced(io, [...all, ...answers.flat()])
  if (problem !== null) throw new Error(problem)
  return micros(all.reduce((cost, s) => cost + s.cost, 0))
}

// spentOn: the loop's three readings. The agent's id and the main conversation's are session ids.
export function spentOn(io: SessionReads): Host['spent'] {
  // the main session's figures at the last sinceLast; the first takes off what was used before its time
  let last: { session: string; total: Part } | null = null
  const inWindow = async (id: string, from: number, to: number) => (await io.messages(id)).filter(m => m.time.created >= from && m.time.created <= to)
  return {
    byAgent: agentId =>
      noThrow(
        family(io, agentId).then(async all => {
          const total = all.reduce<Part>((so, s) => combine(so, s), NOTHING)
          const calls = (await Promise.all(all.map(s => io.messages(s.id)))).flat()
          return told(fieldsOf(total, all[0]?.model), await unpriced(io, calls), cutOff(calls))
        }),
      ),
    // read every minute, so without the messages: it does not see a call that was cut off or came without counts
    sinceLast: (at, time) =>
      noThrow(
        io.get(at.session).then(async got => {
          const s = await known(io, got)
          const before = last !== null && last.session === s.id ? last.total : sum(await inWindow(s.id, 0, time.since - 1))
          last = { session: s.id, total: { cost: s.cost, tokens: s.tokens } }
          const used = combine(s, before, -1)
          return told(fieldsOf(used, undefined), await unpriced(io, [{ ...used, model: s.model }]))
        }),
      ),
    between: (at, time) => noThrow(inWindow(at.session, time.from, time.to).then(async calls => told(fieldsOf(sum(calls), undefined), await unpriced(io, calls), cutOff(calls)))),
  }
}
