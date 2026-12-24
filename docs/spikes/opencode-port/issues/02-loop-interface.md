# Put the loop behind its own engine interface

Step 2 of the OpenCode epic. No behaviour change.

Thirteen files in `plugins/factory-loop/hooks/` import `claude-code`. Give the loop its own types for the calls they
make, so its code no longer names Claude Code.

## What changes

- A `Host` type covers the calls the loop makes: clock, env, process, files, storage, state, session, prompt, agents,
  tools and commands. A matching type covers the events it handles.
- A Claude Code adapter provides it. It is the only file in the loop that imports `claude-code`.
- Names that belong to an engine move into the adapter: `TaskStop`, `mcp__factory-loop__*`, `subagentType`,
  `CLAUDE_CONFIG_DIR`, `CLAUDE_SESSION_ID`, the rename command.
- `Io`, `ActIo`, `V2Io` and the other small interfaces stay as they are.

`claude plugin validate` reads some hooks and state references from the source text (see the comments in
`driver-pass.ts` and `driver-controls.ts`). Check early that it accepts the new shape.

## Done when

- One file in the loop imports `claude-code`, and a check fails if another does.
- `npm run lint` and `npm test` pass with no test weakened.
- An observe run beside the live factory plans the same actions as before.

## Rollout

Closes on merge. Reaches the live factory with the next release, so merge it on its own.
