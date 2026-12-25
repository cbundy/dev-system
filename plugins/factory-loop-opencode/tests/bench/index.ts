// The plugin that the engine checks load into an OpenCode server (rig.ts): the adapter under test, with
// the bench loop or the companion's own rules on top, and beneath it what a case needs of the server.
// OpenCode loads a copy of it for every folder, and gives each to the adapter, as it will the real plugin.
import { appendFileSync } from 'node:fs'

import type { CompanionEvents, LoopEvents } from '../../../factory-loop/hooks/host'
import { farBench } from '../../../factory-loop/tests/engine/far-bench.ts'
import { companionOf } from '../../../factory-loop-workspace/hooks/register'
import type { Rules } from '../../rules'

// what the checks give the plugin. main: the main checkout, for the adapter to tell its copy from the
// slots'; adapter: the module whose attach() is under test, for the loop or for the rules; far: where the
// bench loop and its case meet (far-bench.ts); shells: a line for each command that an agent runs
export type BenchOptions = { main: string; part: 'loop' | 'rules'; adapter: string; far: string; shells: string }

// Attach: what an adapter's module exports as `attach`. ctx is OpenCode's own plugin context, of this
// copy of the plugin; the answer says how to undo it when OpenCode unloads the copy.
export type Attach<Events extends LoopEvents | CompanionEvents> = (ctx: Context, events: Events) => Promise<Events extends LoopEvents ? void | (() => void | Promise<void>) : Rules>

// Context: what this file uses of it (Plugin.Context in @opencode/plugin 2.6.7)
type Context = {
  location: { directory: string }
  options: BenchOptions
  agent: { transform: (edit: (agents: { update: (id: string, set: (agent: Agent) => void) => void }) => void) => Promise<unknown> }
  shell: { hook: (event: 'create.before', fn: (e: { command: string; timeout: number }) => void) => Promise<unknown> }
}
type Agent = { mode: string; description: string; system: string; permissions: { action: string; resource: string; effect: string }[] }

export default {
  id: 'engine-checks',
  setup: async (ctx: Context) => {
    const { part, adapter, far, shells } = ctx.options
    // the factory's own agents are not these (issue #1412). These may do all they are offered, so that
    // only the adapter can refuse, and webfetch is what a person would be asked about (the move `ask`)
    await ctx.agent.transform(agents => {
      for (const [id, mode] of [['builder', 'primary'], ['reviewer', 'primary'], ['factory', 'primary'], ['helper', 'subagent']] as const) {
        agents.update(id, agent => {
          agent.mode = mode
          agent.description = `the engine checks' ${id}`
          agent.system = 'You play a script.'
          agent.permissions = [{ action: '*', resource: '*', effect: 'allow' }, { action: 'webfetch', resource: '*', effect: 'ask' }]
        })
      }
    })
    const { attach } = await import(adapter)
    const attached = part === 'loop' ? await (attach as Attach<LoopEvents>)(ctx, farBench(far)) : await (attach as Attach<CompanionEvents>)(ctx, companionOf('OpenCode'))
    const detach = attached === undefined || typeof attached === 'function' ? attached : attached.detach
    // as the main checkout's copy does once it is to run the loop
    if (typeof attached === 'object' && ctx.location.directory === ctx.options.main) await attached.vouch()
    // after the adapter, whose own hooks have changed the command by then
    await ctx.shell.hook('create.before', e => appendFileSync(shells, `${JSON.stringify({ command: e.command, timeoutMs: e.timeout })}\n`))
    return detach
  },
}
