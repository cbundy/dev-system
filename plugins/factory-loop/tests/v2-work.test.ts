// The designer's, the builder's and the fixer's steps (docs/factory-loop/v2/SPEC.md 4.2, 5.1, 7.1,
// 8.1, 8.7, 9.7, 10.2 to 10.5, 10.8): their answer contracts (contracts-work.mjs), their prompts
// (prompts-work.ts), how each step runs and reads its answer (steps-work.ts, through the generic
// agent-step executor with the real step modules and contracts), and the designer's plan side
// (rules-work.ts, through planV2): the brief posted before the step is ok, the question parked, the
// split's children made in their order before the step is not-ok. Keys are found by the key codec
// (keys.ts), never as literals.
import { describe, expect, test } from 'claude-code/testing'

import { ctxOf } from '../hooks/act'
import type { ActEnv } from '../hooks/act'
import { CLAUDE_MODELS } from '../hooks/claude-models'
import { jobPathOf, parseJob } from '../hooks/contract.mjs'
import type { ActIo, SpawnInput } from '../hooks/exec'
import { start } from '../hooks/ledger'
import type { Runtime } from '../hooks/observe'
import type { Action, LedgerEntry, PlanResult, State } from '../hooks/types'
import { commentBody } from '../hooks/v2/act-state'
import { CONTRACTS, rolloutOf, rolloutReasonOf } from '../hooks/v2/contracts-work.mjs'
import { renderQuestion } from '../hooks/v2/question.mjs'
import { decisionFallback } from '../hooks/v2/split-decision.mjs'
import { designOf, legacyDecision } from '../hooks/v2/rules-work'
import { childKey, entryKey, lifeOf, prepareKey, reviewKey, stepKey, transitionKey, upstreamKey, upstreamMarker } from '../hooks/v2/keys'
import { emptyV2State } from '../hooks/v2/observe'
import { planV2 } from '../hooks/v2/plan'
import { COMMAND_RULE, FOREGROUND_RULE, TEST_POLICY, buildPrompt, checkId, checkIdsOf, checkNote, designPrompt, fixPrompt, neutralBody } from '../hooks/v2/prompts-work'
import type { FixInput, WorkInput } from '../hooks/v2/prompts-work'
import { fixWhyOf } from '../hooks/v2/rules-agent'
import { stepAnswerPath, stepAnswered, stepExecutor, stepRecorded } from '../hooks/v2/steps'
import { designResult, errorFindings, routedModel } from '../hooks/v2/steps-work'
import { madeRecord } from '../hooks/v2/table'
import { SLOT_STATES } from '../hooks/v2/types'
import type { AgentStep, IssueRecord, IssueState, Lease, StepResult, V2State } from '../hooks/v2/types'
import { DEVICE, MIN, NOW, PLUGIN_ROOT, config, entry, issue, state as baseState } from './fixtures'
import { LOOP_DIR, REPO, TOOLS } from './host'

const HOUR = 60 * MIN
const CFG = config({ mode: 'act', maxInFlightIssues: 3 })
const LIFE = lifeOf(NOW - 2 * HOUR)
const SHA = (c: string) => c.repeat(40).slice(0, 40)
const BRIEF_URL = (n: number) => `https://github.com/${REPO}/issues/${n}#issuecomment-${1000 + n}`
const BIN = `${PLUGIN_ROOT}/bin/factory-answer`
const BRIEF = ['## Design brief (designer, 2026-10-13)', '', '## Acceptance criteria', '- it works', '', '## Observability', 'none - no new decision', '', '## Compatibility', 'none - no schema, event or reader change', '', '## Rollout', 'merge - a self-contained change', ''].join('\n')

// --- worlds, as v2-state.test.ts builds them ------------------------------------------------------------

function rec(n: number, over: Partial<IssueRecord> = {}): IssueRecord {
  return { ...madeRecord({ issue: n, life: LIFE, branch: `issue-${n}`, pr: null, others: [] }, NOW - 30 * MIN), seq: 3, seqAt: NOW - 20 * MIN, state: 'building', step: 'build', since: NOW - 20 * MIN, ...over }
}

const SLOT = (n: number) => `/slots/${n}`
const leaseFor = (r: Pick<IssueRecord, 'issue' | 'life'>): Lease => ({ path: SLOT(r.issue), lease: `L${r.issue}`, holder: `factory-loop:${r.issue}:${r.life}`, issue: r.issue, life: r.life, status: 'leased', busy: false })
const OK = { ok: true, at: NOW }

function world(records: IssueRecord[], over: Partial<State> = {}, v2: Partial<V2State> = {}): State {
  const s = baseState(over)
  return { ...s, v2: { ...emptyV2State(NOW, records), sources: { store: OK, leases: OK, prs: OK, interventions: OK, comments: OK, dualWrite: OK }, leases: records.filter(r => SLOT_STATES.includes(r.state)).map(leaseFor), ...v2 } }
}

const withLedger = (s: State, extra: LedgerEntry[]): State => ({ ...s, ledger: [...s.ledger, ...extra] })
const plan = (s: State): PlanResult => planV2(s, CFG)
const of = (r: PlanResult, n: number): Action[] => r.actions.filter(a => a.issue === n && a.kind !== 'title')
const said = (r: PlanResult, n: number) => r.skipped.filter(s => s.issue === n).map(s => s.why)
const transitionOf = (r: PlanResult, n: number) => r.actions.find((a): a is Extract<Action, { kind: 'transition' }> => a.kind === 'transition' && a.issue === n)

function done(key: string, kind: LedgerEntry['kind'], over: Partial<LedgerEntry> = {}): LedgerEntry {
  return entry(key, kind, { startedAt: NOW - 3 * MIN, endedAt: NOW - 2 * MIN, ...over })
}

function stepDone(r: IssueRecord, step: AgentStep, result: Partial<StepResult>, over: Partial<LedgerEntry> = {}): LedgerEntry {
  const full: StepResult = { event: 'ok', reason: null, why: null, head: null, choice: null, data: null, ...result }
  return done(stepKey(r, step, r.attempt), 'agent-step', { issue: r.issue, class: step === 'design' || step === 'build' ? 'develop' : 'drive', step, agentId: 'agent-1', outcome: { kind: 'step', step, result: full }, ...over })
}

// --- the contracts (8.1, 8.7, 9.7) ---------------------------------------------------------------------------

const check = (name: 'design-v2' | 'build' | 'fix', input: unknown, data?: Record<string, unknown>) =>
  CONTRACTS[name].check(input, { contract: name, purpose: null, repo: REPO, issue: 300, branch: 'issue-300', ...(data === undefined ? {} : { data }) })
const problems = (name: 'design-v2' | 'build' | 'fix', input: unknown, data?: Record<string, unknown>) => {
  const c = check(name, input, data)
  return c.ok ? [] : c.problems
}

const FALLBACK = 'This issue was split from #300 and carries an open owner decision. The split did not word it: read the issue, answer in a comment, then resume it.'
const REASONS = { why_split: 'It spans the loop and the image', why_count: 'Two: one per side', why_parts: 'The image ships on its own', why_order: 'The image waits on the loop' }

describe('the design-v2 contract (8.7)', () => {
  test('a brief with its heading and a Rollout fabriek-rollout reads is taken whole; a question and a split too', () => {
    expect(check('design-v2', { kind: 'brief', brief: BRIEF })).toEqual({ ok: true, outcome: { kind: 'brief', brief: BRIEF.trim(), question: null, reasons: null, children: [] } })
    expect(check('design-v2', { kind: 'question', question: 'Which API?', brief: null })).toEqual({ ok: true, outcome: { kind: 'question', brief: null, question: 'Which API?', reasons: null, children: [] } })
    const children = [
      { key: 'a', title: 'Part one', why: 'The loop side', body: BRIEF, blockedBy: [], ready: true },
      { key: 'b', title: 'Part two', why: 'The image side', body: BRIEF, blockedBy: ['a'], ready: false },
    ]
    // texts are kept trimmed
    expect(check('design-v2', { kind: 'split', brief: 'the plan', reasons: { ...REASONS, why_count: '  Two: one per side  ' }, children })).toEqual({
      ok: true,
      outcome: { kind: 'split', brief: 'the plan', question: null, reasons: REASONS, children: children.map(c => ({ ...c, body: c.body.trim(), decision: c.ready ? null : FALLBACK })) },
    })
  })

  test('a not-ready child carries a decision, checked as a question answer is and rendered; a ready child takes none', () => {
    const ready = { key: 'a', title: 'Part one', why: 'The loop side', body: BRIEF, blockedBy: [], ready: true }
    const waits = (decision?: unknown) => ({ key: 'b', title: 'Part two', why: 'The image side', body: BRIEF, blockedBy: ['a'], ready: false, ...(decision === undefined ? {} : { decision }) })
    const split = (...children: unknown[]) => ({ kind: 'split', brief: 'p', reasons: REASONS, children })
    const decision = { question: 'Which API shape?', context: 'Two callers differ.', options: [{ key: 'A', title: 'One call' }, { key: 'B', title: 'Two calls', detail: 'More round trips.' }], recommendation: { key: 'A', reason: 'Simpler.' } }
    const out = check('design-v2', split(ready, waits(decision)))
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.outcome.children[0]?.decision).toBeNull()
    expect(out.outcome.children[1]?.decision).toBe(renderQuestion({ question: 'Which API shape?', context: 'Two callers differ.', options: [{ key: 'A', title: 'One call', detail: null }, { key: 'B', title: 'Two calls', detail: 'More round trips.' }], recommendation: { key: 'A', reason: 'Simpler.' } }))
    expect(out.outcome.children[1]?.decision).toContain('- [ ] **B** - Two calls')
    // the checked parts ride with the child: the sentence as given, absent details null
    expect(out.outcome.children[0]).not.toHaveProperty('decisionParts')
    expect(out.outcome.children[1]?.decisionParts).toEqual({ decision: 'Which API shape?', context: 'Two callers differ.', options: [{ key: 'A', title: 'One call', detail: null }, { key: 'B', title: 'Two calls', detail: 'More round trips.' }], recommended: 'A', recommendation: 'Simpler.' })
    // a bare question is the decision alone
    const bare = check('design-v2', split(ready, waits({ question: 'Which API shape?' })))
    if (bare.ok) expect(bare.outcome.children[1]?.decision).toBe('Which API shape?')
    expect(bare.ok).toBe(true)
    // refused: on a ready child, a bad option key, a rendered text over 2 000 characters, a stray, no question
    expect(problems('design-v2', split({ ...ready, decision }, waits()))).toEqual(['children[0] (a).decision must be absent or null on a child that is ready: only a child with ready false carries an open owner decision'])
    expect(problems('design-v2', split(ready, waits({ question: 'q', options: [{ key: 'Z', title: 'x' }, { key: 'B', title: 'y' }] })))).toEqual(['children[1] (b).decision.options[0].key "Z" is not one of A, B, C, D, E, F'])
    expect(problems('design-v2', split(ready, waits({ question: 'q', context: 'c'.repeat(700), options: [{ key: 'A', title: 'x', detail: 'd'.repeat(300) }, { key: 'B', title: 'y', detail: 'd'.repeat(300) }, { key: 'C', title: 'z', detail: 'd'.repeat(300) }, { key: 'D', title: 'w', detail: 'd'.repeat(300) }, { key: 'E', title: 'v', detail: 'd'.repeat(300) }] })))).toEqual([expect.stringMatching(/^children\[1\] \(b\)\.decision\.question comes to \d+ characters once rendered/)])
    expect(problems('design-v2', split(ready, waits({ question: 'q', extra: 1 })))).toEqual(['children[1] (b).decision.extra is not a field of a decision (only question, context, options, recommendation)'])
    expect(problems('design-v2', split(ready, waits({ context: 'no question' })))).toEqual(['children[1] (b).decision.question is required: the decision as one sentence'])
    expect(problems('design-v2', split(ready, waits('a string')))).toEqual(['children[1] (b).decision must be an object { question, context, options, recommendation }'])
  })

  test('a not-ready child without a decision still passes: its question is its body\'s Open decisions, cut to 2 000 characters, else a fixed sentence naming the parent', () => {
    const ready = { key: 'a', title: 'Part one', why: 'The loop side', body: BRIEF, blockedBy: [], ready: true }
    const waits = (body: string) => ({ key: 'b', title: 'Part two', why: 'The image side', body, blockedBy: ['a'], ready: false })
    const split = (...children: unknown[]) => ({ kind: 'split', brief: 'p', reasons: REASONS, children })
    const decisionOf = (body: string) => {
      const out = check('design-v2', split(ready, waits(body)))
      return out.ok ? out.outcome.children[1]?.decision : out.problems
    }
    expect(decisionOf(`${BRIEF}\n\n## Open decisions\n- Which API shape: one call or two?\n\n## Notes\nlater`)).toBe('- Which API shape: one call or two?')
    expect(decisionOf(`${BRIEF}\n\n## Open decisions\n${'x'.repeat(2500)}`)).toHaveLength(2000)
    expect(decisionOf(`${BRIEF}\n\n## Open decisions\n- none`)).toBe(FALLBACK)
    expect(decisionOf(BRIEF)).toBe(FALLBACK)
    // the planner holds the same fixed sentence for an answer recorded before `decision` existed
    expect(legacyDecision(300)).toBe(decisionFallback('none', 300))
  })

  test('a blockedBy entry may be #<N>, an existing issue; the issue being split, a malformed reference and a stranger are each refused', () => {
    const child = (key: string, blockedBy: unknown[] = []) => ({ key, title: `Part ${key}`, why: `why ${key}`, body: BRIEF, blockedBy, ready: true })
    const split = (...children: unknown[]) => ({ kind: 'split', brief: 'p', reasons: REASONS, children })
    const out = check('design-v2', split(child('a'), child('b', ['a', '#57'])))
    expect(out).toMatchObject({ ok: true })
    if (out.ok) expect(out.outcome.children[1]?.blockedBy).toEqual(['a', '#57'])
    const dup = check('design-v2', split(child('a', ['#57', '#57']), child('b')))
    if (dup.ok) expect(dup.outcome.children[0]?.blockedBy).toEqual(['#57'])
    else throw new Error('refused')
    // the same external issue on two children forms no cycle
    expect(problems('design-v2', split(child('a', ['#57']), child('b', ['#57', 'a'])))).toEqual([])
    for (const bad of ['#0', '#x', '#057']) {
      expect(problems('design-v2', split(child('a', [bad]), child('b')))).toEqual([`children[0].blockedBy "${bad}" is not an issue reference: write #<N>, N a positive number with no leading zero`])
    }
    for (const bad of ['57', 57, 'zz']) {
      expect(problems('design-v2', split(child('a', [bad]), child('b')))).toEqual([`children[0].blockedBy ${JSON.stringify(bad)} is neither the key of another child nor an existing issue #<N>`])
    }
    expect(problems('design-v2', split(child('a', ['#300']), child('b')))).toEqual(['children[0].blockedBy #300 is the issue being split, which stays open, so the child would wait forever'])
  })

  test('every problem is named at once: the heading, the Rollout, a stray field, the field another kind needs', () => {
    expect(problems('design-v2', { kind: 'brief', brief: 'no heading\n## Rollout\nship it', extra: 1 })).toEqual([
      'extra is not a field of a design answer (only kind, brief, question, context, options, recommendation, reasons, children, conditions, reason, evidence, upstream)',
      'brief must start with its heading: ## Design brief (designer, <YYYY-MM-DD>)',
      'brief\'s ## Rollout must start with one of merge, run-it, keep-open, not "ship"',
      'brief must have an ## Observability section: each decision the change adds and where it is recorded, or "none - no new decision"',
      'brief must have a ## Compatibility section: what changes in a migration, event schema, the event writer or a factory-database reader and why the last 10 minor versions keep working, or "none - no schema, event or reader change"',
    ])
    expect(problems('design-v2', { kind: 'question' })).toEqual(['question is required'])
    expect(problems('design-v2', { kind: 'brief', brief: BRIEF, question: 'why?' })).toEqual(['question must be absent or null here'])
    expect(problems('design-v2', { kind: 'nope' })).toEqual(['kind "nope" is not one of brief, question, split, wait, done, upstream', 'brief is required'])
    expect(problems('design-v2', 'a brief')).toHaveLength(1)
  })

  test('a wait condition may name another repo (#981): lower-cased, dropped for the job\'s own repo, refused on a PR or when malformed; the self issue is refused only in the own repo; the same sha in two repos is not twice', () => {
    const wait = (conditions: unknown[]) => ({ kind: 'wait', conditions, reason: 'why', brief: null })
    const out = (conditions: unknown[]) => {
      const c = check('design-v2', wait(conditions))
      return c.ok ? (c.outcome as { conditions: unknown[] }).conditions : c.problems
    }
    expect(out([{ kind: 'tag-contains', sha: '35BB655', repo: 'CBundy/Other' }, { kind: 'issue-closed', issue: 57, repo: 'O/N' }])).toEqual([
      { kind: 'tag-contains', sha: '35bb655', repo: 'cbundy/other' },
      { kind: 'issue-closed', issue: 57, repo: 'o/n' },
    ])
    expect(out([{ kind: 'tag-contains', sha: '35bb655', repo: REPO.toUpperCase() }, { kind: 'issue-closed', issue: 57, repo: REPO }])).toEqual([{ kind: 'tag-contains', sha: '35bb655' }, { kind: 'issue-closed', issue: 57 }])
    expect(out([{ kind: 'pr-merged', pr: 4, repo: 'o/n' }])).toEqual(['repo is not a field of conditions[0] (only kind, pr)'])
    for (const bad of ['o', 'o/n/x', 'o n/x', '/n', 5]) expect(out([{ kind: 'tag-contains', sha: '35bb655', repo: bad }])).toHaveLength(1)
    expect(out([{ kind: 'issue-closed', issue: 300, repo: REPO }])).toEqual(['conditions[0].issue 300 is the issue itself, which stays open until its work is done, so the wait would never end'])
    expect(out([{ kind: 'issue-closed', issue: 300, repo: 'o/n' }])).toEqual([{ kind: 'issue-closed', issue: 300, repo: 'o/n' }])
    expect(out([{ kind: 'tag-contains', sha: '35bb655', repo: 'o/n' }, { kind: 'tag-contains', sha: '35bb655', repo: 'a/b' }, { kind: 'tag-contains', sha: '35bb655' }])).toHaveLength(3)
    expect(out([{ kind: 'tag-contains', sha: '35bb655', repo: 'o/n' }, { kind: 'tag-contains', sha: '35BB655', repo: 'O/N' }])).toEqual(['conditions[1] repeats tag-contains:o/n@35bb655'])
    expect(out([{ kind: 'issue-closed', issue: 5, repo: 'o/n' }, { kind: 'issue-closed', issue: 5, repo: 'o/n' }, { kind: 'issue-closed', issue: 5 }])).toEqual(['conditions[1] repeats issue-closed:o/n#5'])
  })

  test('a wait names 1 to 8 conditions (an issue closed or a PR merged), one line of reason and optionally a draft; the outcome carries them for a wait alone', () => {
    const conditions = [
      { kind: 'issue-closed', issue: 57 },
      { kind: 'pr-merged', pr: 812 },
    ]
    const wait = { kind: 'wait', conditions, reason: '  Needs the new reader from #57, then PR #812  ', brief: null }
    expect(check('design-v2', wait)).toEqual({ ok: true, outcome: { kind: 'wait', brief: null, question: null, conditions, reason: 'Needs the new reader from #57, then PR #812', reasons: null, children: [] } })
    // a draft brief may ride along, unchecked as a question's is
    expect(check('design-v2', { ...wait, brief: 'a draft' })).toMatchObject({ ok: true, outcome: { kind: 'wait', brief: 'a draft' } })
    expect(CONTRACTS['design-v2'].summary(wait)).toBe('a wait on 2 conditions')
    expect(CONTRACTS['design-v2'].summary({ ...wait, conditions: conditions.slice(0, 1) })).toBe('a wait on 1 conditions')
    const eight = Array.from({ length: 8 }, (_, i) => ({ kind: 'issue-closed', issue: 60 + i }))
    expect(problems('design-v2', { ...wait, conditions: eight })).toEqual([])
    expect(problems('design-v2', { ...wait, conditions: [] })).toEqual(['conditions has 0; a wait has 1 to 8'])
    expect(problems('design-v2', { ...wait, conditions: [...eight, { kind: 'pr-merged', pr: 9 }] })).toEqual(['conditions has 9; a wait has 1 to 8'])
    expect(problems('design-v2', { ...wait, conditions: [{ kind: 'issue-closed', issue: 300 }] })).toEqual(['conditions[0].issue 300 is the issue itself, which stays open until its work is done, so the wait would never end'])
    expect(problems('design-v2', { ...wait, conditions: [{ kind: 'pr-merged', pr: 300 }] })).toEqual([])
    expect(problems('design-v2', { ...wait, conditions: [conditions[0], conditions[1], conditions[0]] })).toEqual(['conditions[2] repeats issue-closed:57'])
    // tag-contains: 7 to 40 hex, stored lower-case, no stray field, none twice
    const sha40 = 'a'.repeat(40)
    expect(problems('design-v2', { ...wait, conditions: [{ kind: 'tag-contains', sha: '35bb655' }, { kind: 'tag-contains', sha: sha40 }] })).toEqual([])
    expect(problems('design-v2', { ...wait, conditions: [{ kind: 'tag-contains', sha: '35BB655' }] })).toEqual([])
    expect(problems('design-v2', { ...wait, conditions: [{ kind: 'tag-contains', sha: 'xyz1234' }, { kind: 'tag-contains', sha: '35bb65' }, { kind: 'tag-contains', sha: `${sha40}b` }, { kind: 'tag-contains' }] })).toEqual([
      'conditions[0].sha "xyz1234" must be 7 to 40 hex characters (a commit sha)',
      'conditions[1].sha "35bb65" must be 7 to 40 hex characters (a commit sha)',
      `conditions[2].sha "${sha40}b" must be 7 to 40 hex characters (a commit sha)`,
      'conditions[3].sha undefined must be 7 to 40 hex characters (a commit sha)',
    ])
    expect(problems('design-v2', { ...wait, conditions: [{ kind: 'tag-contains', sha: '35bb655', issue: 5 }] })).toHaveLength(1)
    expect(problems('design-v2', { ...wait, conditions: [{ kind: 'tag-contains', sha: '35bb655' }, { kind: 'tag-contains', sha: '35BB655' }] })).toEqual(['conditions[1] repeats tag-contains:35bb655'])
    expect(problems('design-v2', { ...wait, conditions: [{ kind: 'issue-closed', issue: 0 }, { kind: 'pr-merged', pr: 1.5 }, { kind: 'pr-merged' }, { kind: 'branch-pushed' }, 'x'] })).toEqual([
      'conditions[0].issue 0 must be a whole number of at least 1',
      'conditions[1].pr 1.5 must be a whole number of at least 1',
      'conditions[2].pr undefined must be a whole number of at least 1',
      'conditions[3].kind "branch-pushed" is not one of issue-closed, pr-merged, tag-contains',
      'conditions[4] must be an object { kind, issue }, { kind, pr } or { kind, sha }',
    ])
    // stray fields: a PR number on an issue condition, a field of another kind of answer
    expect(problems('design-v2', { ...wait, conditions: [{ kind: 'issue-closed', issue: 57, pr: 4 }] })).toEqual(['pr is not a field of conditions[0] (only kind, issue, repo)'])
    expect(problems('design-v2', { ...wait, children: [] })).toEqual(['children must be absent or null unless kind is split'])
    expect(problems('design-v2', { ...wait, extra: 1 })).toEqual(['extra is not a field of a design answer (only kind, brief, question, context, options, recommendation, reasons, children, conditions, reason, evidence, upstream)'])
    // the reason is required, one line, and at most 500 characters
    expect(problems('design-v2', { kind: 'wait', conditions })).toEqual(['reason is required'])
    expect(problems('design-v2', { ...wait, reason: 'two\nlines' })).toEqual(['reason must be one line'])
    expect(problems('design-v2', { ...wait, reason: 'x'.repeat(501) })).toEqual(['reason is 501 characters; at most 500'])
    expect(problems('design-v2', { kind: 'wait', reason: 'why' })).toEqual(['conditions must be a list of 1 to 8 conditions { kind: issue-closed | pr-merged | tag-contains, issue | pr | sha }'])
    // the wait's fields belong to a wait alone
    expect(problems('design-v2', { kind: 'brief', brief: BRIEF, conditions, reason: 'why' })).toEqual(['conditions must be absent or null unless kind is wait', 'reason must be absent or null unless kind is wait, done or upstream'])
  })

  test('a done close gives its evidence and a one-line reason: the outcome carries them for a done alone, and the summary names the evidence', () => {
    const done = { kind: 'done', evidence: { pr: 812, commit: 'BD2FEE14', runIt: `https://github.com/${REPO}/issues/300#issuecomment-77` }, reason: '  Shipped in PR 812  ', brief: null }
    expect(check('design-v2', done)).toEqual({
      ok: true,
      outcome: { kind: 'done', brief: null, question: null, evidence: { pr: 812, commit: 'bd2fee14', runIt: `https://github.com/${REPO}/issues/300#issuecomment-77` }, reason: 'Shipped in PR 812', reasons: null, children: [] },
    })
    expect(CONTRACTS['design-v2'].summary(done)).toBe('a done close on PR #812')
    expect(CONTRACTS['design-v2'].summary({ ...done, evidence: { pr: null, commit: 'bd2fee14', runIt: null } })).toBe('a done close on commit bd2fee1')
    // one of pr and commit is enough, on its own
    expect(problems('design-v2', { ...done, evidence: { pr: 812 } })).toEqual([])
    expect(problems('design-v2', { ...done, evidence: { commit: 'bd2fee14' } })).toEqual([])
    expect(problems('design-v2', { ...done, evidence: { runIt: null } })).toEqual(['evidence needs a merged pr or a commit on the default branch (at least one)'])
    expect(problems('design-v2', { ...done, evidence: 'PR 812' })).toEqual(['evidence is required for done: { pr, commit, runIt }, at least one of pr and commit'])
    expect(problems('design-v2', { ...done, reason: 'a'.repeat(501) })).toEqual(['reason is 501 characters; at most 500'])
    // a run-it of another issue, or of another repo, is refused; a malformed comment id too
    expect(problems('design-v2', { ...done, evidence: { pr: 1, runIt: `https://github.com/${REPO}/issues/301#issuecomment-77` } })).toHaveLength(1)
    expect(problems('design-v2', { ...done, evidence: { pr: 1, runIt: `https://github.com/${REPO}/issues/300#issuecomment-x` } })).toHaveLength(1)
    // evidence belongs to a done alone
    expect(problems('design-v2', { kind: 'brief', brief: BRIEF, evidence: { pr: 1 } })).toEqual(['evidence must be absent or null unless kind is done'])
  })

  test('a brief must say how it stays compatible: an empty or missing ## Compatibility is refused', () => {
    const COMPAT = '## Compatibility\nnone - no schema, event or reader change\n\n'
    const problem = 'brief must have a ## Compatibility section: what changes in a migration, event schema, the event writer or a factory-database reader and why the last 10 minor versions keep working, or "none - no schema, event or reader change"'
    expect(problems('design-v2', { kind: 'brief', brief: BRIEF.replace(COMPAT, '') })).toEqual([problem])
    expect(problems('design-v2', { kind: 'brief', brief: BRIEF.replace(COMPAT, '## Compatibility\n\n') })).toEqual([problem])
    expect(problems('design-v2', { kind: 'brief', brief: BRIEF.replace(COMPAT, '```\n## Compatibility\nnone\n```\n\n') })).toEqual([problem])
    expect(problems('design-v2', { kind: 'brief', brief: BRIEF })).toEqual([])
    expect(problems('design-v2', { kind: 'brief', brief: BRIEF.replace('none - no schema, event or reader change', '- adds a nullable column to factory.events - every loop of the last 10 minor versions ignores it - the window test (#886)') })).toEqual([])
  })

  test('a brief must say what it makes observable: an empty or missing ## Observability is refused', () => {
    const OBS = '## Observability\nnone - no new decision\n\n'
    expect(problems('design-v2', { kind: 'brief', brief: BRIEF.replace(OBS, '') })).toEqual([
      'brief must have an ## Observability section: each decision the change adds and where it is recorded, or "none - no new decision"',
    ])
    expect(problems('design-v2', { kind: 'brief', brief: BRIEF.replace(OBS, '## Observability\n\n') })).toHaveLength(1)
    expect(problems('design-v2', { kind: 'brief', brief: BRIEF.replace('none - no new decision', '- the split choice - abandoned.reasons - why issues split') })).toEqual([])
  })

  test('a split has 2 to 10 children with unique keys, siblings it is blocked by, and no cycle', () => {
    const child = (key: string, blockedBy: string[] = []) => ({ key, title: `Part ${key}`, why: `why ${key}`, body: BRIEF, blockedBy, ready: true })
    expect(problems('design-v2', { kind: 'split', brief: 'p', reasons: REASONS, children: [child('a')] })).toEqual(['children has 1; a split has 2 to 10'])
    expect(problems('design-v2', { kind: 'split', brief: 'p', reasons: REASONS, children: [child('a', ['c']), child('a')] })).toEqual(['children[0].blockedBy "c" is neither the key of another child nor an existing issue #<N>', 'children[1].key a is used twice'])
    expect(problems('design-v2', { kind: 'split', brief: 'p', reasons: REASONS, children: [child('a', ['b']), child('b', ['a'])] })).toEqual(["children's blockedBy make a cycle: a -> b -> a"])
    expect(problems('design-v2', { kind: 'split', brief: 'p', reasons: REASONS, children: [child('A b'), { ...child('c'), title: 'two\nlines', ready: 'yes' }] })).toEqual([
      'children[0].key "A b" must be a short lower-case key: letters, digits and dashes, at most 24',
      'children[1].title must be one line',
      'children[1].ready must be true or false',
    ])
  })

  test('rolloutOf reads the Rollout as fabriek-rollout does: the first line under its heading, outside fenced code', () => {
    expect(rolloutOf('## Rollout\n\n**Run-it** - the epic says so\n')).toBe('run-it')
    expect(rolloutOf('```\n## Rollout\nmerge\n```\n## rollout\nkeep-open - x')).toBe('keep-open')
    expect(rolloutOf('## Rollout\n## Next\nmerge')).toBeNull()
    expect(rolloutOf('no section')).toBeNull()
  })

  test('rolloutReasonOf reads the reason after the value and its dash, ignoring fenced code', () => {
    expect(rolloutReasonOf('## Rollout\nkeep-open - research spike, no code\n')).toBe('research spike, no code')
    expect(rolloutReasonOf('```\n## Rollout\nmerge - no\n```\n## Rollout\n**run-it** \u2014 its own Run it')).toBe('its own Run it')
    expect(rolloutReasonOf('## Rollout\nmerge')).toBe('')
    expect(rolloutReasonOf('no section')).toBeNull()
  })

  test('a split must give four reasons and a why for each child, each short text; every problem is named at once', () => {
    const child = (key: string) => ({ key, title: `Part ${key}`, why: `why ${key}`, body: BRIEF, blockedBy: [], ready: true })
    const split = (extra: Record<string, unknown>) => ({ kind: 'split', brief: 'p', children: [child('a'), child('b')], ...extra })
    expect(problems('design-v2', split({}))).toEqual(['reasons is required for a split: { why_split, why_count, why_parts, why_order }'])
    expect(problems('design-v2', split({ reasons: null }))).toEqual(['reasons is required for a split: { why_split, why_count, why_parts, why_order }'])
    expect(problems('design-v2', split({ reasons: 'because' }))).toEqual(['reasons must be an object { why_split, why_count, why_parts, why_order }, not "because"'])
    expect(problems('design-v2', split({ reasons: ['x'] }))).toHaveLength(1)
    for (const key of Object.keys(REASONS)) {
      const { [key]: _gone, ...without } = REASONS as Record<string, string>
      expect(problems('design-v2', split({ reasons: without }))).toEqual([`reasons.${key} is required`])
      expect(problems('design-v2', split({ reasons: { ...REASONS, [key]: '   ' } }))).toEqual([`reasons.${key} must be text, not "   "`])
      expect(problems('design-v2', split({ reasons: { ...REASONS, [key]: 'x'.repeat(501) } }))).toEqual([`reasons.${key} is 501 characters; at most 500`])
      expect(problems('design-v2', split({ reasons: { ...REASONS, [key]: 'x'.repeat(500) } }))).toEqual([])
    }
    expect(problems('design-v2', split({ reasons: { ...REASONS, why_extra: 'x' } }))).toEqual(['why_extra is not a field of reasons (only why_split, why_count, why_parts, why_order)'])
    const kids = (c: Record<string, unknown>) => split({ reasons: REASONS, children: [c, child('b')] })
    const { why: _why, ...noWhy } = child('a')
    expect(problems('design-v2', kids(noWhy))).toEqual(['children[0] (a).why is required'])
    expect(problems('design-v2', kids({ ...child('a'), why: ' ' }))).toEqual(['children[0] (a).why must be text, not " "'])
    expect(problems('design-v2', kids({ ...child('a'), why: 'two\nlines' }))).toEqual(['children[0] (a).why must be one line'])
    expect(problems('design-v2', kids({ ...child('a'), why: 'x'.repeat(201) }))).toEqual(['children[0] (a).why is 201 characters; at most 200'])
    expect(problems('design-v2', kids({ ...child('a'), why: 'x'.repeat(200) }))).toEqual([])
    expect(problems('design-v2', { kind: 'brief', brief: BRIEF, reasons: REASONS })).toEqual(['reasons must be absent or null unless kind is split'])
    expect(problems('design-v2', { kind: 'question', question: 'q?', reasons: REASONS })).toEqual(['reasons must be absent or null unless kind is split'])
    expect(problems('design-v2', { kind: 'brief', brief: BRIEF, reasons: null })).toEqual([])
  })

  test('a keep-open that says the issue is part of something larger is refused, in a brief and in a split child; other reasons are taken', () => {
    const rollout = (line: string) => BRIEF.replace('merge - a self-contained change', line)
    const split = (body: string) => ({ kind: 'split', brief: 'p', reasons: REASONS, children: [{ key: 'a', title: 'A', why: 'a', body, blockedBy: [], ready: true }, { key: 'b', title: 'B', why: 'b', body: BRIEF, blockedBy: [], ready: true }] })
    for (const reason of ['one part of epic #724', 'part of epic #724', 'Part of #724, split by the factory loop', 'a sub-issue of the plan', 'child of #5', 'the EPIC']) {
      const line = `keep-open - ${reason}`
      expect(problems('design-v2', { kind: 'brief', brief: rollout(line) })[0]).toMatch(/a split child is done when its PR merges, so its Rollout is merge/)
      const out = problems('design-v2', split(rollout(line)))
      expect(out).toHaveLength(1)
      expect(out[0]).toMatch(/^children\[0\] \(a\) body's ## Rollout is keep-open because it is part of something larger/)
    }
    for (const line of ['keep-open - research spike, no code to ship', 'keep-open - a proposal', 'run-it - its own ## Run it', 'merge - part of an epic, done when merged', 'keep-open - the Done-when needs a person (departure)']) {
      expect(problems('design-v2', { kind: 'brief', brief: rollout(line) })).toEqual([])
      expect(problems('design-v2', split(rollout(line)))).toEqual([])
    }
  })

  test('a split child body with no Rollout, or a Rollout that is not merge, run-it or keep-open, is refused naming the child', () => {
    const split = (body: string) => ({ kind: 'split', brief: 'p', reasons: REASONS, children: [{ key: 'a', title: 'A', why: 'a', body: BRIEF, blockedBy: [], ready: true }, { key: 'b', title: 'B', why: 'b', body, blockedBy: [], ready: true }] })
    expect(problems('design-v2', split('just a body'))).toEqual(["children[1] (b) body's ## Rollout must start with one of merge, run-it, keep-open"])
    expect(problems('design-v2', split(BRIEF.replace('merge - a self-contained change', 'ship - now')))).toEqual(['children[1] (b) body\'s ## Rollout must start with one of merge, run-it, keep-open, not "ship"'])
  })
})

// the checked outcome gives every finding its blocker, null when the answer had none
const unblocked = <F extends object>(findings: F[]) => findings.map(f => ({ blocker: null, ...f }))

describe('the build and fix contracts (8.1, 9.7)', () => {
  test('built names its head, a one-line title, a summary and its evidence; cannot names only its reason', () => {
    const built = { result: 'built', head: SHA('A'), title: 'Add the thing', summary: 'It adds the thing.', evidence: 'npm test: 3 pass' }
    expect(check('build', built)).toEqual({ ok: true, outcome: { ...built, head: SHA('a'), reason: null } })
    expect(check('build', { result: 'cannot', reason: 'the API is missing' })).toEqual({ ok: true, outcome: { result: 'cannot', head: null, title: null, summary: null, evidence: null, reason: 'the API is missing' } })
    expect(problems('build', { result: 'built', head: 'xyz', title: `${'t'.repeat(73)}`, summary: '' })).toEqual([
      'head "xyz" is not a commit SHA of 7 to 40 hex digits',
      'title is 73 characters; at most 72',
      'summary must be text, not ""',
    ])
    expect(problems('build', { result: 'cannot', reason: 'r', head: SHA('a') })).toEqual(['head must be absent or null here'])
  })

  test('fix: each finding fixed or declined with a reason; a declined fix pushes nothing and declines all; the job names the findings each needing a disposition', () => {
    const fixed = { result: 'fixed', head: SHA('b'), summary: 'fixed the parser', findings: [{ id: 'r2-1', disposition: 'fixed', reason: 'done' }, { id: 'r2-2', disposition: 'declined', reason: 'wrong' }] }
    expect(check('fix', fixed, { findings: ['r2-1', 'r2-2'] })).toEqual({ ok: true, outcome: { ...fixed, evidence: null, findings: unblocked(fixed.findings) } })
    expect(problems('fix', fixed, { findings: ['r2-1', 'r2-3'] })).toEqual(['finding r2-3 has no disposition: fix it, or decline it with a reason'])
    expect(problems('fix', { result: 'declined', summary: 's', findings: [] })).toEqual(['a declined fix names each finding it declines, with its reason'])
    expect(problems('fix', { result: 'declined', summary: 's', head: SHA('c'), findings: [{ id: 'r2-1', disposition: 'fixed', reason: 'x' }] })).toEqual([
      'head must be absent or null here',
      'findings: r2-1 is fixed, so the result is fixed, with the head you pushed, or unchanged when you pushed nothing',
    ])
    expect(problems('fix', { result: 'fixed', summary: 's', findings: [{ id: 'r2-1', disposition: 'maybe' }, { id: 'r2-1', disposition: 'fixed', reason: 'x' }] })).toEqual([
      'head is required: the commit you pushed, 7 to 40 hex digits',
      'findings[0].disposition "maybe" is not one of fixed, declined',
      'findings[0].reason is required',
      'findings[1].id r2-1 is given twice',
    ])
  })

  test('fix: unchanged is nothing pushed with a finding fixed outside the branch', () => {
    const un = { result: 'unchanged', summary: 's', evidence: 'the PR text', findings: [{ id: 'r2-1', disposition: 'fixed', reason: 'edited the description' }, { id: 'r2-2', disposition: 'declined', reason: 'wrong' }] }
    expect(check('fix', un, { findings: ['r2-1', 'r2-2'] })).toEqual({ ok: true, outcome: { ...un, head: null, findings: unblocked(un.findings) } })
    expect(problems('fix', { ...un, head: SHA('c') })).toEqual(['head must be absent or null here'])
    expect(problems('fix', { ...un, findings: [] })).toEqual(['an unchanged fix names each finding, with its reason'])
    expect(problems('fix', { ...un, findings: [{ id: 'r2-1', disposition: 'declined', reason: 'x' }] })).toEqual(['findings: every finding is declined, so the result is declined'])
    expect(problems('fix', { ...un, findings: [{ id: 'conflict', disposition: 'fixed', reason: 'x' }] })).toEqual([
      'findings: a conflict is fixed only by a pushed merge, so the result is fixed, with the head you pushed',
    ])
    expect(problems('fix', un, { findings: ['r2-1', 'r2-3'] })).toEqual(['finding r2-3 has no disposition: fix it, or decline it with a reason'])
  })

  test('fix: a declined finding may name an environment blocker, in a fixed, declined or unchanged answer; a fixed finding or another value is refused', () => {
    const blocked = { id: 'r2-2', disposition: 'declined', reason: 'no browser to run the capture', blocker: 'environment' }
    const fixed = { result: 'fixed', head: SHA('b'), summary: 's', findings: [{ id: 'r2-1', disposition: 'fixed', reason: 'done' }, blocked] }
    const declined = { result: 'declined', summary: 's', findings: [blocked] }
    const un = { result: 'unchanged', summary: 's', findings: [{ id: 'r2-1', disposition: 'fixed', reason: 'edited the description' }, blocked] }
    for (const answer of [fixed, declined, un]) {
      const out = check('fix', answer)
      expect(out.ok).toBe(true)
      expect((out.outcome as { findings: { id: string; blocker: string | null }[] }).findings.map(f => [f.id, f.blocker])).toEqual(answer.findings.map(f => [f.id, f.id === 'r2-2' ? 'environment' : null]))
    }
    // null is the same as absent
    expect(check('fix', { ...declined, findings: [{ ...blocked, blocker: null }] }).ok).toBe(true)
    expect(problems('fix', { ...fixed, findings: [{ id: 'r2-1', disposition: 'fixed', reason: 'done', blocker: 'environment' }] })).toEqual(['findings[0].blocker is only for a declined finding, and r2-1 is fixed'])
    expect(problems('fix', { ...declined, findings: [{ ...blocked, blocker: 'network' }] })).toEqual(['findings[0].blocker "network" is not "environment"'])
    expect(problems('fix', { ...declined, findings: [{ ...blocked, blocker: true }] })).toHaveLength(1)
  })

  test('fix: the answer may give the PR\'s evidence, as a build does, fixed or declined', () => {
    const shot = 'Screenshot: ![page](https://github.com/o/r/blob/abc1234/docs/shot.png?raw=true)'
    const fixed = { result: 'fixed', head: SHA('b'), summary: 'added the screenshot', evidence: shot, findings: [{ id: 'r2-1', disposition: 'fixed', reason: 'done' }] }
    expect(check('fix', fixed)).toEqual({ ok: true, outcome: { ...fixed, findings: unblocked(fixed.findings) } })
    const declined = { result: 'declined', summary: 's', evidence: shot, findings: [{ id: 'r2-1', disposition: 'declined', reason: 'it was there' }] }
    expect(check('fix', declined)).toEqual({ ok: true, outcome: { ...declined, head: null, findings: unblocked(declined.findings) } })
    expect(problems('fix', { ...fixed, evidence: 'e'.repeat(4001) })).toEqual(['evidence is 4001 characters; at most 4000'])
    expect(problems('fix', { ...fixed, evidence: 7 })).toEqual([expect.stringMatching(/^evidence /)])
  })
})

// --- the prompts (5.1, 8.7, 9.7, 10.3 to 10.5) -------------------------------------------------------------------

const SCRATCH = `${LOOP_DIR}/scratch/300-${LIFE}-s2`
const PLACE = { bin: BIN, file: `${LOOP_DIR}/answers/x.answer.json` }
function input(over: Partial<WorkInput> = {}): WorkInput {
  return { repo: REPO, issue: 300, slot: SLOT(300), branch: 'issue-300', base: 'main', head: null, pr: null, brief: BRIEF_URL(300), attempt: 1, notes: [], prior: null, leftovers: null, gateCommands: ['npm run lint', 'npm test'], uiCapture: null, scratch: SCRATCH, place: PLACE, ...over }
}
const fixInput = (over: Partial<FixInput> = {}): FixInput => ({ ...input(), round: 2, why: 'review', reviewAnswer: `${LOOP_DIR}/answers/r.answer.json`, findings: ['r2-1'], ...over })

describe('the designer\'s upstream prompt (8.7)', () => {
  test('the prompt tells when to raise an upstream issue, both authorities, never to ask the owner to write it, and to wait on an existing one', () => {
    const prompt = designPrompt({ ...input(), inFlight: [] })
    expect(prompt).toContain('{"kind": "upstream", "upstream": {"repo": "cbundy/dev-system"')
    expect(prompt).toContain('never ask the owner to write that issue')
    expect(prompt).toContain('{"kind": "bug", "blocking"')
    expect(prompt).toContain('never raise a second one')
    expect(prompt).toContain(`https://github.com/${REPO}/issues/300#issuecomment-<digits>`)
  })
})

describe('the work prompts (prompts-work.ts)', () => {
  const all = () => [designPrompt({ ...input(), inFlight: [{ issue: 301, branch: 'issue-301' }] }), buildPrompt(input()), fixPrompt(fixInput())]

  test('each starts with the slot line, carries CLAUDE.md, the foreground and command rules, and the answer script with this attempt\'s file', () => {
    for (const p of all()) {
      expect(p.split('\n')[0]).toBe(`factory-slot: ${SLOT(300)}`)
      expect(p).toContain(`Read CLAUDE.md first. ${FOREGROUND_RULE} ${COMMAND_RULE}`)
      expect(p).toContain(`${BIN} --to ${PLACE.file}`)
      expect(p).toContain(`https://github.com/${REPO}/issues/300`)
    }
    // no slot, no slot line
    expect(buildPrompt(input({ slot: null })).startsWith('You are the factory loop\'s builder')).toBe(true)
  })

  test('each names the step\'s scratch folder once as $TMPDIR, and none sends the agent to /tmp', () => {
    for (const p of all()) {
      expect(p.split(`Your scratch folder is ${SCRATCH}.`)).toHaveLength(2)
      expect(p).toContain('It is $TMPDIR in every Bash call. Write scratch files only there: not in the system temp folder and not in the session scratchpad.')
      expect(p).not.toContain('/tmp')
    }
  })

  test('no prompt names the pipeline the loop no longer runs, or asks for what the write guard refuses', () => {
    for (const p of all()) {
      expect(p).not.toMatch(/\baxi\b|no-mistakes|implement-issue/)
      expect(p).not.toMatch(/gh (pr|issue) (create|edit|comment|close|merge)|--force|git rebase|git switch -c|git checkout -b/)
    }
  })

  test('writers commit and push the record\'s branch only, run the gates, and carry the test policy; the designer reads only', () => {
    for (const p of [buildPrompt(input()), fixPrompt(fixInput())]) {
      expect(p).toContain('push only with `git push origin issue-300`')
      expect(p).toContain(TEST_POLICY)
      expect(p).toContain('When you end your turn the loop runs `npm run lint`, then `npm test` in this slot')
      expect(p).toContain("Run only the suites you are changing, as the repo's CLAUDE.md names, and not the full commands: the loop runs them at the end of your turn. CI on the PR is the final gate.")
      expect(p).not.toContain('then the full commands once')
    }
    // a repo that sets no gate commands has no stop gate: the writer is not told one backs it
    for (const p of [buildPrompt(input({ gateCommands: [] })), fixPrompt({ ...fixInput(), gateCommands: [' ', ''] })]) {
      expect(p).toContain('in the foreground and let them finish: they must pass before you answer. While debugging, run only the suite you are changing, as the repo\'s CLAUDE.md names, then the full commands once. CI on the PR is the final gate.')
      expect(p).not.toContain('When you end your turn the loop runs')
    }
    const design = designPrompt({ ...input(), inFlight: [{ issue: 301, branch: 'issue-301' }, { issue: 300, branch: 'issue-300' }] })
    expect(design).toContain('A split child is a whole issue')
    expect(design).toContain('never because it is part of an epic or a split')
    // the split shape names the reasons, their four keys and each child's why
    expect(design).toContain('"reasons": {"why_split"')
    for (const k of ['why_split', 'why_count', 'why_parts', 'why_order']) expect(design).toContain(`"${k}"`)
    expect(design).toContain('"title": "<one line>", "why": "<one line>"')
    // the wait shape: its kinds, the limits, the issue itself excluded, and the release never offered
    expect(design).toContain('{"kind": "wait", "conditions": [{"kind": "issue-closed", "issue": 57}, {"kind": "pr-merged", "pr": 812}, {"kind": "tag-contains", "sha": "35bb655"}], "reason": "<one line: what you wait for and why>", "brief": null}')
    expect(design).toContain('conditions: 1 to 8')
    expect(design).toContain('never #300 itself')
    expect(design).toContain('a release tag that carries a commit')
    expect(design).toContain('The answer script checks each condition on GitHub before it records the wait')
    expect(design).not.toContain('No other kind is supported')
    expect(design).toContain('never ask the owner to cut a release')
    expect(design).toContain('you change nothing in the repository')
    expect(design).not.toContain('git push origin')
    expect(design).toContain('  issue-301, for issue #301')
    expect(design).not.toContain('issue-300, for issue #300')
    expect(design).toContain(`write it to ${SCRATCH}/factory-design-300.md with Bash`)
    expect(design).toContain(`jq -n --rawfile brief ${SCRATCH}/factory-design-300.md '{"kind": "brief", "brief": $brief}' | ${BIN} --to ${PLACE.file}`)
  })

  test('writers are told how an image reaches the PR body the loop writes: by a URL, the repo\'s route, a commit-pinned blob URL', () => {
    for (const p of [buildPrompt(input()), fixPrompt(fixInput())]) {
      expect(p).toContain(`https://github.com/${REPO}/blob/<sha>/<path>?raw=true`)
      expect(p).toMatch(/callum-flow-evidence-upload pr-\d+\/<slug> <file>\.\.\./)
      expect(p).toContain('exits 78')
      expect(p).toContain('never retrying in a loop')
      expect(p).toContain('Say in the evidence which route you used and why.')
    }
    expect(fixPrompt(fixInput())).toContain('"evidence"')
    // a repo's own screenshot command starts its server and stops it: the command rule lets it run
    expect(COMMAND_RULE).toContain('A repo command that starts what it needs and stops it before it exits counts as a command known to exit.')
    // the rule about a glob under a variable ends it (#674): the agents' definitions carry it word for word
    expect(COMMAND_RULE.endsWith('Never `rm` a glob under an unguarded variable: use `"${VAR:?}"/*` or a literal path.')).toBe(true)
  })

  test('the repo\'s UI capture policy: a command comes first, none says capture is off, unset is the text as before (#1270)', () => {
    for (const make of [(o: Partial<WorkInput>) => buildPrompt(input(o)), (o: Partial<WorkInput>) => fixPrompt(fixInput(o))]) {
      const unset = make({ uiCapture: null })
      expect(unset).toContain("A repo's own documented capture command (its CLAUDE.md) comes first, since it is expected to upload through the tool. Otherwise upload each capture")
      const cmd = make({ uiCapture: 'npm run e2e:capture --' })
      expect(cmd).toContain('The repo\'s capture command comes first, since it is expected to upload through the tool: `npm run e2e:capture --`. Otherwise upload')
      expect(cmd.indexOf('npm run e2e:capture --')).toBeLessThan(cmd.indexOf('callum-flow-evidence-upload'))
      const none = make({ uiCapture: 'none' })
      expect(none).toContain('This repo has turned UI capture off')
      expect(none).toContain('Say in the evidence that UI capture is off for the repo, and describe the visible change in words.')
      expect(none).not.toContain('callum-flow-evidence-upload')
    }
  })

  test('the designer prompt\'s test-plan rule follows the repo\'s UI capture policy (#1275)', () => {
    const make = (uiCapture: string | null) => designPrompt({ ...input({ uiCapture }), inFlight: [] })
    const forbid = 'never a dev server, a watcher or a browser session by hand'
    const cmd = make('npm run e2e:capture --')
    expect(cmd).toContain(forbid)
    expect(cmd).toContain('`npm run e2e:capture --` and the scenario to capture')
    const none = make('none')
    expect(none).toContain(forbid)
    expect(none).toContain('This repo has turned UI capture off: for a visible change the plan names no capture and says so')
    expect(none).not.toContain('callum-flow-evidence-upload')
    const unset = make(null)
    expect(unset).toContain(forbid)
    expect(unset).toContain("the capture command the repo's CLAUDE.md documents")
    expect(unset).toContain('when it documents none, the plan names no capture and says so')
  })

  test('free text is neutralized: a closing keyword in a note or a check name links nothing; ids that are not ids are dropped', () => {
    const p = fixPrompt(fixInput({ notes: ['Fixes #12 then closes #13', checkNote('ci resolves #14', 'https://github.com/x/y/actions/runs/1')], findings: ['r2-1', 'bad id; rm -rf'] }))
    expect(p).toContain('Fixing #12 then closing #13')
    expect(p).toContain('ci resolving #14')
    expect(p).toContain('Give each of these findings a disposition: r2-1.')
    expect(p).not.toContain('rm -rf')
    expect(buildPrompt(input({ branch: 'issue-300; rm -rf /' }))).not.toContain('rm -rf')
    expect(buildPrompt(input({ brief: 'https://evil.example/x' }))).toContain('Design brief: none recorded.')
  })

  test('a retry names the previous attempt\'s result, its files and, to a writer, the leftovers patch (5.1)', () => {
    const prior = { key: 'i300/lx/s3/build/a1', status: 'done (unknown: timeout)', summary: 'build #300: unknown', reason: 'the step ran past its 90 min', files: [`${LOOP_DIR}/spawns/x.json`] }
    const leftovers = `${LOOP_DIR}/leftovers/300-${LIFE}-s4-1760000000000.patch`
    for (const p of [buildPrompt(input({ attempt: 2, prior, leftovers })), fixPrompt(fixInput({ attempt: 2, prior, leftovers }))]) {
      expect(p).toContain('This is attempt 2. The previous attempt (i300/lx/s3/build/a1) ended done (unknown: timeout): build #300: unknown')
      expect(p).toContain('    the step ran past its 90 min')
      expect(p).toContain(`  file: ${LOOP_DIR}/spawns/x.json`)
      expect(p).toContain(`saved as a patch: ${leftovers}`)
    }
    // the designer is a reader: it gets the previous attempt, never a patch to apply
    const design = designPrompt({ ...input({ attempt: 2, prior, leftovers }), inFlight: [] })
    expect(design).toContain('This is attempt 2. The previous attempt (i300/lx/s3/build/a1)')
    expect(design).not.toContain('git apply')
    expect(design).not.toContain(leftovers)
  })

  test('the fixer is told why it runs: the review\'s findings and answer, a failed check\'s log, a conflict to merge', () => {
    expect(fixPrompt(fixInput())).toContain(`The review's answer, with every finding: ${LOOP_DIR}/answers/r.answer.json`)
    const note = checkNote('Base image result', 'https://github.com/x/y/actions/runs/7/job/70')
    const ci = fixPrompt(fixInput({ why: 'ci', pr: 512, notes: [note], findings: checkIdsOf([note]) }))
    expect(ci).toContain('The notes below name each failed check with its id and run link (when none does, list them with `gh pr checks 512')
    expect(ci).toContain('  failed check check:7-70: Base image result, https://github.com/x/y/actions/runs/7/job/70')
    expect(ci).toContain('Give each of these findings a disposition: check:7-70.')
    expect(fixPrompt(fixInput({ why: 'conflict' }))).toContain('Merge origin/main into issue-300')
    expect(fixPrompt(fixInput({ why: null }))).toContain('the notes below say what')
  })

  test('a failed check\'s id fits the fix contract whatever its name: its run and job, else its name with dashes', () => {
    const ids = [
      checkId('Base image result', 'https://github.com/x/y/actions/runs/7/job/70'),
      checkId('test (ubuntu-latest, 20)', 'https://github.com/x/y/actions/runs/8'),
      checkId('test (ubuntu-latest, 20)', null),
      checkId('  ', 'https://example.com/status'),
    ]
    expect(ids).toEqual(['check:7-70', 'check:8', 'check:test-ubuntu-latest-20', 'check:unnamed'])
    for (const id of ids) expect(problems('fix', { result: 'declined', summary: 's', findings: [{ id, disposition: 'declined', reason: 'main is red' }] })).toEqual([])
    // each once, from the notes alone
    expect(checkIdsOf(['the review asked for more', checkNote('a', 'https://github.com/x/y/actions/runs/1/job/2'), checkNote('a', 'https://github.com/x/y/actions/runs/1/job/2')])).toEqual(['check:1-2'])
  })

  test('neutralBody keeps a long text whole, past neutral()\'s 4000 characters, with its indents and every closing keyword rewritten', () => {
    const long = [BRIEF, ...Array.from({ length: 400 }, (_, i) => `  - line ${i}: fixes #${i}`)].join('\n')
    const out = neutralBody(long)
    expect(out.length).toBeGreaterThan(8000)
    expect(out).toContain('## Rollout\nmerge - a self-contained change')
    expect(out).toContain('  - line 399: fixing #399')
    expect(out).not.toMatch(/\bfixes #/)
    expect(neutralBody('x'.repeat(100), 50)).toHaveLength(50)
    // the comment a brief is posted as carries it whole (act-state.ts commentBody)
    expect(commentBody(long, 'k')).toContain('line 399')
  })

  test('neutralBody keeps every blank line and indent, at any length, and never cuts a long line', () => {
    // paragraphs and indented code across what were 3500-character blocks
    const para = (i: number) => `Paragraph ${i}: ${'word '.repeat(150).trim()}`
    const text = Array.from({ length: 12 }, (_, i) => `${para(i)}\n\n    code ${i}();\n`).join('\n')
    expect(text.length).toBeGreaterThan(9000)
    expect(neutralBody(text)).toBe(text.trimEnd())
    // one line past neutral()'s 4000 characters is kept whole
    const line = `${'a'.repeat(5000)} fixes #12 ${'b'.repeat(100)}`
    expect(neutralBody(line)).toBe(`${'a'.repeat(5000)} fixing #12 ${'b'.repeat(100)}`)
    // a reference on the next line is still a reference; leading blank lines go, indents stay
    expect(neutralBody('\n\n  closes\n#12\r\nok\u0007')).toBe('  closing\n#12\nok')
  })
})

// --- the steps, run and read (steps-work.ts through steps.ts) --------------------------------------------------

type Reply = { exitCode?: number; stdout?: string; stderr?: string }

function rt(): Runtime {
  return { mode: 'act', repo: REPO, device: DEVICE, runSource: 'local', poolSize: 16, cwd: '/work', loopDir: LOOP_DIR, sink: null, env: { CALLUM_FLOW_REPO: REPO }, toolsDir: TOOLS, pluginRoot: PLUGIN_ROOT, config: CFG, configProblems: [] }
}

// harness: the act step's world for one record's agent step: a recording ActIo whose commands
// answer by reply, a file system, and the state the pass planned from.
function harness(r: IssueRecord, reply: (argv: string[]) => Reply = () => ({}), ledger: LedgerEntry[] = [], over: Partial<State> = {}, runtime: Partial<Runtime> = {}) {
  const files = new Map<string, string>()
  const spawns: SpawnInput[] = []
  const runs: { argv: string[]; cwd: string | undefined }[] = []
  const io: ActIo = {
    now: async () => NOW,
    run: async (argv, init) => {
      runs.push({ argv: [...argv], cwd: init.cwd })
      return { exitCode: 0, stdout: '', stderr: '', ...reply(argv) }
    },
    spawnAgent: async input => {
      spawns.push(input)
      return { agentId: 'agent-1' }
    },
    stopAgent: async () => ({ stopped: true }),
    submit: async () => undefined,
    rename: async () => undefined,
    usage: async () => ({ fiveHour: 10, sevenDay: 10 }),
    readFile: async path => files.get(path) ?? null,
    writeFile: async (path, text) => void files.set(path, text),
  }
  const env: ActEnv = { io, rt: { ...rt(), ...runtime }, live: { ledger: [] }, commands: [], wakeId: () => 'w1', session: 's', save: async () => true, holds: async () => true, killed: async () => false, problems: [] }
  const s = withLedger(world([r], over), ledger)
  const action = (step: AgentStep): Extract<Action, { kind: 'agent-step' }> => ({
    kind: 'agent-step',
    key: stepKey(r, step, r.attempt),
    class: step === 'design' || step === 'build' ? 'develop' : 'drive',
    rule: 'S2',
    reason: 'step',
    issue: r.issue,
    step,
    life: r.life,
    seq: r.seq,
    attempt: r.attempt,
    branch: r.branch,
    slot: SLOT(r.issue),
    notes: ['owner: keep it small'],
  })
  const spawn = async (step: AgentStep) => {
    const a = action(step)
    const e = start([], a, NOW).entry
    const exec = await stepExecutor()(ctxOf(env, s, e), a)
    return { exec, entry: exec.status === 'running' && exec.agentId !== undefined ? { ...e, agentId: exec.agentId } : e }
  }
  const answer = (step: AgentStep, contract: string, value: unknown) => files.set(stepAnswerPath(LOOP_DIR, action(step).key), `${JSON.stringify({ v: 1, contract, answer: value })}\n`)
  // the result the step's entry ends with at its turn's end, or read by a pass before it
  const atEnd = async (e: LedgerEntry) => (await stepAnswered(ctxOf(env, s, e), e, { agentId: 'agent-1', answer: 'done', reason: 'answer' })).exec
  const early = async (e: LedgerEntry) => stepRecorded(ctxOf(env, s, e), e, false)
  // the turn ended in error after the answer was recorded
  const inError = async (e: LedgerEntry) => (await stepAnswered(ctxOf(env, s, e), e, { agentId: 'agent-1', answer: 'API Error: 500', reason: 'error' })).exec
  return { files, spawns, runs, spawn, answer, atEnd, early, inError }
}

const resultOf = (exec: { outcome?: unknown }): StepResult => (exec.outcome as { result: StepResult }).result

// origin: git's answers for a branch whose head is `head` with `beyond` commits past main, the
// answered head an ancestor of it or not.
function origin(branch: string, head: string | null, beyond = 2, ancestor = true): (argv: string[]) => Reply {
  return argv => {
    if (argv[0] === 'fabriek-implementer-route' || argv[0] === 'fabriek-designer-route') return { stdout: 'opus\n' }
    if (argv[1] === 'ls-remote') return { stdout: head === null ? '' : `${head}\trefs/heads/${branch}\n` }
    if (argv[1] === 'rev-list') return { stdout: `${beyond}\n` }
    if (argv[1] === 'merge-base') return { exitCode: ancestor ? 0 : 1 }
    return {}
  }
}

describe('the build step (4.2, 7.1, 10.8)', () => {
  const r = rec(300, { state: 'building', step: 'build', brief: BRIEF_URL(300) })
  const built = { result: 'built', head: SHA('a'), title: 'Add it', summary: 'It adds it.', evidence: null }

  test('it runs on the routed model (the route logs implementer_routed), spawns the builder in its slot, and writes the build contract\'s job', async () => {
    const h = harness(r, origin('issue-300', SHA('a')))
    const { exec } = await h.spawn('build')
    expect(exec).toMatchObject({ status: 'running', agentId: 'agent-1' })
    expect(h.runs[0]?.argv).toEqual(['fabriek-implementer-route', '300'])
    expect(h.spawns).toHaveLength(1)
    expect(h.spawns[0]).toMatchObject({ subagentType: 'factory-loop:builder', model: 'opus', name: 'build-300-s3-a1' })
    expect(h.spawns[0]?.prompt.split('\n')[0]).toBe(`factory-slot: ${SLOT(300)}`)
    expect(h.spawns[0]?.prompt).toContain('owner: keep it small')
    expect(h.spawns[0]?.prompt).toContain(`Your scratch folder is ${LOOP_DIR}/scratch/300-${LIFE}-s3.`)
    const job = [...h.files.keys()].find(k => k.endsWith('.job.json')) ?? ''
    expect(jobPathOf(stepAnswerPath(LOOP_DIR, stepKey(r, 'build', 1)))).toBe(job)
    expect(parseJob(h.files.get(job) ?? '')).toEqual({ contract: 'build', purpose: null, repo: REPO, issue: 300, branch: 'issue-300' })
  })

  test('a route that fails or prints no model refuses the attempt, never retried, and spawns nothing', async () => {
    for (const reply of [{ exitCode: 2, stderr: 'usage' }, { stdout: 'sonnet\nopus\n' }]) {
      const h = harness(r, () => reply)
      expect((await h.spawn('build')).exec).toMatchObject({ status: 'failed', noRetry: true, summary: expect.stringContaining('refused: fabriek-implementer-route 300') })
      expect(h.spawns).toEqual([])
    }
    expect(routedModel('opus\n')).toBe('opus')
    expect(routedModel('opus sonnet')).toBeNull()
  })

  test('built is ok at its turn\'s end, with origin\'s head, once origin holds the answered head and commits beyond the base; read earlier it waits for the stop gate', async () => {
    const head = SHA('b')
    const h = harness(r, origin('issue-300', head))
    const { entry: e } = await h.spawn('build')
    h.answer('build', 'build', built)
    expect(await h.early(e)).toBeNull()
    const exec = await h.atEnd(e)
    expect(resultOf(exec)).toMatchObject({ event: 'ok', head, data: { title: 'Add it', summary: 'It adds it.', head: SHA('a') } })
    // origin was read in the slot: ls-remote, fetch, ancestry, count
    expect(h.runs.slice(1).map(x => [x.argv.slice(0, 3).join(' '), x.cwd])).toEqual([
      ['git ls-remote origin', SLOT(300)],
      ['git fetch --quiet', SLOT(300)],
      ['git merge-base --is-ancestor', SLOT(300)],
      ['git rev-list --count', SLOT(300)],
    ])
  })

  test('no branch on origin, or none beyond the base, is not-ok (no-commit); a head origin does not hold, or a failed read, is unknown', async () => {
    const cases: [ReturnType<typeof origin>, Partial<StepResult>][] = [
      [origin('issue-300', null), { event: 'not-ok', reason: 'no-commit' }],
      [origin('issue-300', SHA('c'), 0), { event: 'not-ok', reason: 'no-commit' }],
      [origin('issue-300', SHA('c'), 2, false), { event: 'unknown', why: 'bad-answer' }],
      [argv => (argv[1] === 'ls-remote' ? { exitCode: 128, stderr: 'fatal: unable to access' } : origin('issue-300', SHA('c'))(argv)), { event: 'unknown', why: 'cli' }],
      [argv => (argv[1] === 'fetch' ? { exitCode: 1, stderr: 'could not fetch' } : origin('issue-300', SHA('c'))(argv)), { event: 'unknown', why: 'cli' }],
    ]
    for (const [reply, want] of cases) {
      const h = harness(r, reply)
      const { entry: e } = await h.spawn('build')
      h.answer('build', 'build', built)
      expect(resultOf(await h.atEnd(e))).toMatchObject(want)
    }
  })

  test('cannot ends the step when read, before the turn\'s end, with the builder\'s reason for the table (T6)', async () => {
    const h = harness(r, origin('issue-300', SHA('a')))
    const { entry: e } = await h.spawn('build')
    h.answer('build', 'build', { result: 'cannot', reason: 'the API is missing' })
    const exec = await h.early(e)
    expect(exec === null ? null : resultOf(exec)).toMatchObject({ event: 'not-ok', reason: 'cannot', data: { text: 'the API is missing' } })
    expect(h.runs.filter(x => x.argv[0] === 'git')).toEqual([])
  })

  test('a writer is told the newest leftovers file its life\'s slot ops saved (rules-agent.ts leftoversOf, 5.1, 10.2); none saved, no patch; the designer never', async () => {
    const saved = (key: string, op: 'prepare' | 'free', file: string | null, at: number) =>
      done(key, 'slot', { issue: 300, startedAt: at - 1000, endedAt: at, outcome: { kind: 'slot', op, path: SLOT(300), lease: 'L300', head: SHA('a'), killed: 0, leftovers: file } })
    const older = `${LOOP_DIR}/leftovers/300-${LIFE}-free-1.patch`
    const newer = `${LOOP_DIR}/leftovers/300-${LIFE}-s3-2.patch`
    const other = `${LOOP_DIR}/leftovers/300-${lifeOf(NOW - 9 * HOUR)}-s9-3.patch`
    const ledger = [saved('free:L300', 'free', older, NOW - 10 * MIN), saved(prepareKey(r, 1), 'prepare', newer, NOW - 5 * MIN), saved('free:L9', 'free', other, NOW - MIN)]
    const h = harness(r, origin('issue-300', SHA('a')), ledger)
    await h.spawn('build')
    expect(h.spawns[0]?.prompt).toContain(`saved as a patch: ${newer}.`)
    expect(h.spawns[0]?.prompt).not.toContain(older)
    expect(h.spawns[0]?.prompt).not.toContain(other)
    const clean = harness(r, origin('issue-300', SHA('a')), [saved(prepareKey(r, 1), 'prepare', null, NOW - 5 * MIN)])
    await clean.spawn('build')
    expect(clean.spawns[0]?.prompt).not.toContain('saved as a patch')
    const designer = harness(rec(300, { state: 'designing', step: 'design' }), () => ({}), ledger)
    await designer.spawn('design')
    expect(designer.spawns[0]?.prompt).not.toContain(newer)
  })
})

describe('the fix step (8.6, 9.7, 10.8)', () => {
  const r = rec(310, { state: 'fixing', step: 'fix', seq: 6, round: 2, pr: 512, head: SHA('a'), brief: BRIEF_URL(310) })
  const prepared = (head: string) => done(prepareKey(r, 1), 'slot', { issue: 310, outcome: { kind: 'slot', op: 'prepare', path: SLOT(310), lease: 'L310', head, killed: 0 } })
  const t9 = done(transitionKey(r), 'transition', { issue: 310, outcome: { kind: 'transition', row: 'T9', event: 'not-ok', cause: null, from: 'reviewing', to: 'fixing', step: 'review', stored: true, via: 'fix:review' } })
  const review = done(reviewKey(r, SHA('e'), 2, 1), 'agent-step', {
    issue: 310,
    step: 'review',
    outcome: { kind: 'step', step: 'review', result: { event: 'not-ok', reason: 'changes', why: null, head: null, choice: null, data: { findings: [{ id: 'r2-1', severity: 'error' }, { id: 'r2-2', severity: 'info' }] } } },
  })
  const declined = { result: 'declined', summary: 'both wrong', findings: [{ id: 'r2-1', disposition: 'declined', reason: 'the test covers it' }] }

  test('sent by a review, it is told the review\'s answer, and its job requires a disposition for each error finding', async () => {
    const h = harness(r, origin('issue-310', SHA('a')), [t9, review])
    await h.spawn('fix')
    expect(h.spawns[0]).toMatchObject({ subagentType: 'factory-loop:fixer', name: 'fix-310-s6-a1' })
    expect(h.spawns[0]?.prompt).toContain('The review of round 2 asked for changes.')
    expect(h.spawns[0]?.prompt).toContain(`${LOOP_DIR}/answers/`)
    const job = [...h.files.entries()].find(([k]) => k.endsWith('.job.json'))?.[1] ?? ''
    expect(parseJob(job)).toMatchObject({ contract: 'fix', data: { findings: ['r2-1'] } })
    expect(errorFindings(review)).toEqual(['r2-1'])
    expect(errorFindings(null)).toEqual([])
  })

  test('every finding declined and no new head is not-ok, read at once, the reasons for the next round (T12)', async () => {
    const h = harness(r, origin('issue-310', SHA('a')), [prepared(SHA('a'))])
    const { entry: e } = await h.spawn('fix')
    h.answer('fix', 'fix', declined)
    const exec = await h.early(e)
    expect(exec === null ? null : resultOf(exec)).toMatchObject({ event: 'not-ok', reason: 'declined', data: { notes: ['the fixer declined r2-1: the test covers it'] } })
  })

  test('an environment-blocked decline marks its note and gives `blocked` in the data; an unblocked one gives an empty list', async () => {
    const blocked = { result: 'declined', summary: 'no browser', findings: [{ id: 'r2-1', disposition: 'declined', reason: 'no browser to run the capture', blocker: 'environment' }] }
    const h = harness(r, origin('issue-310', SHA('a')), [prepared(SHA('a'))])
    const { entry: e } = await h.spawn('fix')
    h.answer('fix', 'fix', blocked)
    const exec = await h.early(e)
    expect(exec === null ? null : resultOf(exec)).toMatchObject({
      event: 'not-ok',
      reason: 'declined',
      data: { notes: ['the fixer declined r2-1 (environment blocker): no browser to run the capture'], blocked: ['r2-1: no browser to run the capture'] },
    })
    const plain = harness(r, origin('issue-310', SHA('a')), [prepared(SHA('a'))])
    const p = await plain.spawn('fix')
    plain.answer('fix', 'fix', declined)
    const early = await plain.early(p.entry)
    expect(early === null ? null : resultOf(early)).toMatchObject({ data: { blocked: [] } })
  })

  test('a declined answer is never ok: origin moved, no prepared head, or a turn that ended in error, it is not-ok with its reasons', async () => {
    const want = { event: 'not-ok', reason: 'declined', head: null, data: { notes: ['the fixer declined r2-1: the test covers it'] } }
    // the fixer pushed something, then declined: read before its turn ends
    const moved = harness(r, origin('issue-310', SHA('b')), [prepared(SHA('a'))])
    const m = await moved.spawn('fix')
    moved.answer('fix', 'fix', declined)
    const exec = await moved.early(m.entry)
    expect(exec === null ? null : resultOf(exec)).toMatchObject(want)
    expect(resultOf(await moved.atEnd(m.entry))).toMatchObject(want)
    expect(resultOf(await moved.inError(m.entry))).toMatchObject(want)
    // no prepared head to compare with
    const unprepared = harness({ ...r, pr: null, head: null }, origin('issue-310', SHA('b')))
    const u = await unprepared.spawn('fix')
    unprepared.answer('fix', 'fix', declined)
    const early = await unprepared.early(u.entry)
    expect(early === null ? null : resultOf(early)).toMatchObject(want)
  })

  test('a retried fixer keeps the reason it was sent for: after a U2 retry it is still told the review, and its job still requires r2-1', async () => {
    const r2 = { ...r, seq: 7, attempt: 2 }
    const u2 = done(transitionKey(r2), 'transition', { issue: 310, outcome: { kind: 'transition', row: 'U2', event: 'unknown', cause: null, from: 'fixing', to: 'fixing', step: 'fix', stored: true, via: 'unknown:timeout' } })
    const h = harness(r2, origin('issue-310', SHA('a')), [t9, u2, review])
    await h.spawn('fix')
    expect(h.spawns[0]?.prompt).toContain('The review of round 2 asked for changes.')
    const job = [...h.files.entries()].find(([k]) => k.endsWith('.job.json'))?.[1] ?? ''
    expect(parseJob(job)).toMatchObject({ contract: 'fix', data: { findings: ['r2-1'] } })
  })

  test('fixWhyOf: the newest transition of the life that sent the record toward a fixer, up to its seq', () => {
    const tr = (seq: number, row: string, from: IssueState, to: IssueState, via: string) =>
      done(transitionKey({ ...r, seq }), 'transition', { issue: 310, outcome: { kind: 'transition', row, event: 'not-ok', cause: null, from, to, step: null, stored: true, via } })
    const why = (seq: number, ...ledger: LedgerEntry[]) => fixWhyOf(world([{ ...r, seq }], { ledger }), { ...r, seq })
    // T9, then a free re-run and a triage's retry inside fixing
    expect(why(8, tr(6, 'T9', 'reviewing', 'fixing', 'fix:ci'), tr(7, 'U1', 'fixing', 'fixing', 'free:usage'), tr(8, 'X1', 'fixing', 'fixing', 'triage:retry'))).toBe('ci')
    // a triage's fix (X2) is its own reason; X4 shares its via but parks, so it is not one
    expect(why(9, tr(6, 'T9', 'reviewing', 'fixing', 'fix:ci'), tr(8, 'X2', 'fixing', 'fixing', 'triage:fix'), tr(9, 'X4', 'fixing', 'parked', 'triage:fix'))).toBe('triage')
    // parked at the fix cap, resumed through queued (P1, T1): the cap's reason
    expect(why(9, tr(6, 'T9', 'reviewing', 'fixing', 'fix:review'), tr(7, 'T10', 'reviewing', 'parked', 'fix-cap:conflict'), tr(8, 'P1', 'parked', 'queued', 'unpark:op'), tr(9, 'T1', 'queued', 'fixing', 'lease'))).toBe('conflict')
    // a later seq's transition, another life's, or none: not this fixing's
    expect(why(6, tr(6, 'T9', 'reviewing', 'fixing', 'fix:review'), tr(7, 'T9', 'reviewing', 'fixing', 'fix:ci'))).toBe('review')
    expect(why(6)).toBeNull()
  })

  test('sent by red CI, the failed checks come from the record\'s notes (T9), and its job requires a disposition for each', async () => {
    const note = checkNote('Base image result', 'https://github.com/x/y/actions/runs/7/job/70')
    const rc = { ...r, notes: [note] }
    const t9ci = done(transitionKey(rc), 'transition', { issue: 310, outcome: { kind: 'transition', row: 'T9', event: 'not-ok', cause: null, from: 'merge-queue', to: 'fixing', step: 'queue', stored: true, via: 'fix:ci' } })
    const h = harness(rc, origin('issue-310', SHA('a')), [t9ci])
    await h.spawn('fix')
    expect(h.spawns[0]?.prompt).toContain('A check on the PR failed after its one re-run.')
    expect(h.spawns[0]?.prompt).toContain('"result": "unchanged"')
    expect(h.spawns[0]?.prompt).toContain('Never push an empty commit')
    expect(h.spawns[0]?.prompt).toContain('Give each of these findings a disposition: check:7-70.')
    const job = [...h.files.entries()].find(([k]) => k.endsWith('.job.json'))?.[1] ?? ''
    expect(parseJob(job)).toMatchObject({ contract: 'fix', data: { findings: ['check:7-70'] } })
  })

  test('a new head against the prepared one is ok at the turn\'s end; a fix that says it pushed while origin did not move is unknown', async () => {
    const moved = harness(r, origin('issue-310', SHA('b')), [prepared(SHA('a'))])
    const { entry: e } = await moved.spawn('fix')
    moved.answer('fix', 'fix', { result: 'fixed', head: SHA('b'), summary: 'fixed', findings: [{ id: 'r2-1', disposition: 'fixed', reason: 'done' }] })
    expect(await moved.early(e)).toBeNull()
    expect(resultOf(await moved.atEnd(e))).toMatchObject({ event: 'ok', head: SHA('b') })
    const still = harness(r, origin('issue-310', SHA('a')), [prepared(SHA('a'))])
    const s2 = await still.spawn('fix')
    still.answer('fix', 'fix', { result: 'fixed', head: SHA('b'), summary: 'fixed', findings: [] })
    expect(resultOf(await still.atEnd(s2.entry))).toMatchObject({ event: 'unknown', why: 'bad-answer', reason: expect.stringContaining('answered with result unchanged') })
  })

  test('a fix answered unchanged is not-ok from the answer alone, whatever origin did, with notes naming what was fixed', async () => {
    const h = harness(r, origin('issue-310', SHA('a')), [prepared(SHA('a'))])
    const { entry: e } = await h.spawn('fix')
    h.answer('fix', 'fix', { result: 'unchanged', summary: 'edited the PR', evidence: 'ev', findings: [{ id: 'r2-1', disposition: 'fixed', reason: 'edited the description' }] })
    const exec = await h.early(e)
    expect(exec === null ? null : resultOf(exec)).toMatchObject({ event: 'not-ok', reason: 'unchanged', head: null, data: { notes: ['the fixer fixed r2-1 without a code change: edited the description'] } })
    expect(h.runs.filter(x => x.argv[0] === 'git')).toEqual([])
  })
})

describe("a role's model from its setting (#1408)", () => {
  const design = rec(340, { state: 'designing', step: 'design' })
  const build = rec(340, { state: 'building', step: 'build', brief: BRIEF_URL(340) })
  const fix = rec(340, { state: 'fixing', step: 'fix', round: 2, pr: 740, head: SHA('a') })
  const set = { config: { ...CFG, designerModel: 'fable', builderModel: 'sonnet', fixerModel: 'haiku' } }
  const labelled = (label: string) => ({ issues: [issue(340, { labels: [label, 'ready'] })] })
  const routed = (type: string, data: object) => ['fabriek-event', '--type', type, '--issue', '340', '--data', JSON.stringify(data)]

  test('the setting picks the model, no route tool runs, and the loop logs the choice of a design and a build', async () => {
    const d = harness(design, undefined, [], {}, set)
    await d.spawn('design')
    expect(d.spawns[0]?.model).toBe('fable')
    expect(d.runs.map(x => x.argv)).toEqual([routed('designer_routed', { model: 'fable', reason: 'setting', bucket: null, sonnet_pct: null })])

    const b = harness(build, undefined, [], {}, { ...set, engine: 'claude-code' })
    await b.spawn('build')
    expect(b.spawns[0]?.model).toBe('sonnet')
    expect(b.runs.map(x => x.argv)).toEqual([routed('implementer_routed', { model: 'sonnet', reason: 'setting', bucket: null, opus_pct: 0, engine: 'claude-code' })])

    const f = harness(fix, undefined, [], {}, set)
    await f.spawn('fix')
    expect(f.spawns[0]?.model).toBe('haiku')
  })

  test("the issue's model label stands before the setting; a label the engine does not take is no pick", async () => {
    const b = harness(build, undefined, [], labelled('model:opus'), set)
    await b.spawn('build')
    expect(b.spawns[0]?.model).toBe('opus')
    expect(b.runs.map(x => x.argv)).toEqual([routed('implementer_routed', { model: 'opus', reason: 'label', bucket: null, opus_pct: 0 })])

    const other = harness(build, undefined, [], labelled('model:opus'), { ...set, models: { ...CLAUDE_MODELS, fromLabel: () => null } })
    await other.spawn('build')
    expect(other.spawns[0]?.model).toBe('sonnet')
  })

  test('an event that cannot be written stops no step', async () => {
    const h = harness(design, () => { throw new Error('boom') }, [], {}, set)
    await h.spawn('design')
    expect(h.spawns[0]?.model).toBe('fable')
  })
})

describe('the design step (8.7)', () => {
  test('the designer is spawned as a reader on the issue\'s model label, and its answer means a brief (ok), a question or a split (not-ok)', async () => {
    const r = rec(320, { state: 'designing', step: 'design' })
    const h = harness(r, () => ({}), [], { issues: [issue(320, { labels: ['model:sonnet', 'ready'] })] })
    await h.spawn('design')
    // the route printed nothing: the label's model, and the fallback event written
    expect(h.runs.map(x => x.argv[0])).toEqual(['fabriek-designer-route', 'fabriek-event'])
    expect(h.spawns[0]).toMatchObject({ subagentType: 'factory-loop:designer-v2', model: 'sonnet' })
    expect(h.spawns[0]?.prompt).not.toContain('callum-flow:explorer')
    expect(h.spawns[0]?.prompt).toContain('explore with your own reads')
    const { entry: e } = await h.spawn('design')
    h.answer('design', 'design-v2', { kind: 'question', question: 'Which API?' })
    expect(resultOf(await h.atEnd(e))).toMatchObject({ event: 'not-ok', reason: 'question' })
    h.answer('design', 'design-v2', { kind: 'brief', brief: BRIEF })
    expect(resultOf(await h.atEnd(e))).toMatchObject({ event: 'ok', data: { kind: 'brief', brief: BRIEF.trim() } })
  })

  test('the design spawn\'s job data carries the owner notes of the step, without their prefix, and no other note', async () => {
    const r = rec(321, { state: 'designing', step: 'design' })
    const h = harness(r)
    await h.spawn('design')
    const job = [...h.files.keys()].find(k => k.endsWith('.job.json')) ?? ''
    expect(parseJob(h.files.get(job) ?? '')).toEqual({ contract: 'design-v2', purpose: null, repo: REPO, issue: 321, branch: 'issue-321', data: { ownerNotes: ['keep it small'] } })
  })

  describe('the designer\'s route', () => {
    const r = rec(330, { state: 'designing', step: 'design' })
    const FALLBACK = (model: string) => ['fabriek-event', '--type', 'designer_routed', '--issue', '330', '--data', JSON.stringify({ model, reason: 'fallback', bucket: null, sonnet_pct: null })]

    test('the routed alias is the designer\'s model and no fallback is written', async () => {
      for (const alias of ['opus', 'sonnet']) {
        const h = harness(r, argv => (argv[0] === 'fabriek-designer-route' ? { stdout: `${alias}\n` } : {}))
        await h.spawn('design')
        expect(h.runs[0]?.argv).toEqual(['fabriek-designer-route', '330'])
        expect(h.runs).toHaveLength(1)
        expect(h.spawns[0]).toMatchObject({ model: alias })
      }
    })

    test('a route that fails, throws or prints no alias falls back to the label or the agent, writing one fallback event', async () => {
      const failures: Array<(argv: string[]) => Reply> = [
        argv => (argv[0] === 'fabriek-designer-route' ? { exitCode: 2, stderr: 'usage' } : {}),
        argv => {
          if (argv[0] === 'fabriek-designer-route') throw new Error('spawn ENOENT')
          return {}
        },
        argv => (argv[0] === 'fabriek-designer-route' ? { stdout: 'sonnet\nopus\n' } : {}),
        argv => (argv[0] === 'fabriek-designer-route' ? { stdout: 'bad alias!\n' } : {}),
      ]
      for (const reply of failures) {
        const labelled = harness(r, reply, [], { issues: [issue(330, { labels: ['model:sonnet', 'ready'] })] })
        await labelled.spawn('design')
        expect(labelled.spawns[0]?.model).toBe('sonnet')
        expect(labelled.runs.filter(x => x.argv[0] === 'fabriek-event').map(x => x.argv)).toEqual([FALLBACK('sonnet')])
        const plain = harness(r, reply)
        await plain.spawn('design')
        expect(plain.spawns[0]?.model ?? null).toBeNull()
        expect(plain.runs.filter(x => x.argv[0] === 'fabriek-event').map(x => x.argv)).toEqual([FALLBACK('opus')])
      }
    })

    test('a fallback event write that exits 1 or throws still spawns the designer', async () => {
      for (const ev of [() => ({ exitCode: 1 }), () => { throw new Error('boom') }] as Array<() => Reply>) {
        const h = harness(r, argv => (argv[0] === 'fabriek-designer-route' ? { exitCode: 2 } : argv[0] === 'fabriek-event' ? ev() : {}))
        await h.spawn('design')
        expect(h.spawns).toHaveLength(1)
        expect(h.spawns[0]?.model ?? null).toBeNull()
      }
    })
  })

  // the done close: its evidence checked against origin in the slot (fetch, the PR's merge commit,
  // is-ancestor of origin/main), and the branch read for the closed entry
  const DONE = { kind: 'done', evidence: { pr: 812, commit: null, runIt: null }, reason: 'Shipped in PR 812', brief: null }
  const MERGE = SHA('a')
  const PR_HEAD = SHA('b')
  const doneWorld = (over: { pr?: string; ancestor?: number; fetch?: number; branch?: string | null; beyond?: number } = {}) => (argv: string[]): Reply => {
    if (argv[0] === 'gh') return { stdout: over.pr ?? `${MERGE} ${PR_HEAD}\n` }
    if (argv[1] === 'fetch') return { exitCode: over.fetch ?? 0 }
    if (argv[1] === 'merge-base') return { exitCode: over.ancestor ?? 0 }
    if (argv[1] === 'ls-remote') return { stdout: over.branch === null ? '' : `${over.branch ?? SHA('c')}\trefs/heads/issue-321\n` }
    if (argv[1] === 'rev-list') return { stdout: `${over.beyond ?? 0}\n` }
    return {}
  }
  const doneResultOf = async (reply: (argv: string[]) => Reply, answer: unknown = DONE) => {
    const r = rec(321, { state: 'designing', step: 'design' })
    const h = harness(r, reply)
    const { entry: e } = await h.spawn('design')
    h.answer('design', 'design-v2', answer)
    return { result: resultOf(await h.atEnd(e)), runs: h.runs }
  }

  test('a done close is not-ok done once its PR\'s merge commit is an ancestor of origin/main; the data carries the evidence, the checked commit and the branch reading', async () => {
    const { result, runs } = await doneResultOf(doneWorld({ beyond: 0 }))
    expect(result).toMatchObject({
      event: 'not-ok',
      reason: 'done',
      data: { kind: 'done', evidence: { pr: 812 }, checked: MERGE, mergeCommit: MERGE, prHead: PR_HEAD, branch: { sha: SHA('c'), beyond: 0 }, text: `done: PR #812 (merge ${MERGE.slice(0, 7)})` },
    })
    expect(runs.filter(x => x.argv[0] !== 'fabriek-designer-route' && x.argv[0] !== 'fabriek-event').map(x => x.argv.slice(0, 2).join(' '))).toEqual(['git fetch', 'gh pr', 'git merge-base', 'git ls-remote', 'git rev-list'])
    expect(runs.find(x => x.argv[1] === 'merge-base')?.argv).toEqual(['git', 'merge-base', '--is-ancestor', MERGE, 'origin/main'])
    expect(runs.find(x => x.argv[0] === 'gh')?.argv).toContain('--repo')
    expect(runs.filter(x => x.argv[0] === 'git' || x.argv[0] === 'gh').every(x => x.cwd === SLOT(321))).toBe(true)
  })

  test('a done close on a commit checks that commit, and a runIt rides in the notes text; no branch on origin reads as sha null', async () => {
    const answer = { ...DONE, evidence: { pr: null, commit: 'bd2fee14', runIt: `https://github.com/${REPO}/issues/321#issuecomment-5` } }
    const { result, runs } = await doneResultOf(doneWorld({ branch: null }), answer)
    expect(result).toMatchObject({ event: 'not-ok', reason: 'done', data: { checked: 'bd2fee14', branch: { sha: null, beyond: null }, text: `done: commit bd2fee1, https://github.com/${REPO}/issues/321#issuecomment-5` } })
    expect(runs.some(x => x.argv[0] === 'gh')).toBe(false)
    expect(runs.find(x => x.argv[1] === 'merge-base')?.argv[3]).toBe('bd2fee14')
  })

  test('evidence that is not an ancestor of origin/main is a bad answer, so is a PR with no merge commit; a failed read is unknown (cli)', async () => {
    expect((await doneResultOf(doneWorld({ ancestor: 1 }))).result).toMatchObject({ event: 'unknown', why: 'bad-answer', reason: expect.stringContaining('is not on origin/main') })
    expect((await doneResultOf(doneWorld({ ancestor: 128 }))).result).toMatchObject({ event: 'unknown', why: 'cli' })
    expect((await doneResultOf(doneWorld({ pr: `- ${PR_HEAD}\n` }))).result).toMatchObject({ event: 'unknown', why: 'bad-answer', reason: expect.stringContaining('has no merge commit') })
    expect((await doneResultOf(doneWorld({ fetch: 128 }))).result).toMatchObject({ event: 'unknown', why: 'cli', reason: expect.stringContaining('origin did not read') })
    const prFails = (argv: string[]): Reply => (argv[0] === 'gh' ? { exitCode: 1, stderr: 'gh: boom' } : doneWorld()(argv))
    expect((await doneResultOf(prFails)).result).toMatchObject({ event: 'unknown', why: 'cli' })
  })
})

// --- the designer's plan side (rules-work.ts, through planV2) ---------------------------------------------------

const DESIGNED = (brief: string) => ({ kind: 'brief', brief, question: null, children: [] })

describe('the designer\'s plan (8.7, T2 to T4)', () => {
  const r = rec(330, { state: 'designing', step: 'design' })
  const comment = entryKey(r, 'comment')
  const answered = (data: unknown, event: 'ok' | 'not-ok' = 'ok') => stepDone(r, 'design', { event, reason: event === 'ok' ? null : 'question', data })

  test('a brief is posted on the issue, whole, before the step is ok; its comment\'s URL is the record\'s brief (T2)', () => {
    const long = `${BRIEF}\n${'x'.repeat(6000)}`
    const p = plan(withLedger(world([r]), [answered(DESIGNED(long))]))
    expect(transitionOf(p, 330)).toBeUndefined()
    expect(of(p, 330)).toEqual([expect.objectContaining({ kind: 'comment', key: comment, on: 'issue', number: 330, body: long })])
    const running = plan(withLedger(world([r]), [answered(DESIGNED(long)), entry(comment, 'comment', { issue: 330, status: 'running', endedAt: null })]))
    expect(of(running, 330)).toEqual([])
    expect(said(running, 330)).toContain('the brief on the issue: it runs')
    const posted = plan(withLedger(world([r]), [answered(DESIGNED(long)), done(comment, 'comment', { issue: 330, outcome: { kind: 'cli', exit: 0, detail: BRIEF_URL(330) } })]))
    expect(transitionOf(posted, 330)).toMatchObject({ row: 'T2', next: { state: 'building', brief: BRIEF_URL(330) } })
  })

  test('a brief comment that used up its attempts holds the record, and the owner hears (4.5)', () => {
    const p = plan(withLedger(world([r]), [answered(DESIGNED(BRIEF)), entry(comment, 'comment', { issue: 330, status: 'failed', attempts: 3, summary: 'gh issue comment: exit 1' })]))
    expect(transitionOf(p, 330)).toBeUndefined()
    expect(said(p, 330)).toContain(`stalled: ${comment}: gh issue comment: exit 1`)
  })

  test('a question parks the record with it at once, posting nothing (T3)', () => {
    const p = plan(withLedger(world([r]), [answered({ kind: 'question', brief: null, question: 'Which API?', children: [] }, 'not-ok')]))
    expect(of(p, 330).filter(a => a.kind === 'comment')).toEqual([])
    expect(transitionOf(p, 330)).toMatchObject({ row: 'T3', next: { state: 'parked', question: 'Which API?', resumeTo: 'designing' } })
  })

  test('a split makes each child once the siblings it waits on exist, then posts the plan, then closes the record (T4); the parent\'s release lists the children', () => {
    const children = [
      { key: 'b', title: 'Part two', why: 'Waits on the owner', body: 'two', blockedBy: ['a'], ready: false, decision: 'Which API shape?' },
      { key: 'a', title: 'Part one', why: 'The loop side', body: 'one', blockedBy: [], ready: true, decision: null },
      { key: 'c', title: 'Part three', why: 'The image side', body: 'three', blockedBy: [], ready: true },
    ]
    const split = stepDone(r, 'design', { event: 'not-ok', reason: 'split', data: { kind: 'split', brief: 'the plan', question: null, reasons: REASONS, children } })
    const first = plan(withLedger(world([r]), [split]))
    const made = (a: Action) => (a.kind === 'split' ? [a.child.key, a.blockedBy] : [])
    expect(of(first, 330).map(made)).toEqual([['a', []], ['c', []]])
    const child = (key: string, n: number) => done(childKey(r, key), 'split', { issue: 330, outcome: { kind: 'split', child: n } })
    const second = plan(withLedger(world([r]), [split, child('a', 601), child('c', 603)]))
    expect(of(second, 330).map(made)).toEqual([['b', [601]]])
    expect(transitionOf(second, 330)).toBeUndefined()
    const third = plan(withLedger(world([r]), [split, child('a', 601), child('c', 603), child('b', 602)]))
    // the regression: the not-ready child is claimed to park on its decision, and only that one, before the plan is posted
    expect(of(third, 602).map(a => (a.kind === 'claim' ? [a.issue, a.park, a.rule, a.class] : a.kind))).toEqual([[602, { question: 'Which API shape?', parent: 330 }, 'S2', 'free']])
    expect(third.actions.filter(a => a.kind === 'claim')).toHaveLength(1)
    expect(of(third, 330).some(a => a.kind === 'comment')).toBe(false)
    expect(transitionOf(third, 330)).toBeUndefined()
    const claim = of(third, 602).find(a => a.kind === 'claim')?.key ?? ''
    expect(claim).toBe(`i602/claim/${lifeOf(NOW)}`)
    const claimed = done(claim, 'claim', { issue: 602, outcome: { kind: 'claim', result: 'claimed', park: { question: 'Which API shape?', parent: 330 } } })
    const fourth = plan(withLedger(world([r]), [split, child('a', 601), child('c', 603), child('b', 602), claimed]))
    expect(fourth.actions.some(a => a.kind === 'claim')).toBe(false)
    const post = of(fourth, 330).find((a): a is Extract<Action, { kind: 'comment' }> => a.kind === 'comment')
    expect(post?.body).toBe(
      [
        'the plan',
        '',
        'Why this split:',
        `- Why split: ${REASONS.why_split}`,
        `- Why this many parts: ${REASONS.why_count}`,
        `- Why these parts: ${REASONS.why_parts}`,
        `- Why this order: ${REASONS.why_order}`,
        '',
        'Split by the factory loop into:',
        '- #602: Part two - Waits on the owner (waits on an owner decision)',
        '- #601: Part one - The loop side',
        '- #603: Part three - The image side',
      ].join('\n'),
    )
    const posted = done(entryKey(r, 'comment'), 'comment', { issue: 330, outcome: { kind: 'cli', exit: 0, detail: BRIEF_URL(330) } })
    const t = transitionOf(plan(withLedger(world([r]), [split, child('a', 601), child('c', 603), child('b', 602), claimed, posted])), 330)
    expect(t).toMatchObject({ row: 'T4', next: { state: 'closed', why: 'split', notes: ['split into #602, #601, #603'] } })
    if (t === undefined) return
    const after = plan(withLedger(world([t.next]), [split, child('a', 601), child('c', 603), child('b', 602), claimed, posted, done(t.key, 'transition', { issue: 330, outcome: { kind: 'transition', row: 'T4', event: 'not-ok', cause: null, from: 'designing', to: 'closed', step: 'design', stored: true, via: 'split' } })]))
    expect(of(after, 330).find(a => a.kind === 'release-parent')).toMatchObject({ created: [601, 602, 603], reasons: REASONS, childWhys: ['The loop side', 'Waits on the owner', 'The image side'] })
    // the design entry gone from the ledger: the release still happens, with null reasons
    const gone = plan(withLedger(world([t.next]), [child('a', 601), child('c', 603), child('b', 602), posted, done(t.key, 'transition', { issue: 330, outcome: { kind: 'transition', row: 'T4', event: 'not-ok', cause: null, from: 'designing', to: 'closed', step: 'design', stored: true, via: 'split' } })]))
    expect(of(gone, 330).find(a => a.kind === 'release-parent')).toMatchObject({ created: [601, 602, 603], reasons: null, childWhys: null })
  })

  test('a not-ready child\'s checked decision parts ride on its claim\'s park, and a child without them parks with the text alone', () => {
    const parts = { decision: 'Which API shape?', context: null, options: [{ key: 'A' as const, title: 'One', detail: null }, { key: 'B' as const, title: 'Two', detail: 'More.' }], recommended: 'A' as const, recommendation: 'Simpler.' }
    const children = [
      { key: 'a', title: 'Part one', why: 'The loop side', body: 'one', blockedBy: [], ready: true, decision: null },
      { key: 'b', title: 'Part two', why: 'Waits on the owner', body: 'two', blockedBy: [], ready: false, decision: 'Which API shape?', decisionParts: parts },
      { key: 'c', title: 'Part three', why: 'Waits too', body: 'three', blockedBy: [], ready: false, decision: 'Old text' },
    ]
    const split = stepDone(r, 'design', { event: 'not-ok', reason: 'split', data: { kind: 'split', brief: 'the plan', question: null, reasons: REASONS, children } })
    const child = (key: string, n: number) => done(childKey(r, key), 'split', { issue: 330, outcome: { kind: 'split', child: n } })
    const p = plan(withLedger(world([r]), [split, child('a', 601), child('b', 602), child('c', 603)]))
    expect(p.actions.filter(a => a.kind === 'claim').map(a => (a.kind === 'claim' ? [a.issue, a.park] : null))).toEqual([
      [602, { question: 'Which API shape?', parent: 330, parts }],
      [603, { question: 'Old text', parent: 330 }],
    ])
  })

  test('an older design answer with no reasons or whys still plans: the comment lists the children as before, the release carries null', () => {
    const children = [
      { key: 'a', title: 'Part one', body: 'one', blockedBy: [], ready: true },
      { key: 'b', title: 'Part two', body: 'two', blockedBy: [], ready: true },
    ]
    const split = stepDone(r, 'design', { event: 'not-ok', reason: 'split', data: { kind: 'split', brief: 'the plan', question: null, children } })
    const child = (key: string, n: number) => done(childKey(r, key), 'split', { issue: 330, outcome: { kind: 'split', child: n } })
    const post = of(plan(withLedger(world([r]), [split, child('a', 601), child('b', 602)])), 330).find((a): a is Extract<Action, { kind: 'comment' }> => a.kind === 'comment')
    expect(post?.body).toBe('the plan\n\nSplit by the factory loop into:\n- #601: Part one\n- #602: Part two')
  })

  test('a child blocked by an existing issue is made in the first pass with it, and its sibling follows with both', () => {
    const children = [
      { key: 'a', title: 'Part one', body: 'one', blockedBy: ['#57'], ready: true },
      { key: 'b', title: 'Part two', body: 'two', blockedBy: ['a', '#57'], ready: true },
    ]
    const split = stepDone(r, 'design', { event: 'not-ok', reason: 'split', data: { kind: 'split', brief: 'the plan', question: null, children } })
    const made = (a: Action) => (a.kind === 'split' ? [a.child.key, a.blockedBy] : [])
    expect(of(plan(withLedger(world([r]), [split])), 330).map(made)).toEqual([['a', [57]]])
    const a = done(childKey(r, 'a'), 'split', { issue: 330, outcome: { kind: 'split', child: 601 } })
    expect(of(plan(withLedger(world([r]), [split, a])), 330).map(made)).toEqual([['b', [601, 57]]])
  })

  test('a done close posts nothing in the step: it is not-ok done at once, and T18 closes the record why done, the evidence in its notes', () => {
    const data = { kind: 'done', brief: null, question: null, children: [], evidence: { pr: 812, commit: null, runIt: null }, reason: 'Shipped', text: 'done: PR #812 (merge aaaaaaa)', checked: SHA('a'), mergeCommit: SHA('a'), prHead: SHA('b'), branch: { sha: SHA('c'), beyond: 0 } }
    const p = plan(withLedger(world([r]), [stepDone(r, 'design', { event: 'not-ok', reason: 'done', data })]))
    expect(of(p, 330).filter(a => a.kind === 'comment')).toEqual([])
    expect(transitionOf(p, 330)).toMatchObject({ row: 'T18', via: 'done', next: { state: 'closed', why: 'done', notes: ['done: PR #812 (merge aaaaaaa)'] } })
    expect(designOf(stepDone(r, 'design', { event: 'not-ok', reason: 'done', data }))).toMatchObject({ kind: 'done', evidence: { pr: 812 }, checked: SHA('a'), prHead: SHA('b'), branch: { sha: SHA('c'), beyond: 0 } })
    // an answer with no evidence is a bad answer
    const bare = plan(withLedger(world([r]), [stepDone(r, 'design', { event: 'not-ok', reason: 'done', data: { kind: 'done' } })]))
    expect(transitionOf(bare, 330)).toMatchObject({ row: 'U2', via: 'unknown:bad-answer' })
  })

  describe('an upstream request (8.7)', () => {
    const OWN_UP = 'cbundy/dev-system'
    const answer = {
      kind: 'upstream',
      brief: null,
      question: null,
      children: [],
      reason: 'the reader drops a quote',
      upstream: { repo: OWN_UP, request: 'bug', title: 'The reader drops a quote', body: 'It does.', authority: { kind: 'owner', source: 'note', quote: 'raise it upstream' } },
    }
    const asked = (extra: LedgerEntry[] = []) => withLedger(world([r]), [stepDone(r, 'design', { event: 'not-ok', reason: 'upstream', data: { ...answer, text: 'x' } }), ...extra])
    const key = upstreamKey(r)
    const raised = (n: number) => done(key, 'upstream', { issue: 330, outcome: { kind: 'upstream', repo: OWN_UP, issue: n, made: true } })

    test('designResult maps an upstream answer to not-ok upstream, with the answer as data', () => {
      expect(designResult(answer)).toMatchObject({ event: 'not-ok', reason: 'upstream', data: { kind: 'upstream', upstream: { repo: OWN_UP } } })
    })

    test('the plan makes exactly one upstream action, keyed by the seq, with the marker, the request and the log fields; the record does not move', () => {
      const p = plan(asked())
      expect(of(p, 330)).toEqual([
        expect.objectContaining({
          kind: 'upstream',
          key: `i330/l${LIFE}/s3/upstream`,
          target: OWN_UP,
          request: 'bug',
          title: 'The reader drops a quote',
          body: 'It does.',
          marker: upstreamMarker(REPO, r),
          authority: { kind: 'owner', source: 'note' },
          fields: { repo: OWN_UP, request: 'bug', authority: 'owner', source: 'note' },
        }),
      ])
      expect(transitionOf(p, 330)).toBeUndefined()
      // running: held, nothing planned twice
      const running = plan(asked([entry(key, 'upstream', { issue: 330, status: 'running', endedAt: null })]))
      expect(of(running, 330)).toEqual([])
      expect(said(running, 330)).toContain(`upstream: the issue in ${OWN_UP}: it runs`)
    })

    test('once the issue is raised, the step is a wait on it in its repo and T16 takes the record to waiting, parking nothing', () => {
      const p = plan(asked([raised(1300)]))
      expect(of(p, 330).filter(a => a.kind === 'upstream')).toEqual([])
      const wait = { kind: 'issue-closed', issue: 1300, repo: OWN_UP }
      expect(transitionOf(p, 330)).toMatchObject({
        row: 'T16',
        via: 'wait',
        next: { state: 'waiting', wait: [wait], resumeTo: 'designing', notes: [`raised ${OWN_UP}#1300 upstream (bug): the reader drops a quote`] },
      })
      expect(transitionOf(p, 330)?.next.state).not.toBe('parked')
    })

    test('the same issue found again (made false) waits the same; an answer with no request is a bad answer', () => {
      const found = done(key, 'upstream', { issue: 330, outcome: { kind: 'upstream', repo: OWN_UP, issue: 1250, made: false } })
      expect(transitionOf(plan(asked([found])), 330)).toMatchObject({ row: 'T16', next: { wait: [{ kind: 'issue-closed', issue: 1250, repo: OWN_UP }] } })
      const bad = plan(withLedger(world([r]), [stepDone(r, 'design', { event: 'not-ok', reason: 'upstream', data: { kind: 'upstream', reason: 'x' } })]))
      expect(transitionOf(bad, 330)).toMatchObject({ row: 'U2', via: 'unknown:bad-answer' })
    })
  })

  test('a design answer with no kind the plan reads goes down the unknown path', () => {
    expect(transitionOf(plan(withLedger(world([r]), [answered({ brief: 'x' })])), 330)).toMatchObject({ row: 'U2', via: 'unknown:bad-answer' })
  })
})

describe('the builder\'s and the fixer\'s results through the table (T5, T6, T11, T12)', () => {
  test('a build with its head on origin goes to reviewing; no commit to triage; a fixer\'s new head back to review, its declines too, as notes', () => {
    const b = rec(340)
    expect(transitionOf(plan(withLedger(world([b]), [stepDone(b, 'build', { event: 'ok', head: SHA('a'), data: { result: 'built', title: 't' } })])), 340)).toMatchObject({ row: 'T5', next: { state: 'reviewing', head: SHA('a'), round: 1 } })
    expect(transitionOf(plan(withLedger(world([b]), [stepDone(b, 'build', { event: 'not-ok', reason: 'no-commit', data: { text: 'origin has no branch issue-340' } })])), 340)).toMatchObject({
      row: 'T6',
      next: { step: 'triage', notes: [expect.stringContaining('origin has no branch issue-340')] },
    })
    const f = rec(341, { state: 'fixing', step: 'fix', round: 1 })
    expect(transitionOf(plan(withLedger(world([f]), [stepDone(f, 'fix', { event: 'ok', head: SHA('b') })])), 341)).toMatchObject({ row: 'T11', next: { state: 'reviewing', head: SHA('b'), round: 2 } })
    const notes = ['the fixer declined r1-1: the test covers it']
    expect(transitionOf(plan(withLedger(world([f]), [stepDone(f, 'fix', { event: 'not-ok', reason: 'declined', data: { notes } })])), 341)).toMatchObject({ row: 'T12', next: { state: 'reviewing', notes, round: 2 } })
    const fixedNotes = ['the fixer fixed r1-1 without a code change: edited the PR']
    expect(transitionOf(plan(withLedger(world([f]), [stepDone(f, 'fix', { event: 'not-ok', reason: 'unchanged', data: { notes: fixedNotes } })])), 341)).toMatchObject({ row: 'T17', via: 'unchanged', next: { state: 'reviewing', notes: fixedNotes, round: 2 } })
  })
})
