// The Claude Code adapter (hooks/claude.ts): what it turns the loop's calls into, and that a name it
// does not list is an error, not a missing value. The calls it only passes on are the engine
// tests' to show (driver.test.ts).
import { describe, expect, test } from 'claude-code/testing'
import type { EngineInterface } from 'claude-code'

import { hostOf } from '../hooks/claude'

function fake(env: Record<string, string>, over: { stop?: Record<string, unknown> } = {}) {
  const calls: unknown[] = []
  const $ = {
    env: { get: async (name: string) => env[name] },
    state: { get: async (ref: unknown) => ({ value: ref }), set: async (ref: unknown, value: unknown) => void calls.push([ref, value]) },
    agent: { spawn: async (args: unknown) => (calls.push(args), { agentId: 'a1' }) },
    command: { run: async (args: unknown) => void calls.push(args) },
    tool: { call: async (args: unknown) => (calls.push(args), over.stop ?? {}) },
    plugin: { root: '/plugin' },
  } as unknown as EngineInterface
  return { host: hostOf($), calls }
}

describe('hostOf', () => {
  test('a listed variable is read; one it does not list is refused by name', async () => {
    const { host } = fake({ DEV_ROLE: 'factory', OTHER: 'x' })
    expect(await host.env.get('DEV_ROLE')).toBe('factory')
    expect(await host.env.get('DEV_MACHINE_NAME')).toBeUndefined()
    await expect(host.env.get('OTHER')).rejects.toThrow('the variable OTHER is not listed in hooks/claude.ts')
  })

  test('lastPass is the one state the loop keeps', async () => {
    const { host, calls } = fake({})
    const ref = { plugin: 'factory-loop', key: 'lastPass' }
    expect(await host.state.get('lastPass')).toEqual(ref)
    await host.state.set('lastPass', { at: 1 })
    expect(calls).toEqual([[ref, { at: 1 }]])
    await expect(host.state.get('other')).rejects.toThrow('the state other is not listed')
    await expect(host.state.set('other', 1)).rejects.toThrow('the state other is not listed')
  })

  test('the config folder is CLAUDE_CONFIG_DIR, else ~/.claude, with no doubled or trailing /', async () => {
    expect(await fake({ CLAUDE_CONFIG_DIR: '/persist//claude/' }).host.session.configDir()).toBe('/persist/claude')
    expect(await fake({ HOME: '/home/node' }).host.session.configDir()).toBe('/home/node/.claude')
  })

  test("what the loop says of a start for another engine never reaches Claude Code", async () => {
    const { host, calls } = fake({})
    await host.agent.spawn({ type: 'factory-loop:builder', prompt: 'p', description: 'd', key: 'k', answerFile: '/f.json' })
    expect(calls).toEqual([{ subagentType: 'factory-loop:builder', prompt: 'p', description: 'd' }])
  })

  test("Claude Code's own names: an agent's type, TaskStop, /rename, the session's variable, a tool's", async () => {
    const { host, calls } = fake({})
    expect(await host.agent.spawn({ type: 'factory-loop:builder', prompt: 'p', description: 'd', cwd: '/slot' })).toEqual({ agentId: 'a1' })
    await host.session.rename('a title')
    expect(await host.agent.stop('a1')).toEqual({ stopped: true })
    expect(calls).toEqual([
      { subagentType: 'factory-loop:builder', prompt: 'p', description: 'd', cwd: '/slot' },
      { command: 'rename', args: 'a title' },
      { tool: 'TaskStop', task_id: 'a1' },
    ])
    expect(host.session.env('s1')).toEqual({ CLAUDE_SESSION_ID: 's1' })
    expect(host.session.env('')).toEqual({})
    expect(host.tool.nameOf('control')).toBe('mcp__factory-loop__control')
  })

  test('the engine names itself, its four models and a subscription; an API key is for the environment to say', async () => {
    const { engine } = fake({}).host
    expect({ name: engine.name, isPaidPerToken: engine.isPaidPerToken }).toEqual({ name: 'claude-code', isPaidPerToken: false })
    const models = await engine.models()
    expect(['sonnet', 'opus', 'haiku', 'fable'].map(models.wrong)).toEqual([null, null, null, null])
    expect(models.wrong('gpt')).toBe('sonnet, opus, haiku or fable')
  })

  test("what an agent used is read from its transcript under the config folder", async () => {
    const line = JSON.stringify({ type: 'assistant', requestId: 'r', message: { model: 'claude-opus-5-6', usage: { input_tokens: 1_000_000, output_tokens: 0 } } })
    const read: string[] = []
    const { host } = fake({ CLAUDE_CONFIG_DIR: '/cfg' })
    const via = { run: async () => ({ exitCode: 1, stdout: '', stderr: '' }), readFile: async (path: string) => (read.push(path), path.endsWith('/agent-a1.jsonl') ? line : null) }
    expect(await host.spent.byAgent('a1', { session: 's1', cwd: '/w' }, via)).toEqual({
      fields: { input_tokens: 1_000_000, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, model: 'claude-opus-5-6', cost_usd: 4 },
      problem: null,
    })
    expect(read).toContain('/cfg/projects/-w/s1/subagents/agent-a1.jsonl')
  })

  test('a stop that is refused or fails says why', async () => {
    expect(await fake({}, { stop: { deny: 'not allowed' } }).host.agent.stop('a1')).toEqual({ stopped: false, error: 'not allowed' })
    expect(await fake({}, { stop: { isError: true, text: 'no such task' } }).host.agent.stop('a1')).toEqual({ stopped: false, error: 'no such task' })
  })
})
