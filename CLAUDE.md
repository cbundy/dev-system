<!-- synced: do not edit (managed by dev-system) -->
# global agent instructions

- Never use the em dash. Use plain dash "-" instead
- When writing commit messages, NEVER auto-add your agent name as co-author
- Never manually modify CHANGELOG.md files or any files that are marked as auto-generated
- If an issue is research-only, do not close it when its PR merges - leave the issue open
  after the PR is merged so follow-up work can continue.
- Keep a spike's raw notes, probe code and evidence in the repo under `docs/spikes/<topic>/`, never only on a
  branch, in `/persist` or in a session's memory. Carry its conclusions into the lasting docs (specs, decision
  records, READMEs) and link back to the spike folder.
- Every PR MUST link to the issue it addresses using a GitHub keyword in the PR body, so the two stay
  connected for tracking. Use a closing keyword - `Closes #N` (or `Fixes #N` / `Resolves #N`) - when the
  issue should auto-close on merge; use a non-closing keyword instead - `Refs #N` or `Part of #N` - when
  the issue must stay open (research-only, under review, or one part of a multi-part issue). On the
  factory loop the loop writes this link itself, and a loop agent never writes a closing keyword anywhere.
- Before merging, verify the linkage matches intent with `gh pr view <pr> --json closingIssuesReferences`:
  the issue number must appear for a closing PR and be absent for a keep-open PR. Re-check after any
  pipeline rewrite of the PR body - rewrites can silently drop the keyword, and a stray `Closes #N` pasted
  inside description text can wrongly auto-close the wrong issue. On the factory loop, the loop's merge
  queue runs this check.
- When making technical decisions, do not give much weight to development cost.
  Instead, prefer quality, simplicity, robustness, scalability, and long term maintainability.
- When doing bug fixes, always start with reproducing the bug in an E2E setting as closely aligned with how an end user would experience it as possible.
  This makes sure you find the real problem so your fix will actually solve it.
- When end-to-end testing a product, be picky about the UI you see and be obsessed with pixel perfection.
  If something clearly looks off, even if it is not directly related to what you are doing, try to get it fixed along the way
  (a factory loop agent names it in its answer instead, since its change holds only what the brief asks).
- For any PR that changes UI, capture a screenshot (and a short video/GIF for animated/interactive changes)
  using this repo's e2e visual verification tooling (n/a - no UI), upload each capture with `fabriek-evidence-upload pr-<N>/<slug> <file>...`
  and attach the printed URLs to the PR description before the PR is considered ready. Commit an image only when it is a
  durable reference image the repo keeps.
- Keep PR descriptions brief and concise. They are reviewed by a head of engineering, not an engineer,
  so they must be high quality and ready to go without low-level technical detail. Always attach pictures
  (screenshots, and a short video/GIF for animated/interactive changes) when the change is visual.
- Apply that same high standard to engineering excellence: lint, test failures, and test flakiness.
  If you see one, even if it is not caused by what you are working on right now, still get it fixed.
  A factory loop agent fixes it only when it blocks the gates, and otherwise names it in its answer's summary.
- Questions about factory latency, throughput or pipeline cost are answered from factory data via the
  fabriek `query-factory-data` skill, not from guesses.
- When writing to the owner (chat replies, status updates, orchestrator reports, handoffs), lead with what
  needs to happen next and who has to do it. Name each piece of work by what it does, with the issue number at
  most a parenthetical and never the subject of a sentence. Make each issue or PR reference a markdown link to it,
  never a bare `#N`. Prefer short prose; use a table only when it is
  clearly the clearest form, and never stack several. Say plainly what is blocked, what it waits on, and
  whether the owner is the one who must act.
- When creating an epic issue that will be composed of several issues that make up a completed feature, ensure you use the
  proper sub-issue approach in GitHub so that issues appear linked correctly in the UI and the owner can see progress of the epic.

## Dev container is ephemeral

This repo is worked on inside a development container. You are free to install any
tools, system packages, browsers, language runtimes, etc. that you need to get
things working - go ahead and install them in the running container.

But anything you install by hand is lost when the container is rebuilt. It does not
survive a rebuild. So installing a tool is only ever a temporary fix.

Whenever you settle on the right tools/steps to set up a dependency (i.e. you have
confirmed the exact packages/commands that make something work), raise a GitHub
issue labelled `bug` so the dev container build process (`.devcontainer/`) can be
updated to include it permanently. Record in the issue: what breaks without the
dependency, the exact confirmed install commands, and how to bake it into
`.devcontainer/` (feature, `postCreateCommand`, etc.).

- Do NOT edit `.devcontainer/` in the same change that you are doing your feature
  work. Container build changes are applied out of cycle, deliberately, so they do
  not interrupt the container that is currently in use.
- On the factory loop, a loop agent installs nothing and raises no issue. It names the missing
  tool, what breaks without it and the install commands it would use in its answer, and carries
  on with what it can.

## Two ways work gets done

Work in this repo takes one of two paths. A rule that names a path applies only on it.

- **The factory loop.** You are a loop agent when the factory loop started you (your prompt's
  first line is `factory-slot: <path>`) or a loop agent started you. The loop prepared your slot,
  a worktree on the issue's branch, and does the rest: when a builder or fixer ends its turn it
  runs the repo's gate commands in the slot and hands back any failure, so a loop agent runs only
  the subsets it changes and leaves the full gate commands to that stop gate when the repo sets
  them; it opens the PR and writes
  its title, body, issue link and evidence from your answer; it runs review, waits on CI and
  merges through its own queue. Follow your agent definition and your prompt. Work only in your
  slot and push only the issue's branch to `origin`. Never lease, return or create a worktree,
  and never follow a section of this file marked as the manual path. Never write to GitHub: where a rule here says
  to link, describe, attach to, label, merge or raise an issue or a PR, put what it needs in your
  answer and the loop does it.
- **The manual path**, for a person or an interactive session. Code changes go in a worktree.
  Run every canonical command once before the PR opens (they are the same commands CI and
  `.claude/factory-loop.json` `gateCommands` run), then open a plain PR that links its issue.
<!-- end synced -->

<!-- repo-owned: edit freely - fill in the sections below for this repo -->
## Canonical commands

Run these from the repo root. Do not re-derive per-directory commands or run
test suites file-by-file - use a single entrypoint per gate so nothing is ever skipped,
and adding a new test file should require no extra wiring. Each command is quiet on
success and on failure prints only the failing tests or `file:line` errors: run it once
and act on that output. Do not re-run a gate to grep or filter its output, or after it
has passed.

While debugging, run only what you are changing with `npm test -- <id>...`, where an id is
`node`, a `tests/<name>.test.js` file, a `*.test.sh` suite path or a mod directory (for example
`npm test -- plugins/factory-loop` or `npm test -- tests/cli.test.js`); it keeps the sandbox,
PostgreSQL and isolation checks and says it is a subset, not the gate. On the manual path, then run
the gates once at the end; a loop agent leaves them to the stop gate. A full run (no ids) takes a
machine-wide lock and waits for any other full run on the machine; subset runs never wait but share
the CPUs with the runs alive. Do not run `node --test`, `claude plugin test` or a suite's `sh` directly: they skip the
sandbox and the database tests. `TEST_JOBS` sizes a run.

- `npm run lint` - runs shellcheck (config: root `.shellcheckrc`) on every shell script
  under `images/base/`, `features/src/callum-tools/`, `features/test/`,
  `plugins/fabriek/hooks/`, `coder/` and `scripts/`, runs `node --check` on the
  JavaScript under `bin/`, `plugins/` and `scripts/`, and fails if a generated skill is
  out of date (`scripts/build-skills.js --check`) or an agent or skill of the factory loop is
  (`scripts/build-agents.js --check`) or the factory event docs, version lock and
  shapes are stale or a schema breaks its rules (`scripts/build-event-docs.js --check`; fix with
  `npm run build:events`) or a copy of an agent-stack base file under `images/base/` differs
  from the release the Dockerfile pins (`scripts/agent-stack-sync.sh --check`; fix with
  `sh scripts/agent-stack-sync.sh`, never by editing the copy) or a factory database migration is not expand-only
  (`scripts/migration-lint.js`; docs/factory-db.md "Schema compatibility") (`scripts/lint.sh`). The base image
  ships shellcheck; where it is not on PATH, lint falls back to `sh -n` / `bash -n`
  syntax checks and says so. When `terraform` is on PATH (the dev image has it) it also
  runs `terraform fmt -check`, `init` and `validate` on `coder/dev-system`; without it,
  its summary line notes the skip and CI's `ci.yml` runs them.
- `npm test` - the canonical test entrypoint (`scripts/test.sh`); see the
  [test runner reference](docs/architecture.md#test-runner) for job grouping and concurrency. The run is
  sandboxed (shared defaults for events and agentsview use temporary
  directories) and fails if any entries remain in those directories after the suites. It also
  runs a real PostgreSQL (a private cluster, or CI's service) with one throwaway `factory_test_*`
  database per test, and fails if one is left behind.

The factory loop's stop gate (`gateCommands` in `.claude/factory-loop.json`) and CI all run
exactly these two commands:
`ci.yml` runs `npm run lint` (with shellcheck and terraform) and `npm test`
on every pull request and every push to main; CI runs `npm test` as `TEST_SHARD=K/N` shards in
parallel, joined by the `ci` job, while `npm test` with no shard stays the one whole gate. Its `ci` check is the one branch protection
requires. A new test or script check belongs inside one of these entrypoints, not in a
bespoke CI step.

## Dev environment image

This repo's dev environment is `ghcr.io/cbundy/dev-system/dev`: the base image plus
terraform, a PostgreSQL 17 server and TypeScript, built from `.devcontainer/Dockerfile` (the per-repo image pattern every
consumer uses). The desktop dev container builds it locally; `publish-dev-image.yml`
publishes it on changes to `.devcontainer/`, on main, and weekly. Tools only this repo
needs go there, never into `images/base/`. A tool every agent workspace needs goes into
cbundy/agent-stack, whose image `images/base/` is built on; only what the factory needs
goes into `images/base/` here.

## This repo

This is the source of truth for Callum's portable dev system (see docs/architecture.md for the
architecture). Rules specific to working here:

- Shared skills in `plugins/` must stay generic and stateless - no repo-specific state or
  hardcoded paths from a consumer repo. Repo-specific state belongs at repo-local paths in
  the consumer (e.g. `.claude/orchestrator-memory.md`).
- Behavior changes ship by tagging a release; consumers pull. Never advise patching a copy
  of a skill or template inside a consumer repo.
- The `callum-tools` Dev Container Feature is deprecated (#89); the base image in
  `images/base/` is the supported environment. Never add capabilities to the feature or
  the `feature` devcontainer template, and never steer a consumer onto them. Put new
  tooling that every agent workspace needs in cbundy/agent-stack (the base image is built
  `FROM` its image), and only what the factory needs in `images/base/` here. The scripts in
  `features/src/callum-tools/` are still the image's source, so fixing them is fine.
- The files `images/base/AGENT_STACK_FILES` names are copies of cbundy/agent-stack's, byte
  for byte, at the release `ARG AGENT_STACK_VERSION` in `images/base/Dockerfile` pins. Never
  edit one here: change it in cbundy/agent-stack, release it, raise the pin and run
  `sh scripts/agent-stack-sync.sh`; `npm run lint` fails while a copy differs
  (images/base/README.md, "The agent-stack base and the copies of its files").
- Feature PRs never bump `images/base/VERSION`: the release bump PR does
  (`node scripts/release-bump.js X.Y.Z --image A.B.C`, RELEASING.md). The merge queue brings the PR at its head up to date itself, and a loop
  agent leaves a PR that is only behind main alone.
- Templates in `templates/` must keep a clear split between synced content and repo-owned
  values so `callum-dev update` can merge cleanly.
- The `onboard` skill's `SKILL.md` is generated from `docs/onboarding.md` (plus
  `SKILL.src.md` beside it) by `scripts/build-skills.js`. Edit those, then run
  `npm run build:skills`; `npm run lint` fails while the generated file is stale.
- The factory loop's agents and its `judge` and `foreman` skills are generated for each engine,
  Claude Code and OpenCode, from `plugins/factory-loop/src/` by `scripts/build-agents.js`. Edit
  those, then run `npm run build:agents`; `npm run lint` fails while a generated file is stale.
- The factory event reference, version lock and reader shapes are generated from
  `docs/factory-events/schemas/` by `scripts/build-event-docs.js`. Edit the schemas, then run
  `npm run build:events`; `npm run lint` fails while they are stale (docs/factory-events/README.md).
- Test Coder template changes only with `coder/dev-system/push-next.sh` (pushes
  `dev-system-next`). Never run `coder templates push` for `dev-system` yourself, even
  though the token could: promoting to the production template is the owner's step.

This repo is also a consumer of its own templates (`.callum-dev.json`,
`.callum-dev/baseline/`). Run the checkout's own CLI, `node bin/callum-dev.js`, never an
npm dependency on this package. Each release's bump PR (`scripts/release-bump.js`) also
brings the stamp up to date and carries `release-notes/vX.Y.Z.md` (RELEASING.md).

## No Docker in the dev environment (for now)

The dev environment has no Docker access yet (tracked under #114). Changes under
`images/base/`, `.devcontainer/`, `features/` and `coder/` are verified by PR CI:
`publish-base-image.yml` builds the image and runs `images/base/test/test.sh`,
`publish-dev-image.yml` builds and smoke-tests the dev image, `ci.yml` lints the
Coder template, and `test-features.yml` runs the feature tests. Never claim an image, devcontainer or feature-in-container test ran
locally - point to the PR's CI run instead. A loop agent, which answers before the loop opens the PR,
names in its answer's evidence the CI workflow that covers the change.

## Trying skill changes

Sessions in this repo run the *released* fabriek plugin from the marketplace, not this
checkout, so editing `plugins/fabriek/` does not change the running session. In an interactive
session, try a skill or hook change by starting a session with `claude --plugin-dir plugins/fabriek`.
A loop agent cannot start one, and checks the change with `npm test`.

There is no app to boot here. Image, devcontainer and feature changes cannot be exercised
locally (see "No Docker in the dev environment" above), so their evidence is the PR's CI run.
<!-- end repo-owned -->
