# OpenCode port spike

Raw notes and probes for one question: could the factory run on an open harness, with open-weight
models through OpenRouter, and no Claude Code? The write-up, with the model and price figures, is
[The factory can run on OpenCode with open-weight models](https://claude.ai/artifact/7PMrYPHCKTAqtvL1xArEEB).

The owner decided on 2026-12-24 to build it, beside the Claude Code engine. [HANDOVER.md](HANDOVER.md) says
how. The work is epic [#1404](https://github.com/cbundy/dev-system/issues/1404), first drafted in
[issues/](issues/). As each part lands, carry what it settled into the specs and link back here.

## Results

Run on 2026-12-24 with OpenCode 2.6.7 and a scripted stand-in for the model.

| The factory needs | OpenCode offers | Result |
| --- | --- | --- |
| Start an agent in its own worktree, on a chosen model | `session.create` with `location` and `model`, then `session.prompt` | Works |
| Refuse a write outside the slot | `ctx.tool.hook("execute.before")`, throw to refuse | Works, no file created |
| Send an agent back when a gate fails | `ctx.session.hook("experimental.idle")` and `ctx.session.synthetic` | Works, marked experimental |
| Schema-checked answers from agents a timer started | `ctx.tool.transform` | Works, malformed answers rejected |
| Several agents at once | One session per agent | Works with 6 |
| Apply the rules to agents the loop's own timer started | The same hooks | Works, unlike Claude Code |
| Refuse a prompt nobody can answer | `ctx.permission.hook("evaluate")`, `ask` set to `deny` | Works |
| `/factory`, and a durable store | `ctx.command.transform` and `ctx.storage` | Works, storage is shared by every folder |
| Stop an agent, retitle it, read its cost and tokens | `session.interrupt`, `session.update`, `session.get` | Works |

Three behaviours to design around:

- OpenCode loads a folder's plugins only when that folder is first used. Creating an idle session is
  not enough, so an earlier version of `six-agents.ts` hung. Calling `agent.list` on the main folder
  at startup fixes it. The loop should run only in the main checkout.
- A permission with no matching rule defaults to `ask`, so every loop agent needs explicit rules.
- A plugin loaded from a path gets a separate copy for each folder, so module variables aren't shared between the
  main checkout and the slots. `six-agents.ts` doesn't show this, because it passes its plugin in as an object.

## The plugin tests without Claude Code

`claude plugin test` runs the 85 test files of `factory-loop` and `factory-loop-workspace`. In 70 of
them (26,416 lines) `claude-code/testing` is only a test runner. With that import pointed at
`bun:test`, 1,610 of their 1,615 tests pass on Bun with no Claude Code. Four failures are Bun's
stricter array matcher and one needs the engine. 14 more files (10,926 lines) use `mock` or `Engine`
and need a stand-in for the engine. The last file is a helper.

To repeat it, work in a copy of the repo: add a `node_modules/claude-code` package whose `testing`
export is `export { describe, expect, test, mock } from "bun:test"`, then run `bun test` on the files
that import neither `mock` nor `Engine`.

## The parts nobody had tried

Run on 2026-12-24 for issue [#1405](https://github.com/cbundy/dev-system/issues/1405), with the same
OpenCode 2.6.7 and a scripted model. Each file in `evidence/` ends with the yes or no of every check behind
its row.

| Question | Answer | Evidence |
| --- | --- | --- |
| Does a loop run under `opencode serve` with nobody connected? | **Yes**, after one request. The server loads no folder by itself, not even the one it starts in | `server-form.txt` |
| Can a client join the main session, read it and prompt it? | **Yes**, `opencode run` and the terminal app both did | `server-form.txt` |
| Does the loop stay loaded? | **Only with a setting.** OpenCode unloads a folder after 60 minutes without session activity, and a loop that only waits on a timer stops with it. `experimental.location_idle_timeout: false` prevents that (tested with a limit of 5 seconds) | `server-form.txt` |
| After a kill, do sessions and `ctx.storage` come back? | **Yes**, for SIGTERM and SIGKILL, with each session's history. As a control, the last case deletes OpenCode's data first, and there every such answer turns to no | `restart.txt` |
| Are running commands left behind? | **No**, they stop with the server. A command the agent detached itself (`setsid`) does run on | `restart.txt` |
| Does an agent carry on by itself? | **It depends on the form.** `opencode serve`: no, it waits for a message. `opencode serve --service`: yes, before the loop is even loaded, and still under the plugin's hooks | `restart.txt` |
| And if the loop gets to an agent before OpenCode has started it again? | `session.wait` returns at once, and the agent gets the loop's message as well as OpenCode's. **No harm done:** it stayed one session and did the work once | `restart-busy.txt` |
| Can you type `opencode` beside a running factory? | **Only with `--service`**, where it joins the factory's server. Beside a plain `opencode serve` it starts a second server, which ran a working agent a second time | `two-servers.txt` |
| Does `session.wait` return when an agent errors or is stopped? | **Yes**, but it never says so: it returns normally, and `session.get` holds the `outcome` | `wait.txt` |
| Does its return mean the agent is finished? | **No.** It also returns while a helper or a command the agent started still runs in the background, and when the server shuts down | `wait.txt`, `restart.txt` |
| Do an agent's helpers pass the same tool hooks? | **Yes**, and so do scripts (Code Mode) and sessions an agent starts | `guards.txt` |
| Does `patch` show the write guard every file? | **Not as a list.** The hook gets one string, from which the names can be read. The permission hook gets the list. Only GPT models are offered `patch` | `guards.txt` |
| Do `CLAUDE.md` and `.claude/skills` load? | **Yes**, the slot's own copy. Files imported with `@` and `.claude/agents` don't | `instructions.txt` |
| Does editing a local plugin's files reload it? | **Yes**, within a second, files it imports from another folder included. `OPENCODE_DISABLE_FILEWATCHER=1` turns that off | `reload.txt` |
| Does a server refuse to run agents when the plugin fails to load? | **No**, a new session on one of OpenCode's own agents runs without any guard. Only the plugin list shows the failure | `reload.txt` |
| Is that list complete when the request that wakes the folder returns? | **No.** It's empty until the plugins have loaded. An agent prompted in between waits for them, and meets the guard | `broken-plugin.txt` |
| Does an agent that was at work carry on without the guard when the plugin fails to load? | **Only if OpenCode's config defines it.** If the plugin does, its session fails with `Agent not found`, and one message brings it back once the plugin loads again | `broken-plugin.txt` |
| Can an agent's command get the server's password? | **Yes**, in both forms. Plain: from its environment, and with that cleaned up still from the server's process. `--service`: from OpenCode's own files | `guards.txt`, `shell.txt` |
| Does an allow list of tools keep an agent away from other sessions? | **Not if it may run commands.** `opencode run --session` reached the main session in both forms. A permission rule on `opencode *` stops that, but not inside `sh -c` | `shell.txt` |
| Can one builder make a change on a real model? | **Yes**, on both chosen models. Each was sent back once by the stop gate and answered through the checked tool. DeepSeek V4.1 Flash took 12 seconds and $0.001, Kimi K3.1 Pro 42 seconds and $0.034 | `real-model.txt` |
| Does Happier show the main session of the server the loop runs on, and can it send a message there? | **Partly.** It did both in a browser at a phone's size, for sessions on a plain `opencode serve` with no factory. Not tried: a factory's main session, a server started with `--service`, the phone app and its notifications. A session something else started has to be taken over once before you can type in it, and what that does while the loop is prompting it isn't known | `happier.txt` |

Added for issue [#1408](https://github.com/cbundy/dev-system/issues/1408), with the factory's own settings
from `plugins/factory-loop-opencode/`:

| Question | Answer | Evidence |
| --- | --- | --- |
| Do the OpenRouter settings (allowed providers, compression, price ceiling, no data retention) reach every call? | **Yes**, each model's own, and also the call OpenCode makes by itself to name a session | `openrouter-settings.txt` |
| Can a wrong model ID be found in OpenCode's list? | **Yes**, once OpenRouter has told the server what the account may use. Until then the list holds every model OpenCode knows. A model named in OpenCode's config is always listed, right or wrong, so the factory names none there | `openrouter-settings.txt` |
| What does OpenCode count as a call's cost? | What the provider says it charged, else the model's listed price. A session's figure leaves its helpers' out | `openrouter-settings.txt` |
| Which calls does it count as nothing, though they may have cost something? | Calls to a model it has no price for, answers without token counts, and calls that were cut off, whether by a stop, an answer that broke off or a killed server. A call that was stopped while its command ran is counted | `missing-cost.txt` |
| Does the factory notice? | **Yes.** It records the cost of such an agent as unknown, with the reason. A model that can't be priced also keeps new work from starting, since the budget can't be counted. A call that was cut off doesn't, so the budget misses it | `missing-cost.txt` |
| Does a finished helper cost its parent anything? | **Yes.** A session started with a `parentID` reports to that session when it ends, and the parent calls its model once more to read it | `openrouter-settings.txt` |

One more thing turned up. An agent allowed everything can start, prompt and stop other sessions, remove
worktrees and schedule jobs. Denying the script tool alone turns those into ordinary tools instead of
removing them. A role needs a rule that denies everything, then the names it may use. One tool,
`opencode_worktree_remove`, still gets through where `edit` and `shell` are allowed, and the plugin has to
remove it (`tools.txt`). None of this limits what a role that may run commands can do with them (`shell.txt`).

What this means for the design is in [HANDOVER.md](HANDOVER.md), under "After a restart" and "What will
catch you out".

## The real-model check

`probe/real-model.ts` costs money, so it isn't part of the run below. One builder adds a small feature in a
scratch repo, is sent back by the stop gate at least once, and answers through the schema-checked tool. Give
it the key as a file:

```sh
PROBE_MODEL=moonshotai/kimi-k3.1-pro PROBE_BASE_URL=https://openrouter.ai/api/v1 PROBE_KEY_FILE=/path/to/key bun real-model.ts
PROBE_MODEL=deepseek/deepseek-v4.1-flash-1214 PROBE_BASE_URL=https://openrouter.ai/api/v1 PROBE_KEY_FILE=/path/to/key bun real-model.ts
```

It stops at 30 turns, $0.50 or 15 minutes, whichever comes first (`PROBE_MAX_TURNS`, `PROBE_MAX_COST`,
`PROBE_MAX_MINUTES`). It ends with the cost, the tokens and `RESULT YES` or `RESULT NO`. `RESULT NOT RUN`
means that it sent no prompt, for example because the service doesn't list the model. OpenCode never holds
the key: a small relay in the script adds it, and refuses a call that could pass the cost limit.

## Not tested

- A real repo, and a run lasting days.
- Happier with a factory's session, with a server started with `--service`, and "Take over" on a session while
  the loop is prompting it. The first two are what the handover says to run.
- Happier's phone app, and its notifications.

Pi was compared from its docs only.

## Files

- `probe/one-agent.ts`: write guard, stop gate, cost fields, retitle and interrupt.
- `probe/six-agents.ts`: a loop plugin starts six agents from a timer, each in its own worktree.
- `probe/file-plugin.ts` and `probe/plugin/`: a plugin loaded from a path starts its own agent, and its guard, gate,
  permission hook, storage and command are checked.
- `probe/server-form.ts`, `restart.ts` and `two-servers.ts`, with `loop-plugin/`: a stand-in loop in a real
  server.
- `probe/wait.ts` with `wait-plugin/`: what the loop learns when an agent ends.
- `probe/guards.ts`, `tools.ts` and `shell.ts`, with `guard-plugin/`: what the hooks see, which tools a role is
  offered, and what it can reach through its commands.
- `probe/instructions.ts` and `reload.ts`: `CLAUDE.md`, skills and plugin reloads.
- `probe/broken-plugin.ts`: what an agent does while the plugin is still loading, and when it can't be loaded.
- `probe/real-model.ts` with `real-plugin/`: the real-model check. `real-model-check.ts` proves it with a
  scripted model.
- `probe/openrouter-settings.ts` with `openrouter-plugin/`: the factory's OpenRouter settings, model check and cost
  readings. It runs the code in `plugins/factory-loop-opencode/`, so it takes the checkout as its argument.
- `probe/missing-cost.ts`: the calls that OpenCode counts as nothing, and what the factory makes of them. It takes the
  checkout too.
- `probe/lib.ts`: the scripted model and the server helpers these share.
- `evidence/*.txt`: the output of each run, with the run folder's path shortened to `.`. `happier.txt` is notes
  by hand, and `restart-busy.txt` is one case of a second run.

## Run it again

Needs `bun`, `git`, `node` and `tmux`. Copy `probe/` to a temporary folder first, since a run creates repos
there. The server probes give each server its own `HOME`, password and port, and stop it when they end.

```sh
bun install
for p in server-form restart two-servers wait guards tools shell instructions reload broken-plugin real-model-check; do bun $p.ts; done
bun openrouter-settings.ts /path/to/dev-system
bun missing-cost.ts /path/to/dev-system
```

The three older probes need repos made by hand. OpenCode reads its config from `HOME`, so give each its own.

```sh
for r in repo repo2 repo3; do git init -q $r; git -C $r commit -q --allow-empty -m init; done
git -C repo worktree add ../slot -b slot
for i in 1 2 3 4 5 6; do git -C repo2 worktree add ../slots/$i -b s$i; done
git -C repo3 worktree add ../slot3 -b slot3
HOME=$PWD/home1 bun one-agent.ts
HOME=$PWD/home2 bun six-agents.ts
HOME=$PWD/home3 bun file-plugin.ts
```
