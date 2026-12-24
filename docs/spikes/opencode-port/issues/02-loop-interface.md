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
- The loop can start from a plain Node program, with no harness around it. The interface never assumes the loop is a
  plugin, so a harness that only runs agents, such as Pi, can be added later as one more adapter.
- Each engine states what it lacks, and the loop reads that at startup:
  - Without a live title, commands or a chat with the owner, the loop carries on and says so once in its log.
  - Without a write guard, a stop gate or a way to refuse prompts, the loop stays in observe mode and says why. An
    adapter may supply these itself where its harness doesn't.

`claude plugin validate` reads some hooks and state references from the source text (see the comments in
`driver-pass.ts` and `driver-controls.ts`). Check early that it accepts the new shape.

## Done when

- One file in the loop imports `claude-code`, and a check fails if another does.
- `npm run lint` and `npm test` pass with no test weakened.
- An observe run beside the live factory plans the same actions as before.
- A test starts the loop from a plain Node program with a minimal stand-in and completes one observe pass.
- Tests cover an engine that lacks a title (the loop carries on) and one that lacks a write guard (it won't act).

## Rollout

Closes on merge. Reaches the live factory with the next release, so merge it on its own.
