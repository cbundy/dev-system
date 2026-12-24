// The loop that the engine checks put on an adapter in place of the real one: it writes down what the
// adapter tells it (Heard), and answers the loop's tool and command. Where the adapter runs apart from
// its case, far-bench.ts takes it there.
import type { Host, LoopEvents } from '../../hooks/host'
import type { Heard } from './suite'

// the loop's tool and command here, by the names the real loop has registered (hooks/driver-controls.ts)
export const TOOL = 'answer'
export const COMMAND = 'factory'

export function bench(note: ($: Host, heard: Heard) => void | Promise<void>): LoopEvents {
  return {
    loaded: () => undefined,
    sessionStarted: async $ => {
      await $.tool.register({
        name: TOOL,
        description: 'Records your answer. Call it with choice, a text that is not empty, and why, a text you may leave out.',
        inputSchema: { type: 'object', properties: { choice: { type: 'string' }, why: { type: 'string' } }, required: ['choice'], additionalProperties: false },
      })
      await $.command.register({ name: COMMAND, description: 'The engine checks', immediate: true })
    },
    sessionActive: () => undefined,
    sessionEnding: async () => undefined,
    turnStarted: async ($, { text }) => note($, { kind: 'turn', text }),
    turnEnded: async ($, e) => note($, { kind: 'ended', ...e }),
    commandRun: async ($, args) => {
      await note($, { kind: 'person', args })
      return { text: `heard: ${args}` }
    },
    toolCalled: async ($, { tool, input, agentId }) => {
      // an engine may hold a call to the schema itself; that the text is not empty, only the loop can say
      const ok = tool === TOOL && typeof input.choice === 'string' && input.choice !== ''
      await note($, { kind: 'tool', tool, input, agentId, ok })
      return ok ? { ok, text: `recorded: ${input.choice as string}` } : { ok, text: 'not recorded: choice must be a text that is not empty' }
    },
  }
}
