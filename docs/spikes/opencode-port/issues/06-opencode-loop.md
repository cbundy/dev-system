# OpenCode adapter: run the loop

Step 6 of the OpenCode epic. Needs steps 1, 4, 5 and 8.

A new plugin, `plugins/factory-loop-opencode/`, runs the shared loop inside an OpenCode server.

## What it does

- Starts the loop when the server starts, in the main checkout's copy of the plugin only.
- Starts, messages and stops agents as OpenCode sessions, each in its slot with its role's model and explicit
  permissions.
- Takes answers through a schema-checked tool. The `factory-answer` script isn't used.
- Provides `/factory`, the judge's control tool, the wake messages and the live title.
- Keeps the ledger in OpenCode's plugin storage. After a restart it finds agents that were working and either follows
  them or starts them again, using what step 1 found.

OpenCode loads a separate copy of the plugin for every folder, so an answer arrives in the slot's copy, not the loop's.
Hand it over through storage or a file, never a shared variable.

## Done when

- The shared engine checks for the loop pass on OpenCode.
- In observe mode it plans the same actions as the Claude Code loop from the same recorded state.
- A test kills the server with agents working, and no work is lost or done twice.
