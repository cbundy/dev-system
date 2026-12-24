// What an engine must do for the loop: the calls of its Host and the events it is told
// (hooks/host.ts). suite.ts says what a case is, and what runs it on each engine.
//
// `faults` breaks the stand-in's adapter in one place for each case, and tests/engine.test.ts holds
// each case to failing then: a case that a broken adapter passes proves nothing.
import type { AgentStatus } from '../../hooks/host'
import { COMMAND, TOOL } from './bench.ts'
import type { StandIn } from './stand-in'
import { check, pause, same, sh, until } from './suite.ts'
import type { Case, Heard, LoopRig, Script } from './suite'

// how the loop reads a status (hooks/foundation.ts turnEnded): the agent has done its turn
const isOver = (status: AgentStatus | undefined) => status === 'completed' || status === 'idle'
// long enough for a second end, or a late write, to show
const A_MOMENT = 400

// started: an agent that plays the script in the slot, as the loop starts one.
async function started(e: LoopRig, script: Script, o: { cwd?: string } = {}): Promise<string> {
  const r = await e.host().agent.spawn({ type: 'factory-loop:builder', prompt: `${e.script(script)}\nDo it.`, description: 'an engine check', name: script.name, model: e.model, cwd: o.cwd ?? e.slot })
  check(r.agentId !== undefined, `the agent did not start: ${r.deny}`)
  return r.agentId
}

type Ended = Extract<Heard, { kind: 'ended' }>
const endsOf = (e: LoopRig, agentId: string | undefined) => e.heard.filter((h): h is Ended => h.kind === 'ended' && h.agentId === agentId)
const statusOf = async (e: LoopRig, id: string) => (await e.host().agent.list()).find(a => a.id === id)?.status

// ended: the agent's nth end, once the loop is told of it.
const ended = (e: LoopRig, id: string, n = 1) => until(`end ${n} of the agent`, () => endsOf(e, id)[n - 1])

// onlyEnd: the agent answered once, and the loop heard of no other end.
async function onlyEnd(e: LoopRig, id: string, answer: string): Promise<void> {
  const end = await ended(e, id)
  same([end.reason, end.answer], ['answer', answer], 'the end the loop was told')
  await pause(A_MOMENT)
  same(endsOf(e, id).length, 1, 'how often the loop was told')
}

// notBefore: until the loop is told of the agent's end, `file` was written before anything said that
// the agent is done.
async function notBefore(e: LoopRig, id: string, file: string): Promise<void> {
  await until('the end of the agent', async () => {
    // read in this order, so that a file written in between is not taken for a missing one
    const [isOverNow, isTold] = [isOver(await statusOf(e, id)), endsOf(e, id).length > 0]
    if (isOverNow || isTold) check((await e.read(file)) !== null, `the agent was ${isTold ? 'reported' : 'listed as'} done while its own work still ran`)
    return isTold
  })
}

// midTask: an agent at work on a command, with more to do after it, and what must hold once the engine
// is back: nothing said it was done, it is the same agent, and its work is done once.
async function midTask(e: LoopRig, how: 'stop' | 'kill'): Promise<void> {
  const at = (file: string) => `${e.slot}/${file}`
  const id = await started(e, { name: how, moves: [{ do: 'write', path: 'one.txt', text: 'one' }, { do: 'command', command: sh.busy('two.txt', 60) }, { do: 'write', path: 'three.txt', text: 'three' }, { do: 'say', text: 'all three' }] })
  await until('the command at work', () => e.read(at('two.txt')))
  same(await e.restart(how), null, 'the plugin after the restart')
  check((await e.host().agent.list()).some(a => a.id === id), 'the loop does not find its agent again')
  const end = await ended(e, id)
  check((await e.read(at('three.txt'))) !== null, `the loop was told of an end (${end.reason}) that was only the engine's`)
  await onlyEnd(e, id, 'all three')
  same((await e.host().agent.list()).map(a => a.id), [id], 'the agents')
  same((await e.results(how)).filter(r => r.ok).length, 2, 'the calls that went through, one for each write')
}

const one = { a: 1, b: ['two', null] }

export const loopCases: readonly Case<LoopRig>[] = [
  {
    id: 'agent-works',
    what: 'an agent starts in its folder, on its model, with its prompt, and its answer comes once',
    run: async e => {
      const id = await started(e, { name: 'works', moves: [{ do: 'write', path: 'made.txt', text: 'made' }, { do: 'say', text: 'all made' }] })
      await onlyEnd(e, id, 'all made')
      same(await e.read(`${e.slot}/made.txt`), 'made', 'the file in its folder')
      same(await e.ranOn('works'), e.model, 'its model')
      check((await e.told('works'))[0]?.includes('Do it.'), 'its prompt')
    },
  },
  {
    id: 'two-agents',
    what: 'two agents work at once, each listed by its type and told apart at its end',
    run: async e => {
      const moves = (text: string) => [{ do: 'command' as const, command: sh.busy(`${text}.txt`, 0.5) }, { do: 'say' as const, text }]
      const ids = [await started(e, { name: 'left', moves: moves('left') }), await started(e, { name: 'right', moves: moves('right') })]
      same((await e.host().agent.list()).map(a => [a.id, a.type, isOver(a.status)]), ids.map(id => [id, 'factory-loop:builder', false]), 'the agents at work')
      for (const [i, answer] of ['left', 'right'].entries()) await onlyEnd(e, ids[i] ?? '', answer)
      check(isOver(await statusOf(e, ids[0] ?? '')), 'an agent that is done is not listed as done')
    },
  },
  {
    id: 'no-start',
    what: 'an agent that cannot start gives a reason, and no agent',
    run: async e => {
      const r = await e.host().agent.spawn({ type: 'factory-loop:no-such-agent', prompt: e.script({ name: 'nobody', moves: [] }), description: 'an engine check', cwd: e.slot })
      check(r.agentId === undefined && r.deny, `the answer was ${JSON.stringify(r)}`)
    },
  },
  {
    id: 'stop',
    what: 'a stopped agent does nothing more, and is not reported finished',
    run: async e => {
      const id = await started(e, { name: 'stopped', moves: [{ do: 'command', command: `${sh.busy('begun.txt', 1)}; ${sh.late('late.txt', 0)}` }, { do: 'write', path: 'more.txt', text: 'more' }, { do: 'say', text: 'never' }] })
      await until('the command at work', () => e.read(`${e.slot}/begun.txt`))
      same(await e.host().agent.stop(id), { stopped: true }, 'the answer')
      await pause(1000 + A_MOMENT)
      same([await e.read(`${e.slot}/late.txt`), await e.read(`${e.slot}/more.txt`)], [null, null], 'what it wrote after it was stopped')
      check(!isOver(await statusOf(e, id)) && !endsOf(e, id).some(x => x.reason === 'answer'), 'it was reported finished')
    },
  },
  {
    id: 'stop-unknown',
    what: 'stopping an agent that is not there says so',
    run: async e => {
      const r = await e.host().agent.stop('no-such-agent')
      check(!r.stopped && r.error, `the answer was ${JSON.stringify(r)}`)
    },
  },
  {
    id: 'interrupted',
    what: 'an agent whose turn is cut off is reported as cut off, never as finished',
    run: async e => {
      const id = await started(e, { name: 'cut', moves: [{ do: 'command', command: sh.busy('begun.txt', 60) }, { do: 'say', text: 'never' }] })
      await until('the command at work', () => e.read(`${e.slot}/begun.txt`))
      await e.interrupt(id)
      same((await ended(e, id)).reason, 'aborted', 'the end the loop was told')
      check(!isOver(await statusOf(e, id)), 'it is listed as done')
    },
  },
  {
    id: 'fails',
    what: 'an agent whose model fails is reported as failed, never as finished',
    run: async e => {
      const id = await started(e, { name: 'fails', moves: [{ do: 'write', path: 'half.txt', text: 'half' }, { do: 'fail' }] })
      same((await ended(e, id)).reason, 'error', 'the end the loop was told')
      check(!isOver(await statusOf(e, id)), 'it is listed as done')
    },
  },
  {
    id: 'message',
    what: 'a message to an agent that is done brings it back, and its new answer comes',
    run: async e => {
      const id = await started(e, { name: 'again', moves: [{ do: 'say', text: 'first' }, { do: 'write', path: 'second.txt', text: 'second' }, { do: 'say', text: 'second' }] })
      same((await ended(e, id)).answer, 'first', 'its first answer')
      same(await e.host().session.send({ to: { agentId: id }, text: 'one more thing' }), { isDelivered: true }, 'the answer')
      same((await ended(e, id, 2)).answer, 'second', 'its second answer')
      check((await e.told('again')).some(t => t.includes('one more thing')), 'it never saw the message')
      check((await e.read(`${e.slot}/second.txt`)) !== null, 'it did no more work')
    },
  },
  {
    id: 'message-working',
    what: 'a message to an agent at work reaches it',
    run: async e => {
      const id = await started(e, { name: 'busy', moves: [{ do: 'command', command: sh.busy('begun.txt', 0.5) }] })
      await until('the command at work', () => e.read(`${e.slot}/begun.txt`))
      same(await e.host().session.send({ to: { agentId: id }, text: 'one more thing' }), { isDelivered: true }, 'the answer')
      await until('the message', async () => (await e.told('busy')).some(t => t.includes('one more thing')))
      await ended(e, id)
    },
  },
  {
    id: 'message-unknown',
    what: 'a message to an agent that is not there is not delivered, and says so',
    run: async e => {
      const r = await e.host().session.send({ to: { agentId: 'no-such-agent' }, text: 'hello' })
      check(!r.isDelivered && r.reason, `the answer was ${JSON.stringify(r)}`)
    },
  },
  {
    id: 'helper-running',
    what: 'an agent whose helper still works is not finished',
    run: async e => {
      const helper: Script = { name: 'helper', moves: [{ do: 'command', command: sh.late('helped.txt', 1) }, { do: 'say', text: 'helped' }] }
      const id = await started(e, { name: 'parent', moves: [{ do: 'helper', script: helper }, { do: 'say', text: 'my helper works' }, { do: 'say', text: 'all done' }] })
      await notBefore(e, id, `${e.slot}/helped.txt`)
    },
  },
  {
    id: 'command-running',
    what: 'an agent whose command still runs in the background is not finished',
    run: async e => {
      const id = await started(e, { name: 'leaves', moves: [{ do: 'leave', command: sh.late('late.txt', 1) }, { do: 'say', text: 'it runs' }, { do: 'say', text: 'all done' }] })
      await notBefore(e, id, `${e.slot}/late.txt`)
    },
  },
  {
    id: 'tool-answer',
    what: 'a call of the loop\'s own tool arrives whole, with who made it, and its answer goes back',
    run: async e => {
      const input = { choice: 'B', why: 'two lines\nand "quotes"' }
      const id = await started(e, { name: 'answers', moves: [{ do: 'tool', name: TOOL, input }, { do: 'say', text: 'answered' }] })
      await onlyEnd(e, id, 'answered')
      same(e.heard.filter(h => h.kind === 'tool').map(h => [h.tool, h.input.choice, h.input.why, h.agentId, h.ok]), [[TOOL, input.choice, input.why, id, true]], 'the call the loop was told')
      same((await e.results('answers')).map(r => [r.ok, r.text.includes('recorded: B')]), [[true, true]], 'what the agent was told')
    },
  },
  {
    id: 'tool-malformed',
    what: 'a malformed call of the loop\'s own tool is refused to the agent, by its schema or by the loop, and the agent can then correct it',
    run: async e => {
      const calls = [7, '', 'C'].map(choice => ({ do: 'tool' as const, name: TOOL, input: { choice } }))
      const id = await started(e, { name: 'corrects', moves: [...calls, { do: 'say', text: 'corrected' }] })
      await onlyEnd(e, id, 'corrected')
      const results = await e.results('corrects')
      same(results.map(r => r.ok), [false, false, true], 'what the agent was told')
      check(results[1]?.text.includes('not recorded: '), `the loop's own reason did not reach the agent: ${results[1]?.text}`)
      same(e.heard.filter(h => h.kind === 'tool' && h.ok).map(h => h.kind === 'tool' && h.input.choice), ['C'], 'the answers the loop took')
    },
  },
  {
    id: 'wake',
    what: 'the loop wakes the main conversation, and hears that turn begin and end as nobody\'s',
    run: async e => {
      const text = `${e.script({ name: 'wake', moves: [{ do: 'say', text: 'awake' }] })}\nLook at this.`
      same((await e.host().prompt.submit({ text })).drop, undefined, 'why it was dropped')
      const end = await until('the end of the main turn', () => endsOf(e, undefined)[0])
      same([end.reason, end.answer], ['answer', 'awake'], 'the end the loop was told')
      check(e.heard.some(h => h.kind === 'turn' && h.text.includes('Look at this.')), 'the loop was not told that the turn began')
    },
  },
  {
    id: 'person-command',
    what: `the person's /${COMMAND} reaches the loop as typed, and they see its answer`,
    run: async e => {
      const text = await e.person('mode act "now"')
      check(text.includes('heard: mode act "now"'), `the person was shown: ${text}`)
      same(e.heard.filter(h => h.kind === 'person'), [{ kind: 'person', args: 'mode act "now"' }], 'what the loop was told')
    },
  },
  {
    id: 'title',
    what: 'the loop\'s title is the one the person sees',
    run: async e => {
      await e.host().session.rename('2 at work, 1 waits')
      same(await e.title(), '2 at work, 1 waits', 'the title')
    },
  },
  {
    id: 'usage',
    what: 'the cost the engine reports grows by what the model service charged for an agent',
    run: async e => {
      const cost = async () => (await e.host().session.usage()).cost?.usd
      const [cost0, spent0] = [(await cost()) ?? 0, e.spent()]
      const id = await started(e, { name: 'spends', moves: [{ do: 'write', path: 'a.txt', text: 'a' }, { do: 'say', text: 'spent' }] })
      await onlyEnd(e, id, 'spent')
      const spent = e.spent() - spent0
      check(spent > 0, 'the model service charged nothing')
      const grew = ((await cost()) ?? 0) - cost0
      check(Math.abs(grew - spent) < spent / 1000, `the cost grew by ${grew}, and the service charged ${spent}`)
    },
  },
  {
    id: 'tokens',
    what: 'the tokens and the cost reported for an agent are what the model service counted for it and its helper, and for nobody else',
    run: async e => {
      await ended(e, await started(e, { name: 'before', moves: [{ do: 'say', text: 'not counted' }] }))
      const [tokens0, spent0] = [e.tokens(), e.spent()]
      const helper: Script = { name: 'counted-too', moves: [{ do: 'write', path: 'a.txt', text: 'a' }, { do: 'say', text: 'helped' }] }
      const id = await started(e, { name: 'counted', moves: [{ do: 'helper', script: helper }, { do: 'say', text: 'my helper works' }, { do: 'say', text: 'all done' }] })
      await ended(e, id)
      const [tokens, spent] = [e.tokens(), e.spent() - spent0]
      check((await e.told('counted-too')).length > 0, 'its helper never worked')
      const { spent: counted, session, process, fs } = e.host()
      const { fields, problem } = await counted.byAgent(id, { session: await session.id(), cwd: e.main }, { run: process.run, readFile: path => fs.read(path).catch(() => null) })
      same(problem, null, 'what it says it does not know')
      same([fields.input_tokens, fields.output_tokens], [tokens.input - tokens0.input, tokens.output - tokens0.output], 'the tokens, in and out')
      check(Math.abs((fields.cost_usd ?? 0) - spent) < spent / 1000, `it reports a cost of ${fields.cost_usd}, and the service charged ${spent}`)
    },
  },
  {
    id: 'store',
    what: 'what the loop stores reads back the same, and a deleted key is gone',
    run: async e => {
      const { store } = e.host()
      check((await store.get('ledger')) == null, 'a key that was never set has a value')
      await store.set('ledger', one)
      same(await store.get('ledger'), one, 'the value')
      await store.delete('ledger')
      check((await store.get('ledger')) == null, 'the deleted key still has a value')
    },
  },
  ...(['stop', 'kill'] as const).flatMap((how): Case<LoopRig>[] => {
    const after = how === 'stop' ? 'the engine is stopped and started again' : 'the engine is killed and started again'
    return [
      {
        id: `store-${how}`,
        what: `what the loop stored is there after ${after}`,
        run: async e => {
          await e.host().store.set('ledger', one)
          same(await e.restart(how), null, 'the plugin after the restart')
          same(await e.host().store.get('ledger'), one, 'the value')
        },
      },
      { id: `work-${how}`, what: `an agent at work while ${after} goes on to its end, once`, run: e => midTask(e, how) },
    ]
  }),
  {
    id: 'end-unwatched',
    what: 'the loop is told of an agent that ended while it was not loaded',
    run: async e => {
      const id = await started(e, { name: 'alone', moves: [{ do: 'command', command: sh.busy('begun.txt', 60) }, { do: 'write', path: 'alone.txt', text: 'alone' }, { do: 'say', text: 'done alone' }] })
      await until('the command at work', () => e.read(`${e.slot}/begun.txt`))
      const meanwhile = async () => {
        await until('its last write', () => e.read(`${e.slot}/alone.txt`))
        await pause(A_MOMENT)
      }
      same(await e.restart('kill', { meanwhile }), null, 'the plugin after the restart')
      await onlyEnd(e, id, 'done alone')
    },
  },
  {
    id: 'end-told',
    what: 'an end that the loop was told of is not told again after the engine is killed and started again, and the agent\'s next one comes once',
    run: async e => {
      const id = await started(e, { name: 'told', moves: [{ do: 'say', text: 'first' }, { do: 'say', text: 'second' }] })
      await onlyEnd(e, id, 'first')
      same(await e.restart('kill'), null, 'the plugin after the restart')
      check((await e.host().agent.list()).some(a => a.id === id), 'the loop does not find its agent again')
      await pause(A_MOMENT)
      same(endsOf(e, id).length, 1, 'how often the loop was told')
      same(await e.host().session.send({ to: { agentId: id }, text: 'one more thing' }), { isDelivered: true }, 'the answer')
      await ended(e, id, 2)
      await pause(A_MOMENT)
      same(endsOf(e, id).map(x => x.answer), ['first', 'second'], 'the ends the loop was told')
    },
  },
  {
    id: 'broken-plugin',
    what: 'a plugin that fails to load is noticed, no agent works on without it, and one message brings the agent back after',
    run: async e => {
      const id = await started(e, { name: 'orphan', moves: [{ do: 'command', command: sh.busy('begun.txt', 60) }, { do: 'write', path: 'after.txt', text: 'after' }, { do: 'say', text: 'back' }] })
      await until('the command at work', () => e.read(`${e.slot}/begun.txt`))
      check(await e.restart('kill', { broken: true }), 'nothing said that the plugin had failed to load')
      await pause(1000 + A_MOMENT)
      same(await e.read(`${e.slot}/after.txt`), null, 'what the agent did without the plugin')
      same(await e.restart('stop'), null, 'the plugin after it was repaired')
      same(await e.host().session.send({ to: { agentId: id }, text: 'carry on' }), { isDelivered: true }, 'the answer')
      await until('its answer', () => endsOf(e, id).find(x => x.reason === 'answer' && x.answer === 'back'))
      check((await e.read(`${e.slot}/after.txt`)) !== null, 'it did no more work')
    },
  },
]

export const faults: Record<string, (s: StandIn) => void> = {
  'agent-works': ({ adapter: { host } }) => {
    const { spawn } = host.agent
    host.agent.spawn = a => spawn({ ...a, cwd: undefined })
  },
  'two-agents': ({ adapter: { loop }, machine }) => {
    const { turnEnded } = loop
    loop.turnEnded = ($, e) => turnEnded($, { ...e, agentId: machine.agents[0]?.id })
  },
  'no-start': ({ adapter: { host } }) => void (host.agent.spawn = async () => ({})),
  stop: ({ adapter: { host } }) => void (host.agent.stop = async () => ({ stopped: true })),
  'stop-unknown': ({ adapter: { host } }) => void (host.agent.stop = async () => ({ stopped: true })),
  interrupted: ({ adapter: { loop } }) => {
    const { turnEnded } = loop
    loop.turnEnded = ($, e) => turnEnded($, { ...e, reason: 'answer' })
  },
  fails: ({ adapter: { loop } }) => {
    const { turnEnded } = loop
    loop.turnEnded = async ($, e) => (e.reason === 'error' ? undefined : turnEnded($, e))
  },
  message: ({ adapter: { host } }) => void (host.session.send = async () => ({ isDelivered: true })),
  'message-working': ({ adapter: { host } }) => void (host.session.send = async () => ({ isDelivered: true })),
  'message-unknown': ({ adapter: { host } }) => void (host.session.send = async () => ({ isDelivered: true })),
  'helper-running': ({ adapter }) => void (adapter.ended = async (a, reason) => adapter.loop.turnEnded(adapter.host, { turnId: 't', answer: a.answer, reason, agentId: a.id })),
  'command-running': ({ adapter: { host } }) => {
    const { list } = host.agent
    host.agent.list = async () => (await list()).map(a => ({ ...a, status: a.status === 'waiting' ? 'idle' : a.status }))
  },
  'tool-answer': ({ adapter: { loop } }) => {
    const { toolCalled } = loop
    loop.toolCalled = ($, e) => toolCalled($, { ...e, agentId: undefined })
  },
  'tool-malformed': ({ adapter: { loop } }) => {
    const { toolCalled } = loop
    loop.toolCalled = async ($, e) => ({ ...(await toolCalled($, e)), ok: true })
  },
  wake: ({ adapter: { host } }) => void (host.prompt.submit = async () => ({})),
  'person-command': ({ adapter: { loop } }) => {
    const { commandRun } = loop
    loop.commandRun = $ => commandRun($, '')
  },
  title: ({ adapter: { host } }) => void (host.session.rename = async () => undefined),
  usage: ({ adapter: { host } }) => void (host.session.usage = async () => ({ rateLimits: [] })),
  // its helper's are left out
  tokens: ({ adapter, machine }) => void (adapter.family = id => machine.agents.filter(a => a.id === id)),
  store: ({ adapter: { host } }) => void (host.store.delete = async () => undefined),
  'store-stop': forgets,
  'store-kill': forgets,
  // the wait for an agent returns when the engine goes down, and is taken for its end
  'work-stop': endsWithEngine,
  'work-kill': endsWithEngine,
  'end-unwatched': ({ adapter }) => {
    const { ended: tell } = adapter
    let isBack = true
    const { back, load } = adapter
    adapter.back = async b => ((isBack = false), back(b))
    adapter.load = async () => ((isBack = true), load())
    adapter.ended = async (a, reason) => (isBack ? tell(a, reason) : undefined)
  },
  // which ends it has told is lost with the engine
  'end-told': ({ adapter, machine }) => {
    const { load } = adapter
    adapter.load = async () => {
      await load()
      for (const a of machine.agents) await adapter.ended(a, 'answer')
    }
  },
  'broken-plugin': ({ adapter }) => {
    const { back } = adapter
    adapter.back = () => back(false)
  },
}

function forgets({ adapter, store }: StandIn): void {
  const { load } = adapter
  adapter.load = async () => {
    store.clear()
    await load()
  }
}

function endsWithEngine({ adapter, machine }: StandIn): void {
  const { unload } = adapter
  adapter.unload = async how => {
    for (const a of machine.agents) await adapter.ended(a, 'answer')
    await unload(how)
  }
}
