// The loop on OpenCode for tests/factory-loop-opencode-plan.test.js: the adapter's (../../loop.ts), at the moment of
// a recorded state.
import { loop } from '../../../factory-loop/hooks/register'
import { attach } from '../../loop'
import type { Ctx } from '../../loop'
import { frozenAt } from './frozen'

export default {
  id: 'plans',
  setup: async (ctx: Ctx & { agent: { transform: (edit: (agents: { update: (id: string, set: (agent: object) => void) => void }) => void) => Promise<unknown> } }) => {
    await ctx.agent.transform(agents => agents.update('factory', agent => Object.assign(agent, { mode: 'primary', description: 'the main conversation', system: 'You play a script.' })))
    return attach(ctx, frozenAt(loop, String(ctx.options.at)))
  },
}
