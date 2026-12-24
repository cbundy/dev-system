# factory-loop-opencode

The factory loop inside an [OpenCode](https://opencode.ai) server, beside the Claude Code one (epic #1404,
[handover](../../docs/spikes/opencode-port/HANDOVER.md)). It is being built: the slot rules, the
agents and skills are here, with the checks that an adapter must pass, and the loop's own part is not yet
(#1410).

## The pinned OpenCode

`package.json` pins `@opencode/cli`, `@opencode/sdk` and `@opencode/plugin`, one version for all three. To run
anything here only the server is needed, one file of 129 MB to download:

```bash
node plugins/factory-loop-opencode/bin/opencode.mjs --install   # into ~/.cache/dev-system, once per version
node plugins/factory-loop-opencode/bin/opencode.mjs             # prints its path, or says what to run
```

It is held to the checksum in `package.json`. To move to another version, change the three versions there and
the checksums (`bin/opencode.mjs` says where they come from), and run the engine checks. For the types in an
editor, run `npm install` in this folder; nothing here needs it to run.

`npm test` runs the checks below when that server is installed, and names them when it is not. With
`TEST_REQUIRE_OPENCODE=1`, as in CI, it installs the server first.

## The agents and skills

`agents/` and `skills/` are generated: edit [the sources](../factory-loop/src), which make Claude Code's too,
then run `npm run build:agents`. `npm run lint` fails while one is out of date.

An agent may do what its source's `can:` line says. Its permission rules refuse everything first and then allow
that by name, so a tool that OpenCode adds later is refused as well, and no rule asks a person. No agent says
which model it runs on: that is a setting. `helper` is what a builder or fixer hands work to. OpenCode's own
`general` may do anything, and asks a person about some of it.

OpenCode finds none of them by itself. [agents.ts](agents.ts) is what the adapter calls, in every copy of the
plugin:

- `defineAgents(ctx)` and `defineSkills(ctx)` add them. Neither the owner's `opencode.json` nor a branch's own
  `.opencode/` can change an agent's instructions or its rules after that.
- Nothing protects a skill like that: another one of its name, the owner's or a branch's, silently takes its
  place. So `judge` and `foreman` are called `factory-judge` and `factory-foreman` here.
- `REMOVED_TOOLS` names the tools that no rule takes from an agent that writes. The adapter takes them away with
  `ctx.tool.transform`.

[words.ts](words.ts) says what the loop's prompts and wakes call OpenCode's things, and names the tools that the
adapter adds: `factory_step_answer` for an agent's answer, `factory_answer` and `factory_control` for the main
conversation.

What the adapter must still do:

- **Start the server with `OPENCODE_DISABLE_PROJECT_CONFIG=1`.** Without it OpenCode runs the plugins in a
  branch's `.opencode/plugins`, inside the server, and a branch's `opencode.json` can take one of our agents
  away or set `policies`. With it OpenCode no longer shows an agent the repository's `CLAUDE.md`; the prompts
  tell it to read that.
- **Give the main conversation an agent.** None here is meant for it.

**Still open: a read-only agent can write a file with a shell command.** The designer, reviewer and triage have
no tool that writes, but they run commands, and `echo x > file` is one. Claude Code's agents can do the same: of a
reader's commands the slot rules refuse `git commit` and `git push`, not one that writes a file in its slot
([10.4](../../docs/factory-loop/v2/SPEC.md#104-the-write-guard), "Limits"). Such a file goes when the slot is
prepared for the next step, unless git ignores it. The same rules on OpenCode (#1411) will not close this, and the
engine check `reader-write` tries only the tool that writes. It takes a new rule with a check of its own, or the
owner's word that it may stay.

## The slot rules

[rules.ts](rules.ts) puts OpenCode's events to the code that guards a slot on Claude Code: the
[companion](../factory-loop-workspace/README.md)'s rules and the fabriek plugin's guard scripts. Neither knows
that it runs on OpenCode: [calls.ts](calls.ts) translates each call for them, and [guards.ts](guards.ts) runs the
scripts. The plugin loads the rules in every folder's copy, **before it defines the agents**:

```ts
const detach = await attach(ctx, companionOf('OpenCode'))
await defineAgents(ctx)
```

A copy whose rules do not load then has no agent to start. The main checkout's copy also writes the handshake,
and without it the loop holds every agent step.

| Whose session | What it meets |
| --- | --- |
| one of the loop's agents, and any helper under it | all of the rules. A call that nobody can judge is refused with a reason: an unknown tool, a file or command that does not read, a guard that fails. So is all that would ask a person |
| the main conversation, a session that a person starts, in a slot or not, and their sub-agents | the guard scripts and the server's own guard (below), as on Claude Code. OpenCode's questions go to the person |

What only OpenCode needs:

- **The server's own guard.** An agent that runs `opencode` can put a message into any session, past every rule.
  [forbid-opencode.ts](forbid-opencode.ts) refuses that command, and reads of the server's password, keys,
  database and process. It reads text, so it stops a slip and a plain try, not an agent set on getting around
  it: a build tool, a test or a program that starts OpenCode by itself still gets through, and so does text that
  a command decodes as it runs. Only a server that runs as another user, or elsewhere, closes that.
- **A clean environment.** `isSecret` in [shared.ts](shared.ts) names the variables that no command gets: the
  server's password, by both names that OpenCode reads, and the model keys. The key of another provider has to be
  added there.
- **A command past its time limit is stopped**, with all that it started. OpenCode would move it to the background.
- **A helper runs on its agent's model.** OpenCode would let the agent pick any other one, whatever it costs.

The verdicts have one list, for both engines:
[verdicts.ts](../factory-loop-workspace/tests/verdicts.ts). A case added there runs on Claude Code's hooks and
through OpenCode's, and so does every test of a guard script.

## The engine checks

One set of cases says what an engine must do for the factory, and every engine runs it:

| | |
| --- | --- |
| [suite.ts](../factory-loop/tests/engine/suite.ts) | what a case is, and what an engine's rig must offer |
| [loop-cases.ts](../factory-loop/tests/engine/loop-cases.ts), [rules-cases.ts](../factory-loop-workspace/tests/engine/rules-cases.ts) | the cases, for the loop and for the slot rules |
| [stand-in.ts](../factory-loop/tests/engine/stand-in.ts) | an engine in memory, written for the interface. Each case must pass on it, and fail once the one thing it is about is broken |
| [claude.ts](../factory-loop/tests/engine/claude.ts) | the rig for Claude Code: its real adapter, in Claude Code's test kit |
| [tests/rig.ts](tests/rig.ts) | the rig for OpenCode: a real server for each case |

On OpenCode the model alone is scripted. The server, its tools and the files are real.

### Putting an adapter to them

The adapter comes in two modules, `loop.ts` (#1410) and `rules.ts` (#1411). Each exports

```ts
export async function attach(ctx, events) {
  // ctx: OpenCode's plugin context. events: LoopEvents or CompanionEvents (../factory-loop/hooks/host.ts)
  return () => {} // what to undo when OpenCode unloads this copy of the plugin, if anything
}
```

and is called in every copy of the plugin, one per folder. For the checks, a plugin of their own
([tests/bench](tests/bench/index.ts)) defines the agents and calls it. An adapter can count on this:

- `ctx.options.main` is the main checkout. The loop runs in that folder's copy alone.
- The loop's agent type `factory-loop:builder` is OpenCode's agent `builder`.
- An agent's id is its session's id, and the name the loop gave it is its session's title.
- The answer to the person's `/factory` ends up as a message in the conversation it was typed in, since
  OpenCode's own answer to a command is empty.

**A module's checks run as soon as it is there.** `tests/waiting.json` names the ones that do not have to pass
yet: take a name out and that case runs. As long as the module is there and a name is left, `npm test` fails and
lists what does not run, so an adapter cannot pass with cases switched off. A case that is added to the suite
later runs by itself.

By hand, whatever `waiting.json` says:

```bash
node plugins/factory-loop-opencode/tests/engine.ts loop                      # all of the loop's
node plugins/factory-loop-opencode/tests/engine.ts rules gate-fails prompt   # two of the rules'
node plugins/factory-loop-opencode/tests/engine.ts loop --adapter=/tmp/try/loop.ts stop
```

### Other tests on a real server

[tests/harness.ts](tests/harness.ts) starts the server for any test: `withOpenCode` gives it a scripted model, a
git repository with worktrees, its own HOME, password and port, and plugins loaded from a folder. When the test
is over, however it ends, the servers, whatever their agents left running and the temp folder are gone. `wake`
fails when a plugin did not load, and says why: OpenCode itself carries on without it.
