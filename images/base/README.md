# dev-system base image

`ghcr.io/cbundy/dev-system/base` is the factory image: the agent-stack base image,
`ghcr.io/cbundy/agent-stack/base` (repo cbundy/agent-stack), plus everything the factory
needs. The factory is the fabriek system that builds issues on its own. The agent-stack base
is the general agent dev environment: Node LTS, the agent CLIs, the persistence contract and
the start-up that brings up Remote Control. This repo used to build both parts as one image.
Since cbundy/dev-system#1401 (epic cbundy/dev-system#1391) the general part is
cbundy/agent-stack's, and the Dockerfile here starts `FROM` it and adds only the factory.

`ghcr.io/cbundy/dev-system/base:2` keeps its name and tags and holds the same tools and commands,
so a repo that builds on it changes nothing. A repo that wants an agent environment and does not run the factory builds
on `ghcr.io/cbundy/agent-stack/base` instead. `ghcr.io/cbundy/dev-system/agent`, which this
repo published once, is no longer built.

In this README, and in the rest of this repo, "the base image" still means this image. The
image it is built on is always called "the agent-stack base".

It replaces the `callum-tools` Dev Container Feature, which is deprecated
(cbundy/dev-system#89): new environment work goes here or into cbundy/agent-stack, not into
the feature. The image still builds from the feature's scripts (`features/src/callum-tools/`)
rather than forking them, so those scripts stay maintained.

## What the agent-stack base supplies

Everything in this table is documented once, in the
[agent-stack base's README][agent-stack-readme], and not repeated here. The first column is
the section to read there; the last says what this image changes, with the section of this
README that describes it. The links go to `main`; the README of the release this image is
built on is at the git tag `v<AGENT_STACK_VERSION>` of cbundy/agent-stack (see
[The agent-stack base and the copies of its files](#the-agent-stack-base-and-the-copies-of-its-files)).

| Section of the agent-stack base's README | What it covers | What this image changes |
|---|---|---|
| [What the image owns][as-owns], [What the image does not own][as-not-owns] | The `node` user, the toolchain (Node LTS, Claude Code, codex, uv, gh, git, agentsview, the Coder CLI), the mount points and the split between image, consumer image and runtime | Adds `psql` and treehouse ([What this image adds](#what-this-image-adds)) |
| [Persistence contract][as-persistence] | The `/persist` directories, what is shared and what is per repo, a shared Claude login, Claude API-key mode, how each runtime mounts the volumes | Adds `/persist/events` ([Persistence contract](#persistence-contract)) |
| [Shared files (`/shared`)][as-shared] | The optional NAS mount for files exchanged with the PC | Nothing |
| [Workspace and repo][as-workspace] | The first-start clone of `DEV_REPO_URL`, `DEV_WORKSPACE`, and how `dev-init` installs Claude plugins (the default ones and the repo's) | Sets the default plugin ([The default plugin](#the-default-plugin)) |
| [Coder CLI][as-coder-cli] | The pinned `coder` CLI and its login | Nothing. The fabriek plugin's `forbid-coder-self` hook refuses `coder restart`, `coder stop` and `coder update` on the workspace a session runs in |
| [`dev-init`][as-dev-init] | The start-up steps, run on every container start | Adds the factory's steps ([`dev-init`](#dev-init)) |
| [`dev-doctor`][as-dev-doctor] | The health check | Adds the factory's checks ([`dev-doctor`](#dev-doctor)) |
| [`dev-version`][as-dev-version] | "Is this environment current?", the release stamp and the version snapshot | Its own release stamp, the fabriek plugin, treehouse and `psql` ([`dev-version`](#dev-version)) |
| [`dev-restart-self`][as-dev-restart-self] | A Coder workspace upgrading itself | Nothing |
| [`dev-prune-worktrees`][as-dev-prune-worktrees] | Removing stale Claude bridge worktrees | Nothing |
| [Entrypoint: Claude Code with Remote Control][as-entrypoint] | `dev-entrypoint`, `dev-remote-control`, resuming a conversation, restoring sessions after a restart, the first start on a headless runtime | On a stop, the worker heartbeat's final beat ([`dev-init`](#dev-init)); one more volume in the headless examples ([Persistence contract](#persistence-contract)) |
| [First-run logins][as-logins] | `dev-login`, the login page, the push notification | Nothing |
| [Extending the image][as-extending] | A consumer image and its `devcontainer.json`, and the drop-in folders through which an image built on it adds start-up steps, health checks, stop steps and persistence directories | Is itself built that way ([The factory's drop-ins](#the-factorys-drop-ins)); a fourth per-repo mount for its consumers ([Extending the image](#extending-the-image)) |
| [Central session history (agentsview)][as-agentsview] | The session push, and the runtime secrets directory (`/run/secrets/dev-system`, `DEV_SECRETS_DIR`) that holds its URL, set once per host | Nothing in the push. The factory's own secrets go in the same directory ([docs/factory-db.md](../../docs/factory-db.md), [docs/evidence-storage.md](../../docs/evidence-storage.md)), and the [worker heartbeat](#worker-heartbeat) and [`dev-query`](#dev-query) use the agentsview URL |
| [Raw transcript archive][as-transcripts] | The byte-for-byte push of session files | Nothing |
| [Hindsight memory][as-hindsight] | The Hindsight client, its hooks and MCP server | Nothing |
| [Telemetry (OpenTelemetry export)][as-telemetry] | The opt-in OTLP export of Claude Code and codex | Nothing |
| [Tags and versioning][as-tags] | The agent-stack base's own version, tags and weekly rebuild | This image has a version and tags of its own ([Tags and versioning](#tags-and-versioning)) |

The examples in the agent-stack base's README name `ghcr.io/cbundy/agent-stack/base:1`. They
work the same with `ghcr.io/cbundy/dev-system/base:2`.

## What this image adds

1. Two tools, installed at build time:

   | Tool | Installed via | Updates |
   |---|---|---|
   | psql | Debian's `postgresql-client` package | image rebuild |
   | treehouse | shared repo [`install-treehouse.sh`](../../features/src/callum-tools/install-treehouse.sh), as `node`, into `/home/node/.local/bin`; latest tag from GitHub's `releases/latest` redirect, without the REST API | image rebuild |

   The factory event push, the worker heartbeat, `dev-query` and the factory database tooling
   all talk to PostgreSQL with `psql`.
2. The factory's commands on `PATH` (`/usr/local/bin`): the `fabriek-*` commands and their
   `callum-flow-*` aliases (see
   [Factory commands](#factory-commands-fabriek--names-and-the-callum-flow--aliases)),
   [`dev-query`](#dev-query), and `factory-db-bootstrap` and `factory-db-migrate` (see
   [factory-db-bootstrap](#factory-db-bootstrap)).
3. The factory's loops and helpers in `/usr/local/share/dev-system/`, deliberately not on
   `PATH`: `factory-event-push-loop` and the old `event-push-loop` (see
   [Factory event log](#factory-event-log)); `heartbeat-loop`, `heartbeat-state` and
   `github-health.sh` (see [Worker heartbeat](#worker-heartbeat)); `factory-db.sh` and the
   factory database's migrations (`factory-db/migrations/`); the claim rule
   (`claim-events.sh`), the trusted authors rule (`trusted-authors.sh`), the event helpers
   (`factory-event-*.js`, `factory-source.js`, `evaluate-new-events.js`, `release-contents.js`,
   `factory-event-shapes.json`) and `fabriek-env.sh` / `fabriek-env.js`.
4. The callum-tools scripts in `/usr/local/share/callum-tools/` (below).
5. `/persist/events`, the factory event log's directory, added to the agent-stack base's
   persistence contract (see [Persistence contract](#persistence-contract)).
6. The fabriek plugin as the default Claude plugin (see
   [The default plugin](#the-default-plugin)).
7. Four drop-in files, through which the factory adds to the agent-stack base's start-up,
   health check, stop and persistence list (see
   [The factory's drop-ins](#the-factorys-drop-ins)).
8. A release stamp of its own, which also names the agent-stack base it was built on (see
   [Tags and versioning](#tags-and-versioning)).
9. The factory's second engine: the pinned OpenCode server, this commit's `plugins/` in
   `/opt/fabriek/plugins`, and what starts them (see
   [The factory on OpenCode](#the-factory-on-opencode)).

It keeps the agent-stack base's `ENTRYPOINT`, `CMD`, user, `/persist` contract and devcontainer
metadata.

The callum-tools watcher script (`queue-watch.sh`) and `check-pr-linkage.sh` (the read-only pre-merge issue-linkage check) are staged at
`/usr/local/share/callum-tools/`, the same path the feature uses. For direct use, the
watcher prints one event line and exits by default; with
`--stream` it keeps running and prints one line per change, for a harness that turns each
output line into an event (Claude Code's Monitor tool). The scripts' headers document both
modes.
The watcher's caller owns the arming and restart policy. A `sleep` killed from outside during a polling wait or a
queue confirmation delay is retried: each interruption prints exactly one stderr line,
`<script>: sleep interrupted (status <rc>), sleeping the remaining <N>s`, and nothing on stdout; the remaining wait is computed from a `date +%s` deadline, and only signal-terminated sleeps (status above 128) are retried.

`usage-check.sh`, staged beside it, prints the Claude plan's 5-hour and weekly usage as
one line (`five_hour=<pct> resets_at=<time> ... seven_day=<pct> ...`) for the orchestrator's
usage gate. It reads the claude.ai usage endpoint with the logged-in OAuth token, falls back
to a recent status line snapshot (its `--record` mode is a status line command), and prints
`usage=unavailable reason=...` when neither answers. It also logs the reading as a native `usage` event (`--to-data` prints the event's data for a line on stdin). It spends no model tokens and runs no
background process. With `FABRIEK_MODEL_AUTH=api-key`, or `DEV_CLAUDE_AUTH=api-key` (the Coder template's API-key login), it tries neither source and prints `usage=unavailable reason=subscription:api-key-mode auth=api-key`; the factory loop reads its own spend against a budget there instead. On a subscription the event names the login (`auth` `subscription`) and carries the loop's what-if dollar total for the month when the loop passes one (`CALLUM_USAGE_SPEND_USD`, `CALLUM_USAGE_SPEND_RESETS_AT`). Only the image ships it, not the deprecated feature.

## The agent-stack base and the copies of its files

`ARG AGENT_STACK_VERSION` in [`Dockerfile`](Dockerfile) is the one pin of the agent-stack
base. The image is built `FROM ghcr.io/cbundy/agent-stack/base:<that version>`, and the
container tests run the agent-stack base's own suite from the git tag `v<that version>` of
cbundy/agent-stack (see
[Building, testing and publishing](#building-testing-and-publishing)). The image tag is
mutable: cbundy/agent-stack rebuilds each released version weekly with fresh OS packages, and
a build of this image takes whatever that tag holds at the time.

`images/base/` also holds copies of the agent-stack base's scripts (`dev-init`, `dev-doctor`,
`dev-entrypoint`, `dev-version`, `plugins.sh`, `persist.sh` and the rest). The files are the
ones [`AGENT_STACK_FILES`](AGENT_STACK_FILES) names, and each is, byte for byte, the file of
the same name in cbundy/agent-stack's `images/base/` at the pinned release.

- **The image does not use the copies.** It gets those files from the agent-stack base image;
  the Dockerfile copies only the factory's files.
- **They are there for the factory's scripts and tests**, which read them from beside
  themselves in a checkout, and so that the tree of every release is whole
  (`tests/schema-compat.test.js`).
- **Never edit one here.** Change it in cbundy/agent-stack, release it there, then move this
  repo to that release (below).
- **`npm run lint` checks them.** It runs `sh scripts/agent-stack-sync.sh --check`, which
  fetches the pinned release and fails when a copy differs from it, is missing here, or is
  named in `AGENT_STACK_FILES` but not in the release. With no network it prints a note and
  passes; in CI (`AGENT_STACK_REQUIRE=1`) a release that cannot be fetched is a failure.

To move to a newer agent-stack base:

1. Raise `ARG AGENT_STACK_VERSION` in `images/base/Dockerfile`.
2. Run `sh scripts/agent-stack-sync.sh`. It copies every file `AGENT_STACK_FILES` names from
   the git tag `v<version>` of cbundy/agent-stack, and fails on a name the release no longer
   has: take that name out of the list. It copies only the names in the list, so a new file of
   the agent-stack base that the factory's scripts or tests need is added to it by hand.
3. If the release changed the groups of its container tests, bring `BASE_GROUPS` in
   `images/base/test/test.sh` and the matrix in `publish-base-image.yml` in step; `test.sh`
   refuses to run while they differ.
4. Release this image as usual (see
   [Building, testing and publishing](#building-testing-and-publishing)).

## Persistence contract

The contract is the agent-stack base's: all persistent tool state lives under `/persist`, each
directory exists in the image, owned `1000:1000` with mode `0700`, and each tool is pointed at
its directory by an environment variable (see [Persistence contract][as-persistence]). This
image adds one directory:

| Directory | Tool | How the tool finds it | What persists |
|---|---|---|---|
| `/persist/events` | fabriek-event | `CALLUM_EVENTS_DIR` | the factory event log (`<owner>__<repo>.jsonl`) and its push progress (`.pushed/`). Created by the image and by `dev-init`. On the desktop it has its own per-repo volume (`dev-system-${devcontainerId}-events`, from the base-image template; a devcontainer without it loses the log on rebuild, and `dev-init` and `dev-doctor` warn), and with one volume for all of `/persist` (Coder, Kubernetes) it persists. |

It joins the contract through the drop-in `persist-dirs.d/50-fabriek`
(`/persist/events CALLUM_EVENTS_DIR`), so `dev-init` creates it on a volume that predates it
and `dev-doctor` checks it, exactly as for the agent-stack base's own directories. The image
label lists it after them:
`dev.cbundy.persist=/persist/claude,/persist/claude-auth,/persist/codex,/persist/gh,/persist/agentsview,/persist/dev-restart-self,/persist/events`.

`/persist/events` is per repo (or per workspace), never shared with another repo. So where the
agent-stack base's README mounts three per-repo volumes (claude, codex, agentsview), this image
has four:

- **Docker (desktop)**: `dev-system-${devcontainerId}-events`, in the consumer's
  `devcontainer.json` beside the other three (see
  [Extending the image](#extending-the-image)).
- **Docker (headless: `docker run`, compose)**: one more per-project volume,
  `-v my-repo-events:/persist/events` (compose: `events:/persist/events`), beside the ones in
  the agent-stack base's [First start, headless][as-headless].
- **Kubernetes, Coder**: nothing to add. One volume holds all of `/persist`.

## The default plugin

The agent-stack base lists no default Claude plugin. This image lists one
(cbundy/dev-system#148):

| Setting | Value | Effect |
|---|---|---|
| `DEV_DEFAULT_PLUGINS` (environment) | `fabriek@callum=cbundy/dev-system#<latest release tag>` (pinned at image build) | The Claude plugins every workspace gets, with or without a repo: whitespace-separated `<plugin>@<marketplace>=<marketplace source>` entries, where the source is what `claude plugin marketplace add` takes (a GitHub `owner/repo`, optionally `#ref`, or a git URL). A per-repo image (`ENV DEV_DEFAULT_PLUGINS=...`) or the runtime's environment can change it; empty disables image defaults, while repo-enabled plugins still install. |
| `DEV_PLUGIN_REF` (build argument) | the tag of this repo's latest release, such as `v0.10.0` | The `#ref` in the default above. `publish-base-image.yml` resolves it and fails without one, so a published image never installs from main. The release stamp records it. Empty only in an ad-hoc local build, which then installs from the marketplace's default branch. |

`dev-init` installs `fabriek` from this repo's marketplace (`fabriek@callum`, added
from `cbundy/dev-system`; the plugin was named `callum-flow`, which stays a second marketplace name for the same plugin, and `dev-init` keeps exactly one of `fabriek@callum` and `callum-flow@callum` installed: a repo whose settings still enable or turn off `callum-flow@callum` keeps that name, otherwise it is replaced by `fabriek@callum`), so every workspace, with a repo or without, and onboarded or
not, has the dev-system skills (`onboard`, `update-dev`, `evaluate-sessions`,
`query-factory-data`, `factory-state`, `backlog-triage`, `dependency-chain`) and the plugin's hooks in its first Claude session, with no manual step.
It is the one plugin the image itself asks for. A per-repo image sets
`ENV DEV_DEFAULT_PLUGINS=` to opt out, or lists other plugins in the same format; the
runtime's environment overrides both.

How the install works is the agent-stack base's, under "Claude plugins" in
[Workspace and repo][as-workspace]: the pinning rule (a repo's committed settings ref wins when
it declares one), what happens when a pin moves, the time limit (`DEV_PLUGIN_INSTALL_TIMEOUT`),
`dev-init --plugins`, and the plugins a repo enables in its own `.claude/settings.json`. What
is particular to the factory:

- A default plugin set to `true` in `enabledPlugins` (as every onboarded repo does for
  `fabriek`) is installed once from the repo's declared marketplace source. Set to
  `false`, the repo opts out: `dev-init` does not ask for it, and a copy already installed
  stays.
- `DEV_DEFAULT_PLUGIN_REFS_WIN=1` is set by the Coder `orchestrator-loop` template
  (`default_plugin_refs_win`), so the template owns the plugin version there: the entry's
  `#ref` wins over the ref the repo declares, and `dev-doctor` fails on a missing default
  plugin or a marketplace installed at another ref.
- `DEV_CANDIDATE_PLUGIN_REF` is set by candidate Coder template versions, at run time. It is
  not the build argument `DEV_PLUGIN_REF`.
- A pin move installs again every user-scope plugin that came from the marketplace,
  hand-installed ones such as `factory-hud@callum` included.

## The factory's drop-ins

The agent-stack base's start-up, health check and stop know nothing of the factory. An image
built on it adds to them by putting files in four folders under
`/usr/local/share/dev-system/` (see
[Start-up steps and health checks of your own][as-dropins] for the mechanism). The factory is
the first user, with one file in each:

| File in the image | Source in this repo | Read by | What it adds |
|---|---|---|---|
| `init.d/50-fabriek.sh` | [`init.d/50-fabriek.sh`](init.d/50-fabriek.sh) | `dev-init` | The factory's start-up steps: schema migrate, event push, worker heartbeat (see [`dev-init`](#dev-init)) |
| `doctor.d/50-fabriek.sh` | [`doctor.d/50-fabriek.sh`](doctor.d/50-fabriek.sh) | `dev-doctor` | The factory's health checks (see [`dev-doctor`](#dev-doctor)) |
| `stop.d/50-fabriek` | [`stop.d/50-fabriek`](stop.d/50-fabriek) | `dev-entrypoint` | The worker heartbeat's final beat when the container stops |
| `persist-dirs.d/50-fabriek` | written by the [`Dockerfile`](Dockerfile) | `dev-init` and `dev-doctor` | `/persist/events` (see [Persistence contract](#persistence-contract)) |

## The factory on OpenCode

`FABRIEK_ENGINE` says what the factory in this container runs on. How to run one is in
[Run the factory with Docker](../../docs/run-with-docker.md), with every setting; this is how the image does it.

| `FABRIEK_ENGINE` | The image's default command |
|---|---|
| `claude-code`, or not set | `dev-remote-control`, as before: nothing in this section applies |
| `opencode` | [`fabriek-start`](fabriek-start) runs an OpenCode server with the factory's plugin in it |
| anything else | says so, starts no factory, and leaves the container up |

**`fabriek-start`** runs in the foreground. It writes what the factory needs into OpenCode's settings, starts the
server on 127.0.0.1, opens the main checkout in it (which loads the plugin), and logs whether the factory runs, or why
not: the plugin does not load, or its loop waits because another container runs the one of the same checkout. A server
that ends is started again, after a pause that grows from 5 seconds to 5 minutes, and `SIGTERM` stops it in good order.
A runtime that replaces the image's entrypoint runs `dev-init` and then `dev-remote-control --post-start`, for either
engine: `fabriek-start` then runs in the background, with its log in `/tmp/fabriek-start.log`.

**The agent-stack base's commands** know only Claude Code, so a small switch, [`fabriek-engine`](fabriek-engine), is
ahead of `dev-init`, `dev-doctor`, `dev-login` and `dev-remote-control` on the `PATH`. On Claude Code it runs them as
they are. On OpenCode they ask for no login but GitHub's and install no Claude plugin.

**The server and the plugin** are this image's own, both from the commit that it was built from, so they always match.
The plugin's own script fetches the server and holds it to its checksum. `FABRIEK_OPENCODE_PLUGIN` points at another
copy of the plugin, to try a change without an image.

**What it keeps** is in `/persist/opencode` (`FABRIEK_OPENCODE_DIR`): `config` with OpenCode's settings and the loop's
own folder, `data` with the sessions, and `state`. The server's password is in `config/service.json`: OpenCode makes it
once, and a new container has the same one. OpenCode finds the three through links in the home directory. The
directory is in the persistence contract for this engine alone, so a container on Claude Code reports nothing about
it.

**The model key** is the file `openrouter-api-key` in the workspace's own secrets
(`/run/secrets/dev-system-workspace`), else in the shared ones (`/run/secrets/dev-system`), or the variable
`OPENROUTER_API_KEY`. `fabriek-start` gives it to the server's process alone, and the plugin takes it out of the
environment of every command that an agent runs.

**`dev-doctor`** also checks, in [`doctor.d/60-opencode.sh`](doctor.d/60-opencode.sh): the model key, the budget, that
OpenCode has the pinned version, that its server answers with the factory's plugin active, with the plugin's own
error when it is not, and that the plugin runs the loop.

`opencode` in this image is a [wrapper](opencode) around the real one: with no arguments it opens the factory's
conversation.

## `dev-init`

`dev-init` is the agent-stack base's: it runs as `node` on every container start, is
idempotent, and always exits 0 (see [`dev-init`][as-dev-init] for its steps). It sources the
factory's start-up steps, `init.d/50-fabriek.sh`, once the repo is cloned and the agentsview
and transcript pushes have started, and before the Claude plugins are installed.
`dev-init --repo` and `dev-init --plugins` skip them. In order:

1. Runs `factory-db-migrate`, which brings the factory database's schema up to this image's
   version (cbundy/dev-system#888). Without the migrator's secret it does nothing. It is
   bounded by `DEV_FACTORY_DB_MIGRATE_TIMEOUT` (120s) and writes its outcome to
   `${DEV_FACTORY_DB_MIGRATE_STATUS:-/tmp/dev-factory-db-migrate.json}`; see
   [Automatic migrate at start-up](../../docs/factory-db.md#automatic-migrate-at-start-up).
2. With the factory database's writer secret (`factory-db-writer-url` or
   `FACTORY_DB_WRITER_URL`) and `psql`, starts `factory-event-push-loop`
   (log: `/tmp/dev-factory-event-push.log`); an unreadable secret gets a `WARNING`, and so
   does an events directory that is not writable. See
   [Factory event log](#factory-event-log).
3. With the agentsview URL or the factory database's writer URL, and `psql`, starts the
   [worker heartbeat](#worker-heartbeat) (log: `/tmp/dev-heartbeat.log`).

Two of the agent-stack base's own steps do more in this image: the persistence step also
creates `/persist/events` (see [Persistence contract](#persistence-contract)), and the plugin
step installs `fabriek` (see [The default plugin](#the-default-plugin)).

When the container stops, `dev-entrypoint` runs `stop.d/50-fabriek` once the command has
exited: `heartbeat-loop --final`, the worker heartbeat's final beat, bounded by 10s, with its
output on stderr. Coder and a desktop dev container replace the entrypoint, so it does not run
there (see [Worker heartbeat](#worker-heartbeat) for what does).

## `dev-doctor`

`dev-doctor` is the agent-stack base's: one line per check, `OK` or `FAIL` with a `fix:` hint,
`WARN` and `INFO` lines that never fail, and exit 1 if any check fails (see
[`dev-doctor`][as-dev-doctor] for its own checks). It sources the factory's checks,
`doctor.d/50-fabriek.sh`, after its agentsview and transcript checks. In order:

- treehouse is on `PATH`;
- the factory database, for each of the writer and reader URLs (`factory-db-writer-url`,
  `factory-db-reader-url` in `DEV_WORKSPACE_SECRETS_DIR` (`/run/secrets/dev-system-workspace`, this workspace only) first, then `DEV_SECRETS_DIR`, or `FACTORY_DB_WRITER_URL` / `FACTORY_DB_READER_URL`; never the
  agentsview URL): a `WARN` naming both files when none is configured; a `FAIL` when a file is empty or
  unreadable, the server cannot be reached (psql's last line, masked), the role is not the `_writer` /
  `_reader` role or can create in schema `factory`, `factory.schema_migrations` is missing, or the schema
  version is behind (the loop migrates at its next start, or run `factory-db-migrate --strict` / `factory-db-bootstrap --migrate` with the migrator URL; no admin URL) or ahead of the image's; otherwise `OK` with the database,
  role and version. See [docs/factory-db.md](../../docs/factory-db.md);
- evidence storage, from `fabriek-evidence-upload --check` in the workspace checkout: `OK` with the
  credential source and container; a `WARN` naming docs/evidence-storage.md when the repo has none; a
  `FAIL` with the tool's message when the setup breaks the per-repo boundary (account SAS, wrong scope,
  a missing file). One `INFO` line when there is no checkout with an origin remote;
- UI capture, in the workspace checkout when it has `.claude/factory-loop.json` and CLAUDE.md does not say
  `n/a - no UI`: `OK UI capture: ...` when `uiCapture` is a command (with its npm script defined) or `none`;
  a `FAIL` with a `fix:` hint when it is unset or wrong. A `.callum-dev/evidence-off` file in the checkout
  turns off both this line and the evidence storage line, leaving one `INFO` line. Same rules as `callum-dev check`;
- event push status (see [Factory event log](#factory-event-log)), the new event log's
  counts, set-aside lines and push loop, and
  [worker heartbeat status](#worker-heartbeat);
- the trusted authors (see "Trusted authors" in [Factory event log](#factory-event-log)):
  `OK` with the count when `FABRIEK_TRUSTED_AUTHORS` (or the older
  `CALLUM_FLOW_TRUSTED_AUTHORS`) is set and well formed, the effective list in token mode, and
  a `FAIL` with the fix when it is unset or malformed.

Some of the agent-stack base's own checks cover the factory's parts too: `/persist/events`
among the `/persist` directories, `fabriek` among the default plugins, and this image in the
`STALE` base image check.

## `dev-version`

`dev-version` is the agent-stack base's: one line per component,
`dev-version: OK|STALE|UNKNOWN <component> running=<x> latest=<y>`, exit 1 if any line is
`STALE` (see [`dev-version`][as-dev-version] for the rules, `--json`, `--local`, `--snapshot`
and the stamp a per-repo image layer writes under `image-release.d/`). In this image:

- the base image line is this image. The stamp at `/usr/local/share/dev-system/image-release`
  names `ghcr.io/cbundy/dev-system/base` (see [Tags and versioning](#tags-and-versioning)), so
  the line compares this image's `REVISION` with the newest
  `ghcr.io/cbundy/dev-system/base:<major>` published on GHCR. `STALE` when they differ: run
  `dev-restart-self` or rebuild the container. The agent-stack base has no line of its own;
- fabriek (or `callum-flow`, where a repo keeps that name), per scope, against the release the
  image pins in `DEV_DEFAULT_PLUGINS`
  (`STALE` when installed below it) and the latest release of the plugin's repo. The fix
  is `dev-init --plugins`; if the repo explicitly pins an older ref, update that ref in
  `.claude/settings.json` first. A pin behind the latest release is noted on the base image
  line, since a newer image fixes it;
- treehouse (unpinned, refreshed by the weekly rebuild) against its latest release on GitHub:
  `STALE` when upstream is newer, like claude and codex;
- `dev-version --json` adds a running-only entry for `psql` (`latest` null), beside the
  agent-stack base's `gh`, `node`, `jq` and `tmux`;
- `plugin_version` in `dev-version --snapshot` is the user-scope fabriek version, else the
  user-scope callum-flow version.

**A missing base-image tool means the container is stale.** If `dev-query`, `psql`,
`dev-version` or another tool this README documents is "command not found" (or
`/usr/local/share/dev-system/image-release`, `event-push-loop` or `factory-event-push-loop` is missing),
the container's image is older than the base image that ships it. Rebuild the container
(`dev-restart-self`, or Rebuild Container in a desktop dev container); do not install the
tool by hand, because the install is lost on the next rebuild and hides the real problem.
(`event-push-loop`, `factory-event-push-loop`, `heartbeat-loop` and `heartbeat-state` are deliberately not on PATH; run them by
their path under `/usr/local/share/dev-system/`.)

The fabriek plugin reaches containers whose image is too old to warn about itself, so it
carries two hooks (`hooks/stale-image.sh`), both silent outside a base-image container (no
`/usr/local/share/dev-system/`), when everything is current, offline and without `jq`:

- `SessionStart` (`startup`, `resume`): adds context to the session, naming each missing
  item, when a tool or file the plugin expects from the image is missing (`psql`,
  `dev-version`, `dev-query`, `image-release`, `event-push-loop`); otherwise
  when `dev-version` (hard 5 second limit) reports a `STALE` base image or image layer, quoting
  those lines. Tool and plugin drift is never surfaced. Both name the rebuild fix.
- `PostToolUseFailure` (`Bash`): after exit 127 with `<tool>: command not found` for one of
  those tools or `event-push-loop`, adds the likely cause and the fix, so it still reaches an agent
  whose session-start context was compacted away.

## Extending the image

A repo that runs the factory and needs system tools has its own Dockerfile that adds them, on
this image as before:

```dockerfile
FROM ghcr.io/cbundy/dev-system/base:2

USER root
RUN apt-get update \
  && apt-get install -y --no-install-recommends graphviz \
  && rm -rf /var/lib/apt/lists/*
USER node
```

The rules for a consumer image are the agent-stack base's (see
[Extending the image][as-extending]): switch back to `USER node`, keep tool binaries out of
`/persist`, add no `VOLUME`, leave `ENTRYPOINT` alone, and copy the image's
`devcontainer.metadata` entries if you set that label yourself. That section also covers uv for
a Python repo, what `${devcontainerId}` is, and `updateRemoteUserUID`. What differs for this
image:

- **`psql` is already in the image.** A repo needs its own Dockerfile only for other tools.
- **Four per-repo mounts, not three.** On the desktop, a thin
  `.devcontainer/devcontainer.json` with the per-repo state volumes is
  enough. `npx callum-dev init` writes one (the `base-image` devcontainer, the default) and
  `callum-dev update` keeps its mounts in step; a repo on the feature-based template moves
  with `npx callum-dev update --devcontainer base-image` (see `templates/README.md`). By hand,
  it is:

  ```jsonc
  {
    "name": "my-repo",
    "build": { "dockerfile": "Dockerfile" },
    // or, with no repo-specific tools: "image": "ghcr.io/cbundy/dev-system/base:2"
    "mounts": [
      // Per-repo tool state. Keep these four as they are: ${devcontainerId} is
      // stable for this workspace folder and config file, and unique to them.
      { "type": "volume", "source": "dev-system-${devcontainerId}-claude", "target": "/persist/claude" },
      { "type": "volume", "source": "dev-system-${devcontainerId}-codex", "target": "/persist/codex" },
      { "type": "volume", "source": "dev-system-${devcontainerId}-agentsview", "target": "/persist/agentsview" },
      { "type": "volume", "source": "dev-system-${devcontainerId}-events", "target": "/persist/events" }
    ]
  }
  ```

  To delete a repo's state, remove its four volumes once its container is gone.
- **Evidence storage.** The shared `dev-system-secrets` volume (`/run/secrets/dev-system`,
  read-only, from the image metadata) also holds each repo's evidence storage credentials, in
  its `evidence/<owner>/<repo>/` folder ([setup](../../docs/evidence-storage.md)).
- **The default plugin.** `ENV DEV_DEFAULT_PLUGINS=` opts a consumer image out of `fabriek`
  (see [The default plugin](#the-default-plugin)).
- **Drop-ins of your own.** A consumer image adds start-up steps and health checks the way the
  factory does (see [The factory's drop-ins](#the-factorys-drop-ins)). Name a file to sort
  after `50-fabriek` (`60-my-repo.sh`) when it needs the factory's steps to have run.

### Moving from 1.x

Image 1.x's metadata mounted the shared `dev-system-claude`, `-codex`, `-no-mistakes` and
`-agentsview` volumes into every repo. 2.0 drops them:

1. Add the four per-repo mounts above to each repo's `devcontainer.json` and move it to
   `base:2`. A repo scaffolded by `callum-dev` gets both from
   `npx callum-dev update --devcontainer base-image`.
2. Rebuild. The new volumes start empty, so log Claude and codex in once in each repo.
   gh keeps its login (`dev-system-gh` is unchanged).
3. The old volumes are left in place. Delete them by hand once you no longer need them:
   `docker volume rm dev-system-claude dev-system-codex dev-system-no-mistakes dev-system-agentsview`.

## Factory commands: fabriek-* names and the callum-flow-* aliases

Every factory command is installed under its fabriek name: `fabriek-capture`, `fabriek-claim`,
`fabriek-designer-route`, `fabriek-dual-write-check`, `fabriek-evaluate`, `fabriek-event`,
`fabriek-evidence-upload`, `fabriek-factory-state`, `fabriek-implementer-route`, `fabriek-issue-read`,
`fabriek-merge`, `fabriek-merge-guard`, `fabriek-milestone`, `fabriek-patch-id`, `fabriek-released`,
`fabriek-rollout`, `fabriek-sweep` and `fabriek-test-weakening`. Each old `callum-flow-<x>` name stays as an
alias for the next 10 minor releases: a few lines of `sh` that run the `fabriek-<x>` beside them, with the
same arguments, exit code, output and error text, so older loops and consumers keep working. Usage text and
error prefixes name the fabriek command. The alias-removal change deletes the aliases.

Settings follow the same window. Every command and helper reads `FABRIEK_<X>` first and falls back to the
old `CALLUM_FLOW_<X>`; `FABRIEK_<X>` wins when both are set (an empty `FABRIEK_<X>` counts as set). The
fallback is one helper, `fabriek-env.sh` for shell and `fabriek-env.js` for node, found beside the command
or in `FABRIEK_SHARE_DIR` (else `CALLUM_FLOW_SHARE_DIR`, else `/usr/local/share/dev-system`).
`FABRIEK_TRUSTED_AUTHORS` is the setting `CALLUM_FLOW_TRUSTED_AUTHORS` was; templates and the Coder template
still provide the old name, which keeps working. The claim comment's hidden marker stays
`<!-- callum-flow-claim -->` (`fabriek-claim` writes it); the claim readers in `fabriek-claim` and
`fabriek-sweep` accept `<!-- fabriek-claim -->` too. `dev-version` takes `plugin_version` from a `fabriek@...`
plugin, else from `callum-flow@...`.

## Factory event log

`fabriek-event <state> --issue N ...` records one event per lifecycle transition
(`ready claimed ... closed ... test_weakened ... usage superseded renewed rebased_behind loop
transition reviewed intervention prompt_denied prompt_waiting`;
`renewed` is a claim heartbeat and housekeeping only; `superseded` is run-scoped, needs `--run`
and neither ends an issue nor releases a claim; `loop` is the factory loop's own bookkeeping,
needs a `kind=.. key=.. status=..` note, takes `--issue` optionally and is never a stage or
progress; the factory loop v2's `transition` (an issue's state changed: its note needs `life=`,
`seq=`, `from=` and `to=`, and carries the loop's record), `reviewed` (one review result: `verdict=`
and `round=`) and `intervention` (someone had to step in: `who=person|loop` and `cause=`;
`--issue` optional) carry their fields as `key=value` tokens in the note, percent-encoded, and
`reviewed` and `intervention` are never a stage or progress. `prompt_denied` and `prompt_waiting` are
the factory loop companion's (a loop agent's call refused, or waiting, on a prompt nobody answers):
`--issue` required, never a stage, progress or final. The current companion writes the native types
(`--type`, `--data`); the states are kept for older companions and the history, with a `key=value`
note and no token required. A rescue the loop cannot see is
recorded by hand: `fabriek-event --type intervention --issue N --regime manual --data
'{"who":"person","cause":"rescue","life":null,"fact":null,"pr":null,"detail":"what was done"}'`. See [docs/metrics.md](../../docs/metrics.md) for `rebased_behind`,
`loop` and v2 semantics; `fabriek-event` with no arguments lists the vocabulary)).
It builds the old-format line, translates it and appends only the new event to
`/persist/events/factory/<owner>__<repo>.jsonl`. The old log `/persist/events/<owner>__<repo>.jsonl` and
`factory.events` get no new lines (#1143). It needs no network and never fails its caller: a state the
translator skips writes nothing, and a miss, a missing `node` or translator, or a crashing translator writes
nothing and prints one `fabriek-event: warning:` line. Starting `node` makes a write take about 45 ms measured (about 10 ms before). The watchers (`queue-watch.sh`, `usage-check.sh`)
and the callum-flow skills call it (`queue-watch.sh` still uses the old-state form with `--if-changed`, which has no native form; the other tools below write natively); the device is `DEV_MACHINE_NAME`, else the hostname.
A re-armed queue watcher's first sight of a queued issue (one it did not see change) is logged with
`--if-changed`, which translates first and skips an event with the same `type` and `data` as the issue's newest one in the
new log (`loop_entry` and `loop_passes` skipped; `--branch` does not narrow it), so a restart never replays old events and a
ready issue whose title, labels or parent changed is logged again; transitions a watcher observes are always logged.
`fabriek-event --path [--repo O/N]` prints the old log's path (kept for older callers; it gets no new lines) and writes nothing; `--new-path` prints
the new log's path (an older image answers it with exit 2, which makes it the capability probe). The translator is
found next to the script, else in `${DEV_SYSTEM_SHARE:-/usr/local/share/dev-system}`.
`--type` takes `--regime R` (else `FACTORY_REGIME`; the flag wins and an empty value counts as unset): the envelope's `regime`
(`factory_loop_v2`, `testbed` or `manual`; null when unset, never guessed). A value outside that list is written as given with
one `fabriek-event: warning: unknown regime` line. The old-state form takes no flag but passes `FACTORY_REGIME` on.
`--new-only` is a no-op kept for older callers (the old-state mode writes the new log only), allowed with `--if-changed`; `--new-only --new-path` is the capability probe (an older image exits 2). Removing `--new-only` and `--path` is #656.
`--data '<json object>'` (old-state mode, also with `--new-only` and `--if-changed`) merges extra fields into the new event's payload: `ready` and `claimed` take the issue's `title` (at most 256 characters), `labels` and `parent` (the parent's number when it is in the same repo, else null). It exits 2 with nothing written when the value is not a JSON object, and a key the translated type does not accept is a translator miss (nothing written, one warning, exit 0). An older image answers `--data` with exit 2; `queue-watch.sh` then logs the event again without it. `fabriek-claim` writes `claimed` natively, with its facts in `--data` and no retry. Read an issue's newest title from the newest `ready` or `claimed` event with a non-null `title`.

Every event also says which versions produced it: `base_image`, `dev_image`, `template_version` and
`plugin_version` (meanings as in `dev-version --json`), read from the snapshot `dev-init` keeps at
`${DEV_VERSIONS_FILE:-/tmp/dev-versions.json}`; they are null when the snapshot is missing or unreadable, and the
event's old-format line `v` is 2. After the append it touches `/persist/events/.wake`, which wakes `factory-event-push-loop`.

`fabriek-evaluate --repo <owner/name> --since <ISO> [--until <ISO>] [--format json|markdown]
[--projects-dir <dir>]... [--events <file>] [--ready-times <file>]
[--source old|new|shadow] [--new-events <file>] [--regime <value>]`
prints the offline numbers behind an agent-session evaluation (throughput, lead time, first-pass
rate, reviewer false positives, adjudicator agreement, tests deleted or weakened by auto-fixes, token spend by role and model, wasted
wakes, and for a two-device trial per-device merges and claims, double claims,
lost races, stuck issues and the waiting split; the factory loop v2's interventions, untouched merges,
judgement calls, claim completion, and review and fix rounds; definitions in `docs/metrics.md`). It only reads and makes no network calls,
so it is in the synced allow list. Inputs: Claude transcripts under
`${CLAUDE_CONFIG_DIR:-~/.claude}/projects/` (the project directories of this checkout and its
`.treehouse` worktrees; override with `--projects-dir`, repeatable), the event log
`${CALLUM_EVENTS_DIR:-/persist/events}/<owner>__<repo>.jsonl` (`--events` takes any
`factory.events` export as JSON lines); `window.scope` says which scope each source covers.
A missing source
makes the affected metrics `n/a` with the reason listed under `sources`. `--ready-times` takes a JSON object of issue to the ISO times it was labeled `ready`
(the skill collects them with `gh api` timelines) so the claim wait is measured offline. Exit 2 is bad arguments, 1 a source that exists but cannot be read.
`--source` (else `FABRIEK_EVALUATE_SOURCE`, else `new`; `old` is the way back) picks the event store, as in
[`docs/factory-events/replay.md`](../../docs/factory-events/replay.md#source-switch): `old` reads the old log
(`--events`); `new` reads the new events, from `${CALLUM_EVENTS_DIR:-/persist/events}/factory/<owner>__<repo>.jsonl` or,
with `--new-events`, a file of `factory.event_log` rows; `shadow` prints the `old` report and appends how the `new` one
differed to `factory/.shadow/evaluate.jsonl` (skipped when `--events` is given without `--new-events`). The tool finds
`factory-source.js` and `evaluate-new-events.js` beside itself, else under `$DEV_SYSTEM_SHARE`. Metrics that need a
v1-only event read `n/a` under `new` ([`docs/metrics.md`](../../docs/metrics.md#reading-the-new-events)).

`fabriek-factory-state [--repo <owner/name>]... [--at <ISO time>] [--format text|json] [--rule <state>=<minutes>]... [--github on|off]`
answers "what is the factory doing right now?": per repo, each live issue with its state (queued, designing,
building, reviewing, fixing, merge-queue, parked, waiting, closed), time in
state, holder device, PR, stuck flag, the claim's lease (`until`, `lapsed`) and the transition's step, attempt and
life; the stuck items with the state that tripped; and the event counts per repo and device. It is read-only. It
reads only the factory database, through `dev-query --factory`: the `factory.issue_state_at` view function and
`factory.stuck_rules` (migration 0033), the per-repo counts and the queue snapshot from `factory.event_log`.
It reads GitHub (open or closed, labels, claim comment) through `fabriek-issue-read`, so a past `--at` is
exact for the database but not for GitHub; `--github off` skips it. The states, stuck rules (the per-state
thresholds of the view, `--rule` to override) and flags are defined in
[`docs/factory-state.md`](../../docs/factory-state.md). An unreadable GitHub shows as `n/a` with the reason. Exit 2 is bad
arguments, 1 when the factory database cannot be read or has no migration 0033. The `factory-state` skill runs it
and adds a short narrative. It is in the synced allow list.

`fabriek-merge-guard <pr> --patch <id>` checks a PR is safe to merge (author, rollout, linkage, CI checks,
patch, base, mergeable) and prints `GUARD <name> FAIL <reason> class=<class>` per failed guard. Checking is read-only;
the command is in the synced allow list. `--patch` is its only mode: without it, or with `--run` or `--update-behind`, it exits 2 with one usage line.
The `checks` guard also reads the head's workflow runs (`gh api repos/{owner}/{repo}/actions/runs?head_sha=<head>`), because a run whose jobs have no check yet (queued on a `concurrency` group) is in no `gh pr checks` list: the latest run per workflow and event must be completed with success, skipped or neutral, else `GUARD checks FAIL workflow <name>=<pending|fail|cancel>`; a failed or unparseable read, or a list shorter than `total_count`, fails with class `read`. Without `--expect` it derives the linkage (`merge` means closing, `run-it` and `keep-open` mean refs) from the issue's `## Rollout` through `fabriek-rollout`, and fails the `rollout` guard on a conflict or a failed derivation; an `--expect` that contradicts it fails too. `fabriek-merge <pr> --patch <id>` runs it, squash-merges with
`--match-head-commit` on the verified sha and logs `merged` with the PR's size (`files`, `file_lines`, `additions`, `deletions` from `gh pr view <pr> --json files,additions,deletions,mergedAt`, read after the merge; null with a warning when the read fails) and `merged_at` (GitHub's `mergedAt`; null when missing) and `title: null`; it is allowed only in the main
checkout's `settings.local.json`. `--method` or `FABRIEK_MERGE_METHOD` overrides squash. The `mergeable` guard re-reads an
unknown mergeability `FABRIEK_MERGEABLE_TRIES` times (default 5), `FABRIEK_MERGEABLE_SLEEP`
seconds apart (default 2). If `gh pr merge` refuses, `fabriek-merge` says whether the head
moved since the check or GitHub's branch rules refused, and logs no event.

`--patch` is the factory loop's mode (v2,
[`docs/factory-loop/v2/SPEC.md`](../../docs/factory-loop/v2/SPEC.md) 9.4), and `fabriek-merge <pr> --patch <id>`
passes it through. It checks only facts the loop owns, with a `patch` guard that the PR head's patch id is
`<id>`, the one the loop's reviewer approved. Every FAIL line ends with ` class=<class>`, so the loop
acts on the class and never on the reason's words: `behind` (the loop updates the head), `conflict`
(a fixer), `checks` (failed or pending checks), `patch` (back to review), `linkage` (the loop writes
the PR body again), `read` (a fact the guard could not read, verify, derive or compute; GitHub's
`BLOCKED` too) and `policy` (only the owner can change it: an untrusted author, another base, a draft,
a branch with no issue). The loop also passes
`--issue <N>`, its record's issue, so the guard never reads the issue from the branch name.

`--patch <id> --tested-tree <sha>` is the merge train's check (v2 SPEC 9.4); `<sha>` is 40 lowercase hex, it needs
`--patch` and is refused with `--update-behind`. It adds a `tree` guard: the guard fetches origin's base and the PR head
and passes only when `git merge-tree --write-tree origin/<base> <head>` gives exactly `<sha>`, the tree CI passed on a
train branch. A conflict or another tree prints `GUARD tree FAIL <reason> class=behind`, a failed fetch or read
`class=read`. With the option a `BEHIND` merge state is no FAIL (the tree guard stands in for it); draft, conflicting,
blocked and every other guard are unchanged. `fabriek-merge` passes `--tested-tree` to the guard and takes
`--train-dropped <reason>` (`head-moved`, `outside-merge`, `conflict`, `train-red`, `left-queue`, `tree-mismatch` or
`refused`), which it keeps from the guard; the two are exclusive. The `merged` event then carries `train` (`rode`,
`dropped` or null), `train_reason`, `tested_tree` and `tree_matched` (whether the merge commit's tree, read with
`gh pr view <pr> --json mergeCommit` and git, equals the tested tree; null with a warning when it does not read).

`fabriek-patch-id <branch|sha> <base>` prints a head's patch identity: the first field of
`git diff -U0 <merge base of origin/<base> and the head> <head> | git patch-id --stable`, with no
colour, external diff, textconv or rename detection, and full object ids. With no context lines, a
clean merge of the base into the head (`gh pr update-branch`) keeps it, and any change to the PR's own
lines changes it. It fetches `origin/<base>` and the head (a branch from origin, a sha by its id) into
the remote-tracking refs and never touches a working tree or HEAD. A head that changes nothing against
the base (main already has its change) has the zero id (`--stable` adds up one hash per file). Exit 1
when it cannot be computed (a fetch failed, no merge base), 2 on bad usage. The loop's `prs` source and
the guard's `patch` check both run it (override: `FABRIEK_PATCH_ID_BIN`).

The guard also runs `fabriek-test-weakening --base origin/<pr base> --head <pr head>`, which
scans every non-merge commit of the PR for removed assertions, added `--warn-only` / `|| true` /
skip / `.only` tokens and commented-out assertions in test files (judged per file; moved lines do
not count). Each commit it cannot see restored prints an advisory `GUARD test-weakening WARN <sha7>
files=<f> kinds=<k> - ...` line with exit 0 (a detector error is a WARN too); the
orchestrator sends each one to the adjudicator before merging. After a successful merge
`fabriek-merge` logs one `test_weakened` event per flagged commit, restored ones included
(`fabriek-event --type test_weakened --data`; `docs/metrics.md`). Override the detector with `FABRIEK_WEAKENING_BIN`; `FABRIEK_TEST_PATHS`
adds an ERE of extra test paths.
After the merge and the `merged` event (`fabriek-event --type merged --data`; it needs an issue, so with none known the merge still succeeds, a warning says so and no `merged` event is written), `fabriek-merge` runs `fabriek-milestone tag <pr>`
(override: `FABRIEK_MILESTONE_BIN`); a failure only prints a warning and the merge still exits 0,
because the merge has already happened; a missed item can be moved by hand with `fabriek-milestone plan`.
For an epic-base merge, follow any manual issue-closure instruction printed on success.

`fabriek-milestone` manages release milestone metadata; `fabriek-merge` handles merge-time tagging.

`fabriek-released <tag> [--repo O/N] [--source loop|workflow|manual] [--dry-run | --attach]` and
`fabriek-released --collect [--repo O/N]...` write the `released`
factory event for one release tag. It reads GitHub only through `gh api` (the tag's commit, the `v*` tags,
the compare with the previous final tag, each PR's body and closing issues, and the GitHub Release for the
headlines; no Release gives empty headlines), builds the payload with `release-contents.js` (the one rule
for what a release carried, shipped in `/usr/local/share/dev-system/`) and writes it with
`fabriek-event --type released` (override: `FABRIEK_EVENT_BIN`). A tag whose `released` event is
already in the factory log is skipped on stderr with its event id (exit 0). `--dry-run` prints the payload
and writes nothing. Exit 0 written or skipped, 1 a GitHub read or the event tool failed (nothing written),
2 usage error. The factory loop calls it on each new release tag of a repo with a Next release milestone
(`--source loop` for a release its own release task cut, else `workflow`).

For a repo that cuts releases from its own workflow, `--attach` is the CI half: it builds the same payload and
uploads `{"type":"released","type_version":1,"data":<payload>}` to the tag's GitHub Release as the asset
`factory-released.json` (`gh release upload --clobber`, so a re-run replaces it; it writes no local event and
needs no events dir; no Release for the tag is exit 1). The composite action
`cbundy/dev-system/.github/actions/released-event@vX.Y.Z` (`tag`, `source` default `workflow`; the caller sets
`GH_TOKEN` with `contents: write`) runs it as one step after the step that creates the Release. `--collect` is the
device half: for each watched repo it reads the newest 20 releases (drafts skipped) and writes the `released`
event of each valid asset whose tag the local log does not hold, with one stderr line per release
(`collect <repo> <tag>: collect | skip already-logged | skip unknown-version | refuse (reason)`). An asset with a
`type_version` this image's shapes lack is skipped, not written, so a newer image collects it later. Watched repos
are the `--repo` flags, else `FACTORY_RELEASE_REPOS` (comma or space separated `owner/name`) plus the repos the
device's own factory logs name. `factory-event-push-loop` runs it (below).
For planning and readiness decisions, see the judge skill (`plugins/factory-loop/skills/judge/SKILL.md`) or [RELEASING.md](../../RELEASING.md).
The contract lives in its header: milestones are titled exactly `Next release` and `Later`, looked up by
exact title among open milestones only, and the Next release description carries one line
`Expected: <patch|minor|major> - <reason>`. A repo with no open `Next release` milestone is not opted in:
every subcommand then does nothing and exits 0. `plan <issue|pr> next|later` moves an item, `show
[next|later]` lists each milestone's open and closed items (`#<n> <open|closed> <issue|pr> <title>`) plus
the `Expected:` line, `expect patch|minor|major "<reason>"` sets that line, and `tag <pr>` is the merge-time
rule: the PR and every issue it closes (not keep-open ones) move to Next release when they have no
milestone or are in Later; an item in another milestone is left alone with a warning, and a PR not based
on the default branch is not tagged. It writes issue metadata, so, like `fabriek-claim`, it is in the
synced allow list.

`fabriek-rollout <issue>` prints `ROLLOUT <merge|run-it|keep-open> source=<brief|body>`: the
`## Rollout` value of the issue's latest `## Design brief` comment, else (no brief, or an empty
Rollout) `run-it` if the issue body has a `## Run it` heading and `merge` otherwise. A brief that
says `merge` over a body with a `## Run it` heading prints `ROLLOUT conflict ...` and exits 1
(exit 2 on bad arguments). It only reads, so it is in the synced allow list.

Trusted authors (cbundy/dev-system#307). Issue, PR and comment text can be written by anyone, so
`fabriek-issue-read` is the filtered way to read it. An item is trusted only when its
`user.login` (case-insensitive) and numeric `user.id` both match an entry of
`FABRIEK_TRUSTED_AUTHORS`, comma-separated `login:numeric_id` entries such as
`cbundy:13131067` (`gh api users/<login> --jq .id`); the display name is never consulted. The
image bakes no list: the variable is the only source. The Coder template sets it from its
`trusted_authors` variable, the base-image devcontainer template forwards it from the host, and
`dev-doctor` FAILs when it is unset or malformed. Unset or malformed, the reader refuses every
read with an error naming the variable. Modes: `<issue> [--comments]` (title and body only if the
author is trusted, else exit 3 with `untrusted author`; comments are filtered and end with
`stripped: N`; it also lists the issue's `blocked by` and `blocks` dependencies between `title:` and
`body:`, and `--json` adds `blocked_by` and `blocking` arrays, each entry `{number, repo, state,
labels, title?}` with the title kept only for a trusted author, an untrusted one counted in
`stripped`), `--comment <id|url>`, `--list [--label L] [--state S]`, `--pr <N> [--comments]`
(conversation comments, review comments and reviews), `--timeline <issue>`, and `--json` for a
stable object with a `stripped` count. It fails closed on any API, pagination or JSON problem
(non-zero, nothing on stdout) and logs an `untrusted_stripped` event (`fabriek-event --type untrusted_stripped --data`: source, refused, count, pr) with the count, never the
content. A stripped dependency node is counted but writes no event, as the type has no source for it. The factory scripts that read issue, PR or comment content go through it and so only
see trusted content (cbundy/dev-system#310; the agent and skill prose follows in #311, the deny
hook in #312): `fabriek-rollout` (an untrusted issue is `ROLLOUT unreadable ...`, exit 1, and
a brief by anyone else is never seen), `fabriek-merge-guard` (a new `author` guard fails a PR
not opened by a trusted author and reads nothing further from it), `check-pr-linkage.sh` (an untrusted PR is refused with one line, never parsed),
`fabriek-claim` and `fabriek-sweep` (only trusted `claimed-by:` comments count; claim
refuses an untrusted issue, sweep skips it; an untrusted cross-referenced PR or
actor never counts as a merge) and `queue-watch.sh` (an untrusted `ready` issue never enters
the queue). Each resolves the reader as `FABRIEK_ISSUE_READ_BIN` (tests) and fails closed on
a reader failure: it never treats it as "no comments". Write calls are unchanged.

Token mode (cbundy/dev-system#728). When `DEV_GH_TOKEN_FILE` is set and non-empty in the
container environment, `dev-init` makes the file's token the workspace's only GitHub identity.
Before the git credentials and the clone it removes every account from gh (`gh auth logout`, then
any leftover `github.com` entry in `hosts.yml`), logs gh in with the token read on stdin only
(never argv, a log or an exported variable), runs `gh auth setup-git`, and runs its own clone and
fetch with `GIT_ASKPASS` unset, so Coder's external auth is never used while the token is valid.
It then resolves the account with `gh api user` and writes `$GH_CONFIG_DIR/dev-system-identity.json`
(atomically, owned by node, mode `0600`) holding `{login, id, name, email}` and no token. The email
is `<id>+<login>@users.noreply.github.com` unless `DEV_GIT_EMAIL` is set; the name falls back to
the login. `git config --global user.name` and `user.email` are set from it. If the file is
missing, empty, unreadable or rejected, `dev-init` logs one line naming the path and the cause
(never the token), deletes any identity file, leaves gh with no account and carries on. In token
mode the effective trusted list is the `FABRIEK_TRUSTED_AUTHORS` entries plus `<login>:<id>`
from the identity file (deduplicated; a stale identity file is ignored outside token mode), so
`fabriek-issue-read` and `fabriek-milestone` trust the token account, and an empty variable
with an identity entry is enough. `dev-doctor` prints the effective list and FAILs, with a fix,
when the token file or identity file is missing, gh's active login is not the identity's, the
token account is not trusted, or a `GIT_AUTHOR_*` / `GIT_COMMITTER_*` name or email variable
overrides the identity. Without `DEV_GH_TOKEN_FILE` nothing changes.

`fabriek-claim <issue>` claims an issue for this device: it posts a lease comment
(`claimed-by: <device> at <time> lease: <minutes>` plus a hidden marker), re-reads the comments
and keeps the claim only if it is the earliest live one (otherwise it deletes its own comment
and exits 3; every exit 3 logs a `claim_lost` event with `holder`, `holder_since` and `race`), then removes `ready`, assigns the issue and logs `claimed` with `lease_minutes`, the issue's title, labels and parent and, when `FABRIEK_CLAIM_SCORE` is set and valid, the score and factors (all through `fabriek-event --type claimed --data`).
It adds no label: the claim is the comment and its events (`In development` is gone,
[v2 SPEC 3.6](../../docs/factory-loop/v2/SPEC.md#36-the-claim-tools-without-in-development)). `--heartbeat
[issue...]` renews this device's claim comments in place and logs one `claim_renewed` event (`lease_minutes`) per comment it actually extended;
with no numbers it renews the open issues this device holds. "Holds" is one rule shared with the sweep and with `fabriek-claim <issue>`'s check for keeping its own live claim (`claim-events.sh`, installed beside `trusted-authors.sh`): the issue's last claim event (`claimed`, `ready`, `reclaimed`, `merged`, `closed`, `abandoned`; no other state counts) is a `claimed` by this device, taken from this device's event log plus, when `dev-query` is configured, the newest claim event per issue in the event store (with the `old` source, `factory.events`). An end another device logged stops the renewal, and a claim whose push has not arrived yet is still renewed. A failed central read warns once and falls back to this device's log; the heartbeat fails only when that log cannot be located. `FABRIEK_CLAIM_EVENTS_SOURCE` picks the store the rule reads: `new`, the default (`factory.event_log` through `dev-query --factory`, plus the new log from `fabriek-event --new-path`; the new `requeued` is the old `reclaimed`), `old` (`factory.events` and the old log, both frozen at the cutover in #1143, so no longer a way back) or `shadow` (also frozen on its old side). `shadow` decides on old exactly as `old` does, then reads both sides over the last `FABRIEK_SHADOW_WINDOW_SECONDS` (default 604800) and writes one `shadow_read` event (reader `claim-events`, tool the calling command) counting the issues whose decision differs: `differences` with both sides cut `FABRIEK_SHADOW_SETTLE_SECONDS` (default 600) before now, `live_differences` without the cut. Both sides leave out the events of a device older than its first row in the new store (the floor, read once from `factory.event_log`; the new store holds only dual-written events), and the event names this device's floor as `scope_floor`. A value other than these three warns once and reads old (still, until #656); a failing new read or event write never changes a decision or an exit code. It never reads `fabriek-factory-state`. The factory-state [claim-lapse rule](../../docs/factory-state.md#states) uses the `renewed` events.
`fabriek-sweep` releases lapsed claims and records issues closed outside the factory. Its
candidates are every issue in the event log (this device's file, plus the latest lifecycle and claim events per issue in the
central `factory.events` when `dev-query` is configured; a failed central read warns and falls back)
whose latest lifecycle event (not `untrusted_stripped`, `usage`, `watcher_error`, `test_weakened`, `claim_lost`, `renewed`, `loop`, `reviewed`, `intervention`, `prompt_denied` or `prompt_waiting`) is not `closed` or `abandoned`, plus every issue `fabriek-factory-state` still lists as live (so one known only from a mirror run); a failed
factory-state read adds no candidates, issues already logged as `closed` are excluded, and a
listed `abandoned` issue has a new life and remains a candidate. A candidate GitHub reports closed gets a `closed`
event, with GitHub's close reason (`completed`, `not_planned`, `duplicate`) as the note. An open one is left alone when its claim
already ended (the shared rule above, over both logs: its last claim event is one that ends it, whichever device logged it, even
when this device's own log still shows `claimed`; no other event revives an ended claim), or when it has no claim comment.
A PR merged after the newest claim comment on its own branch (`issue-<N>` or `issue-<N>-...`, after any `<prefix>/`) is a merge
made outside the factory: the sweep logs a `merged` event (pr, head when known, the PR's size, by `factory`; actor `sweep`) whoever holds the claim and however live it is
(checked before the lease), and the issue then reads as released. Otherwise, when its newest claim is live it is left alone, and when it
expired its lease goes back to `ready` (the claimant unassigned) with a comment and a `requeued` event (reason `lease-expired`). The sweep never touches
any other label: the factory loop is the only writer of its `factory:*` labels. Rules 1-6 have no
time limit, so the first run after an upgrade is the backfill, and a second run writes nothing. Rule 7 is bounded: a PR merged into the default branch
inside the last `FABRIEK_SWEEP_MERGE_WINDOW_SECONDS` (default 604800) and at least `FABRIEK_SWEEP_MERGE_SETTLE_SECONDS` ago (default 3600, so another
device's `merged` event has time to arrive) that no `merged` event names by PR (central `factory.event_log` plus this device's new log) gets a `merged` event
as actor `sweep`, by hand and recovered, with the issue only when a trusted author wrote the lowest in-repo issue the PR closes, and with `merged_at` (GitHub's merge time, since the event's `ts` is the sweep's) and `title` (the closed issue's, else the PR's, from a trusted author only; the same two fields on a merge on the issue's branch). It needs the central store (without it
the sweep warns once and logs nothing), skips on a read failure with exit 1, and sees merged PRs only: a direct push to the default branch is out of scope. A
latest event of `superseded` (an old-log state; nothing writes it any more) is never final and never releases a claim or ends an issue. Issues from untrusted authors are skipped; a failed
reader exits 1 after the rest are swept. Liveness uses GitHub server times; the lease is
120 minutes unless `FABRIEK_LEASE_MINUTES` is set in a repo-owned place (not the synced
`.claude/settings.json` keys, which `callum-dev update` resets).

`fabriek-implementer-route <issue>` prints the model the factory loop's builder runs on for that
issue, `sonnet` (its frontmatter model) or `opus`, so the two can be compared on real numbers (#506). The factory loop
passes it as the model of its builder for the issue. A trusted `model:<alias>` label wins (the owner's pick,
left out of the comparison), else `FABRIEK_IMPLEMENTER_OPUS_PCT` (default `0`, a number from 0 to 100; anything else
exits 2) sends that percentage of issues to `opus` by a stable hash (`cksum` of `implementer:<owner/repo>#<issue>`, repo
lower-cased, mod 100). The `implementer:` salt keeps it independent of the designer split, and the hash means a
re-delegation, a resumed orchestrator or a second device keeps the issue on the same model. An unknown repo or unreadable
labels print `sonnet` with a warning. Only the implementer is routed: fixers, the designer, the adjudicator and the
pipeline keep their own models, so a difference between the groups comes from the implementer. Each routing decision logs an
`implementer_routed` event (`fabriek-event --type implementer_routed --data` with `model`, `reason` (`label`, `default`, `hash` or `fallback`), `bucket` and `opus_pct`), and it is in the synced
allow list. To run the comparison, add `"env": { "FABRIEK_IMPLEMENTER_OPUS_PCT": "50" }` to the repo's
`.claude/settings.json` (the template defines no `env`, so `callum-dev update` keeps it, and every device reads the same
share), keep the share fixed while it runs, and read the result with the
[implementer model comparison](../../docs/metrics.md#8-implementer-model-comparison) query.

With exactly one argument, `-h` or `--help` prints `usage: fabriek-implementer-route <issue>` on stdout,
writes nothing to stderr, exits 0 and logs no event, even when `FABRIEK_IMPLEMENTER_OPUS_PCT` is invalid.
Help is handled before percentage validation. Usage errors (a missing, empty or nonnumeric issue, an invalid
percentage, or extra arguments, including `--help <issue>`) print to stderr, exit 2 and log no event.

`fabriek-designer-route <issue>` prints the model the designer sub-agent runs on for that issue, `opus` (its frontmatter
model, the control) or `sonnet` (the treatment), so the two can be compared on real numbers (#1040). A trusted `model:<alias>` label wins (the owner's pick, left out of the comparison), else
`FABRIEK_DESIGNER_SONNET_PCT` (default `0`, a number from 0 to 100; anything else exits 2) sends that percentage of issues
to `sonnet` by a stable hash (`cksum` of `designer:<owner/repo>#<issue>`, repo lower-cased, mod 100). An unknown repo or
unreadable labels print `opus` with a warning. Each decision logs a `designer_routed` event (`model`, `reason`
label|default|hash|fallback, `bucket`, `sonnet_pct`), and the tool is in the synced allow list. Set the share by adding
`"env": { "FABRIEK_DESIGNER_SONNET_PCT": "50" }` to the repo's `.claude/settings.json` (the template defines no `env`, so
`callum-dev update` keeps it). With exactly one argument, `-h` or `--help` prints the usage line on stdout and exits 0 with no
event, even when the percentage is invalid; usage errors print to stderr, exit 2 and log no event.

`event-push-loop` shipped the lines of the old log to `factory.events` in the agentsview PostgreSQL. `fabriek-event`
writes no old lines any more (#1143) and `dev-init` no longer starts it; it stays installed and runnable by hand
for the history (removing it is #656). It used
the same URL as the session push (`agentsview-pg-url` secret or `AGENTSVIEW_PG_URL`; off
without one, and then the file just accumulates). It creates the schema and table on its
first push and keeps its progress in `/persist/events/.pushed/`. Every line carries an `event_id` (a UUID made
locally), and a row dedups on it alone, so a log lost with its container and restarted at line 1 still inserts
its new events. Lines without one (older files) keep the `(device, repo, seq)` rule. A file with fewer lines than
its marker was replaced: the loop pushes it again from the start and `dev-doctor` warns. The loop also migrates an
existing table in place (adds `event_id`, swaps the old primary key for two partial unique indexes), guarded so a
repeat takes no exclusive lock; the role in the URL must own the table. The URL is split into `PG*` variables in `psql`'s environment only, never its
argv, and all `psql` output is masked. With `sslmode=verify-ca` or `verify-full` and no root cert given (URL, `PGSSLROOTCERT`, or `~/.postgresql/root.crt`), it sets `PGSSLROOTCERT=system`. `dev-doctor` still reports, as information labelled as the old log, when its lines were last written and last pushed. Variables:
`CALLUM_EVENTS_DIR`, `DEV_EVENT_PUSH_INTERVAL` (default 30 s). The role in the URL needs
`CREATE` on the database (or the schema and table created for it by an admin).
The loop polls the `.wake` file about once a second and starts a pass as soon as it changes, so a new event reaches
the database within a few seconds; `DEV_EVENT_PUSH_INTERVAL` is only the fallback. It sends its guarded DDL with the
first batch of the process (and again after a failed batch), not with every batch. The DDL also adds the four
version columns (older rows stay null) and an `AFTER INSERT` trigger on `factory.events` that runs
`pg_notify('factory_events', ...)` with the `event_id`, `device`, `repo`, `issue` and `state` as JSON, so readers
can `LISTEN factory_events` instead of polling; the role in the URL must be able to create the function and trigger.
Rows from older images (no version columns) still insert and fire it. The
queries are in [docs/metrics.md](../../docs/metrics.md).

`factory-event-push-loop` ships the new log (`/persist/events/factory/*.jsonl`, see
[docs/factory-events](../../docs/factory-events/README.md)) to `factory.event_store` as the writer role of the
factory database. It reads only the writer URL (`FACTORY_DB_WRITER_URL`, else the `factory-db-writer-url` secret in the workspace folder, else the shared one, never
`AGENTSVIEW_PG_URL`), runs no DDL, and sends each line as one `INSERT ... ON CONFLICT (event_id) DO NOTHING` whose
columns the database casts from the line itself, so the database judges every line. Its cursor is
`factory/.pushed/<file>` (a line count; a shorter file restarts at 0). A line the database refuses while it is
reachable is appended to `factory/.refused/<file>` as `{"line","error","text"}` with a warning, and the cursor moves
past it; when the database is unreachable (or the writer is denied) nothing is set aside and the pass is retried.
Batches are `FACTORY_EVENT_PUSH_BATCH` lines (default 500), every `psql` run is bounded by
`FACTORY_EVENT_PUSH_TIMEOUT` seconds (default 60), and `.wake` or `DEV_FACTORY_EVENT_PUSH_INTERVAL` (default 30 s)
starts the next pass. `--once` makes one pass. `dev-init` starts it (log: `/tmp/dev-factory-event-push.log`);
`dev-doctor` reports its counts and fails when it is not running. It is the only event push loop `dev-init` starts.
At the start of a pass, at most every `DEV_FACTORY_RELEASE_COLLECT_INTERVAL` seconds (default 900; 0 turns it off;
stamp: `factory/.released-collect`), it runs the release collector (`FACTORY_RELEASE_COLLECT_BIN`, default
`fabriek-released --collect`) bounded by `FACTORY_RELEASE_COLLECT_TIMEOUT` seconds (default 120), so what it
writes is pushed in the same pass. Its output goes to the log, masked; a missing tool, a timeout or a failure is one
warning line and never stops the push.

`fabriek-dual-write-check [--repo OWNER/NAME] [--device D] [--since T]` is the read-only check that dual write
held. `factory.events` gets no new rows since the cutover (#1143), so it only compares the history before it (see [docs/factory-events](../../docs/factory-events/README.md)). It reads `factory.events` with the agentsview
URL and `factory.event_store` with the factory reader URL only, in read-only transactions bounded by timeout, passes
each old row through the translator and matches by `event_id`. Per old state it prints old lines, skipped, expected,
found, missing and translator misses, then the extra new events per type. New events of a type the translator never makes (such as `gate_run`) are counted per type as `new-only` and reported in the verdict line (`new-only=K`) but never fail the check. `--device` defaults to this device, `--repo`
to every repo, and `--since` to the device's earliest new event. It exits 0 only when missing, misses and extras are all
zero, 1 otherwise, and 2 on a usage error, an unreachable or unconfigured store, or no new rows to start from.

The `nomistakes` schema in the agentsview database holds history from an earlier mirror of the no-mistakes
pipeline database. Nothing fills it any more and nothing drops it; the saved queries that read it still parse.

### Worker heartbeat

`heartbeat-loop` keeps one row per device in `factory.workers` (the worker heartbeat) in two databases, each
resolved again on every beat: the agentsview database (the same URL rules as `event-push-loop`) and the factory
database as its writer role (`FACTORY_DB_WRITER_URL` or `factory-db-writer-url`, workspace folder first). It builds the row once per beat
and sends the same values to every configured target, the agentsview database first. The targets are
independent: a failure on one is logged, masked, naming `agentsview database` or `factory database`, and never
skips the other. The loop runs while either URL is configured and stops when neither is. Between beats it waits `DEV_HEARTBEAT_INTERVAL` seconds (default `60`; an
integer of at least 10); an invalid value falls back to the default
with a log line. It upserts: identity and the four versions from `dev-version --local --snapshot`, the full version
document (`versions`, with the `latest` lookup cached in `/tmp/dev-heartbeat-latest.json`, refreshed in the
background at most every 15 minutes, never waited for), `repo`, `started_at` (the container start, from PID 1),
`push` (event file and push-marker modification times and
agentsview's watcher-log modification time), `critical_failures` and the busy state.
The nullable `config` column (jsonb) holds the settings snapshot of the factory loop (see [Settings snapshot](#settings-snapshot)); neither the UPSERT nor the stats UPDATE writes it. The guarded DDL adds it to an agentsview database that lacks it (migration 0015 does so in the factory database).
`last_seen` is the database's `now()`. The view `factory.workers_status` adds `age` and `stale` (`age` over three
intervals); readers use the view and never their own rule. In the agentsview database, an `AFTER INSERT OR UPDATE` trigger from the guarded DDL runs
`pg_notify('factory_workers', device)`, so readers can `LISTEN factory_workers`; in the factory database the
payload is empty since migration 0032 (see [docs/factory-db.md](../../docs/factory-db.md)). The guarded DDL goes to the agentsview database
only, with the first beat of the process and after a failed beat of that target; the writer role cannot run DDL, so
the factory database gets the UPSERT alone. `dev-init` starts the loop under `/tmp/dev-heartbeat.lock`
(log: `/tmp/dev-heartbeat.log`, pid: `/tmp/dev-heartbeat.pid`) when either URL is configured, and `dev-doctor` prints
the last beat and state, and fails when either URL is configured and no loop runs.
`/usr/local/share/dev-system/heartbeat-loop --once` makes one beat and exits 0 only when every configured target
succeeded.

#### Settings snapshot

Each running beat also sends a third, separate psql call (`-- heartbeat config`) to every target whose UPSERT
succeeded, after its stats call: `UPDATE factory.workers SET config = ... WHERE device = ...`. The value is the
`config` that `heartbeat-state --repo <owner/name>` read from
`$CLAUDE_CONFIG_DIR/factory-loop/<owner>__<name>/settings.json` (default `~/.claude`; the repo is the row's `repo`,
and a folder differing only in case is found). It is NULL when there is no repo, no file, or the file is
unreadable, not a JSON object, invalid or over 256 KiB, so the row never shows a snapshot that is gone. It
reaches psql only as a `-v` variable. A failure (for example a database not yet at migration 0015) is logged,
masked, as `heartbeat-loop: <target> config write failed`; it never changes the exit code, resends DDL or skips the
other target. The stopped beat sends none and leaves `config` as it was. Judge a snapshot's freshness by
`config->>'at'` (the loop's last observing pass), not by `last_seen`.

#### GitHub health

Each running beat also sends a fourth, separate psql call (`-- heartbeat github`) to every target whose UPSERT
succeeded, after its config call: an UPDATE of the `github_*` columns of the worker's row (`github_at` is the
database's `now()`) and of the `factory.worker_samples` row this beat's stats call inserted (the device's newest
row within the last minute). The budget comes from one `gh api rate_limit` per beat (`timeout 10`, sourced helper
`github-health.sh`; GitHub does not count the call against the limit; `HEARTBEAT_GH` is the test hook for the
binary, and the reply is reduced to numbers by `jq` and never logged): `github_core_remaining`,
`github_core_limit` and `github_core_reset_at` for the REST budget, and the same three with `graphql` for the
GraphQL one (most `gh issue` and `gh pr` reads use GraphQL, so it is the budget that stalls the loop). The
count `github_errors_1h` is `heartbeat-state --repo`'s reading of `github.json` in the factory loop's folder:
the GitHub API errors the loop's own commands (observe and act) met in the last hour. It counts a command that
exits non-zero with a rate limit, HTTP 5xx, 429 or 401, Bad credentials, or a connection or TLS failure to
api.github.com in its stderr; a 404 or 422 is not counted. Agents' own gh calls (a builder pushing,
`fabriek-issue-read`) are not counted. Every value is NULL where it cannot be known: gh missing, not logged
in, offline or timing out, a reply that is not the expected JSON, no loop running on this device (`github.json`
missing, invalid or its `at` over 15 minutes old), or an older image. A failure (for example a database not yet
at migration 0035) is logged, masked, as `heartbeat-loop: <target> github write failed`; it never changes the exit
code, resends DDL or skips the other target. The stopped beat sends none and runs no gh.

#### Machine stats

Each running beat also sends a second, separate psql call to every target whose UPSERT succeeded: an UPDATE of
the stats columns of the worker's row (`stats_at` is the database's `now()`) and one INSERT into
`factory.worker_samples(device, sampled_at, state, <the same columns>)`. It is separate because `run_psql` runs one
`ON_ERROR_STOP` transaction: with the stats in the UPSERT, a factory database not yet migrated (run
`factory-db-bootstrap`, migration 0003) would reject every beat and every worker would go `stale`. A stats failure
is logged, masked, as `heartbeat-loop: <target> stats write failed`; it never changes the exit code, resends DDL
or skips the other target. The stopped beat sends none and leaves the stats columns as they were.

| Column | Source |
|---|---|
| `cpu_limit_cores`, `cpu_quota_set` | cgroup `cpu.max`: quota over period. `max` gives the online CPU count (`getconf _NPROCESSORS_ONLN`) and `false`. |
| `cpu_pct` | CPU used since the previous beat as a percent of the limit: delta of `cpu.stat` `usage_usec` over (delta wall microseconds times `cpu_limit_cores`) times 100. The previous reading is in `$DEV_HEARTBEAT_DIR/dev-heartbeat.cpu`, so it survives `--once` runs. NULL on a process's first beat and after a counter reset. |
| `mem_used_bytes`, `mem_limit_bytes` | cgroup `memory.current`, `memory.max` (NULL when `max`). |
| `claude_interactive`, `claude_headless` | `heartbeat-state`'s `claude_sessions`: live top-level sessions in the registry whose `entrypoint` starts with `sdk-` (`claude -p`) are headless, any other is interactive. |
| `claude_procs`, `procs` | processes whose `/proc/<pid>/comm` is `claude`, and every pid in `/proc`. |
| `mem_max_events`, `mem_oom_kills` | cgroup `memory.events`: the `max` count (times the cgroup hit its memory limit) and the `oom_kill` count, both since the cgroup started. |
| `mem_max_rate_per_min` | `max` events per minute since the previous beat, rounded to 2 decimals. The previous reading is in `$DEV_HEARTBEAT_DIR/dev-heartbeat.mem`. NULL on a process's first beat and after a counter reset. |
| `mem_psi_some_avg10`, `mem_psi_full_avg10` | the `avg10` of the `some` and `full` lines of cgroup `memory.pressure` (percent of the last 10 s that tasks stalled on memory). |

The memory pressure columns (migration 0020, parsed by `mem-pressure.sh`) are NULL when their file or line is missing or not a number. `dev-doctor` prints one `memory:` line from the same files (used / limit in MiB, `max` events and their rate since the heartbeat's last reading, OOM kills, PSI): INFO when calm, WARN (never FAIL) when the rate is above 0, `oom_kill` is above 0 or PSI `full` avg10 is at or above 10; it reads the heartbeat's state file and never updates it, and prints nothing on cgroup v1.

A value whose source file is missing or unreadable (cgroup v1, no `/proc`) is NULL, never a guess, and never fails
the beat. The counts never read `/proc/<pid>/cmdline` or `environ`, which can hold secrets and prompts: the
headless/interactive split comes from the session registry and the process count from `comm` alone.
`HEARTBEAT_CGROUP_DIR` (default `/sys/fs/cgroup`) and `HEARTBEAT_PROC_DIR` (default `/proc`) are test hooks.
`worker_samples` has the primary key `(device, sampled_at)`, which also serves the per-device time index. The
trigger function `factory.worker_samples_prune()` (`SECURITY DEFINER`, owned by the database owner, pinned
`search_path`) deletes that device's samples more than 30 days older than the new one, so the writer role needs no
`DELETE` grant. The period is a constant in migration 0003; a different one is a new migration. Queries are in
[docs/metrics.md](../../docs/metrics.md#workers).

`in_flight` lists the issues and runs that make the worker busy, with `repo`, `issue`, `run_id`,
`branch` and `state` for each entry; unavailable identifiers are null.
`sessions` lists the Claude sessions live on the device at this beat, each with `session_id` (as in
`agentsview.sessions.id`), `parent_session_id` (null for a top-level session) and `context_window` (null when
unknown). A top-level session is one Claude Code registers in `$CLAUDE_CONFIG_DIR/sessions/<pid>.json` whose
process still runs; a sub-agent (`agent-<id>`) is one of its transcripts whose last message is not a finished
turn. `context_window` is the size the [factory-loop-workspace](../../plugins/factory-loop-workspace/README.md) plugin
or the [factory-hud](../../plugins/factory-hud/README.md) mod last wrote to
`DEV_CONTEXT_WINDOW_DIR/<session_id>` (default `/tmp/dev-context-window`), so it is null without either plugin and
for sub-agents. A session is live while it is listed in a row that is not `stale`; the stopped beat lists none.
`state` is `busy` when this device has an issue in flight, or a prompt was typed in a Claude transcript in the last 5 minutes (`heartbeat-state` decides, from `/persist/events`
and the transcripts, using `classifyWake` of `fabriek-evaluate`); otherwise `idle`. An issue is in flight
unless its latest lifecycle event is `merged`, `abandoned`, `claim_lost`, `owner_wait`, `closed`, `ready` or
`reclaimed`. After `merged`, `abandoned`, `closed` or `claim_lost`, only a later `ready`, `reclaimed`, `claimed`,
`briefed`, `design_routed`, `implementer_routed` or `delegated` reopens the issue, and after any of the idle events above the replayed
run facts `failed`, `head_mismatch`, `conflict` and `ci_stalled` never reopen it. Noise events (`usage`, `untrusted_stripped`, `superseded`, `renewed`, `loop`, ...) never count. `FABRIEK_HEARTBEAT_STATE_SOURCE` (or `--source`) picks the log that decides this: `old` (the lines above), `new` (this device's local new log, `$CALLUM_EVENTS_DIR/factory/*.jsonl`, by the same rule over the new types: lifecycle `ready`, `claimed`, `requeued`, `claim_lost`, `closed`, `abandoned`, `merged`, `implementer_routed` and `finding_handled`; an issue is idle after `merged`, `abandoned`, `claim_lost`, `closed`, `ready` or `requeued`, and after the first four only `ready`, `requeued`, `claimed` or `implementer_routed` reopens it) or `shadow` (opt-in; the default is `new`, and `old` is the way back), which prints old's answer and records how new differs in `factory/.shadow/heartbeat-state.jsonl` (every difference or error, an agreeing run once per `FABRIEK_HEARTBEAT_STATE_SHADOW_QUIET_SECONDS`, default 600). The new read stops after `FABRIEK_HEARTBEAT_STATE_NEW_TIMEOUT_MS` (default 500) and the beat goes on with old's answer (`shadow`) or the chat alone (`new`). An invalid value warns on stderr and reads `old`. `critical_failures` lists the checks
that failed on this beat, `[]` when none: `agentsview_push_not_running` (an agentsview database is configured, the container-local
push lock is free and the shared data directory's `pg-watch.lock` is absent or free), `versions_snapshot_missing`, and
`latest_lookup_failing` (the background lookup has failed for over an hour), and
`factory_events_push_not_running` (the writer URL is configured and the `factory-event-push-loop` lock is free; never
present without the writer URL). `push` also carries `factory_events: {last_write, last_push}`, the newest modification
times of `factory/*.jsonl` and `factory/.pushed/*` under the events directory. On TERM, INT or HUP the loop writes one
last beat with `state = 'stopped'` on a best-effort basis, bounded to 5 seconds, and exits 0;
`/usr/local/share/dev-system/heartbeat-loop --final` signals the running loop through its
pidfile (waiting up to 8 s) and, if none is running or it has not exited after the wait,
writes that beat itself, to every configured target, when either URL is configured. What triggers `--final` depends on the path: on the image path
(`docker stop`, pod deletion) it is `dev-entrypoint`, once the command has exited (through `stop.d/50-fabriek`); on Coder it is the workspace stop
script (cbundy/dev-system#832). A desktop stop has no hook, so readers use
the view's `stale` flag. The fleet query is in [docs/metrics.md](../../docs/metrics.md#workers).

### factory-db-bootstrap

`factory-db-bootstrap --db NAME` (on PATH) sets up a factory database from nothing on any PostgreSQL
server, and with `--secrets-dir` / `--migrator-dir` generates the roles' passwords and writes their URL files. Only `factory-event-push-loop` and the heartbeat (which writes to both databases) use it so far: the other push loops still use the agentsview
database, and `dev-query` reads it only with `--factory`. It reads an admin connection (a role with CREATEDB and CREATEROLE, or a superuser) from
`FACTORY_DB_ADMIN_URL` or `--admin-url-file PATH`, never from argv, and never prints the URL or a
password. `NAME` must match `^[a-z][a-z0-9_]{0,47}$`; there is no default, so the factory never lands in
the agentsview database by accident. Running it again changes nothing. The full procedure (provision
the server, run the one bootstrap command, the secret `factory-db-writer-url` or
`factory-db-reader-url` in `DEV_SECRETS_DIR` (or a workspace's own `DEV_WORKSPACE_SECRETS_DIR`), or `FACTORY_DB_WRITER_URL` / `FACTORY_DB_READER_URL`, rotate a
password, upgrade the schema) is in [docs/factory-db.md](../../docs/factory-db.md); `dev-doctor` checks
both URLs (see [`dev-doctor`](#dev-doctor)).

| Role | Login | Grants |
|---|---|---|
| `NAME_owner` | no | owns the database, the `factory` schema and every object the migrations create; only the bootstrap uses it, through `SET ROLE` |
| `NAME_writer` | yes | `CONNECT`, `USAGE` on `factory`, `SELECT`, `INSERT`, `UPDATE` on every table except `schema_migrations` and `public_repos` (`SELECT` only there), `USAGE` on sequences; no `DELETE`, `TRUNCATE` or DDL |
| `NAME_reader` | yes | `CONNECT`, `USAGE` on `factory`, `SELECT` on every table and view |
| `NAME_migrator` | yes | `CONNECT` and membership of `NAME_owner` with `SET` but not `INHERIT`; no grant on any factory object. Only `--migrate` uses it |
| `NAME_panel` | yes | `CONNECT`, `USAGE` on `factory_public` and `SELECT` on its five views (`event_store`, `event_log`, `workers`, `workers_status`, `worker_samples`), which show only the repos in `factory.public_repos`; nothing on `factory` or `public`; read-only, 5 s statements, 10 sessions. A migration that adds a column to one of those five also adds it to the matching `factory_public` view. Written by `--panel-dir`; see [The panel role](../../docs/factory-db.md#the-panel-role) |

The roles are named after the database, so several databases (and parallel test databases) share one
server. Default privileges give later migrations' objects the same grants, and every run re-applies them.
`CONNECT` and `TEMP` on the database, `CREATE` and `USAGE` on schema `public` are revoked from `PUBLIC` (`USAGE` on `public` goes to the owner, writer, reader and migrator).
Every login role is `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`. A role that already
exists is adopted: only the attributes that differ are altered, the migrator's membership options in
`NAME_owner` are corrected and its memberships in other roles are revoked, and the panel's memberships and
settings are put back. `--panel-dir DIR` writes `factory-db-panel-url` (always `sslmode=verify-full`);
`--public-repo add|remove OWNER/NAME` edits the panel's allowlist.

**Passwords and files.** A login role gets a new password in a run when its `FACTORY_DB_WRITER_PASSWORD`,
`FACTORY_DB_READER_PASSWORD`, `FACTORY_DB_MIGRATOR_PASSWORD` or `FACTORY_DB_PANEL_PASSWORD` is set (the explicit value wins), or when its
directory was given (`--secrets-dir` for the writer and reader, `--migrator-dir` for the migrator, `--panel-dir` for the panel) and the
role was created in this run, its URL file is missing there, or the admin is a superuser and the role has no
password. A generated password is 32 random bytes from `/dev/urandom` in hex. Passwords reach psql only
through psql variables, and without a directory none is generated. For each role whose password changed and
whose directory was given, the command writes `factory-db-writer-url` / `factory-db-reader-url` /
`factory-db-migrator-url` / `factory-db-panel-url` atomically, mode 0600, owned by `FACTORY_DB_SECRET_OWNER` (default `1000:1000`),
with the admin URL's host, port and ssl settings. It checks before connecting that it can write there (run
it with `docker run --user root --entrypoint factory-db-bootstrap` to give files to another UID), touches no
other file, and a run that changes nothing rewrites nothing. The summary line lists the roles created, the
new passwords and the files written.

**`--migrate`.** `factory-db-bootstrap --db NAME --migrate` upgrades the schema connected as
`NAME_migrator`, with the URL from `FACTORY_DB_MIGRATOR_URL` or `--migrator-url-file PATH` (never the admin
URL). It refuses any other role, a database without `factory.schema_migrations`, and `--admin-url-file`,
`--secrets-dir` and `--migrator-dir`; it creates no role or database. It runs the same pending migrations and
grants under the same lock and prints `database NAME migrated as NAME_migrator from schema version A to B`.

Migrations are expand-only, enforced by `npm run lint` ([rules](../../docs/factory-db.md#schema-compatibility)).
The migrations are `NNNN_<name>.sql` files in `/usr/local/share/dev-system/factory-db/migrations/` (or
`factory-db/migrations` beside the command in a checkout; `FACTORY_DB_MIGRATIONS_DIR` overrides). Each pending
one runs in one transaction with its `factory.schema_migrations` row (`version`, `name`, `sha256`,
`applied_at`), as `NAME_owner`, under a session advisory lock, so two concurrent runs serialise. An applied
file whose sha256 changed, or a recorded version with no file, is refused by name and version with a
non-zero exit. On success it prints one line with the database, the five roles and the schema version; on
failure one error line naming the step (or the migration file and psql's error). `0001_events_and_workers`
creates `factory.event_store`, the view `factory.event_log` ([event design](../../docs/factory-events/README.md)),
and `factory.workers` with its view and notify triggers.

## dev-query

`dev-query` (base image 2.15.0 and later) runs SQL against the central agentsview
PostgreSQL (`factory.events`) from any container that has the
database URL; with `--factory` it reads the factory database instead (below). Agents use it instead of
`psql "$AGENTSVIEW_PG_URL"`: the URL is deliberately not in the environment, so that
fails. The saved queries are in [docs/metrics.md](../../docs/metrics.md).

```sh
echo 'select count(*) from factory.events' | dev-query
dev-query -At -c "select count(*) from factory.events where repo = 'owner/name'"
dev-query -At -v repo=owner/name > /tmp/events-count.txt <<'SQL'
select count(*) from factory.events where repo = :'repo'
SQL
```

The SQL comes from `-c` or from stdin, not both. Accepted flags: `-A`, `-t` (or `-At`), `--csv`,
`-v NAME=VALUE` (repeatable), `--factory` and `--help`; anything else is a usage error.

- **Read-only.** Every session starts with `default_transaction_read_only=on`, appended after
  any `options=` in the URL, so an `INSERT`, `UPDATE`, `DELETE` or DDL statement fails with
  PostgreSQL's read-only error. This is a guard against accidents, not an access-control
  boundary: SQL that deliberately runs `SET default_transaction_read_only = off` can still
  write. There is no write mode; the push loops own all writes. A dedicated read-only
  database role would be the real boundary and is a separate follow-up.
- **No secret leaks.** The URL is read from the secret file or `AGENTSVIEW_PG_URL` (as for the
  push loops), handed to `psql` as `PG*` variables only in its own environment, and never put
  in argv or exported to the caller. Stdout and stderr are each passed through the secret
  masker, so a redirect such as `> file` never captures error text.
- **`--factory`.** Reads the factory database (`factory.event_log`) as the reader role. The URL comes
  from `FACTORY_DB_READER_URL` or the secret `factory-db-reader-url` (see
  [docs/factory-db.md](../../docs/factory-db.md)), never from `AGENTSVIEW_PG_URL` or `agentsview-pg-url`,
  even when the reader URL is missing. Sessions are read-only and output is masked as in the default mode.
  `dev-query --factory -At -c 'select count(*) from factory.event_log'`.
- **TLS.** With `sslmode=verify-ca` or `verify-full` and no root cert, the system store is trusted.

| Exit | Meaning |
|---|---|
| 0 | ok |
| 64 | usage error (unknown flag, both `-c` and stdin, no SQL, a terminal on stdin with no `-c`) |
| 69 | `psql` is not installed: the container image is older than the base image that ships `postgresql-client`; rebuild the container (see [`dev-version`](#dev-version)), do not install it by hand |
| 77 | the secret file `agentsview-pg-url` (with `--factory`, `factory-db-reader-url`) exists but is unreadable or empty |
| 78 | no URL configured (no secret file and no `AGENTSVIEW_PG_URL`); with `--factory`, no `factory-db-reader-url` and no `FACTORY_DB_READER_URL` |
| 1, 2, 3 | `psql`'s own status (SQL error, connection failure, ...), passed through |

## fabriek-evidence-upload

`fabriek-evidence-upload` uploads evidence files (screenshots, videos, reports) to the repo's
own private Azure blob container and prints one read-signed URL per file. Fleet setup:
[docs/evidence-storage.md](../../docs/evidence-storage.md).

```sh
fabriek-evidence-upload [--repo owner/name] [--check|--dry-run] <dest> <file>...
fabriek-evidence-upload pr-12/screens shot.png demo.webm   # one URL per file, in input order
fabriek-evidence-upload --check                            # validate credentials, upload nothing
```

- **Blob path.** `<owner>/<repo>/<workspace>/<dest>/<basename>` in the repo's container. The repo is
  `--repo`, else `GITHUB_REPOSITORY`, else the `origin` remote (https or ssh), lower-cased. The workspace is
  `DEV_CODER_WORKSPACE`, else `CODER_WORKSPACE_NAME`, else `ci-<GITHUB_RUN_ID>` under GitHub Actions, else the
  hostname; lower-cased, anything outside `[a-z0-9-]` becomes `-`.
- **Credentials, per repo, first match wins.** (1) `ARTIFACT_CONTAINER_URL`, `ARTIFACT_SAS` and
  `ARTIFACT_READ_SAS` in the environment (CI); (2) the folder `evidence/<owner>/<repo>/` in
  `DEV_WORKSPACE_SECRETS_DIR` (`/run/secrets/dev-system-workspace`), which wins whole when it exists; (3) the same
  folder in `DEV_SECRETS_DIR` (`/run/secrets/dev-system`). The folder holds `container-url`, `write-sas` and
  `read-sas`. Values are trimmed and a leading `?` dropped. File values are never exported and the write SAS is
  never printed; curl gets it through `-K -` on stdin, so it is not in the process list.
- **Refused credentials (exit 1).** An account SAS, a SAS whose `sr` is not `c`, a read SAS whose `sp` is not
  exactly `r`, a write SAS without `c` and `w`, and a container URL that is not `https://<host>/<container>`
  with no query string.
- **`--dry-run`** prints the blob path (stderr) and the read URL per file, never the write SAS.
- **Content type** from the extension, case-insensitive: png, jpg/jpeg, gif, webp, mp4, webm, zip, html, else
  `application/octet-stream`.

| Exit | Meaning |
|---|---|
| 0 | ok (`--check`: credentials valid) |
| 1 | refused credentials, or an upload that did not return HTTP 201 (the message names the file and status) |
| 2 | bad usage, a bad `<dest>` (empty, leading `/`, a `..` segment, whitespace), or a missing or unreadable file; nothing is uploaded |
| 78 | no credentials for the repo; fall back to a committed capture |

## fabriek-capture

`fabriek-capture` starts a UI app, takes a desktop and a narrow full-page screenshot (and optionally a
short video) with headless Chromium through Playwright, stops the app, and uploads the captures through
[`fabriek-evidence-upload`](#fabriek-evidence-upload). It is repo-agnostic: the repo says how to
start its app. It starts what it needs and stops it before it exits, on every exit path (success, failure,
SIGINT, SIGTERM): the app's whole process group gets SIGTERM, then SIGKILL after a short grace, and the
browser is closed.

```sh
fabriek-capture --start "<cmd>" [--path /p] [--timeout S] [--video] [--out DIR] [--dest pr-<N>/<slug>] <scenario>
```

- **App.** `<cmd>` runs with `sh -c` in its own process group on a free port, exported as `PORT`; `{port}` in
  `<cmd>` is replaced by it. The tool waits up to `--timeout` seconds (default 60) for
  `http://127.0.0.1:<port><path>` (`--path`, default `/`) to answer HTTP.
- **Captures.** `<scenario>` matches `[a-z0-9][a-z0-9-]*`. It writes `<scenario>-desktop.png` (1440x900) and
  `<scenario>-narrow.png` (390x844), both full-page, and with `--video` also `<scenario>.webm`. A navigation
  status of 400 or more or an uncaught page error fails the capture.
- **Output.** To `--out`, default `${TMPDIR:-/tmp}/fabriek-capture/<scenario>-<timestamp>`. With `--dest`,
  the files are uploaded and one URL per file is printed on stdout; without it the local file paths are
  printed and nothing is uploaded. When the upload exits 78 (no evidence storage) the tool exits 78, keeps the
  files and names the folder on stderr, so the caller can commit a copy and use a commit-pinned blob URL.
- **Playwright** is resolved from the current directory's `node_modules` (`playwright`, then
  `playwright-core`), then from the global npm root. The base image installs no browser.

| Exit | Meaning |
|---|---|
| 0 | ok |
| 1 | the upload failed (files kept; the folder is named on stderr) |
| 2 | bad usage |
| 3 | the app exited or did not answer within `--timeout` |
| 4 | a page error, or a navigation status of 400 or more |
| 69 | Playwright or its Chromium build is not installed: see below |
| 78 | no evidence storage for the repo (files kept; commit a copy instead) |

Consumer wiring, a `package.json` script that the agents run as `npm run e2e:capture -- <scenario>`
(add `--path` per scenario):

```json
"e2e:capture": "fabriek-capture --start 'npm run dev -- --port {port}' --dest pr-$PR"
```

### For a UI repo: the owner's action

The base image ships the capture tool only, not a browser. A UI repo installs the browser in its own
per-repo dev image (`.devcontainer/Dockerfile`, onboarding step 3e). Add a pinned Playwright (as a
devDependency or global) and install Chromium at that same version as root, plus ffmpeg for `--video`:

```dockerfile
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npm install -g playwright@<version> \
 && npx playwright install --with-deps chromium \
 && apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
```

Without this the tool exits 69 with a one-line reason. A repo that opts out of UI evidence (the
`uiCapture: "none"` setting) needs none of this.

## Tags and versioning

The image version lives in `images/base/VERSION` (semver). It is independent of the
dev-system release version, in line with independent pinning per layer, and of the version of
the agent-stack base, which the Dockerfile pins (see
[The agent-stack base and the copies of its files](#the-agent-stack-base-and-the-copies-of-its-files)).

Each publish pushes the major, the major and minor, the full version, a dated tag and a commit
tag: for 2.81.0, `2`, `2.81`, `2.81.0`, `2.81.0-YYYYMMDD` and `sha-<short commit>`.

**Tags are mutable.** A weekly scheduled rebuild re-pushes the current version's tags, built on
the current image of the pinned agent-stack release (which carries its fresh OS packages and
tools) and with the latest treehouse, so `base:2` today is not byte-identical to `base:2`
last week. The dated tag names the day an image was built, and `sha-` names the commit it
was built from; both help find a rollback point, but a rebuild on the same day (dated) or
from the same commit (`sha-`) overwrites them too. **Pin by digest**
(`base@sha256:...`) if you need reproducibility; the publish run's summary lists the
digest it pushed. The same note is in the image's `org.opencontainers.image.description`
label.

The image stamps its own release info at `/usr/local/share/dev-system/image-release`,
replacing the agent-stack base's stamp (`KEY=VALUE` lines; [`dev-version`](#dev-version) reads
it):

| Keys | What they hold |
|---|---|
| `IMAGE`, `VERSION`, `REVISION`, `CREATED` | This image: `ghcr.io/cbundy/dev-system/base`, its version, the commit of this repo it was built from and the build time (the same build arguments as the OCI labels) |
| `AGENTSVIEW_VERSION`, `CODER_VERSION`, `HINDSIGHT_AGENTS_VERSION` | The pins of the tools the agent-stack base installs, carried over from its stamp |
| `DEV_PLUGIN_REF` | The release the default plugin is pinned to (see [The default plugin](#the-default-plugin)) |
| `AGENT_IMAGE`, `AGENT_VERSION`, `AGENT_REVISION` | The agent-stack base this image was built on: its `IMAGE`, `VERSION` and `REVISION` |

`linux/amd64` only for now; arm64 is tracked in cbundy/dev-system#61.

## Building, testing and publishing

Build from the repo root, since the image reuses the callum-tools scripts:

```bash
docker build -f images/base/Dockerfile -t "dev-system-base:test-$(git rev-parse --short HEAD)" .
```

The build pulls `ghcr.io/cbundy/agent-stack/base` at the version the Dockerfile pins.
Tag test builds by commit, as above. Several agents can build and test at once on one Docker
host, and a shared tag lets one silently replace another's image mid-run.
`dev-system-base:local` is reserved: it is the image the dev-system-testbed's
`.devcontainer/local` config opens, so build it only on purpose, with the testbed's
`scripts/build-local-image.sh`, when you want to open a branch in that config.

Run the container test suite against it:

```bash
images/base/test/test.sh "dev-system-base:test-$(git rev-parse --short HEAD)"
```

The suite has two parts (cbundy/dev-system#1401):

- **The agent-stack base's own suite**: cbundy/agent-stack's `images/base/test/test.sh` at the
  pinned release, run against this image in its mode for an image built on the agent-stack
  base (`IMAGE_DERIVED=1`), so every check of that base's behaviour must still hold with the
  factory added. Its six groups are `basics`, `init-plugins`, `devcontainer-telemetry`, `entrypoint`,
  `agentsview-repo` and `logins`. `test.sh` reads cbundy/agent-stack from `AGENT_STACK_DIR`;
  unset, it fetches the pinned tag into `.agent-stack/` at the repo root (gitignored). It
  refuses to run when that checkout is another version, or when the release's groups are not
  the ones `test.sh` lists in `BASE_GROUPS`.
- **The factory's sections**, in `images/base/test/factory/`, which use that suite's helpers
  (its `lib.sh`). Their three groups are `factory` (sections 1 to 3: commands and tools, start-up
  and the default plugin, `dev-doctor`), `factory-database` (section 4, against a real
  PostgreSQL) and `factory-opencode` (section 5: the commands of
  [Run the factory with Docker](../../docs/run-with-docker.md), as they are on that page, with
  stand-ins for GitHub and the model).

With no further argument it runs everything, the agent-stack base's groups first. Add one or
more group names (`test.sh --list-groups` prints the nine) to run just those, for example
`... logins` or `... factory factory-database`. A new section file in `factory/` must be added
to a group in `test.sh` (`groups.test.sh`, part of `npm test`,
fails otherwise, and also checks the workflow matrix lists the same groups).

What the groups need: `devcontainer-telemetry` the devcontainer CLI (set
`DEVCONTAINER="npx -y @devcontainers/cli"` if it is not installed, or `SKIP_DEVCONTAINER=1`
to skip that test); `agentsview-repo`, `factory-database` and `factory-opencode` a throwaway
`postgres:17` container; `logins` an `nginx:alpine` container for its reverse proxy; `basics`
and `factory` the network (`factory` installs the fabriek plugin from GitHub). Both service
images are pulled from Docker Hub. CI logs in to Docker Hub when `DOCKERHUB_TOKEN` and the
username (`DOCKERHUB_USERNAME`) are set; for local runs, `docker login` first to avoid Docker
Hub's anonymous pull limit.

The factory's scripts also have plain-shell suites that need no container,
`images/base/test/*.test.sh`, which run in `npm test`. The suites of the agent-stack base's
scripts are in cbundy/agent-stack.

`.github/workflows/publish-base-image.yml`:

- **Pull requests** touching `images/base/`, `features/src/callum-tools/`,
  `plugins/factory-loop-opencode/`, `docs/metrics.md` or the workflow build and test the image.
  Nothing is pushed.
- **Manual dispatch** on `main` (Actions tab, or `gh workflow run publish-base-image.yml`)
  is the deliberate release: build, test, push the tags for the current `VERSION`.
- **Manual dispatch on any other branch** (`--ref <branch>`) publishes an image to try that
  branch: the same build and tests, then the one tag `test-<short commit>`. It never writes a
  version, `latest` or a `sha-` tag. Nothing removes a test tag: delete it by hand on the
  package's page.
- **Weekly schedule** (Mondays, 07:17 UTC, two hours after the agent-stack base rebuilds its own) rebuilds and re-pushes the current `VERSION`'s
  tags, but only once
  that version has been released by hand, so merging a `VERSION` bump never publishes it
  by itself. A failed check fails the run rather than skipping the week.
- Every build pulls the current image of the pinned agent-stack release (`pull: true`) and
  pins the default plugin to this repo's latest release (`DEV_PLUGIN_REF`); the build fails
  when no release tag resolves.
- A factory on OpenCode has no such pin: its plugins are the ones of the commit that the image was
  built from. The weekly run builds the head of `main`, so it brings such a factory what is merged
  and not released yet.
- The image is built once and saved as an artifact; the nine test groups run as parallel jobs
  against it, each with cbundy/agent-stack checked out at `v<AGENT_STACK_VERSION>`, and the
  push job (dispatch and schedule only) needs every one of them and
  sends that same tested image. The job `Base image result` is green only if the build and
  every test job passed and the push job passed or was skipped (pull requests): the one name a branch-protection rule could require.

**Visibility:** the package is public, so consumers pull it with no login. It took the
visibility of this public repo when the first dispatch created it (1.0.0, 2026-10-03), so
there is no manual step; see "GHCR visibility" in `docs/architecture.md`.

[agent-stack-readme]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md
[as-owns]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#what-the-image-owns
[as-not-owns]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#what-the-image-does-not-own
[as-persistence]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#persistence-contract
[as-shared]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#shared-files-shared
[as-workspace]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#workspace-and-repo
[as-coder-cli]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#coder-cli
[as-dev-init]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#dev-init
[as-dev-doctor]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#dev-doctor
[as-dev-version]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#dev-version
[as-dev-restart-self]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#dev-restart-self
[as-dev-prune-worktrees]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#dev-prune-worktrees
[as-entrypoint]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#entrypoint-claude-code-with-remote-control
[as-headless]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#first-start-headless
[as-logins]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#first-run-logins
[as-extending]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#extending-the-image
[as-dropins]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#start-up-steps-and-health-checks-of-your-own
[as-agentsview]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#central-session-history-agentsview
[as-transcripts]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#raw-transcript-archive
[as-hindsight]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#hindsight-memory
[as-telemetry]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#telemetry-opentelemetry-export
[as-tags]: https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#tags-and-versioning
