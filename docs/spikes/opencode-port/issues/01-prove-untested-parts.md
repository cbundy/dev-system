# Prove the OpenCode parts nobody has tried yet

Step 1 of the OpenCode epic. The spike used a scripted model and short runs. Four things could still change the
design, so check them before the adapters are built.

## Check

1. **A real model.** One builder on Kimi K3.1 Pro and one on DeepSeek V4.1 Flash each make a small real change in a
   scratch repo, pass the stop gate and answer through the schema-checked tool. This tests the plumbing, not quality.
2. **The server form.** The plugin runs under `opencode serve`, starts its loop with nobody connected, and a client
   can join the main session.
3. **A restart mid-task.** Kill the server while two agents work. Record what comes back: sessions, storage,
   running commands, and whether an agent carries on or must be started again.
4. **Phone access.** Happier pointed at that server shows the main session and can send it a message.

Also confirm that `CLAUDE.md` and `.claude/skills` load, and that editing a local plugin's files reloads it.

## Done when

- Each check has a probe and its output in `docs/spikes/opencode-port/`, with a clear yes or no.
- Anything that changes the design is in `HANDOVER.md` and in the issue it affects.

Check 1 needs the owner's OpenRouter key. Do not run `opencode pair --remote`: it exposes the server to the internet,
so that is the owner's step. Research: this issue stays open when its PR merges.
