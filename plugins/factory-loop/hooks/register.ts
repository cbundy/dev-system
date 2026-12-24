// factory-loop: the issue orchestrator as one code loop (docs/factory-loop/v2/SPEC.md 13).
//
// Every passEveryMs, or at once when pinged, a pass reads the factory (observe.ts) and plans
// (v2/plan.ts). In act mode, once the safety rails pass (rails.ts: the act lock, the role, the old
// watcher, another orchestrator's heartbeat), it runs plan's actions through their executors
// (act.ts) and records each in the ledger (ledger.ts), which it keeps in $.store. In observe mode
// (the default), or while a rail holds act mode back, it executes nothing and every command's
// event writes go to a sink (v2 SPEC 13.11.1). Each pass appends one decision-log line and sets the
// session title. The driver is this module and the driver-*.ts modules under it, the only ones
// that hold $, the Host the engine's adapter hands each event (host.ts; claude.ts on Claude Code).
// This one answers those events; driver-state.ts holds the state they share (one holder,
// `S`), driver-io.ts builds the engine calls, driver-store.ts keeps the ledger in $.store,
// driver-pass.ts schedules and runs a pass (driver-pass-log.ts its trace), driver-between.ts feeds
// the ledger between passes (agents' answers and their repair messages; wake turns) and
// driver-controls.ts holds the owner's controls (/factory, the control and answer tools) and
// ensure. v2's records and the PR heads it has seen live in the store beside the ledger
// (records:<repo>, heads:<repo>).
import { CONTROL_TOOL } from './control'
import { agentTurnEnded, hook, mainTurnEnded, releaseLock, turnStarted } from './driver-between'
import { answer, ensure, ownerOp } from './driver-controls'
import { S } from './driver-state'
import type { Options } from './driver-state'
import { issueFromBranch } from './foundation'
import type { LoopEvents } from './host'

// loop: what the loop does at each event of its session. The adapter calls it, and decides what the
// engine does when it throws.
export const loop: LoopEvents = {
  loaded: options => {
    S.options = options as Options
  },
  sessionStarted: async ($, e) => {
    S.cwd = e.cwd
    if (!e.isInteractive) S.headless = true
    else await ensure($)
  },
  // it starts the loop when no sessionStarted did
  sessionActive: $ => {
    if (!S.headless) void ensure($)
  },
  // turns feed the ledger, one at a time and in order (hook)
  turnStarted: ($, e) => hook(() => turnStarted($, e.text, e.turnId)),
  turnEnded: ($, { agentId, ...ended }) => hook(() => (agentId === undefined ? mainTurnEnded($, ended) : agentTurnEnded($, { ...ended, agentId }))),
  sessionEnding: ($, e) => releaseLock($, e.sessionId).catch(() => undefined),
  // the owner's controls from any client: /factory <op>, or the control tool (v2 SPEC 13.4.3)
  commandRun: async ($, args) => ({ text: (await ownerOp($, args, undefined, 'person')).text }),
  toolCalled: ($, e) => (e.tool === CONTROL_TOOL.name ? ownerOp($, e.input, e.agentId, 'judge') : answer($, e.input, e.agentId)),
}

// for the tests
export const testing = { issueFromBranch }
