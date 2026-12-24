// The fabriek plugin's guard scripts, run on a call of OpenCode's: the ones its hooks.json names, so that a guard
// added there guards both engines. They are Claude Code hooks, unchanged: each reads the call on its input
// (calls.ts hookInputs) and prints its refusal, or nothing. On Claude Code a script that fails lets the call go;
// here it refuses it, since nobody is there to notice.
import { readFileSync } from 'node:fs'

import type { SharedHost } from '../factory-loop/hooks/host'
import type { HookInput } from './calls'
import { messageOf } from './shared'

// Guard: one script, by the command that runs it, and the tools it is for.
export type Guard = { tools: RegExp; command: string }

const TIMEOUT_MS = 15_000

// guardsOf: the guards of the fabriek plugin in the folder `fabriek`. It throws when there are none to read: the
// rules do not load without them.
export function guardsOf(fabriek: string): Guard[] {
  const { hooks } = JSON.parse(readFileSync(`${fabriek}/hooks/hooks.json`, 'utf8')) as { hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] } }
  const guards = hooks.PreToolUse.flatMap(({ matcher, hooks }) => hooks.map(({ command }) => ({ tools: new RegExp(`^(?:${matcher})$`), command })))
  if (guards.length === 0) throw new Error(`${fabriek}/hooks/hooks.json names no guard`)
  return guards
}

// scriptRefusal: why one of the guards refuses the call, or null. project: the folder the session was started in.
export async function scriptRefusal(run: SharedHost['process']['run'], fabriek: string, guards: Guard[], inputs: HookInput[], project: string): Promise<string | null> {
  const env = { CLAUDE_PLUGIN_ROOT: fabriek, CLAUDE_PROJECT_DIR: project }
  const runs = inputs.flatMap(input => guards.filter(g => g.tools.test(input.tool_name)).map(async ({ command }) => {
    const name = /[\w.-]+(?=\.sh)/.exec(command)?.[0] ?? command
    const r = await run(['sh', '-c', command], { env, stdin: JSON.stringify(input), timeoutMs: TIMEOUT_MS }).catch(err => ({ exitCode: -1, stdout: '', stderr: messageOf(err) }))
    if (r.exitCode === 0 && r.stdout.trim() === '') return null
    try {
      const { permissionDecision, permissionDecisionReason } = (JSON.parse(r.stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason?: string } }).hookSpecificOutput
      if (r.exitCode === 0 && permissionDecision === 'allow') return null
      return permissionDecisionReason ?? `the guard ${name} refuses this call`
    } catch {
      return `the guard ${name} could not judge this call, so it is refused: ${(r.stderr || r.stdout).trim().slice(0, 300) || `exit code ${r.exitCode}`}`
    }
  }))
  return (await Promise.all(runs)).find(reason => reason !== null) ?? null
}
