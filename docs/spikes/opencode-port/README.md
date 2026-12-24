# OpenCode port spike

Raw notes and probes for one question: could the factory run on an open harness, with open-weight
models through OpenRouter, and no Claude Code? The write-up, with the model and price figures, is
[The factory can run on OpenCode with open-weight models](https://claude.ai/artifact/7PMrYPHCKTAqtvL1xArEEB).

The owner decided on 2026-12-24 to build it, beside the Claude Code engine. [HANDOVER.md](HANDOVER.md) says how,
and [issues/](issues/) holds the epic and its issues, ready to file. As each part lands, carry what it settled into
the specs and link back here.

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

## Not tested

A real model, a real repo, a run lasting days, the server form (`opencode serve`), a restart while agents are
working, and phone access. Pi was compared from its docs only.

## Files

- `probe/one-agent.ts`: write guard, stop gate, cost fields, retitle and interrupt.
- `probe/six-agents.ts`: a loop plugin starts six agents from a timer, each in its own worktree.
- `probe/file-plugin.ts` and `probe/plugin/`: a plugin loaded from a path starts its own agent, and its guard, gate,
  permission hook, storage and command are checked.
- `evidence/*.txt`: the output of the run below, with the run folder's path shortened to `.`.

## Run it again

Needs `bun` and `git`. Copy `probe/` to a temporary folder first, since a run creates repos there.
OpenCode reads its config from `HOME`, so give each probe its own.

```sh
bun install
for r in repo repo2 repo3; do git init -q $r; git -C $r commit -q --allow-empty -m init; done
git -C repo worktree add ../slot -b slot
for i in 1 2 3 4 5 6; do git -C repo2 worktree add ../slots/$i -b s$i; done
git -C repo3 worktree add ../slot3 -b slot3
HOME=$PWD/home1 bun one-agent.ts
HOME=$PWD/home2 bun six-agents.ts
HOME=$PWD/home3 bun file-plugin.ts
```
