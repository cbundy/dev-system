// The factory's own plugin (index.ts), whole, as a test loads it into an OpenCode server: with the handshake of the
// slot rules, which the loop waits for before it starts an agent (#1411), and with the points at which the test has
// the server killed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import plugin from '../../index'
import { configDir, mainSession } from '../../shared'

// Kill: the server is to die by SIGKILL at a call: before OpenCode, or the tool, is asked for it, or once it has
// answered and before the caller hears so. call: `session.<method>`, `storage.set`, or `tool.<name>`; match: a
// pattern in what the call is given, as JSON.
export type Kill = { call: string; when: 'before' | 'after'; match: string }

// PluginOptions: kills: a file with the list of them, each of which comes once, in that order; without: whatever the
// plugin's own options are
export type PluginOptions = { main: string; kills: string } & Record<string, unknown>

const nextKill = (file: string): Kill | undefined => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Kill[])[0] : undefined)

function killable(kills: string) {
  const isDue = (call: string, when: Kill['when'], given: unknown): boolean => {
    const next = nextKill(kills)
    return next !== undefined && next.call === call && next.when === when && new RegExp(next.match).test(JSON.stringify(given))
  }
  const die = (): Promise<never> => {
    writeFileSync(kills, JSON.stringify((JSON.parse(readFileSync(kills, 'utf8')) as Kill[]).slice(1)))
    process.kill(process.pid, 'SIGKILL')
    return new Promise(() => {})
  }
  return <A extends unknown[], R>(call: string, fn: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    if (isDue(call, 'before', args)) return die()
    const answer = await fn(...args)
    return isDue(call, 'after', args) ? die() : answer
  }
}

type Given = Parameters<typeof plugin.setup>[0]

function withKills(given: Given, kills: string): Given {
  const wrap = killable(kills)
  const session = Object.create(given.session)
  for (const method of ['create', 'prompt', 'context'] as const) session[method] = wrap(`session.${method}`, (given.session[method] as (o: unknown) => Promise<unknown>).bind(given.session))
  const storage = Object.create(given.storage, { set: { value: wrap('storage.set', given.storage.set.bind(given.storage)) } })
  const tool = Object.create(given.tool, {
    transform: {
      value: (edit: Parameters<Given['tool']['transform']>[0]) =>
        given.tool.transform(tools => edit(Object.create(tools, { add: { value: (t: Parameters<typeof tools.add>[0]) => tools.add({ ...t, execute: wrap(`tool.${t.name}`, t.execute) }) } }))),
    },
  })
  return Object.create(given, { session: { value: session }, storage: { value: storage }, tool: { value: tool } })
}

// handshake: what the slot rules write in the session that they guard (../../../factory-loop/hooks/v2/workspace.ts).
async function handshake(ctx: Given): Promise<void> {
  const session = await mainSession(ctx)
  const [pid, start] = ((stat: string) => [stat.split(' ', 1)[0], stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[19]])(readFileSync('/proc/self/stat', 'utf8'))
  const file = path.join(configDir(), 'factory-loop', 'workspace', `${session}.json`)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ v: 1, session, process: `${pid}:${start}`, version: 'test', at: new Date().toISOString() }))
}

export default {
  id: plugin.id,
  setup: async (given: Given) => {
    const { kills, ...options } = given.options as PluginOptions
    const ctx = Object.create(withKills(given, kills), { options: { value: options } }) as Given
    const detach = await plugin.setup(ctx)
    if (given.location.directory === options.main) await handshake(ctx)
    return detach
  },
}
