# Handover: run the factory on OpenCode

Build an OpenCode engine beside the Claude Code one, so a factory can run on open-weight models
through OpenRouter with no Claude Code. The loop's own code is shared, and each running factory uses
one engine. The work is split into ten issues, drafted in [issues/](issues/) and ready to file as an epic.

**Start here:** file the epic from `issues/`, then take the first wave (issues 1 to 3). Everything below
is what you need to know before you do.

## Decided by the owner (2026-12-24)

- Build it. The two engines live side by side, and the Claude Code one keeps working throughout.
- Skip benchmarking and replaying old issues. Kimi-class models are taken as good enough for the price.
- A fresh session on the owner's own instance does the work, using a dynamic workflow.
- Leave room for a third engine, such as Pi, but build nothing for it yet.

## Still needed from the owner

| What | When it blocks | Default if not said |
| --- | --- | --- |
| An OpenRouter key with a spending cap, set as a workspace secret and never pasted in chat | Issue 1's real-model check | None: that check waits |
| A throwaway repo for the first live run | Issue 10 | None: ask before creating one |
| Which model does which job | Issue 4 | Kimi K3.1 Pro (`moonshotai/kimi-k3.1-pro`) designs, reviews and triages. DeepSeek V4.1 Flash (`deepseek/deepseek-v4.1-flash-1214`) builds, fixes and reads intake. Every role is a setting |
| Merging each PR | The end of each wave | The owner merges |

## Order of work

| Wave | Issues | Why together |
| --- | --- | --- |
| 1 | 1 prove the untested parts · 2 loop interface · 3 companion interface | Different folders, no shared files |
| 2 | 4 models and spend · 5 shared engine checks · 8 agent definitions | All need the interface merged |
| 3 | 6 OpenCode adapter: loop · 7 OpenCode adapter: slot rules | Both fill in the interface and must pass issue 5's checks |
| 4 | 9 run it on a workspace, then 10 first runs | 10 needs 9 |

Run one workflow per wave, not one for everything: each wave starts from what the last one merged.

## The shape to build

- **An interface shaped like the calls the loop already makes.** Fifteen files import `claude-code` (3,904 of
  33,515 non-test lines). Define the loop's own `Host` type from the calls in the table below, so in most of those files
  only an import changes, and the Claude adapter passes almost straight through.
- **The loop doesn't need a harness around it.** Today's calls assume a plugin living inside one. Pi, going by its
  docs, would instead be a plain Node program that starts agent sessions, with no permission rules of its own. So the
  loop must also start from plain Node, and each engine states what it lacks. Missing conveniences (title, commands)
  are skipped. Missing protections (write guard, stop gate, refusing prompts) keep the loop in observe mode. The
  stand-in engine in issue 5 runs this way, so the tests keep it working.
- **The interface lives in each plugin.** Claude Code plugins can't import across plugin folders, so the
  companion needs its own copy, with a test that holds the two together. `tool-name` already works this way.
- **One OpenCode plugin, not two.** On Claude Code a plugin's hooks never see agents that plugin started, which
  is why the companion exists. OpenCode has no such limit (tested). Put the entry in a new folder,
  `plugins/factory-loop-opencode/`, that imports from both existing plugins and is installed as a checkout
  of the whole repo at a release tag. Settle this in issue 6 if something better turns up.
- **The answer tool replaces `factory-answer`.** That script works around the same limit. The loop already has a
  setting for it: `answerChannel: tool`.

### What each call becomes

| The factory uses | On OpenCode | Checked |
| --- | --- | --- |
| `$.agent.spawn` | `session.create({ title, agent, model, location })`, then `session.prompt` | Tested |
| `TaskStop` | `session.interrupt` | Tested |
| `$.session.send` (repair message) | `session.prompt` on the same session | In the docs |
| `turn.complete` of an agent | `session.wait`, or the idle hook | Tested |
| `$.session.usage` | `session.get`: `cost` and `tokens`, per session | Tested |
| `$.command.run` (rename) | `session.update({ title })` | Tested |
| `/factory` | `ctx.command.transform` | Tested |
| `$.store` | `ctx.storage`, shared by every folder | Tested |
| Write guard on `tool.call` | `ctx.tool.hook("execute.before")`, throw to refuse | Tested |
| Stop gate on `classic.SubagentStop` | `ctx.session.hook("experimental.idle")` and `session.synthetic` | Tested |
| Refusing prompts on `tool.check` | `ctx.permission.hook("evaluate")`, set `effect` to `deny` | Tested |
| `$.prompt.submit` (wake the judge) | `session.prompt` on the main session | In the docs |
| `$.clock`, `$.fs`, `$.process`, `$.env` | Plain Node or Bun | Not needed |
| `agent.offer` (hiding loop agents) | A `subagent` deny rule on the main agent | In the docs |

"Tested" means with OpenCode 2.6.7 and a scripted model. See the [README](README.md).

## What will catch you out

1. **Each folder gets its own copy of the plugin.** Variables in the module aren't shared between the main
   checkout and the slots, so the loop's in-memory state (`S`, `live`) exists once per folder. Run the loop
   only in the main checkout's copy. Pass anything else, such as an agent's answer or its slot, through
   `ctx.storage` or a file. The `six-agents` probe hides this, because it passes the plugin in as an object.
2. **A folder's plugins load only when it's first used.** Call `agent.list({ location })` on the main checkout
   at startup, or the loop never starts.
3. **A permission with no matching rule means `ask`.** Give every loop agent explicit rules.
4. **OpenCode's tools have different names and inputs:** `shell`, `edit`, `write` and `patch`, with `path`
   where Claude Code has `file_path`. The guards in `guard.ts` and `plugins/fabriek/hooks/*.sh` judge Claude's
   names. Translate in the adapter and leave the rules alone. `patch` can touch several files at once.
5. **The idle hook doesn't run after an interrupt or a failure.** An agent that errors needs another way to
   be noticed, such as `session.wait` returning or the event stream.
6. **Pin OpenCode.** Version 2 had 37 releases between 8 October and 22 December, 6 with breaking changes, and
   the stop gate rests on a hook marked experimental. Rerun the probes before each upgrade.
7. **OpenCode appears to watch local plugin files and reload them** (read in its loader, not tested). Load the
   factory from a pinned copy, never the checkout being worked on.
8. **Don't use `opencode-ai` from npm.** That is version 1. Version 2 is `@opencode/cli`.

## What already helps

- **A dollar budget exists.** API-key mode (`DEV_CLAUDE_AUTH=api-key`, `hooks/spend.ts`) already swaps
  subscription limits for a monthly budget. OpenRouter fits that mode, fed by each session's `cost`.
- **OpenCode reads `CLAUDE.md` and `.claude/skills`** where they are, according to its docs.
- **Most tests don't need Claude Code.** 70 of the 85 plugin test files use it only as a test runner.
- **Safe ways to try it exist:** observe mode, `shadowDevice`, `regime: testbed`, `allowActOutsideOrchestrator`,
  `/factory serial on` and `scripts/factory-loop-replay.js`.
- **Happier supports OpenCode.** Its docs say version 2 support came after CLI 0.2.12, and the published
  0.2.28 contains code for it. It can be pointed at a running server with `HAPPIER_OPENCODE_SERVER_URL`. Not
  tried. It's an alternative to OpenCode's own `opencode pair --remote`, which exposes the server through a
  public relay, so turning that on is the owner's call.

## Claude habits outside the fifteen files

- Model names: `MODELS` (`v2/types.ts`), `MODEL_SIZES` (`config.ts`), `v2/prices.ts`, agent frontmatter.
- Transcripts read for token counts: `v2/step-tokens.ts`, `session-tokens.ts`, `wake-cost.ts`.
- Paths and variables: `.claude/`, `CLAUDE_CONFIG_DIR`, `CLAUDE_SESSION_ID`, `DEV_CLAUDE_*`.
- Tool names in text agents read: `mcp__factory-loop__answer` and `mcp__factory-loop__control`, in `wake.ts`,
  `act-between.ts`, `control-help.ts` and the judge skill. `TaskStop` also appears in several files.
- Event schemas that describe a model as an alias, or a cost as "Anthropic's public API prices".

This list came from text searches, so treat it as a start.

## Protect the live factory

- **Never label these issues `ready`.** The live factory claims only issues with that label
  (`v2/rules-claim.ts`), so without it the issues are left for this work.
- **Merged changes reach the live factory with its next release.** Issues 2 to 4 change its code, so they must not
  change its behaviour. Merge them one at a time and let each run before the next.
- **Two factories must never act on the same repo.** Keep the OpenCode one in observe mode, or on another repo.
- **Work in a separate workspace from the live loop,** and in worktrees. The guard hooks refuse a sub-agent's
  write to the main checkout.

The rest of the rules are in the repo's `CLAUDE.md`, under "the manual path".

## Prompt for the new session

```text
Read docs/spikes/opencode-port/HANDOVER.md on the branch claude/determined-ritchie-y11ms0 of
cbundy/dev-system, then the README and issues/ beside it.

First create the epic and its ten sub-issues in cbundy/dev-system from the files in issues/, linked
as real GitHub sub-issues. Do not label any of them ready.

Then use a workflow to build wave 1 (issues 1 to 3), each in its own worktree with its own PR that
links its issue. Have a separate agent review each PR against the issue's "Done when" before you
tell me it is ready. Do not merge. Stop at the end of the wave and tell me what to merge and what
you need from me.
```
