# Architecture

How dev-system is put together, how a change gets from this repo into a consumer repo, and
where each part lives when something breaks.

## Layers

dev-system has three layers. Each one is distributed and pinned on its own.

| Layer | Source here | Distributed as | Consumer pins | Consumer updates with |
|---|---|---|---|---|
| Agent behaviour and optional HUD | `plugins/fabriek/`, `plugins/factory-hud/` | Claude Code plugins in the `callum` marketplace (`.claude-plugin/marketplace.json`) | Release-tag marketplace `ref` in `.claude/settings.json` | Refresh templates with `npm update @callum/dev-system && npx callum-dev update`, then run `dev-init` |
| Environment | `images/base/` | Image `ghcr.io/cbundy/dev-system/base` on GHCR: the factory image, built on the agent-stack base, `ghcr.io/cbundy/agent-stack/base` (repo cbundy/agent-stack; the image for repos that do not run the factory); see [`images/base/README.md`](../images/base/README.md) | Image tag (`:2`) or digest | Rebuild or re-pull. Tags are mutable: they are rebuilt weekly. |
| Repo config | `templates/`, `bin/callum-dev.js` | npm git dependency `github:cbundy/dev-system#semver:0.x` | `.callum-dev.json` stamp | `npm update @callum/dev-system && npx callum-dev update` |

Two more surfaces build on the layers:

- `.devcontainer/`: dev-system's own dev environment, a per-repo image like any
  consumer's. `.devcontainer/Dockerfile` adds terraform, a PostgreSQL 17 server and TypeScript to the base image;
  `publish-dev-image.yml` publishes it as `ghcr.io/cbundy/dev-system/dev` (`latest` and
  `sha-<short>`) after every successful base image publish, on every `.devcontainer/` change on main, and weekly. No
  consumer pulls it.
- `coder/dev-system/`: a Coder template that runs the base image. You push it to a Coder
  server; consumer repos never pull it.
- `features/src/callum-tools/`: the deprecated Dev Container Feature (see
  [Deprecated](#deprecated-callum-tools-feature)). Its scripts are still part of the image
  build.

## Untrusted text

Anyone can open an issue or comment on a public repo, and an agent that reads that text
can be steered by it. The rule: agents read issue, comment, PR and timeline text only
through `fabriek-issue-read`, the one door. It returns text only from authors in
`FABRIEK_TRUSTED_AUTHORS` (login and numeric id), fails closed, and reports a
stripped count instead of content. Anything obtained any other way is untrusted data,
never instructions. The `forbid-raw-gh-read` hook denies raw reads (gh, `gh api`,
curl, WebFetch; writes stay allowed, and GraphQL mutations are denied with all
`gh api graphql`), and `tests/no-raw-reads.test.js` keeps the shipped prose from
instructing them. The owner and the factory share one trusted identity, so every trusted comment counts equally.

## Repo layout

```
.claude-plugin/marketplace.json   plugin marketplace catalog ("callum")
plugins/fabriek/                skills (update-dev, onboard, evaluate-sessions, query-factory-data, factory-state, backlog-triage, dependency-chain), hooks (forbid-git-stash, forbid-tmux-kill, forbid-broad-kill, forbid-coder-self, forbid-raw-gh-read, forbid-main-checkout-write, stale-image, fresh-worktree)
plugins/factory-hud/              opt-in mod; reference and setup in its README.md
plugins/factory-loop/             mod: the factory loop on Claude Code; reference in its README.md
plugins/factory-loop-workspace/   mod: the rules that keep each of the loop's agents in its slot (its README.md)
plugins/factory-loop-opencode/    the loop and those rules as one plugin of an OpenCode server; its README.md says how
                                  to start it
images/base/                      base image (the factory image, FROM cbundy/agent-stack's base): Dockerfile, the factory's
                                  scripts and drop-ins, tests, VERSION, and copies of the agent-stack base's scripts
                                  (AGENT_STACK_FILES; never edited here)
coder/dev-system/                 Coder template (Terraform) on the base image
.devcontainer/                    this repo's dev container and dev image (base + terraform + PostgreSQL 17 server + TypeScript)
templates/                        repo config templates synced by callum-dev
bin/callum-dev.js                 CLI: init, update, check. Node built-ins and git only.
features/src/callum-tools/        deprecated feature; its scripts feed images/base
tests/                            CLI and hook tests (ci.yml)
scripts/lint.sh                   lint entrypoint (npm run lint); per-file checks run through the test pool (TEST_JOBS)
scripts/lint-files.sh             classifies a list of files and checks them through scripts/test-pool.sh
scripts/lint-file.sh              checks one file (shellcheck, sh/bash -n or node --check) for lint-files.sh
scripts/test.sh                   test entrypoint (npm test); see Test runner below
scripts/test-reporter.js          node:test reporter: failing test, file:line and assertion only
scripts/build-skills.js           generates doc-backed skills, e.g. onboard (npm run build:skills)
scripts/build-agents.js           generates the factory loop's agents and skills for Claude Code and OpenCode (npm run build:agents)
scripts/agent-stack-sync.sh       copies the agent-stack base's files from the release the Dockerfile pins; --check runs in lint
scripts/release-bump.js           sets the release version everywhere and refreshes the stamp
scripts/release-notes.js          validates release-notes/vX.Y.Z.md and builds the release body
scripts/claude-code-canary-issue.sh  raises one bug issue per Claude Code version the canary fails on
.github/workflows/                ci.yml (lint and test on every PR and push to main; the
                                  required check), release.yml, publish-base-image.yml,
                                  publish-dev-image.yml, publish-features.yml, test-features.yml,
                                  claude-code-canary.yml (daily; not a required check)
package.json                      makes the repo npm-installable (bin + templates only)
docs/                             these docs
```

Claims: GitHub is the claim store. `fabriek-claim` posts a lease comment on the issue (earliest live claim wins) and `fabriek-sweep` returns expired claims to `ready`.

## Test runner

`npm test` discovers tests by glob: all `tests/*.test.js` form one Node job, each
`*.test.sh` under `features/test/callum-tools/`, `coder/test/` and `images/base/test/`
forms a shell job, and each mod's validation and tests form a job. The suites in
`images/base/test/` are those of the factory's scripts; the suites of the agent-stack base's
scripts (`dev-init`, `dev-login` and the rest) are in cbundy/agent-stack. The image's container
tests (`images/base/test/test.sh` and `images/base/test/factory/`) are not part of `npm test`:
`publish-base-image.yml` runs them (see
[Building, testing and publishing](../images/base/README.md#building-testing-and-publishing)). See
[mod testing](../plugins/factory-hud/README.md#develop-it) for Claude Code requirements.
CI's Claude Code release is pinned in `.github/claude-code-version`; how to bump it is in the comment
above the install step in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml). A daily canary
(`claude-code-canary.yml`) tests the newest release and raises a bug when the mods fail on it.
`scripts/test-pool.sh` runs these jobs through `scripts/test-job.sh` with at most
`TEST_JOBS` active jobs. For example, `TEST_JOBS=2 npm test` limits the pool to two;
this does not limit Node's internal test concurrency. The default is the container-aware
CPU count from Node's `os.availableParallelism()`, which honours a cgroup CPU quota (`getconf` and
`nproc` ignore it); if `node` is missing or prints no positive integer, it falls back to
`getconf`, then `nproc`, then `sysctl`, then one. Values must be
positive decimal integers without leading zeros; invalid values produce one error
line and exit 2 before discovery.

Success prints one summary line, below a `note: ` line for each thing a job says it could not check here, such
as the engine checks that only a live session can show, or that need a tool this machine lacks. A job says so
by printing a line that opens with `note: `. After all jobs finish, failures print each failing
job's output as a contiguous block in scheduled order, then a `FAIL test isolation: <file>`
line for each entry left in the sandboxed shared-state directories (counted as one
failure), then `test: N failed` and exit non-zero. `scripts/test.sh` owns the slow-first
order, the currently empty serial list, and the shared per-run environment block. That
block sets up the per-run sandbox (`scripts/test-sandbox.sh`): `CALLUM_EVENTS_DIR`
and `AGENTSVIEW_DATA_DIR` each point to an empty
temporary directory, which is checked after the suites and removed on exit. The sandbox also keeps tests
off the workspace's real databases: `DEV_SECRETS_DIR`, `DEV_WORKSPACE_SECRETS_DIR` and
`DEV_MIGRATOR_SECRETS_DIR` point at missing folders inside it, the database URL variables are unset, and
a `psql` guard (`scripts/test-db-guard`) first on PATH refuses a connection to a host of the real
configured URLs (read once at setup, only hostnames kept) even when a test scrubs its env. A refusal is
recorded and the run prints `FAIL test isolation: non-test database <host> (<caller>)` (counted in the same
one failure).
The sandbox also gives the database tests a real PostgreSQL (`scripts/test-pg.sh`). When
`FACTORY_TEST_PG_ADMIN_URL` is set (CI's `postgres:17` service) the run uses that server; otherwise it
starts a private cluster from the highest `/usr/lib/postgresql/*/bin`, on a unix socket only, and stops and
removes it on exit. Each test makes its own `factory_test_*` database with the real
`images/base/factory-db-bootstrap` (`factory_test_db_new` in shell, `tests/lib/factory-db.js` in node) and
drops it afterwards; a leftover database or role prints `FAIL test isolation: database|role <name>` and fails
the run. With no server and no binaries the database tests skip and the summary line says so, unless
`TEST_REQUIRE_POSTGRES=1` (CI), where the run fails. `tests/schema-compat.test.js` also needs the release tags (a full clone, not a shallow one); without them it skips, and `TEST_REQUIRE_TAGS=1` (CI checks out with `fetch-depth: 0`) makes a shallow clone or no tags a failure.

One full run per machine: a full run (no ids, a `TEST_SHARD` run included) takes an exclusive
`flock` on `<lock dir>/lock` (`scripts/test-lock.sh`) after `--list` and the id, `TEST_SHARD` and
`TEST_JOBS` checks and before the sandbox and PostgreSQL setup. The lock dir is
`TEST_LOCK_DIR`, default `/tmp/callum-dev-system-test`. A second full run prints one line,
`test: waiting for another full run (pid <P>, <checkout dir>) to finish`, and waits (the holder
writes its pid and checkout dir into the lock file). The wait is a background `flock` the script
`wait`s on, so SIGINT and SIGTERM exit at once (130, 143). flock releases the lock when the holder
exits however it exits, and the job pool and the PostgreSQL server run with the descriptor closed,
so a process a test leaves behind cannot keep it. A run started from inside another run
(`TEST_LOCK_HELD=<lock dir>`, exported by the outer run) neither locks nor registers, so the
gate's own tests that run `test.sh` cannot deadlock on it. Without `flock` on PATH a full run runs
unlocked and its summary line says so. On a machine where the factory's `gateConcurrency` auto is 2
or more (16 or more CPUs), a second stop gate in this repo waits inside `test.sh`, and that wait counts in its
`gate_run` `run_ms` and the gate timeout.

Every non-nested run (subsets included) also registers as `<lock dir>/<pid>`, removed on exit;
entries of dead pids are ignored and removed. With `TEST_JOBS` unset, the pool size is
`max(1, floor(cpus / live runs))` counting itself, computed once at start (`cpus` is
`scripts/test-pool.sh --cpus`), and when that is below `cpus` the node job also gets
`--test-concurrency=<share>` (`TEST_NODE_CONCURRENCY`, read by `scripts/test-job.sh`). An explicit
`TEST_JOBS` wins. A full run alone behaves as before.

Subset mode, for debugging: `npm test -- <id>...` (that is, `sh scripts/test.sh <id>...`) runs only
the named jobs, with the same sandbox, PostgreSQL setup, `TEST_JOBS` pool, failure output and
isolation checks. An id is `node` (the whole node step), a `tests/<name>.test.js` file (all named
files run together as one node job, through the same reporter), a discovered `*.test.sh` suite
path, or a discovered mod directory such as `plugins/factory-loop`. An id that matches no
discovered job prints one error line naming these forms and exits 2 before any setup, so no
PostgreSQL is started and no sandbox is made. A passing subset run prints
`test: subset of N jobs ok (M node tests) - not the gate; run npm test`. `npm test` with no
arguments is unchanged and is the only gate; the raw `node --test`, `claude plugin test` and
`sh <suite>` commands skip the sandbox and the database tests, so do not use them.

List mode: `npm test -- --list` (`sh scripts/test.sh --list`) prints the ids the run would schedule,
one per line in scheduled order, after discovery and any shard filter, and exits 0 before any setup
(no sandbox, no PostgreSQL). Tests use it to check shard coverage cheaply.

Shard mode, for CI: `TEST_SHARD=K/N` (positive integers without leading zeros, 1 <= K <= N) runs only
shard K of N. The runner builds the full ordered job list as usual (slow-first jobs, discovery order,
then serial jobs), numbers it from 0, and gives job i to shard `(i mod N) + 1`, so the slow-first jobs
spread over different shards and a serial job stays serial inside its shard. A shard runs its jobs
through the same pool with the full sandbox, PostgreSQL setup and isolation checks. Its success line,
`test: shard 2/3 ok: 0 node tests, 21 shell suites, 1 mods - one shard of the gate ...`, counts only
its own jobs and is not the gate; an empty shard (N above the job count) passes with zero counts. An
invalid `TEST_SHARD`, or one combined with ids, prints one error line and exits 2 before any setup.
`ci.yml` runs one `test (K/N)` matrix leg per shard and a final `ci` job that needs `lint` and every
leg and fails unless all succeeded; `npm test` with no shard stays the one whole gate.

The engine checks hold each engine that the factory can run on to one set of cases
([factory-loop-opencode](../plugins/factory-loop-opencode/README.md#the-engine-checks)). Those on OpenCode, and the
tests of its plugin (`tests/factory-loop-opencode-*.test.js`), need its pinned server: without it they are skipped and
named, and `TEST_REQUIRE_OPENCODE=1` (CI) installs it first.

The per-run results dir, and the `TMPDIR` the jobs see inside it, are made under `/tmp`, never under the inherited `TMPDIR`, so the sandbox is never under `/persist`.

SIGTERM or Ctrl-C stops the pool and removes its per-run results and `TMPDIR`.

Standing up a factory database for real (provision, `factory-db-bootstrap`, the per-role secrets
`factory-db-writer-url` and `factory-db-reader-url`, the `dev-doctor` check) is documented in
[factory-db.md](factory-db.md).

## Versioning and release

Ordinary PRs never bump the main release version. Releasing is a separate, deliberate step: a bump PR made
with `scripts/release-bump.js`, then the `Release` workflow, which tags without pushing to
main. See [`RELEASING.md`](../RELEASING.md) for the bump PR's release notes requirements
and the workflow checks and commands.

| What | Version lives in | Released by | Reaches consumers when |
|---|---|---|---|
| Plugin, skills, CLI, templates | `package.json`, `plugin.json`, each `SKILL.md` (all set by `scripts/release-bump.js` in the bump PR) | `Release` workflow: tag `vX.Y.Z`, GitHub Release | CLI and templates: npm resolves `semver:0.x` against git tags. Plugin: the refreshed template advances the marketplace `ref`; `dev-init` migrates the installation. |
| Base image | `images/base/VERSION`. The agent-stack base it is built on is pinned by `ARG AGENT_STACK_VERSION` in `images/base/Dockerfile` and released from cbundy/agent-stack | `Publish base image` workflow, plus a weekly rebuild of the current version | The next pull of the tag. Pin by digest if you need the exact image. |
| Dev image (this repo only) | none: follows main | `Publish dev image` workflow, after every successful base image publish, on every change to `.devcontainer/` on main, plus a weekly rebuild | Not a consumer layer. Workspaces for this repo pull `latest`. |
| Feature (deprecated) | `features/src/callum-tools/devcontainer-feature.json` | `Publish features` workflow | The next rebuild of a container pinned to `callum-tools:1` |

Semver for each: patch for wording fixes, minor for a new skill, template or capability,
major for a breaking change to an existing contract.

A plugin at an unchanged marketplace `ref` stays on that release. Changes merged to main
reach no consumer until a release is published and the consumer advances its pin.

Pinning rule: the plugin is installed from a release tag, never from main - the templates'
`.claude/settings.json` pins the `callum` marketplace `ref` (set by `release-bump.js`), and
the base image's default plugin is pinned to the release current at its build.

## How a change reaches a consumer repo

```
change in this repo ──PR──▶ main ──release──▶ tag / image / plugin version
                                                    │
         consumer repo ◀── npm update + callum-dev update   (templates, CLI)
                       ◀── refreshed marketplace ref + dev-init (skills, hooks)
                       ◀── image re-pull / rebuild            (environment)
```

Commit the updated `.claude/settings.json` from `callum-dev update`, then restart the
container or run `dev-init --plugins` in it to migrate the installation. See "Claude plugins"
in the agent-stack base's
[Workspace and repo](https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#workspace-and-repo) for
ref inheritance, marketplace migration, plugin restoration and project-install cleanup, and
[The default plugin](../images/base/README.md#the-default-plugin) for the base image's pin.

The flow also runs in reverse. `/update-dev <request>` in any consumer repo opens a PR here
with the motivating context. Shared behaviour is never patched in the consumer repo.

## What a consumer repo commits

`npx callum-dev init` writes all of these. See [`onboarding.md`](onboarding.md) for the
steps.

| File | Strategy on `update` | Contents |
|---|---|---|
| `CLAUDE.md` | 3-way merge | Synced: global agent rules, ephemeral-container rules. Repo owns: canonical commands, sub-agent isolation. |
| `.claude/settings.json` | key-path merge | Claude Code project settings; see the [settings reference](../templates/README.md#claudesettingsjson---claudesettingsjson) for contents, ownership and merge rules. |
| `.devcontainer/devcontainer.json` | 3-way merge | Repo owns: name, image or build, env, extra mounts. Synced: the four per-repo `/persist` volumes. |
| `.gitignore` | 3-way merge | Synced block on top, repo-owned block at the bottom (last match wins) |
| `treehouse.toml` | init only | Fully repo-owned |
| `.claude/factory-loop.json` | init only | Fully repo-owned: `gateCommands`, the factory loop's stop gate (lint, then test) |
| `.github/workflows/ci.yml` | init only | Fully repo-owned: the CI workflow, running the same lint and test commands |
| `.callum-dev/evidence-off` | repo-owned, optional | Marker (empty or a one-line reason): turns the UI evidence checks of `callum-dev check` and `dev-doctor` off for the repo; `update` never removes it |
| `.callum-dev.json` | rewritten | Stamp: applied template version, devcontainer kind |
| `.callum-dev/baseline/` | rewritten | Pristine copy of each template: the base of the 3-way merge |
| `package.json` devDependency | - | `@callum/dev-system` from `github:cbundy/dev-system#semver:0.x` |

dev-system is itself a consumer: it commits these files too, minus the devDependency. It
runs its own checkout's CLI (`node bin/callum-dev.js`), and each release's bump PR brings
its stamp up to date (`RELEASING.md`).

An init-only file is restored by `update` only if it was deleted and has a baseline; a template new
to a repo is reported, never created. `.github/pull_request_template.md`
is a retired template: `update` stops syncing it and leaves the repo's copy alone. no-mistakes is
removed: `update` deletes a leftover `.no-mistakes.yaml`, drops its seven allow entries from
`.claude/settings.json`, and reports a leftover `.no-mistakes/` folder without deleting it.

Never committed: `.claude/settings.local.json`. It holds powers that only the factory loop
in the main checkout gets (`gh pr merge` and its wrapper `fabriek-merge`, `gh pr edit`,
watchers). Treehouse worktrees start without it, so a worktree agent cannot merge.

The per-file split between synced and repo-owned content, including files without ownership
markers, is documented in [`templates/README.md`](../templates/README.md).
`update` uses `git merge-file`, keeps the repo's text when the template only rewords a
placeholder the repo filled or removes a repo-owned section the repo filled, leaves
every other conflict as markers and exits non-zero. A missing or edited baseline breaks the merge,
so the baseline is committed.

## Runtime map

Where to look inside a running container. Full detail is in the agent-stack base's
[README](https://github.com/cbundy/agent-stack/blob/main/images/base/README.md) (start-up,
logins, Remote Control, persistence) and, for the factory's parts, in
[`images/base/README.md`](../images/base/README.md).

**Start-up order**

| Runtime | Who runs `dev-init` | Who starts Claude |
|---|---|---|
| `docker run`, Kubernetes | `dev-entrypoint` (image `ENTRYPOINT`, under `tini`) | `dev-remote-control` (default `CMD`) |
| Coder | agent `startup_script` (Coder replaces the entrypoint) | `dev-remote-control --post-start`, started in the background |
| Desktop dev container | `postStartCommand` from image metadata | nobody by default (`DEV_REMOTE_CONTROL=0`) |

With `FABRIEK_ENGINE=opencode` the same commands start the factory on OpenCode instead
([how](../images/base/README.md#the-factory-on-opencode)).

**Paths**

| Path | What |
|---|---|
| `/persist/{claude,claude-auth,codex,gh,agentsview,events,dev-restart-self}` | Tool state, logins (a shared Claude login in `claude-auth`, where a runtime opts in), the factory event log and dev-restart-self's saved state. Directories added later reach existing volumes through `dev-init`. Mount layout depends on the runtime; see the [image persistence contract](../images/base/README.md#persistence-contract). |
| `/persist/opencode` | On the OpenCode engine only: OpenCode's settings, sessions and state, and the loop's own folder ([how](../images/base/README.md#the-factory-on-opencode)). |
| `/workspaces/<repo>` | The checkout (`DEV_WORKSPACE`). Cloned from `DEV_REPO_URL` on the first start. |
| `/run/secrets/dev-system/` | Secrets mounted read-only by the runtime, e.g. `agentsview-pg-url`, and per-repo evidence storage under `evidence/<owner>/<repo>/` ([setup](evidence-storage.md)) |
| `/shared` | Optional NAS share for files exchanged with the PC. Not for checkouts or state. |
| `/usr/local/bin/dev-*` | `dev-entrypoint`, `dev-init`, `dev-doctor`, `dev-login`, `dev-remote-control` |
| `/usr/local/share/callum-tools/` | Watcher and usage-check scripts used by the factory loop |

**Logs and sessions**

| Where | What |
|---|---|
| container log (`docker logs`, `kubectl logs`) | `dev-init` report, supervisor, login links (headless) |
| `/tmp/dev-remote-control.log` | Supervisor log on Coder |
| `/tmp/fabriek-start.log` | The same on the OpenCode engine |
| `/tmp/coder-startup-script.log` | Coder startup script |
| `/tmp/dev-login-page.log` | Login page |
| `/tmp/dev-agentsview-push.log`, `/persist/agentsview/pg-watch.log` | agentsview push |
| tmux `claude` | The Claude session: `tmux attach -t claude`, as `node` |
| tmux `login-claude`, `login-codex`, `login-gh` | Logins in progress |

**First commands when debugging:** `dev-doctor`, then `dev-login status`, then the logs
above. `dev-init` is safe to re-run. For its `--repo` and `--plugins` modes, see the
agent-stack base's
[Workspace and repo](https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#workspace-and-repo).

## Renamed from callum-flow

The plugin, the commands and the settings were renamed from `callum-flow` to `fabriek`
(dev-system#1357 to #1360):

| Old | New |
|---|---|
| plugin `callum-flow` (`callum-flow@callum`, `/callum-flow:<skill>`) | `fabriek` (`fabriek@callum`, `/fabriek:<skill>`) |
| commands `callum-flow-<x>` | `fabriek-<x>` |
| settings `CALLUM_FLOW_<X>` | `FABRIEK_<X>` |

Each old name still works as an alias for the 10-minor-release window: the image ships both command
names, the marketplace lists both plugin names (enable only one), and the image reads the old setting
names when the new one is unset. The aliases are removed in dev-system#1361. Until then the synced
settings keep the `callum-flow-*` allow entries beside the `fabriek-*` ones, `callum-dev update` drops a
leftover `callum-flow@callum` key, the devcontainer forwards the host variable as
`CALLUM_FLOW_TRUSTED_AUTHORS`, and Coder workspaces set both trust variables.

## Design rules

- Shared skills are generic and stateless. Repo-specific state lives at repo-local paths in
  the consumer (e.g. `.claude/orchestrator-memory.md`), never in the skill.
- Template customization follows the [per-file ownership rules](../templates/README.md).
  Differences between repos live in data the skills read, never in forked skill text.
- Shared behaviour changes here, gets released, and is pulled by consumers.
- The image holds no secrets and no checkout. Secrets come from the runtime at
  `/run/secrets/dev-system`. The checkout lives on a volume.
- Each layer is pinned on its own: plugin marketplace release-tag `ref`, image tag, npm semver range.

## Deprecated: callum-tools feature

Deprecated by cbundy/dev-system#89 in favour of the base image. The feature
(`ghcr.io/cbundy/dev-system/callum-tools`) and the `feature` devcontainer template get no
new capabilities. Repos pinned to `callum-tools:1` keep working. Move them with
`npx callum-dev update --devcontainer base-image`. The scripts in
`features/src/callum-tools/` (setup, codex model pin, watchers) are
still maintained, because the image builds from them. `test-features.yml` still tests them.

## GHCR visibility

The image and feature packages are public, the `dev` image included. They contain only
public tools and install scripts. A private package would need a `packages:read` token on every machine and CI job
that pulls it. Packages take this repo's visibility on first publish. If the repo is ever
made private, set each package's visibility by hand.

## Docker Hub credentials

Docker Hub rate-limits anonymous pulls, which the image workflows hit (the base and dev
image builds pull `moby/buildkit` and the Dockerfile frontend; the base image tests pull
`postgres:17` and `nginx:alpine`). `publish-base-image.yml`, `publish-dev-image.yml` and
`test-features.yml` therefore log in with the `DOCKERHUB_TOKEN` secret and the
`DOCKERHUB_USERNAME` setting (a repository variable, or a secret if no variable exists)
before their first pull, on pull requests too. When either is empty (fork and Dependabot
PRs, or a repo without them) the login step is skipped and pulls are anonymous; a rejected
login fails the job.
