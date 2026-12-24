// A tool call of OpenCode's in the words of those who judge it: the companion's (host.ts ToolCall), and what a
// Claude Code hook reads on its input, for the fabriek plugin's guard scripts (guards.ts). OpenCode itself has
// held the call's arguments to the tool's schema by then, and has turned a call of `bash` into one of `shell`.
import path from 'node:path'

import type { ToolCall } from '../factory-loop-workspace/hooks/host'
import { toolName } from './words'

// Where: the folder that the session works in, which a relative path starts from, and the HOME of a `~`.
export type Where = { folder: string; home: string }

// Read: cwd: where the call's command runs. unclear: why nobody can judge the call, so that a loop agent's is
// refused; null when it reads.
export type Read = { call: ToolCall; cwd: string; unclear: string | null }

// what each tool the rules know does
const KINDS = new Map<string, ToolCall['kind']>([
  ['write', 'write'],
  ['edit', 'write'],
  ['patch', 'write'],
  ['shell', 'command'],
  ['subagent', 'agent'],
])

// ASKS: the tool that puts a question to a person and waits for the answer.
export const ASKS = 'question'

// the tools that change nothing by themselves; `execute` runs a program of the agent's, whose every call of a
// tool is judged as one
const HARMLESS = ['read', 'glob', 'grep', 'webfetch', 'websearch', 'skill', 'todowrite', 'execute', ASKS]
const isKnown = (tool: string): boolean => KINDS.has(tool) || HARMLESS.includes(tool) || tool.startsWith(toolName(''))

// a line of a patch that names a file it writes, read as loosely as OpenCode reads it. Only `\n` ends a line there:
// any other character is part of the name
const PATCH_FILE = /^\s*\*\*\* (?:Add File|Update File|Delete File|Move to):(.*)$/s
const patchFiles = (patch: string): string[] => patch.split('\n').flatMap(line => PATCH_FILE.exec(line)?.[1]?.trim() ?? [])

// a path on another machine, `<machine>:/<path>`, which some configurations of OpenCode take
const ELSEWHERE = /^[^/\s]{2,}:(~|\/(?!\/))/

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value : undefined)

// placeOf: the file that OpenCode takes a path for.
export function placeOf(file: string, { folder, home }: Where): string {
  return path.resolve(folder, file === '~' ? home : file.startsWith('~/') ? path.join(home, file.slice(2)) : file)
}

export function readCall(tool: string, input: unknown, agentId: string | undefined, where: Where): Read {
  const a = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const kind = KINDS.get(tool) ?? 'other'
  const spelled = tool === 'patch' ? patchFiles(String(a.patchText ?? '')) : kind === 'write' ? [text(a.path) ?? ''] : []
  const command = kind === 'command' ? text(a.command) : undefined
  const workdir = kind === 'command' ? text(a.workdir) : undefined

  const unclear = () => {
    if (!isKnown(tool)) return `the slot rules do not know the tool ${tool}, so it is refused: use another one`
    if (kind === 'write' && (spelled.length === 0 || spelled.includes(''))) return `this ${tool} call names no file that the slot rules can read, so it is refused`
    if (kind === 'command' && command === undefined) return `this ${tool} call has no command that the slot rules can read, so it is refused`
    const far = [...spelled, ...(workdir === undefined ? [] : [workdir])].find(p => ELSEWHERE.test(p))
    if (far !== undefined) return `${far} names another machine, so the call is refused: work in your slot`
    // OpenCode checks this choice against no setting, and any model of the provider's could be picked
    if (kind === 'agent' && a.model !== undefined) return `a ${tool} call that picks a model is refused: leave \`model\` out, and your helper runs on the model that you run on`
    return null
  }

  return {
    call: {
      tool,
      input,
      agentId,
      kind,
      paths: spelled.map(p => placeOf(p, where)),
      command,
      timeoutMs: a.timeout as ToolCall['timeoutMs'],
      // a sub-agent always runs beside its parent here, and is no work in the background: the stop gate waits for it
      isBackground: kind === 'command' && (a.background === true || a.persistent === true),
    },
    cwd: workdir === undefined ? where.folder : placeOf(workdir, where),
    unclear: unclear(),
  }
}

// HookInput: what a Claude Code hook reads before a tool runs, as far as the guard scripts do.
export type HookInput = { session_id: string; cwd: string; hook_event_name: 'PreToolUse'; tool_name: string; tool_input: Record<string, unknown>; agent_id?: string; agent_type?: string }

// hookInputs: the call as Claude Code would have made it: several for a patch of several files, and none for a tool
// that no script is about. agent: set for a sub-agent's call, as Claude Code does, and not for a person's session.
export function hookInputs({ call, cwd }: Pick<Read, 'call' | 'cwd'>, session: string, agent?: { id: string; type: string }): HookInput[] {
  const as = (tool_name: string, tool_input: Record<string, unknown>): HookInput => ({
    session_id: session,
    cwd,
    hook_event_name: 'PreToolUse',
    tool_name,
    tool_input,
    ...(agent === undefined ? {} : { agent_id: agent.id, agent_type: agent.type }),
  })
  if (call.kind === 'command' && call.command !== undefined) return [as('Bash', { command: call.command })]
  if (call.kind === 'write') return call.paths.map(file_path => as(call.tool === 'edit' ? 'Edit' : 'Write', { file_path }))
  const { url } = (call.input ?? {}) as { url?: unknown }
  return call.tool === 'webfetch' && typeof url === 'string' ? [as('WebFetch', { url })] : []
}
