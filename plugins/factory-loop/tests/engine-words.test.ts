// What the loop writes names the engine's own things in the engine's own words (hooks/host.ts
// EngineWords): run here with the words of an engine that is not Claude Code, no text says one of
// Claude Code's. The intake reader's prompt has its cases beside its own tests.
import { describe, expect, test } from 'claude-code/testing'

import { ctxOf } from '../hooks/act'
import type { ActEnv } from '../hooks/act'
import { wakeEnded } from '../hooks/act-between'
import { CLAUDE_WORDS } from '../hooks/claude-words'
import type { ActIo } from '../hooks/exec'
import type { EngineWords } from '../hooks/host'
import { start } from '../hooks/ledger'
import type { Runtime } from '../hooks/observe'
import { commandRule, wakePointer } from '../hooks/prompts'
import type { Action } from '../hooks/types'
import { lifeOf, prKey, reviewKey, stepKey } from '../hooks/v2/keys'
import { emptyV2State } from '../hooks/v2/observe'
import { planV2 } from '../hooks/v2/plan'
import { readWorkspace } from '../hooks/v2/sources-workspace'
import { stepAnswered, stepExecutor } from '../hooks/v2/steps'
import { madeRecord } from '../hooks/v2/table'
import type { AgentStep, IssueState } from '../hooks/v2/types'
import { WORKSPACE_GRACE_MS } from '../hooks/v2/workspace'
import type { WorkspaceRead } from '../hooks/v2/workspace'
import { answerSpec, wakeExecutors } from '../hooks/wake'
import { CLAUDE_NAMES, DEVICE, NOW, OTHER_WORDS, PLUGIN_ROOT, config, entry, state } from './fixtures'
import { LOOP_DIR, REPO, TOOLS } from './host'

const HEAD = 'a'.repeat(40)
const PATCH = 'b'.repeat(40)
const PR = 44

// world: one issue whose step runs on an engine with other words, and what the loop started, sent and
// submitted there.
function world(step: AgentStep, at: IssueState) {
  const prompts: string[] = []
  const files = new Map<string, string>()
  const io: ActIo = {
    now: async () => NOW,
    run: async argv => ({ exitCode: 0, stdout: argv[0]?.endsWith('-route') === true ? 'opus\n' : '', stderr: '' }),
    spawnAgent: async input => (prompts.push(input.prompt), { agentId: 'agent-1' }),
    stopAgent: async () => ({ stopped: true }),
    submit: async text => void prompts.push(text),
    rename: async () => undefined,
    usage: async () => ({ fiveHour: 10, sevenDay: 10 }),
    readFile: async path => files.get(path) ?? null,
    writeFile: async (path, text) => void files.set(path, text),
  }
  const rt: Runtime = { mode: 'act', repo: REPO, device: DEVICE, runSource: 'local', poolSize: 16, cwd: '/work', loopDir: LOOP_DIR, sink: null, env: {}, toolsDir: TOOLS, pluginRoot: PLUGIN_ROOT, words: OTHER_WORDS, config: config({ mode: 'act' }), configProblems: [] }
  const env: ActEnv = { io, rt, live: { ledger: [] }, commands: [], wakeId: () => 'w1', session: 's', save: async () => true, holds: async () => true, killed: async () => false, problems: [] }
  const r = { ...madeRecord({ issue: 300, life: lifeOf(NOW), branch: 'issue-300', pr: PR, others: [] }, NOW), state: at, step, head: HEAD, brief: `https://github.com/${REPO}/issues/300#issuecomment-1300` }
  const pr = { pr: PR, issue: 300, state: 'open' as const, head: HEAD, mergedHead: null, closedAt: null, mergeable: 'clean' as const, author: 'octocat', base: null, baseRef: 'main', checks: [], patch: PATCH, readAt: NOW, labels: [] }
  const ensured = entry(prKey(r, 'ensure'), 'pr', { issue: 300, outcome: { kind: 'pr', pr: PR, created: true, reopened: false } })
  const s = { ...state(), ledger: [ensured], v2: { ...emptyV2State(NOW, [r]), prs: { prs: [pr] } } }
  const action: Extract<Action, { kind: 'agent-step' }> = { kind: 'agent-step', key: step === 'review' ? reviewKey(r, PATCH, 1, 1) : stepKey(r, step, 1), class: 'drive', rule: 'S2', reason: 'step', issue: 300, step, life: r.life, seq: r.seq, attempt: 1, branch: r.branch, slot: '/slots/300', notes: [] }
  return { prompts, env, s, action }
}

describe("the engine's own words (host.ts EngineWords)", () => {
  const STEPS: [AgentStep, IssueState][] = [['design', 'designing'], ['build', 'building'], ['review', 'reviewing'], ['fix', 'fixing'], ['triage', 'building']]
  for (const [step, at] of STEPS) {
    test(`the ${step} agent's prompt, and the message to one that recorded no answer`, async () => {
      const w = world(step, at)
      const e = start([], w.action, NOW).entry
      const exec = await stepExecutor()(ctxOf(w.env, w.s, e), w.action)
      expect(exec).toMatchObject({ status: 'running', agentId: 'agent-1' })
      const prompt = w.prompts[0] ?? ''
      for (const part of [commandRule(OTHER_WORDS), 'in every <shell> call', '<how>', '<then>']) expect(prompt).toContain(part)
      expect(prompt).not.toMatch(CLAUDE_NAMES)
      const answered = await stepAnswered(ctxOf(w.env, w.s, e), { ...e, agentId: 'agent-1' }, { agentId: 'agent-1', answer: 'done', reason: 'answer' })
      expect(answered.repair).toBe('Your answer was not recorded: no answer was recorded with the answer <by>. Record it now with <at> and the JSON object your prompt asks for, then end your turn.')
    })
  }

  test('a wake, its reminder and the answer tool', async () => {
    const w = world('build', 'building')
    const action: Action = { kind: 'task', wake: 'release', key: 'task:release:v1:x', class: 'drive', rule: 'F', reason: 'release', issue: null, fields: { tag: 'v1' }, context: [] }
    await wakeExecutors.task?.(ctxOf(w.env, w.s, start([], action, NOW).entry), action)
    w.env.live.ledger = [entry(action.key, 'task', { status: 'running', endedAt: null, wakeId: 'w1', turnId: 't1', wake: 'release' })]
    const { prompts } = await wakeEnded(w.env, { turnId: 't1', answer: '', reason: 'answer' })
    expect([...w.prompts, ...prompts].map(p => p.split('\n').at(-1))).toEqual([wakePointer(OTHER_WORDS), wakePointer(OTHER_WORDS)])
    expect(answerSpec(OTHER_WORDS).description).toContain('one the <judge> skill allows')
    expect(answerSpec(OTHER_WORDS).description).not.toMatch(CLAUDE_NAMES)
  })

  test('the companion that is not there, and what the owner is told', async () => {
    const io = { readFile: async () => Promise.reject(new Error('not there')) }
    const read = (words: EngineWords) => readWorkspace(io, LOOP_DIR, 's', 'p', NOW, words)
    const tell = (workspace: WorkspaceRead) => {
      const s = { ...state({ loadedAt: NOW - WORKSPACE_GRACE_MS }), v2: { ...emptyV2State(NOW, []), workspace } }
      return planV2(s, config({ mode: 'act' })).actions.flatMap(a => (a.kind === 'tell' && a.wake === 'workspace' ? [a.context] : []))
    }
    const theirs = await read(OTHER_WORDS)
    expect(theirs).toEqual({ session: 's', process: 'p', ok: false, why: '<companion> is not loaded in this session (s): no handshake', fix: '<loadCompanion>' })
    expect(tell(theirs)).toEqual([['<companion> is not loaded in this session (s): no handshake', '<loadCompanion> Until then no agent step starts.']])
    const why = 'the companion plugin factory-loop-workspace is not loaded in this session (s): no handshake'
    const claudes = await read(CLAUDE_WORDS)
    expect(claudes).toEqual({ session: 's', process: 'p', ok: false, why })
    expect(tell(claudes)).toEqual([[why, 'Enable the factory-loop-workspace plugin beside factory-loop in this workspace, then restart the session. Until then no agent step starts.']])
  })
})
