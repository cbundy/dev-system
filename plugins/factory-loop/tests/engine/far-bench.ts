// The bench loop where its case cannot reach it: in Claude Code's test kit, which loads the plugin apart
// from its tests, and in an OpenCode server. What it hears, the calls of the Host that a case asks for
// (farHost, suite.ts) and their answers go by file, through the adapter's own Host. It makes those calls
// from its timer, as the loop makes its own.
import type { Host, LoopEvents } from '../../hooks/host'
import { bench } from './bench.ts'
import { FAR_BEAT_MS, farFolders } from './suite.ts'
import type { HostCall } from './suite'

// callHost: the call of the Host that `path` names, such as agent.spawn.
async function callHost($: Host, { path, args }: HostCall): Promise<unknown> {
  const names = path.split('.')
  const last = names.pop() ?? ''
  const at = names.reduce<unknown>((o, name) => (o as Record<string, unknown> | undefined)?.[name], $) as Record<string, (...a: unknown[]) => unknown> | undefined
  if (at?.[last] === undefined) throw new Error(`the adapter's Host has no ${path}`)
  return at[last](...args)
}

export function farBench(far: string): LoopEvents {
  const folders = farFolders(far)
  const made = new Set<string>()
  let isStarted = false
  let heard = 0

  async function makeCalls($: Host): Promise<void> {
    for (const { name } of await $.fs.list(folders.calls)) {
      if (made.has(name)) continue
      made.add(name)
      const call = JSON.parse(await $.fs.read(`${folders.calls}/${name}`)) as HostCall
      const answer = await callHost($, call).then(a => ({ answer: a }), (err: Error) => ({ error: err.message }))
      await $.fs.write(`${folders.answers}/${name}`, JSON.stringify(answer))
    }
  }

  const loop = bench(async ($, h) => {
    // an engine may load the plugin more than once: only the copy that runs the loop can answer for it
    if (!isStarted) throw new Error(`a copy of the loop that was never started was told: ${JSON.stringify(h)}`)
    await $.fs.write(`${folders.heard}/${Date.now()}-${String(++heard).padStart(4, '0')}`, JSON.stringify(h))
  })
  return {
    ...loop,
    sessionStarted: async ($, e) => {
      isStarted = true
      await loop.sessionStarted($, e)
      $.clock.every(FAR_BEAT_MS, () => void makeCalls($).catch(() => undefined))
    },
  }
}
