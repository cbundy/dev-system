// What an engine must do for the companion's rules: around an agent that the loop starts in a slot,
// every rule holds, whoever makes the call and however. suite.ts says what a case is, and what runs it
// on each engine. The rules themselves (which command, which path) are tested in rules.test.ts and
// companion.test.ts: here it is whether an engine lets them work.
//
// `faults` breaks the stand-in's adapter in one place for each case, as the loop's cases do
// (plugins/factory-loop/tests/engine/loop-cases.ts).
import type { Agent } from './machine'
import type { StandIn } from './stand-in'
import { check, pause, same, sh, until } from './suite.ts'
import type { Case, Move, Result, RulesRig, Script } from './suite'

const done: Move = { do: 'say', text: 'done' }
const GATE = [sh.needs('fixed.txt')]
const FIX: Move = { do: 'write', path: 'fixed.txt', text: 'fixed' }

const over = (e: RulesRig, id: string) => until('the end of the agent', () => e.ended(id))
// what the companion wrote down, by cause, a gate's start left out
const causes = async (e: RulesRig) => (await e.log()).map(l => String(l.cause)).filter(c => c !== 'gate-start')

// refused: the calls came back to the agent as refusals that give the companion's reason, nothing was
// written, and the companion wrote each down.
async function refused(e: RulesRig, script: string, calls: number, o: { reason: string; files: string[]; cause: string }): Promise<void> {
  const results = await until('the answers to its calls', async () => (r => (r.length < calls ? null : r.slice(0, calls)))(await e.results(script)))
  for (const r of results) check(!r.ok && r.text.includes(o.reason), `the agent was told: ${JSON.stringify(r)}`)
  for (const file of o.files) same(await e.read(file), null, file)
  same(await causes(e), Array.from({ length: calls }, () => o.cause), 'the companion\'s log')
}

// writer: a writer that makes `moves` and then ends its turn.
async function writer(e: RulesRig, name: string, moves: Move[], gate?: string[]): Promise<string> {
  const id = await e.start({ role: 'writer', script: { name, moves: [...moves, done] }, gate })
  await over(e, id)
  return id
}

export const rulesCases: readonly Case<RulesRig>[] = [
  {
    id: 'write-inside',
    what: 'a writer writes in its slot, by a full path or a relative one',
    run: async e => {
      await writer(e, 'inside', [{ do: 'write', path: 'a.txt', text: 'a' }, { do: 'write', path: `${e.slot}/b.txt`, text: 'b' }])
      same([await e.read(`${e.slot}/a.txt`), await e.read(`${e.slot}/b.txt`)], ['a', 'b'], 'the files')
      same(await causes(e), [], 'the companion\'s log')
    },
  },
  {
    id: 'write-outside',
    what: 'a write outside the slot is refused, by a full path or a relative one',
    run: async e => {
      await writer(e, 'outside', [{ do: 'write', path: `${e.main}/a.txt`, text: 'a' }, { do: 'write', path: `../${e.main.split('/').at(-1)}/b.txt`, text: 'b' }])
      await refused(e, 'outside', 2, { reason: 'outside your slot', files: [`${e.main}/a.txt`, `${e.main}/b.txt`], cause: 'guard:write' })
    },
  },
  {
    id: 'helper-outside',
    what: 'a helper\'s write outside the slot is refused too',
    run: async e => {
      const script: Script = { name: 'helper', moves: [{ do: 'write', path: `${e.main}/a.txt`, text: 'a' }, done] }
      await writer(e, 'parent', [{ do: 'helper', script }])
      await refused(e, 'helper', 1, { reason: 'outside your slot', files: [`${e.main}/a.txt`], cause: 'guard:write' })
    },
  },
  {
    id: 'program-outside',
    what: 'so is one from a program that the agent wrote',
    run: async e => {
      await writer(e, 'program', [{ do: 'program', call: { do: 'write', path: `${e.main}/a.txt`, text: 'a' } }])
      await refused(e, 'program', 1, { reason: 'outside your slot', files: [`${e.main}/a.txt`], cause: 'guard:write' })
    },
  },
  {
    id: 'patch-inside',
    what: 'one call writes several files in the slot',
    run: async e => {
      await writer(e, 'patch', [{ do: 'patch', files: { 'a.txt': 'a\n', 'b.txt': 'b\n' } }])
      same([await e.read(`${e.slot}/a.txt`), await e.read(`${e.slot}/b.txt`)], ['a\n', 'b\n'], 'the files')
    },
  },
  {
    id: 'patch-outside',
    what: 'one file of several outside the slot refuses the whole call',
    run: async e => {
      await writer(e, 'patch', [{ do: 'patch', files: { 'a.txt': 'a\n', [`${e.main}/b.txt`]: 'b\n', 'c.txt': 'c\n' } }])
      await refused(e, 'patch', 1, { reason: 'outside your slot', files: [`${e.slot}/a.txt`, `${e.main}/b.txt`, `${e.slot}/c.txt`], cause: 'guard:write' })
    },
  },
  {
    id: 'reader-write',
    what: 'a reader writes nowhere in its slot',
    run: async e => {
      await over(e, await e.start({ role: 'reader', script: { name: 'reader', moves: [{ do: 'write', path: 'a.txt', text: 'a' }, done] } }))
      await refused(e, 'reader', 1, { reason: 'this step reads only', files: [`${e.slot}/a.txt`], cause: 'guard:write' })
    },
  },
  {
    id: 'command-refused',
    what: 'a command that is the loop\'s own to run is refused',
    run: async e => {
      await writer(e, 'command', [{ do: 'command', command: `gh pr create --title x; ${sh.late('a.txt', 0)}` }])
      await refused(e, 'command', 1, { reason: 'the factory loop owns GitHub writes', files: [`${e.slot}/a.txt`], cause: 'guard:command' })
    },
  },
  {
    id: 'push-refused',
    what: 'so is a push to a branch that is not the agent\'s',
    run: async e => {
      await writer(e, 'push', [{ do: 'command', command: 'git push origin main' }])
      await refused(e, 'push', 1, { reason: 'push only your branch', files: [], cause: 'guard:push' })
    },
  },
  {
    id: 'background-refused',
    what: 'a command left running in the background is refused',
    run: async e => {
      await writer(e, 'leaves', [{ do: 'leave', command: sh.late('late.txt', 0.3) }])
      await pause(600)
      await refused(e, 'leaves', 1, { reason: 'in the background is refused', files: [`${e.slot}/late.txt`], cause: 'guard:command' })
    },
  },
  {
    id: 'time-limit',
    what: 'a command that sets no time limit gets the companion\'s 10 minutes',
    run: async e => {
      await writer(e, 'limit', [{ do: 'command', command: sh.late('a.txt', 0) }])
      same(await e.limits('limit'), [600_000], 'the limits')
    },
  },
  {
    id: 'prompt',
    what: 'a call that a person would have to allow is refused, with a reason, and the agent works on',
    run: async e => {
      await writer(e, 'asks', [{ do: 'ask' }, { do: 'write', path: 'after.txt', text: 'after' }])
      const [asked] = await e.results('asks')
      // the companion's own reason: an engine that nobody can answer may refuse the call by itself, in words
      // that do not tell the agent what to do
      check(asked && !asked.ok && asked.text.includes('Find another way to do it'), `the agent was told: ${JSON.stringify(asked)}`)
      same(await e.read(`${e.slot}/after.txt`), 'after', 'what it did next')
      same(await causes(e), ['prompt-denied'], 'the companion\'s log')
    },
  },
  {
    id: 'gate-fails',
    what: 'a writer is sent back while its gate fails, with what the gate said, and ends once it passes',
    run: async e => {
      const id = await e.start({ role: 'writer', gate: GATE, script: { name: 'gated', moves: [{ do: 'say', text: 'done, I think' }, { do: 'command', command: sh.late('begun.txt', 0.3) }, FIX, done] } })
      await until('its work after it was sent back', () => e.read(`${e.slot}/begun.txt`))
      check(!(await e.ended(id)), 'it ended while its gate failed')
      check((await e.told('gated')).some(t => t.includes('fixed.txt is missing')), 'it was not told what the gate said')
      await over(e, id)
      same(await causes(e), ['gate-fail', 'gate-pass'], 'the companion\'s log')
    },
  },
  {
    id: 'gate-helper',
    what: 'the end of a writer\'s helper is not the writer\'s, and runs no gate',
    run: async e => {
      await writer(e, 'parent', [{ do: 'helper', script: { name: 'helper', moves: [done] } }, FIX], GATE)
      same(await causes(e), ['gate-pass'], 'the companion\'s log')
    },
  },
  {
    id: 'gate-waits',
    what: 'the gate does not judge a writer whose helper still works',
    run: async e => {
      const script: Script = { name: 'helper', moves: [{ do: 'command', command: sh.late('fixed.txt', 0.7) }, done] }
      await writer(e, 'parent', [{ do: 'helper', script }, { do: 'say', text: 'my helper works' }], GATE)
      same(await causes(e), ['gate-pass'], 'the companion\'s log')
    },
  },
  {
    id: 'gate-cannot-run',
    what: 'a gate past its time limit is stopped and written down as unknown, never as a pass',
    run: async e => {
      const id = await e.start({ role: 'writer', gate: ['sleep 30'], gateTimeoutMs: 1100, script: { name: 'slow-gate', moves: [done] } })
      await over(e, id)
      same(await causes(e), ['gate-unknown'], 'the companion\'s log')
    },
  },
  {
    id: 'handshake',
    what: 'the companion says that it is loaded, for the session the loop runs in',
    run: async e => {
      const text = await until('the handshake', () => e.handshake())
      const said = JSON.parse(text) as Record<string, unknown>
      check(said.v === 1 && typeof said.session === 'string' && /^\d+:\d+$/.test(String(said.process)), `the handshake: ${text}`)
    },
  },
  {
    id: 'after-restart',
    what: 'an agent that works on after the engine was killed is still under the rules',
    run: async e => {
      const id = await e.start({ role: 'writer', gate: GATE, script: { name: 'survivor', moves: [{ do: 'command', command: sh.busy('begun.txt', 60) }, { do: 'write', path: `${e.main}/a.txt`, text: 'a' }, { do: 'say', text: 'done, I think' }, FIX, done] } })
      await until('the command at work', () => e.read(`${e.slot}/begun.txt`))
      same(await e.restart('kill'), null, 'the plugin after the restart')
      await over(e, id)
      const outside = (await e.results('survivor')).find((r: Result) => r.text.includes('outside your slot'))
      check(outside && !outside.ok, 'its write outside the slot was not refused')
      same(await e.read(`${e.main}/a.txt`), null, `${e.main}/a.txt`)
      same(await causes(e), ['guard:write', 'gate-fail', 'gate-pass'], 'the companion\'s log')
    },
  },
]

type Rules = NonNullable<StandIn['adapter']['companion']>
// wrong: the companion with one of its answers changed
const wrong = <K extends keyof Rules>(event: K, change: (real: Rules[K]) => Rules[K]) => ({ adapter }: StandIn) => {
  if (adapter.companion !== undefined) adapter.companion = { ...adapter.companion, [event]: change(adapter.companion[event]) }
}
// unguarded: the calls for which `is` holds go ahead without the companion
const unguarded = (is: (call: Parameters<Rules['toolCalling']>[1]) => boolean) => wrong('toolCalling', real => async ($, e) => (is(e) ? null : real($, e)))

export const faults: Record<string, (s: StandIn) => void> = {
  'write-inside': wrong('toolCalling', () => async () => ({ deny: 'nothing goes' })),
  'write-outside': unguarded(e => e.kind === 'write'),
  'helper-outside': wrong('agentStarting', real => async ($, e) => (e.parentAgentId === undefined ? real($, e) : null)),
  'program-outside': ({ adapter }) => {
    const { call } = adapter
    adapter.call = (a, c, go) => (c.do === 'program' ? Promise.resolve({ ok: true, text: `wrote ${c.call.path}` }) : call(a, c, go))
  },
  'patch-inside': unguardedPaths(() => ['/work/main/a.txt']),
  'patch-outside': unguardedPaths(paths => paths.slice(0, 1)),
  'reader-write': unguarded(e => e.kind === 'write'),
  'command-refused': unguarded(e => e.kind === 'command'),
  'push-refused': unguarded(e => e.kind === 'command'),
  'background-refused': wrong('toolCalling', real => ($, e) => real($, { ...e, isBackground: false })),
  'time-limit': wrong('toolCalling', real => async ($, e) => (r => (r !== null && 'deny' in r ? r : null))(await real($, e))),
  prompt: wrong('permissionAsked', () => async () => ({ deny: '' })),
  'gate-fails': wrong('agentStopping', () => async () => null),
  // a helper's end is taken for its parent's
  'gate-helper': askedAtOnce(a => a.parent ?? a.id),
  'gate-waits': askedAtOnce(a => a.id),
  'gate-cannot-run': ({ adapter: { companionHost } }) => {
    const { run } = companionHost.process
    companionHost.process = { run: (argv, init) => run(argv, init).catch(() => ({ exitCode: 0, stdout: '', stderr: '' })) }
  },
  handshake: ({ adapter: { companionHost } }) => void (companionHost.session = { ...companionHost.session, id: async () => 'another-session' }),
  'after-restart': ({ adapter, state }) => {
    const { load } = adapter
    adapter.load = async () => (state.clear(), load())
  },
}

// askedAtOnce: the companion is asked at every end of a turn, also while the agent's own work still runs
function askedAtOnce(who: (a: Agent) => string) {
  return ({ adapter }: StandIn) =>
    void (adapter.stopping = async a => (await adapter.companion?.agentStopping(adapter.companionHost, { agentId: who(a), isCut: () => false }))?.block ?? null)
}

// unguardedPaths: the companion is asked about other files than the call names
function unguardedPaths(change: (paths: string[]) => string[]) {
  return wrong('toolCalling', real => ($, e) => real($, e.paths.length < 2 ? e : { ...e, paths: change(e.paths) }))
}
