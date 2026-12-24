# Run a workspace on OpenCode

Step 9 of the OpenCode epic. Needs steps 6 and 7.

Install by hand on a test workspace first. Then make it part of the image.

## What changes

- OpenCode 2 (`@opencode/cli`), pinned, in the image. It's a general agent tool like codex, so it belongs in
  cbundy/agent-stack. The factory's plugin and start-up go in this repo's image.
- A setting picks the workspace's engine. On OpenCode, the server starts and restarts with the workspace, loads the
  factory from a pinned copy and wakes the main checkout.
- The OpenRouter key comes from the workspace's secrets. OpenCode's data directory is kept across restarts.
- `dev-doctor` checks the server, the plugin, the key and the pinned version.
- Phone access through Happier, or OpenCode's own pairing if the owner prefers it.

## Done when

- A new workspace set to OpenCode starts its loop in observe mode with no manual step and no Claude login.
- It carries on after a workspace restart.
- A workspace set to Claude Code is unchanged.

Image changes are proven by the PR's CI run, not locally. The owner promotes the Coder template.
