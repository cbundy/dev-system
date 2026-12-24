# Put the companion's rules behind the same interface

Step 3 of the OpenCode epic. No behaviour change.

`plugins/factory-loop-workspace` holds the write guard, the stop gate, the time limits and the refusal of prompts
nobody answers. The rules are already plain functions (`guard.ts`, `gate.ts`, `marker.ts`, `prompt.ts`). The wiring,
`register.ts` (650 lines) and `window.ts`, is written against Claude Code.

## What changes

- The wiring runs on the interface from step 2. Plugins can't import across folders, so the companion carries a copy
  of the types, and a test holds the two copies together.
- Rules take a neutral description of a tool call (kind, paths, command, folder). The adapter translates Claude
  Code's tool names into it.
- Hooks that exist only in Claude Code, such as `classic.SubagentStop`, are named only in the adapter.

## Done when

- One file in the companion imports `claude-code`.
- Every refusal message, `companion.jsonl` line and gate result is unchanged, and the tests pass unweakened.

## Rollout

Closes on merge. Reaches the live factory with the next release, so merge it on its own.
