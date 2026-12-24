// The companion's Claude Code adapter (hooks/claude.ts): how it puts Claude Code's tool calls in the
// companion's own words, odd arguments included, and what it turns the companion's calls into. The
// hooks themselves are companion.test.ts's.
import { describe, expect, test } from 'claude-code/testing'
import type { EngineInterface } from 'claude-code'

import { callOf, hostOf } from '../hooks/claude'
import { agentRefusal } from '../hooks/guard'
import { inputOf, promptReason } from '../hooks/prompt'

describe('callOf', () => {
  test('what each tool does', () => {
    const kinds = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'Agent', 'Read', 'mcp__x__Write', 'bash', 'constructor', ''].map(t => callOf(t, {}).kind)
    expect(kinds).toEqual(['write', 'write', 'write', 'write', 'command', 'agent', 'other', 'other', 'other', 'other', 'other'])
  })

  test('the path is file_path, else notebook_path, spelled as the call spells it', () => {
    const paths = (input: unknown) => callOf('Write', input).paths
    expect(paths({ file_path: '../a.ts' })).toEqual(['../a.ts'])
    expect(paths({ notebook_path: '/n.ipynb' })).toEqual(['/n.ipynb'])
    expect(paths({ file_path: '/a', notebook_path: '/n' })).toEqual(['/a'])
    expect(paths({ file_path: 7, notebook_path: '/n' })).toEqual(['/n'])
    expect(paths({ file_path: '' })).toEqual([''])
    for (const none of [{}, { file_path: null }, { file_path: ['/a'] }, null, undefined, 'text', 7]) expect(paths(none)).toEqual([])
  })

  test('a command that is no text is none; only true is in the background', () => {
    expect(callOf('Bash', { command: 'ls', run_in_background: true })).toMatchObject({ command: 'ls', isBackground: true })
    for (const odd of [undefined, null, 7, ['ls']]) expect(callOf('Bash', { command: odd }).command).toBeUndefined()
    for (const odd of [undefined, null, 'true', 1, false]) expect(callOf('Bash', { run_in_background: odd }).isBackground).toBe(false)
  })

  // a call that sets a timeout, however odd, keeps it: the companion's stands in for a missing one alone
  test('the timeout is passed on as the call has it', () => {
    expect(callOf('Bash', {}).timeoutMs).toBeUndefined()
    for (const own of [5000, 0, null, '5000']) expect(callOf('Bash', { timeout: own }).timeoutMs as unknown).toBe(own)
  })

  test('the tool, its input and who called stay as they are', () => {
    const input = { file_path: '/a', content: 'x' }
    expect(callOf('Write', input, 'a1')).toMatchObject({ tool: 'Write', input, agentId: 'a1' })
    expect(callOf('Write', input).agentId).toBeUndefined()
  })
})

describe('a refusal in full, as an agent on Claude Code reads it', () => {
  test('a prompt nobody answers', () => {
    expect(promptReason(callOf('Bash', { command: 'rm -rf $OUT/*' }), { reason: 'needs approval', rule: 'Bash(rm:*)' }, 'Claude Code')).toBe(
      'factory-loop-workspace: this Bash call would wait on a person nobody watches, so it is refused. ' +
        "Claude Code's own reason: needs approval; rule Bash(rm:*). " +
        'Never `rm` a glob under an unguarded variable: use `"${OUT:?}"/*` or a literal path. ' +
        'Find another way to do it or, failing that, end your step saying what you needed.',
    )
  })

  test('an isolated agent', () => {
    expect(agentRefusal(callOf('Agent', { isolation: 'worktree' }))?.reason).toBe(
      'an Agent call with isolation "worktree" is refused: leave isolation out, run it in the foreground in your own folder and wait for its answer',
    )
  })

  test('the input a refusal is logged with: a Bash command that is no text is logged as JSON', () => {
    expect(inputOf(callOf('Bash', { command: ['rm', '-rf'] }))).toBe('{"command":["rm","-rf"]}')
    expect(inputOf(callOf('Read', { command: 'ls' }))).toBe('{"command":"ls"}')
    expect(inputOf(callOf('Read', undefined))).toBe('')
  })
})

describe('hostOf', () => {
  function fake(env: Record<string, string>) {
    const calls: unknown[] = []
    const $ = {
      env: { get: async (name: string) => env[name], set: async (name: string, value: string) => void calls.push([name, value]) },
      state: { get: async (ref: unknown) => ({ value: ref }), set: async (ref: unknown, value: unknown) => void calls.push([ref, value]) },
      plugin: { root: '/plugin' },
    } as unknown as EngineInterface
    return { host: hostOf($), calls }
  }

  test('a listed variable is read; one it does not list is refused by name', async () => {
    const { host } = fake({ DEV_CONTEXT_WINDOW_DIR: '/win', OTHER: 'x' })
    expect(await host.env.get('DEV_CONTEXT_WINDOW_DIR')).toBe('/win')
    expect(await host.env.get('FACTORY_GATE_CGROUP_DIR')).toBeUndefined()
    await expect(host.env.get('OTHER')).rejects.toThrow('the variable OTHER is not listed in hooks/claude.ts')
  })

  test('agents is the one state the companion keeps, one per agent', async () => {
    const { host, calls } = fake({})
    const ref = { plugin: 'factory-loop-workspace', key: 'agents', id: 'a1' }
    expect(await host.state.get('agents', 'a1')).toEqual(ref)
    await host.state.set('agents', { slot: '/s' }, 'a1')
    expect(calls).toEqual([[ref, { slot: '/s' }]])
    await expect(host.state.get('agents')).rejects.toThrow('the state agents is not listed')
    await expect(host.state.set('other', 1, 'a1')).rejects.toThrow('the state other is not listed')
  })

  test('the config folder is CLAUDE_CONFIG_DIR, else ~/.claude, with no doubled or trailing /', async () => {
    expect(await fake({ CLAUDE_CONFIG_DIR: '/persist//claude/' }).host.session.configDir()).toBe('/persist/claude')
    expect(await fake({ HOME: '/home/node' }).host.session.configDir()).toBe('/home/node/.claude')
  })

  test('the stall limit is only ever raised, from ten minutes or what is set', async () => {
    const VAR = 'CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS'
    for (const [set, ms, wrote] of [[undefined, 600_000, false], [undefined, 600_001, true], ['900000', 900_000, false], ['900000', 900_001, true], ['garbage', 700_000, true]] as const) {
      const { host, calls } = fake(set === undefined ? {} : { [VAR]: set })
      await host.agent.allowStall(ms)
      expect(calls).toEqual(wrote ? [[VAR, String(ms)]] : [])
    }
  })
})
