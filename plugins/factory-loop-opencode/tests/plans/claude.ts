// The loop on Claude Code for tests/factory-loop-opencode-plan.test.js: Claude Code's own adapter
// (../../../factory-loop/hooks/claude.ts hostOf), at the moment of a recorded state, over a `$` that runs commands
// and reads files for real. A process of its own for each state, as each session of Claude Code has:
//
//   node claude.ts <main checkout> <the moment>
import path from 'node:path'

import { hostOf } from '../../../factory-loop/hooks/claude'
import { loop } from '../../../factory-loop/hooks/register'
import { shared } from '../../shared'
import { frozenAt } from './frozen'

const [main = '', at = ''] = process.argv.slice(2)
const kept = new Map<string, unknown>()
const store = { get: async (key: string) => kept.get(key), set: async (key: string, value: unknown) => void kept.set(key, value), delete: async (key: string) => void kept.delete(key) }
const root = path.join(import.meta.dirname, '..', '..', '..', 'factory-loop')
const { clock, env, process: processes, fs } = shared({ location: { directory: main }, options: { main }, storage: { ...store, remove: store.delete, scan: async () => ({ entries: [] }) } }, root).host

const $ = {
  clock,
  env,
  process: processes,
  fs,
  store,
  session: { id: async () => 'a-session-of-claude-code', usage: async () => ({ rateLimits: [], cost: { usd: 0 } }), send: async () => ({ isDelivered: false }) },
  state: { get: async () => ({ value: undefined }), set: async () => undefined },
  prompt: { submit: async () => ({}) },
  agent: { list: async () => [], spawn: async () => ({ deny: 'a loop that observes starts nothing' }) },
  command: { run: async () => ({}), register: async () => undefined },
  tool: { register: async () => undefined, call: async () => ({}) },
  plugin: { root },
}
const events = frozenAt(loop, at)
events.loaded({})
await events.sessionStarted(hostOf($ as unknown as Parameters<typeof hostOf>[0]), { cwd: main, isInteractive: true })
