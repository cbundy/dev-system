// Prompts nobody answers (docs/factory-loop/v2/SPEC.md 10.10), pure: the reason a refused call is
// given, and the data of the native `prompt_denied` and `prompt_waiting` events (written with
// `fabriek-event --type`, docs/factory-events/schemas), so the rules test covers them without
// the engine.
import { oneLine } from './gate'
import type { ToolCall } from './host'

// the most of a call's input an event carries (a shell command, else the input as JSON)
export const INPUT_CLIP = 2000
const ME = 'factory-loop-workspace'

// clip: at most `max` characters.
export function clip(text: string, max = INPUT_CLIP): string {
  return text.length > max ? text.slice(0, max) : text
}

// What the engine's own check said of the call.
export type Decided = { reason?: unknown; rule?: unknown; decider?: unknown }

const say = (v: unknown): string | null => {
  if (v === undefined || v === null || v === '') return null
  return typeof v === 'string' ? v : JSON.stringify(v)
}

// whyOf: the engine's reason, rule and decider as one line; null when it said none.
export function whyOf(d: Decided): string | null {
  const parts = [say(d.reason), say(d.rule) === null ? null : `rule ${say(d.rule)}`, say(d.decider) === null ? null : `decided by ${say(d.decider)}`]
  const text = parts.filter((p): p is string => p !== null).join('; ')
  return text === '' ? null : oneLine(text, 500)
}

// inputOf: what the event says of the call: a shell command, else the input as JSON; clipped.
export function inputOf(call: Pick<ToolCall, 'kind' | 'command' | 'input'>): string {
  if (call.kind === 'command' && call.command !== undefined) return clip(call.command)
  try {
    return clip(JSON.stringify(call.input) ?? '')
  } catch {
    return ''
  }
}

// a `rm` of a glob under a variable that is not guarded with `:?`: if the variable is empty it is
// `rm -f /*`. Group 1: the variable's name.
const VARIABLE_GLOB = /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))[^\s;|&]*[*?]/

// unguardedGlob: the variable of a shell command that removes a glob under an unguarded variable;
// null for any other call.
export function unguardedGlob(call: Pick<ToolCall, 'kind' | 'command' | 'input'>): string | null {
  const command = inputOf(call)
  if (call.kind !== 'command' || !/\brm\b/.test(command)) return null
  const m = VARIABLE_GLOB.exec(command)
  return m === null ? null : (m[1] ?? m[2] ?? null)
}

// rmHint: the safe rewrite, with the command's own variable.
export const rmHint = (name: string): string => `Never \`rm\` a glob under an unguarded variable: use \`"\${${name}:?}"/*\` or a literal path.`

// promptReason: what the agent is told when its call is refused, because the engine (by its name)
// would have asked a person.
export function promptReason(call: ToolCall, decided: Decided, engine: string): string {
  const why = whyOf(decided)
  const glob = unguardedGlob(call)
  return [
    `${ME}: this ${call.tool} call would wait on a person nobody watches, so it is refused.`,
    why === null ? null : `${engine}'s own reason: ${why}.`,
    glob === null ? null : rmHint(glob),
    'Find another way to do it or, failing that, end your step saying what you needed.',
  ]
    .filter((p): p is string => p !== null)
    .join(' ')
}

// The facts of a prompt event, each null when unknown.
export type PromptFields = {
  life?: string | null
  seq?: number | null
  step?: string | null
  attempt?: number | null
  agent?: string | null
  agent_type?: string | null
  tool?: string | null
  slot?: string | null
  session?: string | null
  transcript?: string | null
  why?: string | null
  input?: string | null
  branch?: string | null
  pr?: number | null
}

const orNull = <T>(v: T | null | undefined): T | null => (v === undefined || v === '' ? null : v)

// promptData: the data of a `prompt_denied` or `prompt_waiting` event, under the schema's names,
// with every required key of the type (an unknown value null, an empty agent id null). A waiting
// prompt has no tool and no ask_reason: its message is the tool_input, clipped like a deny's.
export function promptData(kind: 'prompt_denied' | 'prompt_waiting', f: PromptFields): Record<string, string | number | null> {
  const denied = kind === 'prompt_denied'
  const input = orNull(f.input)
  return {
    life: orNull(f.life) ?? null,
    seq: orNull(f.seq) ?? null,
    step: orNull(f.step) ?? null,
    attempt: orNull(f.attempt) ?? null,
    agent_id: orNull(f.agent) ?? null,
    agent_type: orNull(f.agent_type) ?? null,
    tool_name: denied ? (orNull(f.tool) ?? null) : null,
    tool_input: input === null ? null : clip(input),
    ...(denied ? { ask_reason: orNull(f.why) ?? null } : {}),
    slot: orNull(f.slot) ?? null,
    session: orNull(f.session) ?? null,
    transcript: orNull(f.transcript) ?? null,
    branch: orNull(f.branch) ?? null,
    pr: orNull(f.pr) ?? null,
  }
}
