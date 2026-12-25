// The recorded states of a factory that the loop plans on in tests/factory-loop-opencode-plan.test.js, once through
// each engine's adapter:
//
// - the moments of the event log in tests/fixtures/factory-events-replay: half an hour in which a real loop took
//   four issues from the queue to the merge, and three came back from the owner. One moment a second after each
//   change of an issue's state, and one just before each agent started, with its slot ready for it: the log of then
//   says that in no row of its own, so it gets one here.
// - the states in tests/fixtures/factory-state: issues at every stage, stuck, parked, waiting, and with a claim that
//   lapsed.
//
// Each becomes what the stand-in programs of ../world.ts answer: the event log up to then, the issues and their
// labels, the pull requests, and the slots that the issues at work hold.
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

import { DEVICE, REPO } from '../world'
import type { Given } from '../world'

export type Recorded = { name: string; at: string; given: Given }

type Row = { ts: string; device: string; state: string; issue: number | null; branch: string | null; pr: number | null; head: string | null; note: string | null; actor: string }
type Json = any

// the names in the recordings, as the world here has them
const RENAMED: [string, string][] = [['coder-dev-system-testbed-loop', DEVICE], ['cbundy/dev-system-scratch', REPO], ['"dev-a"', `"${DEVICE}"`]]
const read = (file: string): Json[] =>
  RENAMED.reduce((text, [from, to]) => text.replaceAll(from, to), readFileSync(file, 'utf8')).split(/\n(?=\{)/).filter(l => l.trim() !== '').map(l => JSON.parse(l))

const csv = (rows: Row[]): string => {
  const columns = ['ts', 'state', 'issue', 'run_id', 'branch', 'pr', 'head', 'note', 'actor', 'device'] as const
  const cell = (v: unknown) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v))
  return [columns.join(','), ...rows.map(r => columns.map(c => cell((r as Json)[c])).join(','))].join('\n') + '\n'
}

const field = (note: string | null, name: string): string | undefined => new RegExp(`(?:^| )${name}=(\\S+)`).exec(note ?? '')?.[1]

// the states that keep a slot
const AT_WORK = ['designing', 'building', 'reviewing', 'fixing'].map(s => `factory:${s}`)

// givenAt: what the world says when the log ends at this row.
function givenAt(rows: Row[], at: string, last?: Json): Given {
  const issues: NonNullable<Given['issues']> = {}
  const prs = new Map<number, NonNullable<Given['prs']>[number]>()
  const states = new Map<number, string>()
  for (const r of rows) {
    if (r.issue === null) continue
    if (r.state === 'ready') states.set(r.issue, 'ready')
    if (r.state === 'closed') states.set(r.issue, 'closed')
    if (r.state === 'claimed' && !states.get(r.issue)?.startsWith('factory:')) states.set(r.issue, 'factory:designing')
    if (r.state === 'transition') states.set(r.issue, field(r.note, 'to') === 'closed' ? 'closed' : `factory:${field(r.note, 'to')}`)
    if (r.pr !== null && r.head !== null && r.branch !== null) prs.set(r.pr, { number: r.pr, branch: r.branch, head: r.head, title: `Work on #${r.issue}`, body: `Closes #${r.issue}`, isMerged: r.state === 'merged' || prs.get(r.pr)?.isMerged === true })
  }
  for (const [issue, state] of states) issues[issue] = { title: `The work of #${issue}`, isClosed: state === 'closed', labels: state === 'closed' ? [] : [state] }
  // those that the log says nothing of
  for (const { issue, state, github } of last?.repos.find((x: Json) => x.repo === REPO)?.issues ?? []) issues[issue] ??= { title: `The work of #${issue}`, labels: github?.labels ?? [`factory:${state}`] }
  const live = [...states].filter(([, state]) => state !== 'closed' && state !== 'ready')
  const since = (issue: number) => rows.findLast(r => r.issue === issue && r.state === 'transition')?.ts ?? at
  return {
    queue: [...states].filter(([, state]) => state === 'ready').map(([issue]) => issue),
    issues,
    prs: [...prs.values()],
    leases: live.filter(([, state]) => AT_WORK.includes(state)).flatMap(([issue]) => {
      const last = rows.findLast(r => r.issue === issue && r.state === 'transition')
      return last === undefined ? [] : [{ holder: `factory-loop:${issue}:${field(last.note, 'life')}`, at: last.ts }]
    }),
    events: csv(rows),
    factoryState: last ?? {
      at,
      repos: [{ repo: REPO, coverage: { events: rows.length }, issues: live.map(([issue, state]) => ({ issue, state: state.slice('factory:'.length), step: null, attempt: null, life: null, why: null, state_since: since(issue), question: null, lease: null, minutes_in_state: 0, holder: DEVICE, pr: null, stuck: null, source: 'event', flags: [] })), recent: [] }],
    },
    config: { eventsSource: 'old' },
  }
}

const FIXTURES = path.join(import.meta.dirname, '..', '..', '..', '..', 'tests', 'fixtures')
const later = (ts: string) => new Date(Date.parse(ts) + 1_000).toISOString()

function fromLog(): Recorded[] {
  const rows: Row[] = read(path.join(FIXTURES, 'factory-events-replay', 'old-rows.jsonl')).map(({ ts, device, raw }) => ({ ...raw, ts, device }))
  // the log counts in whole seconds: two changes in one are one moment
  const changes = [...new Set(rows.filter(r => r.state === 'transition' || r.state === 'ready').map(r => r.ts))]
  const starts = rows.filter(r => r.state === 'loop' && field(r.note, 'kind') === 'agent-step' && field(r.note, 'status') === 'running')
  return [
    ...changes.map(ts => ({ name: `the log at ${ts}`, at: later(ts), given: givenAt(rows.filter(r => r.ts <= ts), later(ts)) })),
    ...starts.map(start => {
      const key = field(start.note, 'key') ?? ''
      const ms = Date.parse(start.ts) - 1_000
      const ready: Row = { ...start, ts: new Date(ms).toISOString(), note: `kind=slot key=${key.replace(/[^/]+\/a(\d+)$/, 'prepare/a$1')} status=done attempts=1 class=free rule=S2 started=${ms} ended=${ms}` }
      return { name: `the log before ${key}`, at: start.ts, given: givenAt([...rows.filter(r => r.ts < start.ts), ready], start.ts) }
    }),
  ]
}

// noteOf: a change of an issue's state as the old log words it, from the fields that the fixture has.
function noteOf(d: Json): string {
  const ms = (t: string) => Date.parse(t)
  const or = (v: unknown) => (v === null || v === undefined ? 'none' : String(v).replaceAll('%', '%25').replaceAll(' ', '%20'))
  return `row=${d.from_state === null ? 'S0' : 'T1'} life=${d.life} seq=${d.seq + 1} from=${or(d.from_state)} to=${d.to_state} seqAt=${ms(d.seq_at)} since=${ms(d.state_since)} resumeTo=none step=${or(d.step)} attempt=${d.attempt ?? 1} cut=no triages=0 fixes=0 round=0 why=${or(d.why)} approvedPatch=none prClosedAt=none lives=1 via=none brief=none question=${or(d.question)} notes=none`
}
const OLD_NAME: Record<string, string> = { claim_renewed: 'renewed' }

function fromFixtures(): Recorded[] {
  const dir = path.join(FIXTURES, 'factory-state')
  return readdirSync(dir).filter(f => f.endsWith('.input.json')).sort().map(file => {
    const [input] = read(path.join(dir, file))
    const [state] = read(path.join(dir, file.replace('.input.', '.expected.')))
    const rows: Row[] = input.events
      .filter((e: Json) => e.repo === REPO)
      .map((e: Json) => ({ ts: e.ts, device: e.device, state: OLD_NAME[e.type] ?? e.type, issue: e.issue, branch: e.data.branch ?? null, pr: e.data.pr ?? null, head: e.data.pr === undefined ? null : String(e.data.pr).padStart(40, 'a'), note: e.type === 'transition' ? noteOf(e.data) : e.data.lease_minutes === undefined ? null : `lease: ${e.data.lease_minutes}`, actor: 'agent' }))
      .sort((a: Row, b: Row) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0))
    return { name: `the fixture ${file.replace('.input.json', '')}`, at: input.at, given: givenAt(rows, input.at, state) }
  })
}

export const recorded = (): Recorded[] => [...fromLog(), ...fromFixtures()]
