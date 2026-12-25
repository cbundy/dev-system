// The factory loop's data: what observe builds (State), what plan returns (Action), and
// what the ledger keeps. docs/factory-loop/v2/SPEC.md section 13 is the contract; the section numbers below
// are its. Types only, so the pure planner can import it. The v2 rule layer's vocabulary
// (docs/factory-loop/v2/SPEC.md) is v2/types.ts's; its action kinds, actions, outcomes and State
// fields join the unions here, so the dispatcher, the ledger and the store carry them.
import type { AgentStep, IssueState, ParkParts, SplitReasons, StateTimeouts, V2Action, V2ActionKind, V2Outcome, V2State } from './v2/types'
import type { CapInfo } from './v2/capacity'
import type { QueueView } from './v2/queue-view'
import type { QueueScoreWeights, ScoreResult } from './v2/score'
import type { HoldView } from './session-hold'

export type Ms = number

export type Tier = 'normal' | 'slow' | 'stop-new' | 'stop-all'

// Each action has one class; the tier decides which classes may run (v2 SPEC 13.5.2).
export type ActionClass = 'free' | 'owner' | 'drive' | 'develop' | 'start'

export type SourceName = 'factory' | 'facts' | 'runs' | 'queue' | 'github' | 'usage' | 'pool' | 'milestone'

// ok: the last read worked. at: when the data in State was read (null: never).
export type Source = { ok: boolean; at: Ms | null; error?: string }

// Each window's reading and when it resets: a reading taken before its window reset counts as
// zero once the reset has passed (the next read confirms it).
export type Usage = {
  fiveHour: number | null
  sevenDay: number | null
  fiveHourResetsAt: Ms | null
  sevenDayResetsAt: Ms | null
  unavailable: boolean
  // API-key mode (spend.ts): the reading is spend against a budget, not windows; spend null with
  // unavailable is a missing reading and reason is its code (tierOf holds it at stop-new)
  auth?: 'api-key'
  spend?: { usd: number; budgetUsd: number; resetsAt: Ms } | null
  reason?: string
}

export type Brief = { url: string; at: Ms }

export type IssueView = {
  number: number
  state: IssueState | null
  // a closed issue that was merged (factory-state-map.ts); false for any other
  merged: boolean
  stateSince: Ms | null
  holder: string | null
  run: string | null
  pr: number | null
  stuck: string | null
  open: boolean | null
  trusted: boolean | null
  labels: string[] | null
  blockedBy: number | null
  // the open issues waiting on this one, or null if unread
  blocking: number | null
  subIssues: number | null
  // the open issues of this repo this one blocks, from the read's `blocking` list; null if unread
  blockingList: number[] | null
  // the newest closed_at among its listed closed blockers; null if none or unread
  blockersClosedAt: Ms | null
  // the parent's number when the parent is in this repo; null if none or unread
  parent: number | null
  // the parent's other sub-issues in this repo (itself left out); null if unread
  siblings: { number: number; open: boolean }[] | null
  // the body's version (the reader's body_sha, 16 hex); null: not read, or an image that does not give it
  bodyVersion: string | null
  // the title marks it a tracker (config trackerTitle, e.g. 'Epic: ...'), or null if unread
  epic: boolean | null
  // a tracker's open sub-issues, nested ones included, ascending, from its timeline; read only
  // for trackers named in control.only (D-35). null: not read.
  subIssueList: number[] | null
  brief: Brief | null
  delegatedBrief: string | null
  // the factory source shows the holder's claim lapsed: its lease ended then, with no renewal (v2 H1)
  claimLapsedAt: Ms | null
  // the newest `reclaimed` event of the issue: a sweep or a release gave its claim back (v2 H1)
  reclaimedAt: Ms | null
  // the newest `ready` event of the issue, or null if none
  readyAt: Ms | null
}

export type RunState =
  | 'merge-ready'
  | 'head-mismatch'
  | 'conflict'
  | 'ci-stalled'
  | 'parked'
  | 'failed'
  | 'cancelled'
  | 'running'
  | 'pending'

export type RunView = {
  branch: string
  issue: number | null
  run: string
  state: RunState
  head: string | null
  step: string | null
  detail: string | null
  pr: number | null
  since: Ms | null
  reviewFixRounds: number
  verdicts: string[]
  superseded: boolean
}

// The main checkout, where every agent the loop starts begins and its own commands run (#544):
// the branch checked out (null when HEAD is detached), its commit, origin's default branch and
// the tracked paths with changes (untracked files are not the checkout moving). A read that
// failed is { error }. It also carries the branch's upstream (`origin/main`) and its ahead and behind
// counts against it (null when git prints none: no upstream, a detached HEAD).
export type Checkout =
  | { branch: string | null; head: string | null; defaultBranch: string; dirty: string[]; upstream: string | null; ahead: number | null; behind: number | null }
  | { error: string }

// A treehouse pool slot (#563): the branch checked out (null when detached), and the lease's
// id, start and branch: the branch it has checked out, else the newest issue branch its HEAD
// reflog shows checked out since the lease began (an implementer detaches its slot once the
// pipeline holds the branch). dirty: uncommitted changes, untracked files included, read only for
// a slot rule H3 might return (null: not read).
export type Slot = {
  path: string
  branch: string | null
  state: string
  dirty: boolean | null
  busy: boolean
  lease: string | null
  leasedAt: Ms | null
  leaseBranch: string | null
}
export type Pool = { free: number; total: number; slots: Slot[] }

export type AgentStatus = 'pending' | 'running' | 'waiting' | 'idle' | 'completed' | 'failed' | 'killed'
export type AgentView = { id: string; type: string; status: AgentStatus }

export type Bump = 'patch' | 'minor' | 'major'
// openIssues: the numbers of the open issue lines (not PRs), in the order listed
// oldestClosedAt: when the oldest closed issue of the milestone closed (ISO); absent: not read; null: none, the list was full, or the read failed
export type Milestone = { open: number; closed: number; openIssues: number[]; expected: Bump | null; oldestClosedAt?: string | null }
// ReleaseInfo: the last release tag (null: the repo has no release yet) and when the oldest merge
// into the default branch since that tag happened (null: unknown or none)
export type ReleaseInfo = { tag: string | null; oldest: Ms | null }

export type Control = {
  paused: number[]
  noNewWork: boolean
  skip: number[]
  priority: number[]
  only: number[]
  serial: boolean
  usageOverride: { untilPct: number; expiresAt: Ms } | null
  // an update is due (rule H4, D-15): set by the reconciler or `/factory update`
  updateDue: { reason: string; at: Ms } | null
  // the restart for an update failed (driver-pass-log failUpdate): the update is no longer due, and the owner's notice lasts until `update <reason>` or `update off`
  updateFailed: { reason: string; at: Ms; failedAt: Ms; error: string } | null
  // a v2 resume carries its note for the issue's next step (v2 SPEC 11, P1)
  resumed: { subject: string; at: Ms; note?: string }[]
  dropped: { issue: number; at: Ms }[]
  notes: { issue: number | null; text: string; at: Ms }[]
}

export type AgentType = 'designer' | 'implementer' | 'adjudicator' | 'fixer'
export type AdjudicatorPurpose = 'gate' | 'weakening' | 'merge'
export type FixerPurpose = 'gate' | 'conflict' | 'regate' | 'weakening' | 'review' | 'guard' | 'handoff' | 'resume'
export type Rollout = 'merge' | 'run-it' | 'keep-open'

// An adjudicator's one ACTION line, parsed (the retired v1 adjudicator reply). `merge` and `hold` answer purpose
// merge only (rule M4, D-05).
export type AdjudicatorAction =
  | { type: 'approve'; reason: string | null }
  // ignore: the judged findings the fix leaves unselected, declined by name (respond --ignore,
  // the adjudicator's own rule); null when none
  | { type: 'fix'; findings: string | null; instructions: string | null; addFinding: string | null; ignore: string | null }
  | { type: 'skip' }
  | { type: 'escalate'; why: string }
  | { type: 'fixer'; instructions: string }
  | { type: 'merge' }
  | { type: 'hold'; reason: string }

// The merge adjudicator's report lines (the retired v1 adjudicator reply): SUMMARY, BUMP and FLAGS. A flag marks what
// release sequencing must know: a base image or template change, a restart, a run-it rollout.
export type MergeFlag = 'image' | 'template' | 'restart' | 'run-it'
export type MergeReport = { summary: string; bump: Bump; bumpReason: string; flags: MergeFlag[] }

// What an executor recorded about a finished action (v2 SPEC 13.7). An agent reply the parser
// cannot read is recorded as a failed attempt, except the designer's, which goes to the
// model as `judge(report)` and is recorded as { unparsed: true }.
export type Outcome =
  // a CLI's exit code; on failure the first 2 000 characters of its stderr (v2 SPEC 13.10 item 1)
  // a done ci-rerun also carries the job and test names its failed jobs' log named, null when none were read (v2 SPEC 8.5)
  | { kind: 'cli'; exit: number; detail?: string; failedJobs?: string[] | null; failedTests?: string[] | null }
  // park: the question a not-ready split child parks on and the parent that was split (v2 SPEC 8.7); only on a claimed result
  | { kind: 'claim'; result: 'claimed' | 'lost'; park?: { question: string; parent: number; parts?: ParkParts | null } }
  | { kind: 'designer'; brief: string | null; created: number[]; pendingDecision: boolean }
  | { kind: 'designer'; unparsed: true }
  | { kind: 'adjudicator'; verdicts: string[]; action: AdjudicatorAction; report: MergeReport | null }
  | { kind: 'handoff'; notGated: boolean; run: string | null; head: string | null; newBranch: string | null }
  // fabriek-rollout for a merge the loop did not make (a hand merge, rule M7, D-29)
  | { kind: 'rollout'; rollout: Rollout | null; closeIssue: number | null }
  | {
      kind: 'wake'
      decision: string
      reason: string | null
      instructions: string | null
      bump: Bump | null
      bumpReason: string | null
      fields: Record<string, string | number | boolean | number[] | null>
    }
  | V2Outcome

export type ActionKind =
  | 'heartbeat'
  | 'sweep'
  | 'claim'
  | 'close-issue'
  | 'delete-branch'
  | 'release-parent'
  | 'milestone-later'
  | 'restart-self'
  | 'rollout'
  | 'stop-agent'
  | 'judge'
  | 'task'
  | 'tell'
  | 'title'
  | V2ActionKind

export type LedgerStatus = 'running' | 'done' | 'failed' | 'timed-out' | 'lost'

export type LedgerEntry = {
  key: string
  kind: ActionKind
  class: ActionClass
  rule: string
  issue: number | null
  run: string | null
  pr: number | null
  head: string | null
  wake?: string
  status: LedgerStatus
  attempts: number
  startedAt: Ms
  endedAt: Ms | null
  agentId?: string
  outcome?: Outcome
  // a wake's id (v2 SPEC 13.8.1 `id=`), the turn it started, whether its reminder went out (for an
  // agent, its one repair message, #548), and the session that submitted it (a restart ends the
  // wakes of the session before, v2 SPEC 13.7.5). An agent step keeps it too: its transcript is under
  // the spawning session (v2/step-tokens.ts)
  wakeId?: string
  turnId?: string
  reminded?: boolean
  // the end that the reminder answers (host.ts TurnEnded endId): when it is told again, the reminder may
  // not have gone out the first time
  remindedOn?: string
  session?: string
  // the executor's last few words, for the decision log
  summary?: string
  // the wake's loop_entry payload fields (Action.loopData), written by `fabriek-event loop --data`
  loopData?: LoopData
  // a v2 agent step's kind, which the per-issue rate cap counts by (D-24; v2 appendix B)
  step?: AgentStep
  // the key's own attempt cap, when its action set one (a v2 slot op's, appendix B)
  maxAttempts?: number
}

export type State = {
  now: Ms
  repo: string
  device: string
  loadedAt: Ms
  // a stopped main session holding work, and one that just ended (session-hold.ts); the driver sets it
  hold?: HoldView
  sources: Record<SourceName, Source>
  usage: Usage
  issues: IssueView[]
  queue: number[]
  runs: RunView[]
  pool: Pool | null
  agents: AgentView[]
  milestone: Milestone | null
  // null until the first successful read, which happens only while the milestone qualifies
  release: ReleaseInfo | null
  ledger: LedgerEntry[]
  control: Control
  lastTitle: string | null
  // when the last rename went out; null until one has since the module loaded
  lastTitleAt: Ms | null
  githubBackoffUntil: Ms | null
  // null: not read (the replay harness, a state built outside a pass)
  checkout: Checkout | null
  // what v2 reads besides (v2 SPEC 2.4)
  v2?: V2State
  // each read issue's open blocked issues, the chain issues outside `issues` too; absent: not read
  // (the replay harness), and the score's transitive count is 0
  blockGraph?: Record<number, number[]>
}

export type Mode = 'off' | 'observe' | 'act'

export type Config = {
  mode: Mode
  // observe mode only: plan as this device (the live orchestrator's) to shadow its work
  shadowDevice: string | null
  readyLabel: string
  // S1 claims issues with this label after the owner's list, before the rest: order only, never a filter
  priorityLabel: string
  inDevLabel: string
  skipLabels: string[]
  // a title matching this pattern marks a tracker, like sub-issues do (MEM: trackers are never claimed)
  trackerTitle: string
  usageSlowPct: number
  usageStopNewPct: number
  usageStopAllPct: number
  passEveryMs: Ms
  // the repo expects a release at least this often; the release wake names it (#772)
  minimumReleaseCadenceMs: Ms
  // the merge queue holds its merges while a release bump PR is open: the branch prefix that marks one (null: no hold), and the cap per head of the bump PR, from the head's anchor (0: no hold)
  releaseBranchPrefix: string | null
  releaseHoldMs: Ms
  // the merge train (v2 SPEC 9.8): the queue tests the record behind the head on top of the head's update and merges it right after the head without its own update and CI run, when the tested tree still matches; off until the owner turns it on
  mergeTrain: boolean
  // after a release task answered `done` (the judge started a release), no release review is planned until a newer tag is seen or this long has passed since it ended (0: no suppression)
  releaseInProgressMs: Ms
  // flake bugs (v2 SPEC 8.5 F1): the window in days, the flakes of one test that file a bug, the open flake bugs ready or in flight that hold a new one back from `ready`, and the epic a bug is linked under (null: none)
  flakeWindowDays: number
  flakeBugMin: number
  flakeBugReadyCap: number
  flakeEpic: number | null
  // the title is renamed at most this often (O1 is a throttle)
  titleEveryMs: Ms
  // the factory report is built at most this often (#684)
  reportEveryMs: Ms
  queueEveryMs: Ms
  githubEveryMs: Ms
  usageEveryMs: Ms
  milestoneEveryMs: Ms
  // a usage reading older than this counts as unavailable
  usageStaleMs: Ms
  heartbeatEveryMs: Ms
  sweepEveryMs: Ms
  // the main checkout is brought up to date with origin at least this often (rule H5, #555)
  checkoutEveryMs: Ms
  slowGapMs: Ms
  maxStartsPerPass: number
  // null: no cap on this device's live issues
  maxInFlightIssues: number | null
  worktreeReserve: number
  reviewFixCap: number
  // fix rounds a life may spend on conflicts and red CI after other merges, apart from reviewFixCap
  conflictFixCap: number
  guardRecheckMs: Ms
  guardTtlMs: Ms
  respondSettleMs: Ms
  updateBehindRetryMs: Ms
  updateBehindRetries: number
  ciStallRecheckMs: Ms
  blindNoticeAfterMs: Ms
  // a queue starved this long (ready issues, all blocked, nothing in flight) tells the owner (S1)
  starvedNoticeAfterMs: Ms
  agentTimeoutMs: Record<AgentType, Ms>
  wakeTimeoutMs: Record<WakeKind, Ms>
  maxAttempts: Partial<Record<ActionKind | AgentType, number>>
  retryBackoffMs: Ms
  // per rolling hour; merges are never capped (D-24)
  rateCaps: { start: number; spawn: number; wake: number; perIssueKind: number }
  // the weights of the claim score (v2/score.ts): whole numbers of at least 0, penalties as magnitudes
  queueScore: QueueScoreWeights
  // act mode without DEV_ROLE=orchestrator, for a testbed (v2 SPEC 13.11.2)
  allowActOutsideOrchestrator: boolean
  // one timing record per pass in trace-YYYY-MM-DD.jsonl (#552); the workspace file's own
  // `trace`, which `/factory trace` writes, overrides the repo's
  trace: boolean
  // the trace files' total size: the oldest go first, and today's is cut short past it
  traceMaxBytes: number
  // how the prompts and the repair message ask agents to answer (v2 SPEC 13.4.2): through the checked
  // answer script (script, the default: a workaround until a timer-spawned agent reaches the
  // loop's tool hook, #560, #561), through their answer tools (tool, the intended design, #548),
  // or in text alone; text stays every channel's fallback. The workspace file's own
  // `answerChannel` overrides the repo's
  answerChannel: AnswerChannel
  // where the record rebuild reads (v2 SPEC 3.3): the old store (old), the new one (new), or both,
  // compared, with the records from the old (shadow, the default)
  eventsSource: EventsSource
  // --- v2 (v2 SPEC 2.3, appendix A) ---
  // the step timeouts and the waiting states' tell periods (v2 SPEC 4.4)
  stateTimeoutMs: StateTimeouts
  // a wait on GitHub: no check started this long after the head was first seen, or one running
  // this long, is unknown (v2 SPEC 4.4)
  ciStartMs: Ms
  ciRunMs: Ms
  // a PR's read stands this long, unless something the loop knows makes it due sooner (v2 SPEC 2.4)
  prEveryMs: Ms
  // the default branch's state is read this often, in act mode, to be logged as main_state (v2 SPEC 2.4, 9.5)
  mainEveryMs: Ms
  // triage calls per life (v2 SPEC 5.1); its agent's model (5.2)
  maxTriages: number
  // minutes a requested wind-down may take before the stop (0: wind-down off; v2 SPEC 10.11)
  windDownMinutes: number
  // the lives an issue gets: a release at the last one rejects it instead of putting it back in the
  // queue (v2 SPEC 6.4)
  maxLives: number
  // the settings named *Model take a model the engine offers (host.ts EngineModels), under the engine's own
  // names. These three, null: the loop picks for each issue, with the route scripts, the issue's label and the
  // agent's file (v2 SPEC 7.1)
  designerModel: string | null
  builderModel: string | null
  fixerModel: string | null
  triageModel: string
  // the regime every event the loop's commands write carries (FACTORY_REGIME); manual is never a value
  regime: 'factory_loop_v2' | 'testbed'
  // the intake stamp (#995): off by default; the model that stamps, never larger than triageModel; the areas a stamp may name (always holding factory and product)
  intakeStamp: 'off' | 'on'
  intakeModel: string
  intakeAreas: string[]
  // the review step's implementation and its model (v2 SPEC 8.2, 8.3)
  reviewer: string
  reviewerModel: string
  // the repo's UI capture policy (#1270): null (unset) or a capture command keeps the reviewer holding a visible change without screenshot evidence as an error; the literal "none" says the repo has no capture tooling, so a missing capture is at most a warning
  uiCapture: string | null
  // the stop gate's commands in the slot, joined with &&, and their one budget (v2 SPEC 10.6)
  gateCommands: string[]
  gateTimeoutMs: Ms
  // how many stop gates run at once across the companion's process: a whole number of at least 1, or
  // 'auto' (cpus / GATE_CPUS, config.ts resolveGateConcurrency); the longest a finished writer waits
  // for its turn (v2 SPEC 10.6)
  gateConcurrency: 'auto' | number
  gateWaitTimeoutMs: Ms
  // the memory one slot is assumed to use, in MiB: 'auto' (measured from the gate runs, else a default)
  // or a whole number of at least 1; and the memory kept free of slots, in MiB (v2/capacity.ts)
  slotMemoryMiB: 'auto' | number
  memoryReserveMiB: number
}

export type AnswerChannel = 'script' | 'tool' | 'text'
export type EventsSource = 'old' | 'new' | 'shadow'

export type WakeKind = 'judge' | 'task' | 'tell'

// The optional loop_entry fields a tell may carry (docs/factory-events/schemas/loop_entry.v1.json).
export type LoopData = Record<string, string | number | null>

// What every action carries. maxAttempts: the key's own cap, for a kind whose ops differ (v2's
// slot); otherwise config.maxAttempts holds the kind's.
export type ActionBase = { key: string; class: ActionClass; rule: string; reason: string; issue: number | null; maxAttempts?: number }
type Base = ActionBase

// What a wake asks: the line's first word is the action kind (judge, task, tell), the
// second this wake name, then key=value fields with no spaces. Context lines follow it in
// the visible prompt: a mod cannot attach hidden context to its own prompt (v2 SPEC 13.8.1).
export type Action =
  | (Base & { kind: 'heartbeat' | 'sweep' | 'milestone-later' })
  // logClosed: a done close also logs the `closed` event (reason completed) once the issue is closed
  | (Base & { kind: 'close-issue'; logClosed?: boolean })
  // a done close's branch on origin, deleted only while it still reads sha (a leased delete)
  | (Base & { kind: 'delete-branch'; branch: string; sha: string })
  // park: a split's not-ready child, claimed at once to park on its open decision (v2 SPEC 8.7)
  | (Base & { kind: 'claim'; park?: { question: string; parent: number; parts?: ParkParts | null }; score?: ScoreResult })
  // reasons and childWhys: the split's reasons and each child's why (childWhys aligned with created);
  // null when the life's design answer can no longer be read
  | (Base & { kind: 'release-parent'; created: number[]; reasons?: SplitReasons | null; childWhys?: string[] | null })
  // rule H4: why the update is due, and when it was asked for (the key's subject)
  | (Base & { kind: 'restart-self'; why: string; at: Ms; windDownAt?: Ms | null })
  // rule M7 for a hand merge: read the merged issue's rollout
  | (Base & { kind: 'rollout'; pr: number | null })
  | (Base & { kind: 'stop-agent'; agentId: string; entry: string })
  // loopData: payload fields the wake's loop_entry event carries beside its note (a flake bug tell's decision, v2 SPEC 8.5 F1)
  | (Base & { kind: WakeKind; wake: string; fields: Record<string, string>; context: string[]; loopData?: LoopData })
  | (Base & { kind: 'title'; text: string })
  | V2Action

export type Skip = { rule: string; issue: number | null; why: string }

export type PlanResult = {
  tier: Tier
  overridden: boolean
  actions: Action[]
  skipped: Skip[]
  title: string
  owner: number
  // each rate cap tripped this pass: a bucket (start, spawn, wake) or a per-issue key
  // '<kind>:<issue>' (v2 SPEC 13.11.4)
  capped: string[]
  // a claim was held back by maxInFlightIssues this pass (v2 SPEC 13.4.2)
  atCap: boolean
  // the cap the pass held claims and leases to; absent: the pass planned no v2 rules
  cap?: CapInfo
  // S1: the pass was starved (a ready queue, all of it unclaimable, nothing in flight); null: unknown (a source failed)
  starved?: boolean | null
  // S1: the queue as the claim rule saw it, claimable as planned after admission; absent: S1 did not run its queue (v2 SPEC S1)
  queue?: QueueView
}
