# OpenCode adapter: the slot rules

Step 7 of the OpenCode epic. Needs steps 1, 4, 5 and 8. Can run beside step 6.

Every rule that protects the repo on Claude Code must hold on OpenCode before the loop may act there.

## What it does

- **Write guard:** covers `write`, `edit`, `patch` (which can touch several files) and `shell`, for an agent and
  anything it starts.
- **Stop gate:** a writer can't finish while the repo's gate commands fail. A gate that can't run is logged, never
  passed silently.
- **Prompts:** anything that would ask a person is denied, with a reason the agent can act on.
- **Time limits:** shell commands get the same 10 minutes.
- **`fabriek` guards:** the existing scripts in `plugins/fabriek/hooks/` run unchanged on translated input.
- **Handshake:** the loop refuses to act if these rules aren't loaded.

## Done when

- The shared engine checks for the rules pass on OpenCode.
- Every case in the companion's guard tests gives the same verdict through the OpenCode adapter.
- With the rules unloaded, the loop holds every agent step.
