// A small machine in memory with scripted agents on it (suite.ts Script): the engine beneath an
// adapter where no real one runs. The stand-in (stand-in.ts) puts it behind an adapter of its own,
// Claude Code's rig (claude.ts) behind Claude Code's test kit and the real adapter. It has files, the
// few commands that the cases and the companion use, and agents that play one move after another and
// ask the adapter at each: may this call go ahead, may this turn end.
//
// Carried byte for byte by both plugins: suite.ts.
import type { AgentStatus } from '../../hooks/host'
import { pause, scriptOf } from './suite.ts'
import type { Call, Move, Result, Script, Tokens } from './suite'

export const MAIN = '/work/main'
export const SLOT = '/work/slot'
export const GIT_DIR = `${MAIN}/.git/worktrees/slot`
export const CONFIG = '/config'
export const BRANCH = 'issue-1'
// this process's /proc/<pid>/stat, which the companion names it by. Only a command can read it, as on Claude Code
const PROC_STAT = `4242 (an engine) S 1 ${Array.from({ length: 48 }, (_, i) => i + 1).join(' ')}`
// what one answer of a model uses here, in tokens, and costs, in dollars
export const STEP_TOKENS: Tokens = { input: 100, output: 10 }
export const STEP_COST = 0.00012

export type Agent = {
  id: string
  type: string
  script: string
  cwd: string
  name?: string
  model?: string
  parent?: string
  status: AgentStatus
  // the move it makes next: kept through a restart, as an engine keeps a session's history
  next: number
  answer: string
  results: Result[]
  told: string[]
  limits: (number | undefined)[]
  // its own work that still runs in the background
  left: number
  // the answers its model has given it
  steps: number
}

type Over = { command?: string; timeoutMs?: number }

// What the machine asks of the adapter above it.
export type Above = {
  // an agent's call: `go` makes it, with the adapter's own command or time limit instead of the call's.
  // An adapter that refuses it answers without `go`
  call: (a: Agent, c: Call, go: (over?: Over) => Promise<Result>) => Promise<Result>
  // a call only a person may allow: the answer it gets instead, or null to leave it waiting for one
  asked: (a: Agent, c: Call) => Promise<Result | null>
  // a helper is about to start: the agent it becomes
  helper: (parent: Agent, prompt: string) => Promise<Agent>
  // an agent is about to end its turn: the text that sends it back, or null
  stopping: (a: Agent) => Promise<string | null>
  // its turn has ended, and `a.left` says how much of its own work still runs
  ended: (a: Agent, reason: 'answer' | 'aborted' | 'error') => Promise<void>
}

export type Ran = { exitCode: number; stdout: string; stderr: string }

const STOPPED = Symbol('stopped')
// past this many steps an agent only waits: no script is this long, so nothing lets it finish
const MOST_STEPS = 50

export type Machine = ReturnType<typeof machine>

// machine: `helpers` says whether a call that starts a helper waits for its answer.
export function machine(above: () => Above, helpers: 'wait' | 'background') {
  const files = new Map<string, string>()
  const folders = [MAIN, SLOT]
  const scripts = new Map<string, Script>()
  const agents: Agent[] = []
  // what each agent has going: stop ends it, the turn and its commands, which write nothing from then on
  const going = new Map<string, { isStopped: boolean; stopped: Promise<typeof STOPPED>; stop: () => void }>()

  const goingOf = (a: Agent) => {
    const now = going.get(a.id)
    if (now !== undefined && !now.isStopped) return now
    let stop = () => undefined as void
    const stopped = new Promise<typeof STOPPED>(resolve => (stop = () => resolve(STOPPED)))
    const g = { isStopped: false, stopped, stop: () => ((g.isStopped = true), stop()) }
    going.set(a.id, g)
    return g
  }

  const absolute = (path: string, cwd: string) => {
    const out: string[] = []
    for (const part of (path.startsWith('/') ? path : `${cwd}/${path}`).split('/')) {
      if (part === '..') out.pop()
      else if (part !== '' && part !== '.') out.push(part)
    }
    return `/${out.join('/')}`
  }

  // shell: the forms of suite.ts `sh`, and nothing else.
  async function shell(command: string, cwd: string, timeoutMs = Infinity, by?: { isStopped: boolean }): Promise<Ran> {
    const done = (exitCode: number, stdout = ''): Ran => ({ exitCode, stdout, stderr: '' })
    const needs = /^test -f (\S+) \|\| \{ echo "(.+)"; exit 1; \}$/.exec(command)
    if (needs !== null) return files.has(absolute(needs[1] ?? '', cwd)) ? done(0) : done(1, `${needs[2]}\n`)
    for (const part of command.split('; ')) {
      const sleep = /^sleep ([\d.]+)$/.exec(part)
      const echo = /^echo (\S+) > (\S+)$/.exec(part)
      if (sleep !== null) {
        const ms = Number(sleep[1]) * 1000
        await pause(Math.min(ms, timeoutMs))
        if (ms > timeoutMs) throw new Error('the command ran past its time limit and was stopped')
        if (by?.isStopped === true) return done(143)
      } else if (echo !== null) files.set(absolute(echo[2] ?? '', cwd), `${echo[1]}\n`)
      else throw new Error(`the machine does not know this command: ${command}`)
    }
    return done(0)
  }

  // run: a program, as an adapter's Host runs one.
  async function run(argv: readonly string[], init: { cwd?: string; stdin?: string; timeoutMs?: number } = {}): Promise<Ran> {
    const done = (stdout = ''): Ran => ({ exitCode: 0, stdout, stderr: '' })
    const [program, flag, text = ''] = argv
    if (program === 'git' && argv.includes('--show-toplevel')) return done(`${SLOT}\n${GIT_DIR}\n${MAIN}/.git\n`)
    if (program === 'git' && argv.includes('symbolic-ref')) return done(`${BRANCH}\n`)
    if (program === 'git') return done(argv.at(-1) === 'HEAD' ? `${'a'.repeat(40)}\n` : '')
    if (program === 'sh' && flag === '-c' && text.startsWith('exec 2>&1\n')) return shell(text.slice('exec 2>&1\n'.length), init.cwd ?? MAIN, init.timeoutMs)
    if (program === 'sh' && flag === '-c' && /^cat "\/proc\/.*\$PPID.*\/stat"$/.test(text) && !argv[4]) return done(`${PROC_STAT}\n`)
    if (program === 'sh' && flag === '-c' && text.includes('cat >')) {
      const path = argv[4] ?? ''
      files.set(path, `${text.includes('cat >>') ? (files.get(path) ?? '') : ''}${init.stdin ?? ''}`)
      return done()
    }
    if (program === 'find' || program === 'fabriek-event') return done()
    throw new Error(`ENOENT: the machine has no ${program}`)
  }

  const fs = {
    exists: async (path: string) => files.has(path),
    read: async (path: string) => {
      const text = files.get(path)
      if (text === undefined) throw new Error(`ENOENT ${path}`)
      return text
    },
    write: async (path: string, text: string) => void files.set(path, text),
    list: async (path: string) => {
      const names = new Map<string, 'file' | 'dir'>()
      for (const file of files.keys()) {
        if (!file.startsWith(`${path}/`)) continue
        const [name = '', ...deeper] = file.slice(path.length + 1).split('/')
        names.set(name, deeper.length > 0 ? 'dir' : 'file')
      }
      return [...names].map(([name, kind]) => ({ name, kind, size: 0 }))
    },
    stat: async (path: string) => {
      if (folders.includes(path)) return { kind: 'dir' as const, realPath: path }
      if (files.has(path)) return { kind: 'file' as const, realPath: path }
      throw new Error(`ENOENT ${path}`)
    },
  }

  // --- the agents ---------------------------------------------------------------------------------


  // add: an agent, which does nothing until play. Its prompt says which script it plays.
  function add(a: { type: string; prompt: string; cwd: string; name?: string; model?: string; parent?: string; id?: string }): Agent {
    const { prompt, ...rest } = a
    const agent: Agent = { id: `agent-${agents.length + 1}`, script: scriptOf(prompt) ?? '', status: 'pending', next: 0, answer: '', results: [], told: [prompt], limits: [], left: 0, steps: 0, ...rest }
    agents.push(agent)
    return agent
  }

  // perform: the call itself, once nothing refused it.
  async function perform(a: Agent, c: Call, over: Over): Promise<Result> {
    const ok = (text: string): Result => ({ ok: true, text })
    switch (c.do) {
      case 'write':
        files.set(absolute(c.path, a.cwd), c.text)
        return ok(`wrote ${c.path}`)
      case 'patch':
        for (const [path, text] of Object.entries(c.files)) files.set(absolute(path, a.cwd), text)
        return ok(`changed ${Object.keys(c.files).join(', ')}`)
      case 'command':
        a.limits.push(over.timeoutMs)
        return shell(over.command ?? c.command, a.cwd, over.timeoutMs, goingOf(a)).then(r => ok(r.stdout), (err: Error) => ({ ok: false, text: err.message }))
      case 'leave':
        background(a, () => shell(c.command, a.cwd, undefined, goingOf(a)).then(() => `your command finished: ${c.command}`))
        return ok('it runs in the background')
      case 'helper': {
        scripts.set(c.script.name, c.script)
        const helper = await above().helper(a, `engine-check: ${c.script.name}\nHelp.`)
        if (helpers === 'wait') return ok((await play(helper)).answer)
        background(a, () => play(helper).then(h => `your helper answered: ${h.answer}`))
        return ok('your helper works in the background')
      }
      case 'program':
        return above().call(a, c.call, o => perform(a, c.call, o ?? {}))
      case 'ask':
        return (await above().asked(a, c)) ?? new Promise<never>(() => undefined)
      case 'tool':
        throw new Error('a call of the loop\'s own tool is answered by the adapter')
    }
  }

  // background: the agent goes on while the work runs, and is told once it is done.
  function background(a: Agent, work: () => Promise<string>) {
    const by = goingOf(a)
    a.left++
    void work().then(text => {
      if (by.isStopped) return
      a.left--
      message(a, text)
    })
  }

  // play: the agent's moves up to the end of its turn.
  async function play(a: Agent): Promise<Agent> {
    const { stopped } = goingOf(a)
    a.status = 'running'
    for (;;) {
      const m: Move = scripts.get(a.script)?.moves[a.next] ?? { do: 'say', text: 'done' }
      a.next++
      a.steps++
      // a model takes a moment, and an agent that can never finish must not keep everything else waiting
      await pause(5)
      if (m.do === 'hang' || a.next > MOST_STEPS) {
        await stopped
        return a
      }
      if (m.do === 'fail') {
        a.status = 'failed'
        await above().ended(a, 'error')
        return a
      }
      if (m.do === 'say') {
        const back = await Promise.race([above().stopping(a), stopped])
        if (back === STOPPED) return a
        if (back !== null) {
          a.told.push(back)
          continue
        }
        a.answer = m.text
        a.status = a.left > 0 ? 'waiting' : 'completed'
        await above().ended(a, 'answer')
        return a
      }
      const result = await Promise.race([above().call(a, m, over => perform(a, m, over ?? {})), stopped])
      if (result === STOPPED) return a
      a.results.push(result)
    }
  }

  // message: a text for an agent, which starts a turn of its own when it is in none. One that names a
  // script sets it to that script's first move.
  function message(a: Agent, text: string) {
    a.told.push(text)
    const script = scriptOf(text)
    if (script !== undefined) Object.assign(a, { script, next: 0 })
    if (a.status !== 'running') void play(a)
  }

  const stepsOf = (some: Agent[]) => some.reduce((sum, a) => sum + a.steps, 0)

  // used: the tokens of these agents, all of them when none are given
  function used(some = agents): Tokens {
    return { input: stepsOf(some) * STEP_TOKENS.input, output: stepsOf(some) * STEP_TOKENS.output }
  }

  function halt(a: Agent) {
    going.get(a.id)?.stop()
    a.left = 0
  }

  return {
    files,
    fs,
    run,
    agents,
    scripts,
    add,
    play,
    message,
    used,
    spent: (some = agents) => stepsOf(some) * STEP_COST,
    playing: (script: string) => agents.find(a => a.script === script),
    // interrupt: the agent's turn stops where it is
    interrupt: async (a: Agent) => {
      halt(a)
      a.status = 'killed'
      await above().ended(a, 'aborted')
    },
    // down: every turn and command stops, and nobody is told
    down: () => agents.forEach(halt),
    // resume: the agents that were at work carry on by themselves
    resume: () => {
      for (const a of agents.filter(x => x.status === 'running' || x.status === 'waiting')) {
        a.told.push('The engine was restarted. Carry on.')
        void play(a)
      }
    },
  }
}
