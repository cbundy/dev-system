// The factory's own plugin (index.ts), whole, as a test loads it into an OpenCode server: with the points at which
// the test has the server killed.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

import plugin from '../../index'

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

export default {
  id: plugin.id,
  setup: async (given: Given) => {
    const { kills, ...options } = given.options as PluginOptions
    const ctx = Object.create(withKills(given, kills), { options: { value: options } }) as Given
    return plugin.setup(ctx)
  },
}
