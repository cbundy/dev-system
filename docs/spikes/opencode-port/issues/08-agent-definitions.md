# Agent definitions for both engines from one source

Step 8 of the OpenCode epic. Needs steps 2 and 3.

The six agents (designer, builder, reviewer, fixer, triage, intake) are Claude Code agent files. OpenCode uses other
frontmatter, tool names and permission rules. Two hand-kept copies would drift.

## What changes

- One source per agent holds the instructions, what it may do (read, write, run commands, start agents) and its role.
- Each engine's form is made from that source. Claude Code's files stay where they are, generated and checked by
  `npm run lint`, as the `onboard` skill is.
- Wording that names an engine's tools, such as how to record an answer, comes from the engine. The same goes for the
  `foreman` and `judge` skills and the wake messages.

## Done when

- The generated Claude Code files match today's, apart from changes named in the PR.
- On OpenCode, a read-only agent can't write, and no agent has a permission that resolves to `ask`.
- `npm run lint` fails when a generated file is stale.
