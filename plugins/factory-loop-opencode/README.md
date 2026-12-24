# factory-loop-opencode

The factory loop inside an [OpenCode](https://opencode.ai) server, beside the Claude Code one (epic #1404,
[handover](../../docs/spikes/opencode-port/HANDOVER.md)). It is being built: the adapter itself is not here
yet, only the pinned OpenCode and the checks that the adapter must pass.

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
