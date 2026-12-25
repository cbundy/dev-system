# factory-loop-opencode

The factory loop inside an [OpenCode](https://opencode.ai) server, beside the Claude Code one (epic #1404,
[handover](../../docs/spikes/opencode-port/HANDOVER.md)): the loop, and the rules that keep each agent in its slot.

## Starting it

One OpenCode server runs the factory of one repository. The base image does all of the below by itself
([Run the factory with Docker](../../docs/run-with-docker.md)); this is how to do it by hand. The commands that the
loop runs on Claude Code (`gh`, `treehouse`, the `fabriek-*` scripts) have to be on the `PATH`.

**1. Say what the server loads**, in `~/.config/opencode/opencode.json`:

```jsonc
{
  "update": "disable",
  "plugins": [
    {
      "package": "/path/to/plugins/factory-loop-opencode", // this folder, with the other plugins beside it
      "options": { "main": "/path/to/the/main/checkout" }
    }
  ],
  "experimental": { "location_idle_timeout": false }
}
```

- **`main`** is the main checkout, by the one path that the server opens it by. A path that leads there another way
  gets the agents and the tools, and no loop. **`mainModel`** is the main conversation's model
  (`MAIN_MODEL` in [models.ts](models.ts) when it is not set). Any other option is the loop's own.
- **`location_idle_timeout: false`**: OpenCode unloads a folder that has had nothing to do for a while, and the loop
  with it.
- **`package`** should be a copy that nobody works in: OpenCode loads a plugin again when its files change.

**2. Set the loop up**, in `~/.config/opencode/factory-loop/config.json`, with the same settings as
`~/.claude/factory-loop/config.json` on Claude Code ([the loop's README](../factory-loop/README.md)). It starts in
observe mode, in which it plans and does nothing: leave it there until its plans look right.

**3. Start the server**, in the main checkout:

```bash
OPENCODE=$(node /path/to/plugins/factory-loop-opencode/bin/opencode.mjs --install)
export OPENCODE_DISABLE_PROJECT_CONFIG=1 OPENCODE_DISABLE_FILEWATCHER=1
export OPENROUTER_API_KEY=... FABRIEK_BUDGET_USD=50 FABRIEK_BUDGET_RESET_DAY=1
"$OPENCODE" serve --service --port 4096
```

- **`OPENCODE_DISABLE_PROJECT_CONFIG=1`**: without it OpenCode runs the plugins in a branch's `.opencode/plugins`,
  inside the server, and a branch's `opencode.json` can change our agents. The plugin does not start without it.
  OpenCode then no longer shows an agent the repository's `CLAUDE.md`; the prompts tell it to read that.
- **The budget** must be set: every token is paid for, and without one the loop starts nothing new.
- **`--service`**: after a restart OpenCode takes the work of its sessions up again by itself. Without it the loop
  tells each one to carry on, and that whatever it had running is gone.

**4. Open the main checkout**, from another terminal. The server opens nothing by itself, and this starts the loop:

```bash
PASSWORD=$(jq -r .password ~/.local/state/opencode/service.json) # OpenCode makes it, for the user `opencode`
ask() { curl -s -u "opencode:$PASSWORD" -G "http://127.0.0.1:4096/api/$1" --data-urlencode "location[directory]=/path/to/the/main/checkout"; }
ask agent > /dev/null
ask plugin | jq '.data[] | select(.source.path // "" | endswith("factory-loop-opencode")) | .state'
```

The last line says nothing until the plugin has loaded, a second or so, and then `active`. **`failed` means that the
factory is not running:** OpenCode carries on without a plugin that does not load. There is then no loop and none of
its agents, and one that was at work before a restart does nothing. The state says why. Repair it, and start the
server again.

**5. Look in** with `"$OPENCODE"`, in the main checkout: it opens OpenCode's own client on this server. (On a server
without `--service` it starts one of its own beside it, which shows the same conversations and runs no loop.) The loop's
conversation is named after the repository, and `/factory status` in it says what the loop is doing.

Stop the server with Ctrl-C. Whether it is stopped or killed, after steps 3 and 4 the loop and its agents go on where
they were. What goes wrong in the adapter itself is in `~/.config/opencode/factory-loop/opencode.log`.

## How the loop runs here

OpenCode sets up a copy of the plugin for every folder that it opens, all in one process. Every copy holds the
sessions in its folder to [the slot rules](#the-slot-rules) and gives them the agents and the tools. The main
checkout's copy also runs the loop.

| | |
| --- | --- |
| [index.ts](index.ts) | the plugin: what every copy gives its folder, and what it does not start without |
| [loop.ts](loop.ts) | the interface that the loop runs on ([host.ts](../factory-loop/hooks/host.ts)), and its tools and command in every folder |
| [lock.ts](lock.ts) | one loop for each checkout |
| [workers.ts](workers.ts), [conversation.ts](conversation.ts), [sessions.ts](sessions.ts) | the loop's agents, and the main conversation, as OpenCode sessions |
| [rules.ts](rules.ts), [calls.ts](calls.ts), [guards.ts](guards.ts), [forbid-opencode.ts](forbid-opencode.ts) | [the slot rules](#the-slot-rules) |
| [answer.ts](answer.ts) | `factory_step_answer`, with the checks of [bin/factory-answer](../factory-loop/lib/record-answer.mjs) |
| [models.ts](models.ts), [openrouter.ts](openrouter.ts), [spent.ts](spent.ts) | the models that a role may have, how OpenRouter is asked for them, and what they cost |
| [shared.ts](shared.ts) | the calls that the loop and the slot rules both make |

**One loop.** Only the copy in the folder `main` runs it, and only while it holds a lock of the kernel's on
`factory-loop.lock` in that checkout's git folder. Another copy, or another server that opens the same checkout,
waits for the lock, and starts nothing meanwhile. A server that is killed lets go of it at once.

**Nothing is lost or done twice when the server dies.** An agent, a message to one and a wake are each written down
before OpenCode is asked for them, under an id that we choose, and OpenCode makes one session, or one message, of an
id that it is given twice. So after a restart whatever is not known to have happened is asked for again. An agent's
end is written down as told once the loop has taken it, and the loop drops one that it is told a second time.

**An agent is done when nothing it left running can wake it.** A helper or a command in the background runs on after
its agent's turn, also after one that failed or was cut off, and OpenCode wakes the agent when it ends. The loop
hears of the agent's end after that, so the next attempt does not start beside it. Only an agent that the loop
itself stops has ended at once: it is stopped again whenever something wakes it. A command that it left in the
background runs on, since a plugin cannot stop that.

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
- `REMOVED_TOOLS` names the tools that no permission takes from an agent that writes. The slot rules take them
  away.

[words.ts](words.ts) says what the loop's prompts and wakes call OpenCode's things, and names the tools that the
adapter adds: `factory_step_answer` for an agent's answer, `factory_answer` and `factory_control` for the main
conversation.

The main conversation runs on the agent `factory`: it answers the loop's wakes, keeps its own lessons
(`.claude/orchestrator-memory.md` and `.claude/agent-memory/`), and writes no other file. It has `releaser` cut a
release, since `helper` may not commit or push.

**Still open: a read-only agent can write a file with a shell command.** The designer, reviewer and triage have
no tool that writes, but they run commands, and `echo x > file` is one. Claude Code's agents can do the same: of a
reader's commands the slot rules refuse `git commit` and `git push`, not one that writes a file in its slot
([10.4](../../docs/factory-loop/v2/SPEC.md#104-the-write-guard), "Limits"). Such a file goes when the slot is
prepared for the next step, unless git ignores it. The engine check `reader-write` tries only the tool that writes.
To close this takes a new rule with a check of its own, or the owner's word that it may stay.

## The slot rules

[rules.ts](rules.ts) puts OpenCode's events to the code that guards a slot on Claude Code: the
[companion](../factory-loop-workspace/README.md)'s rules and the fabriek plugin's guard scripts. Neither knows
that it runs on OpenCode: [calls.ts](calls.ts) translates each call for them, and [guards.ts](guards.ts) runs the
scripts. The plugin loads the rules in every folder's copy, **before it defines the agents**, so a copy whose rules do
not load has no agent to run, and its folder no loop. The copy that runs the loop also writes the handshake, and without
it the loop holds every agent step.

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
- **A gate that the server's end cut off is run by its agent alone.** The agent comes back after a restart and ends
  its turn again, which runs the gate. On Claude Code nobody is left to do so, and the companion runs it
  ([10.6](../../docs/factory-loop/v2/SPEC.md#106-the-stop-gate), "Recovery"): here that would pass the work while the
  agent is still at it.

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

The adapter comes in two modules, `loop.ts` and `rules.ts`. Each exports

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

The whole plugin, loaded from this folder as a person would, is in
[factory-loop-opencode-whole.test.js](../../tests/factory-loop-opencode-whole.test.js): one issue goes from ready to
its merge, with a gate that fails once; the same with the server killed in the middle; and with the slot rules
broken, when no agent works.

[tests/world.ts](tests/world.ts) is the machine that the whole loop runs on in a test: real git with a pool of
worktrees, and a stand-in for each program that would reach GitHub, the event store or the pool.
[tests/whole](tests/whole/index.ts) is this plugin with points at which the server is killed, and
[tests/plans](tests/plans/states.ts) the recorded states that both engines' loops plan from.

[tests/harness.ts](tests/harness.ts) starts the server for any test: `withOpenCode` gives it a scripted model, a
git repository with worktrees, its own HOME, password and port, and plugins loaded from a folder. When the test
is over, however it ends, the servers, whatever their agents left running and the temp folder are gone. `wake`
fails when a plugin did not load, and says why: OpenCode itself carries on without it.

### With the real models

[tests/real-run.ts](tests/real-run.ts) is the one check that costs money, about half a dollar: the whole plugin takes
one small issue from ready to its merge on the models that the factory runs on. GitHub is still a stand-in, so no
repository is touched. Run it by hand after a change to a prompt, a model or the pinned OpenCode:

```bash
node plugins/factory-loop-opencode/tests/real-run.ts --key-file=/path/to/an/openrouter/key --kill
```

Real agents get a shell in it, so run it in a container that holds nothing but that key, and give the key a spending
limit. `--kill` also kills the server while the builder works. It prints what each agent cost, then a line for each
thing that must hold.
