# Handover: run the factory on OpenCode

Build an OpenCode engine beside the Claude Code one, so a factory can run on open-weight models through
OpenRouter with no Claude Code. The loop's own code is shared, and each running factory uses one engine. The
work is split into ten issues under epic [#1404](https://github.com/cbundy/dev-system/issues/1404). "Issue
1" below is #1405, "issue 2" is #1406, and so on to "issue 10", #1414.

**Where it stands:** the epic is filed and issue 1's probes have run. Their answers are in the
[README](README.md), including a run on each real model. Two things are open. Happier was tried only in a
browser and only with a test server, not with a factory's session or with `--service`, which is the form to run.
And what the probes changed in the design still has to be copied into issues 6 to 9:
[what the issues still need](#what-the-issues-still-need).

## Decided by the owner (2026-12-24)

- Build it. The two engines live side by side, and the Claude Code one keeps working throughout.
- Skip benchmarking and replaying old issues. Kimi-class models are taken as good enough for the price.
- A fresh session on the owner's own instance does the work, using a dynamic workflow.
- **Fabriek runs bare.** It needs only a container, GitHub, a model key and a PostgreSQL database. Coder
  (hosting) and Happier (phone access) plug into it, and nothing in this repo may need them.
- **The work merges into the branch `opencode-port`,** by the session that builds it, wave after wave. Pull
  requests into it say `Refs #N`. One last pull request to `main` closes the issues, and the owner merges that.
- Real models may cost 10 euros in total. More needs the owner's word.

## Still needed from the owner

| What | When it blocks | Default if not said |
| --- | --- | --- |
| The real repo and issue for the first live run | Issue 10 | Drills run on a throwaway repo until then |
| Which model does which job | Issue 4 | Kimi K3.1 Pro (`moonshotai/kimi-k3.1-pro`) designs, reviews and triages. DeepSeek V4.1 Flash (`deepseek/deepseek-v4.1-flash-1214`) builds, fixes and reads intake. Every role is a setting |
| Merging `opencode-port` to `main`, and any release | After wave 4 | It waits |
| Trying the phone app | Before relying on it | A browser check with a test server is all there is |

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
  33,515 non-test lines). Define the loop's own `Host` type from the calls below, so in most of those files
  only an import changes, and the Claude adapter passes almost straight through.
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
| Starting the loop | `opencode serve --service`, then one request for the main checkout: `GET /api/agent?location[directory]=<main>` | Tested |
| `$.agent.spawn` | `session.create({ title, agent, model, location })`, then `session.prompt` | Tested |
| `TaskStop` | `session.interrupt` | Tested |
| `$.session.send` (repair message) | `session.prompt` on the same session | Tested |
| `turn.complete` of an agent | The idle hook with no `background` work left. For a failure or a stop, the `session.execution.failed` and `.interrupted` events. `session.wait` alone isn't enough (point 5 below) | Tested |
| `$.session.usage` | `session.get`: `cost` and `tokens`, per session | Tested |
| `$.command.run` (rename) | `session.update({ title })` | Tested |
| `/factory` | `ctx.command.transform` | Tested |
| `$.store` | `ctx.storage`, shared by every folder | Tested |
| Write guard on `tool.call` | `ctx.tool.hook("execute.before")`, throw to refuse. Covers helpers, scripts and `patch` too | Tested |
| Stop gate on `classic.SubagentStop` | `ctx.session.hook("experimental.idle")` and `session.synthetic` | Tested |
| Refusing prompts on `tool.check` | `ctx.permission.hook("evaluate")`, set `effect` to `deny` | Tested |
| `$.prompt.submit` (wake the judge) | `session.prompt` on the main session | Tested from a client, not from the plugin |
| Reading and prompting from a terminal | `opencode`, or `opencode --server <address> --session <id>` | Tested |
| Reading and prompting from a phone | Happier pointed at the server | Partly: in a browser, with a plain test server. Not with `--service`, a factory's session or the phone app |
| A builder on a real model | `probe/real-model.ts` | Tested with Kimi K3.1 Pro and DeepSeek V4.1 Flash |
| `$.clock`, `$.fs`, `$.process`, `$.env` | Plain Node or Bun | Not needed |
| `agent.offer` (hiding loop agents) | A `subagent` deny rule on the main agent | In the docs |

"Tested" means with OpenCode 2.6.7, and with a scripted model unless the row says otherwise. See the
[README](README.md).

### After a restart

Run the factory as `opencode serve --service`, OpenCode's managed form. After a stop or a crash it brings
each agent that was working back by itself, in the same session with its history, and tells it to carry on
without repeating finished work. It also means that typing `opencode` in the workspace joins the factory's
server. With plain `opencode serve`, agents stay stopped until somebody prompts them, and typing `opencode`
starts a second server that runs the working agents again.

When the loop's copy of the plugin starts, it should do this for each agent in its ledger:

1. If the ledger holds its recorded answer, carry on from there.
2. Otherwise read `session.get`. If the last run ended (`time.idle` isn't before `time.busy`), act on its
   `outcome`. One failure isn't the agent's own: `Agent not found` means that the plugin wasn't loaded (point 8
   below), so send it one message to carry on.
3. Otherwise it is working or was cut off. Call `session.wait`, then read again.
4. If it still hasn't ended, send it one message to carry on. Never start a second agent for the same step
   while the first one's session exists.

This works in both forms, and the `restart` probe ran it in both. In the managed form the loop can get there
before OpenCode has started an agent again. `session.wait` then returns at once, and the agent gets the loop's
message as well as OpenCode's. That did no harm: it was one session, and it did the work once. An agent may also
finish before the loop is loaded, so the slot's copy must save the answer itself. An agent that was cut off in a
command sees it as interrupted and may run it again, so pushes, pull requests and merges stay with the loop, as
they do today.

## What will catch you out

1. **Each folder gets its own copy of the plugin.** Variables in the module aren't shared between the main
   checkout and the slots, so the loop's in-memory state (`S`, `live`) exists once per folder. Run the loop
   only in the main checkout's copy. Pass anything else, such as an agent's answer or its slot, through
   `ctx.storage` or a file. The `six-agents` probe hides this, because it passes the plugin in as an object.
2. **A folder's plugins load only when it's first used, and unload when it goes quiet.** The server doesn't load
   even the folder it starts in, so the start-up script sends one request for the main checkout after every
   start. That request returns before the plugins have loaded, and until then the plugin list is empty. An agent
   prompted in between waits for them. OpenCode then unloads a folder after 60 minutes without session activity,
   which stops the loop's timers. Set `experimental.location_idle_timeout` to `false`.
3. **Permissions need an allow list.** With no matching rule OpenCode asks a person. With everything allowed, an
   agent can start, prompt and stop other sessions, remove worktrees and schedule jobs, some of it through a
   script tool (`execute`). Denying `execute` alone turns those into ordinary tools. Deny everything, then allow
   by name, and remove `opencode_worktree_remove` with `ctx.tool.transform`, because no permission rule hides it
   from a writer. **That limits an agent's tools, not its commands.** A role that may use `shell` can still
   prompt any session, the judge's included, with `opencode run --session <id>`, in both forms of the server. So
   the command rules must refuse the `opencode` command too. A permission rule on `opencode *` stops it when
   it's typed plainly, but not inside `sh -c`. A guard script in the style of `forbid-coder-self.sh` looks
   inside those too.
4. **OpenCode's tools have different names and inputs:** `shell`, `edit`, `write` and `patch`, with `path`
   where Claude Code has `file_path`. The guards in `guard.ts` and `plugins/fabriek/hooks/*.sh` judge
   Claude's names. Translate in the adapter and leave the rules alone. `patch` can touch several files at
   once and passes them as one string (`patchText`), so the adapter reads the names from its `Add File:`,
   `Update File:`, `Delete File:` and `Move to:` lines. OpenCode offers it only to GPT models. A shell
   command that writes outside the slot isn't seen by a guard on file tools, so the command rules are still
   needed.
5. **Neither the idle hook nor `session.wait` tells the whole story.** The idle hook doesn't run after an
   interrupt or a failure. `session.wait` returns normally for those too, while the agent's helper or
   background command still runs, and when the server shuts down. So read `outcome` after it, treat a
   missing one as "not finished", and don't run the stop gate while the idle hook lists `background` work:
   the hook runs again when that work is done.
6. **Pin OpenCode.** Version 2 had 37 releases between 8 October and 22 December, 6 with breaking changes, and
   the stop gate rests on a hook marked experimental. Rerun the probes before each upgrade.
7. **OpenCode reloads a local plugin when its files change,** in the middle of agents' work, and including
   files it imports from other folders. The old copy's timers run on unless its cleanup function clears
   them. Load the factory from a pinned copy, never the checkout being worked on, and set
   `OPENCODE_DISABLE_FILEWATCHER=1`.
8. **A plugin that fails to load doesn't stop the server,** and only `GET /api/plugin` shows it. So start-up
   must wait until that list shows the factory's plugin as `active`. Looking for a failure isn't enough, because
   the list is empty at first. The loop is in the same plugin, so it starts nothing. What an agent resumed by
   the managed form does depends on where it's defined. Defined in OpenCode's config, it carries on with no
   guard and no stop gate. Defined by the plugin (`ctx.agent.transform`), it can't run: its session ends as
   `failed` with `Agent not found`, and one message brings it back once the plugin loads again. So define the
   factory's agents in the plugin. A session that a person starts on one of OpenCode's own agents runs unguarded
   either way.
9. **An agent's commands can get at the server's password and at any key in its environment.** Commands inherit
   that environment. Remove the keys, and with plain `opencode serve` the password, with
   `ctx.shell.hook("create.before")`. A command can still read them from the server process under `/proc`. With
   `--service` the password isn't in the environment at all: OpenCode keeps it in
   `~/.config/opencode/service.json` and, while the server runs, under `~/.local/state/opencode/`. Any command
   can read those files, so the command rules must refuse them. Commands run as the server's own user, so such
   rules prevent mistakes. They don't hold back an agent that sets out to get around them.
10. **Don't use `opencode-ai` from npm.** That is version 1. Version 2 is `@opencode/cli`.

## What the issues still need

The issues were written before the probes ran, and their text doesn't have these findings yet. Copy them into
each issue before it's built.

| Issue | Add to it |
| --- | --- |
| [#1410](https://github.com/cbundy/dev-system/issues/1410), run the loop | The server loads nothing by itself, so the loop starts after one request, not when the server starts. After a restart, follow the steps above: never start a second agent while the first one's session exists. Take the result from `outcome`, not from `session.wait`. `Agent not found` is a plugin that didn't load, not failed work. Read the model list again once OpenRouter has answered, since a server that has just started lists models the account can't use. Give every session a title, or OpenCode asks a model of its own choice for one. An agent started with the main session as its `parentID` makes the main session call its model when it ends. Name the main session's model when creating it. When `costOf` rejects, log why, since the loop itself only says `spend:no-session-cost` |
| [#1411](https://github.com/cbundy/dev-system/issues/1411), the slot rules | Refuse the `opencode` command, also inside `sh -c`, and reads of the server's own files and process. Clean the environment of every command. Read the file names out of a `patch`. Hold the stop gate while the idle hook lists `background` work |
| [#1412](https://github.com/cbundy/dev-system/issues/1412), agent definitions | The plugin defines the agents, never a config file, so that an agent can't run without its rules. Each role denies everything, then allows by name, and the plugin removes `opencode_worktree_remove` |
| [#1413](https://github.com/cbundy/dev-system/issues/1413), run bare, then Coder and Happier | Run it as `opencode serve --service`, with `experimental.location_idle_timeout` set to `false` and `OPENCODE_DISABLE_FILEWATCHER=1`. Start-up sends the one request, then waits until the plugin list shows the factory's plugin as `active`. `dev-doctor` checks the same. OpenCode makes the managed form's password itself and keeps it in a file, so a client such as Happier must be given it from there. Try Happier with that form, with a factory's session, and with "Take over" while the loop is prompting |

## What already helps

- **A dollar budget exists.** API-key mode (`hooks/spend.ts`) swaps subscription limits for a monthly budget.
  It is always on under an engine that is paid per call, and reads `FABRIEK_BUDGET_USD` and
  `FABRIEK_BUDGET_RESET_DAY`. OpenCode feeds it each session's `cost`: what OpenRouter says it charged.
  Every model needs a price in OpenCode's list, or the budget can't be counted and no new work starts. It misses
  one call each time an agent is cut off in the middle of one.
- **OpenCode reads `CLAUDE.md` and `.claude/skills`** where they are, from the slot's own copy (tested). It
  doesn't follow `@` imports in `CLAUDE.md`, and it doesn't load `.claude/agents`.
- **Most tests don't need Claude Code.** 70 of the 85 plugin test files use it only as a test runner.
- **Safe ways to try it exist:** observe mode, `shadowDevice`, `regime: testbed`, `allowActOutsideOrchestrator`,
  `/factory serial on` and `scripts/factory-loop-replay.js`.
- **Happier supports OpenCode 2.** Its command line, 0.2.28, works with a running server given in
  `HAPPIER_OPENCODE_SERVER_URL` (tested with plain `opencode serve`). A session something else started is listed
  under "Browse provider sessions" and has to be taken over once before you can type in it. It's an alternative
  to OpenCode's own `opencode pair --remote`, which exposes the server through a public relay, so turning that
  on is the owner's call.

## Claude habits outside the fifteen files

- Model names, prices and transcripts read for token counts: behind the engine since
  [#1408](https://github.com/cbundy/dev-system/issues/1408). Agent frontmatter still names Claude's models.
- Paths and variables: `.claude/`, `CLAUDE_CONFIG_DIR`, `CLAUDE_SESSION_ID`, `DEV_CLAUDE_*` (the budget's have a
  `FABRIEK_*` name since #1408).
- Tool names in text agents read: `mcp__factory-loop__answer` and `mcp__factory-loop__control`, in `wake.ts`,
  `act-between.ts`, `control-help.ts` and the judge skill. `TaskStop` also appears in several files.

This list came from text searches, so treat it as a start.

## Protect the live factory

- **Never label these issues `ready`.** The live factory claims only issues with that label
  (`v2/rules-claim.ts`), so without it the issues are left for this work.
- **What reaches `main` reaches the live factory with its next release.** Issues 2 to 4 change its code, so
  they must not change its behaviour. They collect on `opencode-port` first, where the live factory never
  sees them.
- **Two factories must never act on the same repo.** Keep the OpenCode one in observe mode, or on another repo.
- **Work in a separate workspace from the live loop,** and in worktrees. The guard hooks refuse a sub-agent's
  write to the main checkout.

The rest of the rules are in the repo's `CLAUDE.md`, under "the manual path".

## Prompt for the new session

This is the prompt that started wave 1. Since then the owner has let the session merge into `opencode-port`
and go on to the next waves by itself.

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
