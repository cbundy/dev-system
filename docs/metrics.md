# Factory metrics

The factory event log answers the questions below, plus the waste measures at the end. Events are
written by `fabriek-event` and shipped by `factory-event-push-loop` into the factory database
(see [Where events live](factory-events/README.md#where-events-live)). Every saved query here reads
the view `factory.event_log`, or for the workers `factory.workers_status` and
`factory.worker_samples`; none reads the old `factory.events` table or the `nomistakes` mirror. The old log and `factory.events` get no
new rows since the cutover ([#1143](https://github.com/cbundy/dev-system/issues/1143)); the old table holds
only the history before it.

Run the queries with `dev-query --factory` (see "dev-query" in `images/base/README.md`), e.g.
`dev-query --factory -c '<sql>'` or the SQL on stdin, with `-v NAME=VALUE` for the `:'NAME'`
variables. It connects to the factory database read-only and handles the TLS root-cert and
secret-masking details. To run by hand with `psql` instead, you need the reader role's URL and, for
`sslmode=verify-ca`/`verify-full` with a private CA, `PGSSLROOTCERT`.

**The view.** `factory.event_log` has one row per event: the envelope columns (`ts`, `type`,
`type_version`, `repo`, `device`, `actor`, `session_id`, `issue`, `event_id`, and the four version
columns below) and `device_seq`, plus one column for each payload field that the schemas mark
`"x-column": true`. A column is null for a type that lacks the field. The types, their fields and
which of them are columns are in [factory-events/REFERENCE.md](factory-events/REFERENCE.md). Rows
are unique on `event_id` (a UUID the writer makes locally); `issue` joins to GitHub, and to Claude
cost and token metrics through the `issue` and `device` resource attributes the orchestrator sets on
sub-agents.

**Reading rules** (from [Reading events](factory-events/README.md#reading-events)):

- Count a retried write once. Each type names its key: `transition` is one per `(issue, life, seq)`,
  `reviewed` one per `(issue, round, patch)`, `intervention` one per `(issue, who, cause, fact)`
  (a hand-recorded `rescue` has no fact, so each row counts).
- Time a transition by `seq_at`, not `ts`: one logged again after a re-claim keeps its `seq_at`.
- Pick types by name. The queries never exclude "noise" types, so a new type cannot change an answer.
- Percentiles and medians are not SQL: take them in code from the rows a query gives. The shared
  queries also use no `@>` and no `DISTINCT ON` (a window function with `row_number() ... = 1` does
  the job).
- Reading per regime: `factory.event_log` has a `regime` column, the kind of run that wrote the row
  (`factory_loop_v2`, `testbed` or `manual`; see the
  [Regime rule](factory-events/README.md#reading-events) and the
  [Regimes](#regimes) subsection of `fabriek-evaluate`). Null is `unknown`: read it as
  `coalesce(regime, 'unknown')`, and never guess a regime from a device, a workspace name or a path.
  Read any saved query per regime in one of two ways. A filter: add
  `AND coalesce(regime, 'unknown') = '<regime>'` (or `IN (...)` for several) to each read of
  `factory.event_log` in the query. A grouping: put `coalesce(regime, 'unknown') AS regime` in the
  select and in the `GROUP BY`; sections 4, 9c and "Tokens per merged issue" show it in a query of
  their own. A filter names the values it wants and never excludes one, so leaving testbed out is
  `IN ('factory_loop_v2', 'manual', 'unknown')`, never `<> 'testbed'`. The filter applies to every
  saved query as written, whether or not its section shows a per-regime form.

Types these queries read, besides the stages `ready`, `claimed`, `transition` (the loop's record,
whose `to_state` is the issue's state: `queued`, `designing`, `building`, `reviewing`, `fixing`,
`merge-queue`, `parked`, `waiting` or `closed`), `merged`, `abandoned` and `requeued`:

- `closed` is logged by `fabriek-sweep` (actor `sweep`) for issues closed outside the factory;
  the [factory event log reference](../images/base/README.md#factory-event-log) defines which issues
  it checks. Its `reason` is GitHub's close reason verbatim (`completed`, `not_planned` or
  `duplicate`; null when GitHub gives none). It releases a claim like `merged` does, but throughput
  and lead-time queries keep counting `merged` only. Two devices sweeping before either has pushed
  can both log it, so count identical consecutive rows once.
- `requeued` is a claim given back to the queue: the lease ran out (`reason` `lease-expired`) or the
  loop's reconcile found no live work behind it (`reason` `reconcile`). `abandoned` ends the issue
  for the factory; its `reason` is `dropped`, `split`, `triage`, `reconcile`, `rejected` (the lives
  cap was reached and the issue is labelled `factory:rejected`) or `other`.
- `reviewed`: one review result, with `verdict` (`approve`, `changes` or `unknown`), `round` and
  `patch`. `finding_handled`: a fixer's disposition of one finding, `outcome` `fixed` or `declined`
  (actor `fixer`). `intervention`: someone had to step in that the plan did not foresee, with `who`
  (`person` or `loop`), `cause` (a code of [v2 SPEC 7.2](factory-loop/v2/SPEC.md#72-interventions)),
  `life` and `fact`; `issue` is null for a fleet-level one. These three are never a stage and never
  progress, and never decide whether an issue is final.
- `loop_entry` and `loop_passes` are the factory loop's own bookkeeping
  ([DECISIONS D-09](factory-loop/DECISIONS.md)): agent starts and ends, judgment wakes and their
  answers, and a pass summary once a minute. They are never a stage and never progress: no query here
  counts them as an issue event, and `fabriek-factory-state` and `heartbeat-state` ignore them.
  Only "alive" in the waiting split counts any row of a device, `usage` and these included, since a
  loop that logs is a device at work.
- `claim_lost` is logged by `fabriek-claim` on exit 3 (`holder` says who holds the issue, `race`
  whether both devices claimed at once). `claim_renewed` is the lease heartbeat, not progress.
  `test_weakened` is one flagged commit of a merged PR. `implementer_routed` is the model chosen for
  a build and `designer_routed` the model chosen for a design (reason `default`, `hash`, `label`, `fallback`, or `setting` when a
  setting names the role's model).

The four version columns (`base_image`, `dev_image`, `template_version`, `plugin_version`: what
`dev-version --json` calls the running base image, dev image, Coder template version and fabriek
plugin version) are filled for events written by base image 2.26.0 and later; earlier rows are null.
To compare releases, filter on them:

```sql
select plugin_version, count(*) from factory.event_log
where type = 'merged' and base_image = '2.26.0' group by plugin_version;
```

Subscribe to new events with `LISTEN factory_events`: each insert notifies `{"event_id": ...}` only, and a reader
looks the row up in `factory.event_log` by `event_id`. `LISTEN factory_workers` gets an empty payload on each
heartbeat: re-read `factory.workers_status`.

## Data coverage

Check coverage before quoting any window, and never extrapolate before it.

- `factory.event_log` starts at 2026-10-16T02:00Z, where the owner started the replay of the old
  log into the factory database ([replay.md](factory-events/replay.md)). Earlier history is only in
  the old `factory.events` table, which these queries do not read.
- Per device and repo, the earliest and latest row:
  `select device, min(ts), max(ts) from factory.event_log where repo = '<owner/name>' group by device`.
- Per regime, the rows by the kind of run that wrote them:
  `select regime, count(*) from factory.event_log where repo = '<owner/name>' group by regime`.
  A null regime means an older row or an unset regime (see
  [Regime](factory-events/README.md#reading-events)). Reading any query per regime is the
  "Reading per regime" rule above.
- A device whose container is stale (older than the base image that ships the push loops) pushes
  nothing, so a missing device means missing data, not zero work.

## 1. Lead time by stage

Per issue, the time between the first occurrence of each stage on the way to a merge: `ready`,
`claimed`, the first `transition` to building, to reviewing and to merge-queue (timed by `seq_at`),
and `merged`. `ready` can repeat when a watcher restarts with a stale `--known`, so the query uses the
first one per issue. The columns are `waiting_for_claim` (ready to claimed), `design` (claimed to
building), `implementation` (building to reviewing), `review` (reviewing to merge-queue),
`waiting_for_merge` (merge-queue to merged) and `total` (ready to merged). A stage the issue never
reached gives NULL. The loop's transitions come within two minutes of the old stage lines, so a stage
time can differ from an answer given from the old log by up to 120 seconds.

```sql
WITH stages AS (
  SELECT repo, issue, type AS stage, min(ts) AS at_ts
  FROM factory.event_log
  WHERE issue IS NOT NULL AND type IN ('ready', 'claimed', 'merged')
  GROUP BY repo, issue, type
  UNION ALL
  SELECT repo, issue, to_state, min(seq_at)
  FROM factory.event_log
  WHERE issue IS NOT NULL AND type = 'transition' AND to_state IN ('building', 'reviewing', 'merge-queue')
  GROUP BY repo, issue, to_state
)
SELECT repo, issue,
  min(at_ts) FILTER (WHERE stage = 'claimed')     - min(at_ts) FILTER (WHERE stage = 'ready')       AS waiting_for_claim,
  min(at_ts) FILTER (WHERE stage = 'building')    - min(at_ts) FILTER (WHERE stage = 'claimed')     AS design,
  min(at_ts) FILTER (WHERE stage = 'reviewing')   - min(at_ts) FILTER (WHERE stage = 'building')    AS implementation,
  min(at_ts) FILTER (WHERE stage = 'merge-queue') - min(at_ts) FILTER (WHERE stage = 'reviewing')   AS review,
  min(at_ts) FILTER (WHERE stage = 'merged')      - min(at_ts) FILTER (WHERE stage = 'merge-queue') AS waiting_for_merge,
  min(at_ts) FILTER (WHERE stage = 'merged')      - min(at_ts) FILTER (WHERE stage = 'ready')       AS total
FROM stages
GROUP BY repo, issue
HAVING bool_or(stage = 'merged')
ORDER BY min(at_ts) FILTER (WHERE stage = 'merged') DESC;
```

## 2. First-pass gate pass rate

The share of issues whose first trip through review went green with no setback: the first
`transition` to merge-queue (green) comes before the first `transition` to fixing (setback).

```sql
WITH per_issue AS (
  SELECT repo, issue,
    min(seq_at) FILTER (WHERE type = 'transition' AND to_state = 'merge-queue') AS first_green,
    min(seq_at) FILTER (WHERE type = 'transition' AND to_state = 'fixing')      AS first_setback
  FROM factory.event_log
  WHERE issue IS NOT NULL
  GROUP BY repo, issue
)
SELECT repo,
  count(*) FILTER (WHERE first_green IS NOT NULL)                                             AS reached_green,
  count(*) FILTER (WHERE first_green IS NOT NULL
                   AND (first_setback IS NULL OR first_setback > first_green))                AS first_pass,
  round(100.0 * count(*) FILTER (WHERE first_green IS NOT NULL
                                 AND (first_setback IS NULL OR first_setback > first_green))
        / nullif(count(*) FILTER (WHERE first_green IS NOT NULL), 0), 1)                      AS first_pass_pct
FROM per_issue
GROUP BY repo;
```

## 2b. Gate waits

How long the stop gate waited for a turn, and how long it ran, per gate run. The loop writes one
`gate_run` event for each `gate-pass`, `gate-fail` and `gate-unknown` line of the workspace
companion (`rules-gates.ts`, v2 SPEC 10.6). `wait_ms` is the time before it got a turn plus the time it waited for one of the container's
gate slots (v2 SPEC 10.6; 0 when it took both at once or there is no limit), `run_ms` the time the commands ran (0 when they never
did), `queued_behind` how many gates held a turn or waited ahead when it asked, `concurrency` the
limit it ran under (null: none), and `started_at` when it asked for its turn. A retried write can
repeat an event, so each run counts once per (issue, life, seq, started_at). The query reads the
columns migration 0002 lifted into `factory.event_log` and gives one row per run. There are no
rows before a loop with this rule has run.

How often agents' own gate-command runs (`npm test` run by an agent) waited for the container's gate
slots or were refused by them (the second command gives the per-day counts of runs, waits and refusals). The wrapper writes an `agent-gate` line to the companion's log
(`<loop dir>/companion.jsonl`) when each ends or is refused; they are not events, so read the file:

```sh
jq -c 'select(.cause == "agent-gate") | {at, issue, command, waitMs, refused, ms}' <loop dir>/companion.jsonl
jq -rs '[.[] | select(.cause == "agent-gate")] | group_by(.at[:10])[] | {day: .[0].at[:10], runs: length, waited: map(select(.waitMs > 1000)) | length, refused: map(select(.refused)) | length}' <loop dir>/companion.jsonl
```

A stop gate's own wait for a container slot is `slotWaitMs` on its settling line, also counted in
`waitMs`.

A pass row can carry `flaky` (and, when true, `failed_tests` and `failed_at` of the fail it followed)
and a fail row `failed_tests`; section 2d reads them.

Take the p50 and p95 of `wait_ms` and `run_ms` per `day` in code (docs/factory-events/README.md:
percentiles and medians are not SQL); a count and a mean per day are safe in SQL.

```sql
SELECT repo, issue, life, seq, started_at, started_at::date AS day,
  min(result)         AS result,
  min(wait_ms)        AS wait_ms,
  min(run_ms)         AS run_ms,
  min(concurrency)    AS concurrency,
  min(queued_behind)  AS queued_behind
FROM factory.event_log
WHERE type = 'gate_run'
GROUP BY repo, issue, life, seq, started_at
ORDER BY started_at DESC;
```

How often the stop gate hook itself failed or was cut off (the engine gives a hook 10 s of budget
that host calls pause, v2 SPEC 10.6). Every `gate-unknown` line is an `intervention` with cause
`gate-unknown`; a cap wait or a gate that could not run also gives a `gate_run` with result
`unknown`, but the hook's own `.catch` line has no `waitMs` and gives none. So per day, the excess
of the first count over the second is the hook failures and cut-offs; its reason (the
intervention's detail) reads `the stop gate hook failed (...)`, with the engine's error.

```sql
SELECT repo, day, sum(unknowns) AS gate_unknown_interventions, sum(runs) AS gate_run_unknown,
  sum(unknowns) - sum(runs) AS hook_failures
FROM (
  SELECT repo, ts::date AS day, count(*) AS unknowns, 0 AS runs
  FROM factory.event_log WHERE type = 'intervention' AND cause = 'gate-unknown'
  GROUP BY repo, ts::date
  UNION ALL
  SELECT repo, ts::date, 0, count(DISTINCT (issue, life, seq, started_at))
  FROM factory.event_log WHERE type = 'gate_run' AND result = 'unknown'
  GROUP BY repo, ts::date
) x
GROUP BY repo, day
ORDER BY repo, day DESC;
```

How often a restart cut a stop gate, and what became of it (v2 SPEC 10.6). The companion re-runs
a cut gate when its slot's marker still names the attempt (`gate-rerun`) and gives it up
otherwise (`gate-cut`); each is an `intervention` with that cause. A re-run's outcome is the first
`gate_run` of the same issue and life that started after that row. A re-run that failed ends the
held step lost, which shows as a `free:load` intervention. So per repo and day: the re-runs, the
cuts, and the re-runs by outcome (no outcome yet shows as NULL).

```sql
SELECT i.repo, i.ts::date AS day, i.cause, g.result, count(*) AS n
FROM factory.event_log i
LEFT JOIN LATERAL (
  SELECT result FROM factory.event_log r
  WHERE r.type = 'gate_run' AND r.repo = i.repo AND r.issue = i.issue AND r.life = i.life
    AND r.started_at > i.ts AND i.cause = 'gate-rerun'
  ORDER BY r.started_at LIMIT 1
) g ON true
WHERE i.type = 'intervention' AND i.cause IN ('gate-rerun', 'gate-cut')
GROUP BY i.repo, i.ts::date, i.cause, g.result
ORDER BY i.repo, day DESC, i.cause;
```

Writer steps that ended before their gate (v2 SPEC 10.8). The loop ends a gated build or fix step
only on that attempt's settling gate line, so after the release that added the rule every row's
`hold_ms` is zero or more, and `ended_early` is false. A row with `ended_early` true is a step
that closed while its stop gate still ran or was about to. It joins the done `loop_entry` of a
build or fix step (its key carries the life and seq) to the `gate_run` events of the same issue,
life and seq that started at or after the step's `started_at`; a gate's end is its `started_at`
plus `wait_ms` plus `run_ms`. Count `ended_early` per `day` in code, and take the p50 and p95 of
`hold_ms` (what the hold added) there too; steps with no gate run give no row.

```sql
WITH steps AS (
  SELECT repo, issue, key,
    substring(key from '^i[0-9]+/l([0-9a-z]+)/s[0-9]+/(?:build|fix)/a[0-9]+$')      AS life,
    substring(key from '^i[0-9]+/l[0-9a-z]+/s([0-9]+)/(?:build|fix)/a[0-9]+$')::int AS seq,
    min(started_at) AS started_at, min(ended_at) AS ended_at
  FROM factory.event_log
  WHERE type = 'loop_entry' AND kind = 'agent-step' AND status = 'done'
    AND key ~ '^i[0-9]+/l[0-9a-z]+/s[0-9]+/(build|fix)/a[0-9]+$'
  GROUP BY repo, issue, key
),
gates AS (
  SELECT repo, issue, life, seq, started_at,
    started_at + (min(wait_ms) + min(run_ms)) * interval '1 millisecond' AS gate_end
  FROM factory.event_log
  WHERE type = 'gate_run'
  GROUP BY repo, issue, life, seq, started_at
)
SELECT s.repo, s.issue, s.key, s.ended_at::date AS day, s.ended_at, max(g.gate_end) AS last_gate_end,
  max(g.gate_end) > s.ended_at AS ended_early,
  round(extract(epoch FROM s.ended_at - max(g.gate_end)) * 1000)::bigint AS hold_ms
FROM steps s
JOIN gates g ON g.repo = s.repo AND g.issue = s.issue AND g.life = s.life AND g.seq = s.seq
  AND g.started_at >= s.started_at
WHERE s.ended_at IS NOT NULL
GROUP BY s.repo, s.issue, s.key, s.ended_at
ORDER BY s.ended_at DESC;
```

## 2c. Wind-downs

How long a stop of the loop waited for running steps, and what the cap cost. The loop writes one
`wind_down` event per stop, not per issue (`wind_down.v1.json`). `requested_at` is when the stop
was asked for, `stopped_at` when the loop stopped, `waited_ms` the wait against `cap_ms`, and
`outcome` how it ended (`idle`, `cap`, `now`, `off`; with `off` the stop is at once and `waited_ms`
is 0). `cut_at_stop` counts the steps still running that were cut, and `cut_at_stop_keys` lists
their loop keys. A retried write can repeat an event, so each stop counts once per (repo, device,
requested_at). The queries read the columns migration 0004 lifted into `factory.event_log` and
take `-v repo=... -v since=...`. There are no rows until the producer (#842) ships.

The median and p90 of `waited_ms` come from (a) in code (nearest rank), not from SQL.

(a) One row per stop:

```sql
SELECT repo, device, requested_at,
  min(stopped_at)    AS stopped_at,
  min(outcome)       AS outcome,
  min(waited_ms)     AS waited_ms,
  min(cap_ms)        AS cap_ms,
  min(cut_at_stop)   AS cut_at_stop,
  min(trigger)       AS trigger
FROM factory.event_log
WHERE type = 'wind_down' AND repo = :'repo' AND requested_at >= :'since'::timestamptz
GROUP BY repo, device, requested_at
ORDER BY requested_at DESC;
```

(b) A summary per repo: stops, the share that hit the cap, and the mean steps cut per stop:

```sql
WITH stops AS (
  SELECT repo, device, requested_at,
    min(outcome) AS outcome, min(cut_at_stop) AS cut_at_stop
  FROM factory.event_log
  WHERE type = 'wind_down' AND repo = :'repo' AND requested_at >= :'since'::timestamptz
  GROUP BY repo, device, requested_at
)
SELECT repo,
  count(*)                                                        AS stops,
  round(count(*) FILTER (WHERE outcome = 'cap')::numeric / count(*), 3) AS cap_share,
  round(avg(cut_at_stop), 2)                                      AS mean_cut_per_stop
FROM stops
GROUP BY repo;
```

(c) Each cut step and its re-run: the first `transition` after `stopped_at` with the same repo,
issue, life and step. `rerun_via` `free:load` with table row `U1` is the free re-run (v2 SPEC 5.1,
docs/factory-loop/v2/SPEC.md:528, 731-733). Any other via is the cost of the cap: the attempt's
free re-run was already spent. Null means no re-run yet. A seq key
(`i<N>/l<life>/s<seq>/<step>/a<n>`) and a review key (`i<N>/l<life>/review/<patch7>/r<round>/a<n>`)
both parse; a review key's step is `review`.

```sql
WITH stops AS (
  SELECT repo, device, requested_at,
    min(stopped_at) AS stopped_at, min(cut_at_stop_keys::text)::jsonb AS keys
  FROM factory.event_log
  WHERE type = 'wind_down' AND repo = :'repo' AND requested_at >= :'since'::timestamptz
  GROUP BY repo, device, requested_at
), cuts AS (
  SELECT s.repo, s.device, s.requested_at, s.stopped_at, k.key,
    substr(split_part(k.key, '/', 1), 2)::int AS issue,
    substr(split_part(k.key, '/', 2), 2)      AS life,
    CASE WHEN split_part(k.key, '/', 3) = 'review' THEN 'review'
         ELSE split_part(k.key, '/', 4) END   AS step
  FROM stops s, jsonb_array_elements_text(s.keys) AS k(key)
), first_after AS (
  SELECT c.*, (SELECT min(t.seq_at) FROM factory.event_log t
               WHERE t.type = 'transition' AND t.repo = c.repo AND t.issue = c.issue
                 AND t.life = c.life AND t.step = c.step AND t.seq_at > c.stopped_at) AS rerun_at
  FROM cuts c
)
SELECT f.repo, f.requested_at, f.key, f.issue, f.life, f.step, f.rerun_at,
  min(t.via) AS rerun_via, min(t.table_row) AS table_row
FROM first_after f
LEFT JOIN factory.event_log t
  ON t.type = 'transition' AND t.repo = f.repo AND t.issue = f.issue
 AND t.life = f.life AND t.step = f.step AND t.seq_at = f.rerun_at
GROUP BY f.repo, f.device, f.requested_at, f.key, f.issue, f.life, f.step, f.rerun_at
ORDER BY f.requested_at DESC, f.key;
```

(d) Stops by trigger (`restart-self` is the loop's own restart for an update, `coder-stop` a Coder
stop): the count, the cap share and the mean steps cut. It answers whether the loop's own restarts
wind down like Coder stops and whether the cap is enough for them:

```sql
WITH stops AS (
  SELECT repo, device, requested_at,
    min(trigger) AS trigger, min(outcome) AS outcome, min(cut_at_stop) AS cut_at_stop
  FROM factory.event_log
  WHERE type = 'wind_down' AND repo = :'repo' AND requested_at >= :'since'::timestamptz
  GROUP BY repo, device, requested_at
)
SELECT repo, trigger,
  count(*)                                                        AS stops,
  round(count(*) FILTER (WHERE outcome = 'cap')::numeric / count(*), 3) AS cap_share,
  round(avg(cut_at_stop), 2)                                      AS mean_cut_per_stop
FROM stops
GROUP BY repo, trigger
ORDER BY repo, trigger;
```

## 2d. Flaky tests

Which tests passed on a re-run of the same code, how often, and where. Two events carry it, both
from the loop. A `gate_run` pass row has `flaky` true when the run just before it, in the same issue
and life, failed on the same head and both slots were clean; `failed_tests` then holds the names from
the fail before it and `failed_at` when that run started (`gate_run.v1.json`). A `ci-rerun`
`intervention` row with `flaky` true records the re-run's result as a second row for the same fact, so
section 9 still counts the fact once; its `failed_jobs` and `failed_tests` name what failed
(`intervention.v1.json`). A retried write can repeat a row, so a gate flake counts once per (issue,
life, seq, started_at) and a CI flake once per (issue, fact). A row with `flaky` false is not a flake.
The queries read the columns migration 0011 lifted into `factory.event_log` and take
`-v repo=... -v since=...`; `since` filters on when the flake passed. There are no gate rows until
its producer (#1026) ships; the CI rows come from the loop's flake rule (v2 SPEC 8.5).

The first query gives one row per flake per test. `source` is `gate` or `ci`; `job` is null for the
gate and the failed jobs for CI; `test` is null when no name was recorded; `failed_at` is the gate's
`failed_at`, or for CI the time of the first `ci-rerun` row for the fact; `passed_at` is the flake
row's time. The second lists each test with its flake count, first and last flake and the issues it
hit.

```sql
-- one row per flake per test
WITH gate AS (
  -- a gate flake: the flaky pass row, once per (issue, life, seq, started_at) however often it was written
  SELECT repo, issue, life, seq, started_at, max(head) AS head,
    min(failed_at) AS failed_at, min(ts) AS passed_at,
    (array_agg(failed_tests ORDER BY ts, device, device_seq))[1] AS tests
  FROM factory.event_log
  WHERE type = 'gate_run' AND flaky = true AND repo = :'repo' AND ts >= :'since'
  GROUP BY repo, issue, life, seq, started_at
), first_rerun AS (
  SELECT repo, issue, coalesce(fact, event_id::text) AS fact, min(ts) AS rerun_at
  FROM factory.event_log
  WHERE type = 'intervention' AND cause = 'ci-rerun' AND repo = :'repo'
  GROUP BY repo, issue, coalesce(fact, event_id::text)
), ci AS (
  -- a CI flake: the ci-rerun row with flaky = true, once per (issue, fact)
  SELECT repo, issue, coalesce(fact, event_id::text) AS fact, max(life) AS life, max(head) AS head,
    min(ts) AS passed_at,
    (array_agg(failed_jobs ORDER BY ts, device, device_seq))[1] AS jobs,
    (array_agg(failed_tests ORDER BY ts, device, device_seq))[1] AS tests
  FROM factory.event_log
  WHERE type = 'intervention' AND cause = 'ci-rerun' AND flaky = true AND repo = :'repo' AND ts >= :'since'
  GROUP BY repo, issue, coalesce(fact, event_id::text)
), flakes AS (
  SELECT 'gate' AS source, repo, issue, life, head, NULL::text AS job, failed_at, passed_at,
    CASE WHEN jsonb_typeof(tests) = 'array' THEN tests ELSE '[]'::jsonb END AS tests
  FROM gate
  UNION ALL
  SELECT 'ci', c.repo, c.issue, c.life, c.head,
    (SELECT string_agg(j, ', ' ORDER BY j)
       FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.jobs) = 'array' THEN c.jobs ELSE '[]'::jsonb END) AS j),
    f.rerun_at, c.passed_at,
    CASE WHEN jsonb_typeof(c.tests) = 'array' THEN c.tests ELSE '[]'::jsonb END
  FROM ci c
  LEFT JOIN first_rerun f ON f.repo = c.repo AND f.issue IS NOT DISTINCT FROM c.issue AND f.fact = c.fact
)
SELECT f.source, f.repo, f.issue, f.life, f.head, f.job, t.test, f.failed_at, f.passed_at
FROM flakes f
LEFT JOIN LATERAL jsonb_array_elements_text(f.tests) AS t(test) ON true
ORDER BY f.passed_at DESC, f.source, f.issue, t.test;
```

```sql
-- each test per repo: how often it flaked, when, and in how many issues
WITH gate AS (
  -- a gate flake: the flaky pass row, once per (issue, life, seq, started_at) however often it was written
  SELECT repo, issue, life, seq, started_at, max(head) AS head,
    min(failed_at) AS failed_at, min(ts) AS passed_at,
    (array_agg(failed_tests ORDER BY ts, device, device_seq))[1] AS tests
  FROM factory.event_log
  WHERE type = 'gate_run' AND flaky = true AND repo = :'repo' AND ts >= :'since'
  GROUP BY repo, issue, life, seq, started_at
), first_rerun AS (
  SELECT repo, issue, coalesce(fact, event_id::text) AS fact, min(ts) AS rerun_at
  FROM factory.event_log
  WHERE type = 'intervention' AND cause = 'ci-rerun' AND repo = :'repo'
  GROUP BY repo, issue, coalesce(fact, event_id::text)
), ci AS (
  -- a CI flake: the ci-rerun row with flaky = true, once per (issue, fact)
  SELECT repo, issue, coalesce(fact, event_id::text) AS fact, max(life) AS life, max(head) AS head,
    min(ts) AS passed_at,
    (array_agg(failed_jobs ORDER BY ts, device, device_seq))[1] AS jobs,
    (array_agg(failed_tests ORDER BY ts, device, device_seq))[1] AS tests
  FROM factory.event_log
  WHERE type = 'intervention' AND cause = 'ci-rerun' AND flaky = true AND repo = :'repo' AND ts >= :'since'
  GROUP BY repo, issue, coalesce(fact, event_id::text)
), flakes AS (
  SELECT 'gate' AS source, repo, issue, life, head, NULL::text AS job, failed_at, passed_at,
    CASE WHEN jsonb_typeof(tests) = 'array' THEN tests ELSE '[]'::jsonb END AS tests
  FROM gate
  UNION ALL
  SELECT 'ci', c.repo, c.issue, c.life, c.head,
    (SELECT string_agg(j, ', ' ORDER BY j)
       FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.jobs) = 'array' THEN c.jobs ELSE '[]'::jsonb END) AS j),
    f.rerun_at, c.passed_at,
    CASE WHEN jsonb_typeof(c.tests) = 'array' THEN c.tests ELSE '[]'::jsonb END
  FROM ci c
  LEFT JOIN first_rerun f ON f.repo = c.repo AND f.issue IS NOT DISTINCT FROM c.issue AND f.fact = c.fact
)
SELECT f.repo, t.test, count(*) AS flakes, min(f.passed_at) AS first_flake, max(f.passed_at) AS last_flake,
  count(DISTINCT f.issue) AS issues
FROM flakes f
CROSS JOIN LATERAL jsonb_array_elements_text(f.tests) AS t(test)
GROUP BY f.repo, t.test
ORDER BY flakes DESC, last_flake DESC, t.test;
```

The flake bug rule (v2 SPEC 8.5, rule F1) files one bug for a test with at least `flakeBugMin`
flakes in the last `flakeWindowDays`, and comments on that bug for each later flake. It reads this
query: one row per flake per test, as the first query counts them, with the event id of the flake's
first row (the identity a bug's comment is keyed by), the test's name hashed (the first 16 hex digits
of its sha256, which the bug's marker carries) and the failed jobs of a CI flake. The loop runs it
with `-v repo=... -v since=...`, `since` being now minus `flakeWindowDays`. The loop's copy of the
query (`FLAKES_SQL` in `plugins/factory-loop/hooks/v2/sources-flakes.ts`) is held identical to this one
by `tests/metrics-flakes.test.js`.

```sql
-- the bug rule's read: one row per flake per test, with the event id and the test's hash
WITH gate AS (
  SELECT repo, issue, life, seq, started_at, max(head) AS head, min(ts) AS passed_at,
    (array_agg(event_id ORDER BY ts, device, device_seq))[1] AS event_id,
    (array_agg(failed_tests ORDER BY ts, device, device_seq))[1] AS tests
  FROM factory.event_log
  WHERE type = 'gate_run' AND flaky = true AND repo = :'repo' AND ts >= :'since'
  GROUP BY repo, issue, life, seq, started_at
), ci AS (
  SELECT repo, issue, coalesce(fact, event_id::text) AS fact, max(head) AS head, min(ts) AS passed_at,
    (array_agg(event_id ORDER BY ts, device, device_seq))[1] AS event_id,
    (array_agg(failed_jobs ORDER BY ts, device, device_seq))[1] AS jobs,
    (array_agg(failed_tests ORDER BY ts, device, device_seq))[1] AS tests
  FROM factory.event_log
  WHERE type = 'intervention' AND cause = 'ci-rerun' AND flaky = true AND repo = :'repo' AND ts >= :'since'
  GROUP BY repo, issue, coalesce(fact, event_id::text)
), flakes AS (
  SELECT 'gate' AS source, event_id, issue, head, passed_at, NULL::text AS job,
    CASE WHEN jsonb_typeof(tests) = 'array' THEN tests ELSE '[]'::jsonb END AS tests
  FROM gate
  UNION ALL
  SELECT 'ci', event_id, issue, head, passed_at,
    (SELECT string_agg(j, ', ' ORDER BY j)
       FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(jobs) = 'array' THEN jobs ELSE '[]'::jsonb END) AS j),
    CASE WHEN jsonb_typeof(tests) = 'array' THEN tests ELSE '[]'::jsonb END
  FROM ci
)
SELECT f.event_id, f.source, f.issue, f.head,
  to_char(f.passed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS passed_at, t.test, f.job,
  left(encode(sha256(convert_to(t.test, 'UTF8')), 'hex'), 16) AS hash
FROM flakes f
CROSS JOIN LATERAL jsonb_array_elements_text(f.tests) AS t(test)
ORDER BY f.passed_at, f.event_id, t.test;
```

The rule writes one `loop_entry` tell (`wake` `flake-bug`) for each bug it files. It carries the
decision (`ready`, or `held` when `flakeBugReadyCap` open flake bugs were already ready or in flight),
the test (`flake_test`), how many flakes the window held (`flakes`, `window_days`), the first of them
(`first_flake_at`) and the bug (`filed_issue`). The tell is written when the bug exists, and again as
it is delivered, so the queries below group by the bug. The first gives the time from a test's first
flake to its fix merging; the second, the daily summary, counts the bugs filed, readied, held, fixed
(closed or merged) and still open, and how often the cap held one. A bug closed without a merge
counts as fixed in the summary and has no row in the first.

```sql
-- time from a test's first flake to its fix merging, per flake bug
WITH bugs AS (
  SELECT repo, filed_issue, max(flake_test) AS flake_test, min(first_flake_at) AS first_flake,
    min(ts) AS filed_at, bool_or(decision = 'ready') AS readied
  FROM factory.event_log
  WHERE type = 'loop_entry' AND wake = 'flake-bug' AND filed_issue IS NOT NULL AND repo = :'repo' AND ts >= :'since'
  GROUP BY repo, filed_issue
)
SELECT b.filed_issue AS bug, b.flake_test, b.first_flake, b.filed_at, b.readied, m.merged_at,
  m.merged_at - b.first_flake AS first_flake_to_merge
FROM bugs b
LEFT JOIN LATERAL (
  SELECT min(ts) AS merged_at FROM factory.event_log
  WHERE type = 'merged' AND repo = b.repo AND issue = b.filed_issue
) m ON true
ORDER BY b.first_flake, b.filed_issue;
```

```sql
-- the daily summary: flake bugs filed, readied, held, fixed and still open
WITH bugs AS (
  SELECT repo, filed_issue, min(ts) AS filed_at,
    bool_or(decision = 'ready') AS readied, bool_or(decision = 'held') AS held
  FROM factory.event_log
  WHERE type = 'loop_entry' AND wake = 'flake-bug' AND filed_issue IS NOT NULL AND repo = :'repo'
  GROUP BY repo, filed_issue
), ended AS (
  SELECT repo, issue, min(ts) AS ended_at
  FROM factory.event_log
  WHERE type IN ('closed', 'merged') AND repo = :'repo' AND issue IS NOT NULL
  GROUP BY repo, issue
)
SELECT count(*) FILTER (WHERE b.filed_at >= :'since') AS filed,
  count(*) FILTER (WHERE b.filed_at >= :'since' AND b.readied) AS readied,
  count(*) FILTER (WHERE b.filed_at >= :'since' AND b.held) AS held,
  count(*) FILTER (WHERE e.ended_at >= :'since') AS fixed,
  count(*) FILTER (WHERE e.ended_at IS NULL) AS still_open
FROM bugs b
LEFT JOIN ended e ON e.repo = b.repo AND e.issue = b.filed_issue;
```

## 2e. Gate memory

How much memory a stop gate adds. The workspace companion reads the container's cgroup
(`memory.current`, `memory.max`) when a gate starts to run, every 5 s while it runs and once when
it ends, and writes the first reading, the highest one and the limit on the gate's settling line;
the loop copies them onto the `gate_run` event as `mem_start_bytes`, `mem_peak_bytes` and
`mem_limit_bytes` (left out when the cgroup could not be read, and on a gate that never got a
turn). The test hook `FACTORY_GATE_CGROUP_DIR` names another cgroup directory.

The reading is container-wide. At concurrency above 1 other gates run in the same container and
their memory overlaps this one's, so the query groups by `concurrency`: the `concurrency` 1 rows
are the nearest to one gate's own memory. This is the per-slot estimate the memory cap (#1127)
uses (`slotMemoryMiB: auto`: the p90, nearest rank, of `mem_peak_bytes - mem_start_bytes`, once at
least 3 runs are in the loop's 6-day companion window, else 3072 MiB). A retried write can repeat an event, so each run counts once per (issue, life, seq,
started_at). Take percentiles in code.

```sql
WITH runs AS (
  SELECT repo, issue, life, seq, started_at,
    min(concurrency) AS concurrency,
    min(mem_peak_bytes) - min(mem_start_bytes) AS added_bytes
  FROM factory.event_log
  WHERE type = 'gate_run' AND mem_start_bytes IS NOT NULL AND mem_peak_bytes IS NOT NULL
    AND started_at >= :'since'::timestamptz
  GROUP BY repo, issue, life, seq, started_at
)
SELECT repo, concurrency,
  count(*)                    AS runs,
  round(avg(added_bytes))     AS avg_added_bytes,
  max(added_bytes)            AS max_added_bytes
FROM runs
GROUP BY repo, concurrency
ORDER BY repo, concurrency;
```

The loop holds at most `min(maxInFlightIssues, ceiling)` issues, where the ceiling is
`max(1, floor((memory - memoryReserveMiB) / estimate))` (`memory`: the cgroup's `memory.max`, else
`/proc/meminfo` MemTotal, read once per process). Each pass line of the decision log carries
`cap: {effective, configured, ceiling, memoryBytes, estimateBytes, estimateSource}`
(`estimateSource`: `setting`, `measured` or `default`), so a held issue is told apart: the S1/W1 skip
text names `memory ceiling` only when the ceiling was the lower bound. When the configured cap is
above the ceiling the loop tells the owner once per pair (`loop_entry` wake `capacity`).

```sh
jq -c 'select(.cap != null) | {at, cap}' /persist/claude/factory-loop/<owner>__<name>/decisions-*.jsonl
jq -c 'select(.cap.ceiling != null and .cap.ceiling < .cap.configured) | {at, cap}' /persist/claude/factory-loop/<owner>__<name>/decisions-*.jsonl
```

Untracked files a prepare or free left out and removed unsaved (over 50 MB, or core dumps), and slots that stayed leased because their free used up its attempts:

```sh
jq -c '. as $d | .outcomes[]? | select((.summary // "") | test("left out")) | {at: $d.at, key, summary}' /persist/claude/factory-loop/*/decisions-*.jsonl
jq -c '. as $d | .skipped[]? | select(.rule == "W2" and (.why | startswith("W2: stalled"))) | {at: $d.at, issue, why}' /persist/claude/factory-loop/*/decisions-*.jsonl
```

### Heartbeat twins of the loop's own workspace

The heartbeat guard leaves out a recent beat from the loop's own Coder workspace under another
device name (a mislabelled twin, cbundy/dev-system#1051) and records it as `railTwins` (device and
age in seconds) on that pass line. Which passes left out a twin, and which device:

```sh
jq -c 'select(.railTwins != null) | {at, railTwins}' /persist/claude/factory-loop/<owner>__<name>/decisions-*.jsonl
```

The condition itself: which Coder workspaces beat under more than one device name in the last day.

```sql
SELECT coder_workspace, count(DISTINCT device) AS devices, array_agg(DISTINCT device ORDER BY device) AS names
FROM factory.workers_status
WHERE coder_workspace IS NOT NULL AND coder_workspace <> ''
  AND last_seen > now() - interval '1 day'
GROUP BY coder_workspace
HAVING count(DISTINCT device) > 1
ORDER BY coder_workspace;
```

## 3. Reviewer false-positive rate

`finding_handled` events carry the fixer's disposition of each review finding in `outcome`: `fixed`
(the finding was right) or `declined` (the finding was a false positive). The rate is
`declined / (fixed + declined)`.

```sql
SELECT repo,
  count(*) FILTER (WHERE outcome = 'fixed')    AS fixed,
  count(*) FILTER (WHERE outcome = 'declined') AS declined,
  round(100.0 * count(*) FILTER (WHERE outcome = 'declined')
        / nullif(count(*) FILTER (WHERE outcome IN ('fixed', 'declined')), 0), 1) AS false_positive_pct
FROM factory.event_log
WHERE type = 'finding_handled'
GROUP BY repo;
```

### Findings declined as environment blockers

A fixer declines a finding it cannot do because it lacks a tool, access, a secret or a process with
`blocker: "environment"`; its `finding_handled` event carries `blocker` (no `event_log` column lifts
it, so the query reads `factory.event_store`). This counts them per repo and week.

```sql
SELECT repo, date_trunc('week', ts) AS week, count(*) AS env_blocked_findings
FROM factory.event_store
WHERE type = 'finding_handled' AND data->>'blocker' = 'environment'
GROUP BY 1, 2 ORDER BY 2, 1;
```

### Reviews by UI capture policy

Each `reviewed` event records the repo's `uiCapture` policy the review ran under in `ui_capture`
(`command`, `none` for capture off, or `unset`; absent on a review recorded before the field
existed); no `event_log` column lifts it, so the query reads `factory.event_store`. This counts reviews and verdicts per repo and policy over a window, one row per
`(issue, round, patch)`.

```sql
SELECT repo, coalesce(data->>'ui_capture', 'absent') AS ui_capture, data->>'verdict' AS verdict,
  count(DISTINCT (issue, data->>'round', data->>'patch')) AS reviews
FROM factory.event_store
WHERE type = 'reviewed' AND ts >= now() - interval '30 days'
GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
```

### Fix rounds with no new head

A fix round can end with no new head because a finding was fixed outside the branch (transition row
T17, via `unchanged`). This counts them per repo and week.

```sql
SELECT repo, date_trunc('week', seq_at) AS week, count(*) AS unchanged_fixes
FROM factory.event_log
WHERE type = 'transition' AND table_row = 'T17'
GROUP BY 1, 2 ORDER BY 2, 1;
```

### Parks on a repeated environment blocker

A second fix round in a row with a finding the fixer declined as an environment blocker parks the
issue at once (transition rows T19 on ok, T20 on not-ok, via `env-blocked`; the `question` holds both
rounds' reasons, `env_blocked` the previous round's). This counts them per repo and week, with the
fix rounds that life had used against the cap (`fixes`).

```sql
SELECT repo, date_trunc('week', seq_at) AS week, count(*) AS env_blocked_parks,
  avg(fixes) AS avg_fix_rounds_used
FROM factory.event_log
WHERE type = 'transition' AND table_row IN ('T19', 'T20')
GROUP BY 1, 2 ORDER BY 2, 1;
```

### Fix rounds caused by other merges

A conflict, or red CI in the merge queue, is charged to its own cap (`conflictFixCap`) apart from the
PR's own fix rounds (v2 SPEC 8.6). This counts per repo and week the fix rounds other merges caused
(via `fix:conflict`, or `fix:ci` from the merge queue) and the parks at the conflict cap (via
`fix-cap:conflict`, or `fix-cap:ci` from the merge queue), to show whether the separate cap still
parks busy days.

```sql
SELECT repo, date_trunc('week', seq_at) AS week,
       count(*) FILTER (WHERE table_row = 'T9') AS conflict_rounds,
       count(*) FILTER (WHERE table_row = 'T10') AS conflict_cap_parks
FROM factory.event_log
WHERE type = 'transition'
  AND ((table_row = 'T9' AND (via = 'fix:conflict' OR (via = 'fix:ci' AND from_state = 'merge-queue')))
    OR (table_row = 'T10' AND (via = 'fix-cap:conflict' OR (via = 'fix-cap:ci' AND from_state = 'merge-queue'))))
GROUP BY 1, 2 ORDER BY 2, 1;
```

While a conflicting PR's reviewer of the head's patch still runs, the review step waits for it, so one
fixer gets the merge and the findings (v2 SPEC 8.5). This counts per repo and week the review-stage
conflict rounds (T9, via `fix:conflict`, from reviewing) and how many carry a finished review: a
`reviewed` row of the same issue, the transition's own `round` (a merge-queue `patch` return, T14, raises it with no T9) and life (a `reviewed` row has no life, so it must be no older than the life's first row), with verdict `approve` or `changes`, at or before the
transition's `seq_at`.

```sql
-- conflict rounds with a finished review
SELECT t.repo, date_trunc('week', t.seq_at) AS week,
       count(*) AS conflict_rounds,
       count(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM factory.event_log r
         WHERE r.repo = t.repo AND r.issue = t.issue AND r.type = 'reviewed'
           AND r.round = t.round
           AND r.ts >= (SELECT min(p.ts) FROM factory.event_log p
                        WHERE p.repo = t.repo AND p.issue = t.issue AND p.life = t.life)
           AND r.verdict IN ('approve', 'changes') AND r.ts <= t.seq_at)) AS with_finished_review
FROM factory.event_log t
WHERE t.type = 'transition' AND t.table_row = 'T9' AND t.via = 'fix:conflict' AND t.from_state = 'reviewing'
GROUP BY 1, 2 ORDER BY 2, 1;
```

### Split children parked on their open decision

A split's not-ready child is claimed at once and parked on its decision (row S7, via `split-decision`).
Per such park this gives how long it waited for the owner and whether the next transition (the owner's
resume, P1) was followed by the designer's step (T1 to designing). `waited_seconds` is null while the
child still waits; `resumed_via` is the resume route (`unpark:label` or `unpark:op`). Take the count of rows
for how many children park, the median of `waited_seconds` for how long, and the share with `designing_at`
set for how many reach designing. It takes `-v repo=... -v since=...`.

```sql
WITH tr AS (
  SELECT repo, issue, life, seq, table_row, to_state, via, seq_at,
         lead(seq_at) OVER w AS next_at, lead(via) OVER w AS next_via,
         lead(table_row) OVER w AS next_row, lead(to_state, 2) OVER w AS then_state,
         lead(seq_at, 2) OVER w AS then_at
  FROM (SELECT l.repo, l.issue, l.life, l.seq, l.table_row, l.to_state, l.via, l.seq_at,
          row_number() OVER (PARTITION BY l.repo, l.issue, l.life, l.seq ORDER BY l.ts, l.device, l.device_seq) AS n
        FROM factory.event_log l
        WHERE l.type = 'transition' AND l.issue IS NOT NULL AND l.repo = :'repo') x
  WHERE n = 1
  WINDOW w AS (PARTITION BY repo, issue ORDER BY seq_at, seq)
)
SELECT repo, issue, seq_at AS parked_at, next_via AS resumed_via,
       extract(epoch FROM next_at - seq_at) AS waited_seconds,
       CASE WHEN then_state = 'designing' THEN then_at END AS designing_at
FROM tr
WHERE table_row = 'S7' AND via = 'split-decision' AND seq_at >= :'since'::timestamptz
ORDER BY seq_at DESC;
```

## 4. Merges per device

Merges that closed an issue. A `merged` event with no issue is left out: `fabriek-sweep` logs a merge
to the default branch that no event recorded with no issue when the pull request's author is not trusted,
or when it closes none, and a sweep-logged hand merge (`actor = 'sweep'`, `by = 'hand'`, `recovered`) would
otherwise count as a merge of the factory and of the device that swept (cbundy/dev-system#752).

```sql
SELECT device, date_trunc('week', ts)::date AS week, count(DISTINCT (repo, issue)) AS merges
FROM factory.event_log
WHERE type = 'merged' AND issue IS NOT NULL
  AND NOT (actor = 'sweep' AND by = 'hand' AND coalesce(recovered, false))
GROUP BY device, week
ORDER BY week DESC, merges DESC;
```

The same, by regime (the regime of the `merged` event; null reads `unknown`). Summed over regime, the
merges of a device and week are the answer above, as long as the `merged` events of one issue share a regime:

```sql
SELECT device, date_trunc('week', ts)::date AS week, coalesce(regime, 'unknown') AS regime,
       count(DISTINCT (repo, issue)) AS merges
FROM factory.event_log
WHERE type = 'merged' AND issue IS NOT NULL
  AND NOT (actor = 'sweep' AND by = 'hand' AND coalesce(recovered, false))
GROUP BY device, week, coalesce(regime, 'unknown')
ORDER BY week DESC, device, regime;
```

## 5b. Tests deleted or weakened by auto-fixes

`fabriek-merge` logs one `test_weakened` event per commit that `fabriek-test-weakening`
flagged on a merged PR (a commit that deleted assertions, or added `--warn-only`, `|| true`, a
skip or `.only`, or commented an assertion out; cbundy/dev-system#314). The event has `commit`,
`restored` (true when a later commit put the test back), `kinds` and `files`. There is no step.
`fabriek-evaluate` reports the same
counts as its `test_weakened` section.

```sql
SELECT repo,
  count(*)                                AS commits,
  count(*) FILTER (WHERE restored = false) AS unrestored
FROM factory.event_log
WHERE type = 'test_weakened'
GROUP BY repo
ORDER BY unrestored DESC, commits DESC;
```

## 6. Double-claims, lost claim races and stuck issues

The two-device trial (cbundy/dev-system#222) asks whether two dispatchers ever hold one issue at
once. A **double-claim** is two devices with a live `claimed` on one issue and no `ready`,
`requeued`, `merged`, `abandoned` or `closed` between them. A **lost race** is a `claim_lost` event,
logged by `fabriek-claim` on exit 3 (`holder` says who holds the issue): it proves the lanes
contended. An issue is **stuck** when it is claimed (a `claimed` after its last `ready`,
`requeued`, `merged`, `abandoned` or `closed`) and has had no event, other than `claim_lost`,
`claim_renewed` (a heartbeat is not progress), `loop_entry` and `loop_passes` (the factory loop's
bookkeeping), and `reviewed` and `intervention` (the factory loop v2's review results and step-ins),
for more than twice the claim lease (2 x 120 minutes by default, `FABRIEK_LEASE_MINUTES`).
`fabriek-evaluate` applies exactly this test over a window. For the factory's state right now,
use `fabriek-factory-state` ([factory-state.md](factory-state.md)): it reads the
per-state thresholds of `factory.stuck_rules` (adjustable per run with `--rule`) and puts GitHub closure first.

```sql
-- double-claims: one row per pair of overlapping claims
SELECT c2.repo, c2.issue, c1.device AS first_device, c2.device AS second_device, c2.ts AS at
FROM factory.event_log c2
JOIN factory.event_log c1
  ON c1.repo = c2.repo AND c1.issue = c2.issue AND c1.type = 'claimed'
 AND c1.device <> c2.device AND c1.ts < c2.ts
WHERE c2.type = 'claimed'
  AND NOT EXISTS (
    SELECT 1 FROM factory.event_log r
    WHERE r.repo = c2.repo AND r.issue = c2.issue
      AND r.type IN ('ready', 'requeued', 'merged', 'abandoned', 'closed')
      AND r.ts >= c1.ts AND r.ts <= c2.ts)
ORDER BY c2.ts;
```

```sql
-- lost races, and requeued leases, per device
SELECT device,
  count(*) FILTER (WHERE type = 'claim_lost') AS claim_lost,
  count(*) FILTER (WHERE type = 'requeued')   AS requeued
FROM factory.event_log
GROUP BY device;
```

### Stuck issues

The issues that sit past their state's threshold now, read from `factory.issue_state`
([factory-state.md](factory-state.md#the-issue_state-view)). The thresholds are the rows of
`factory.stuck_rules`; `lease_lapsed` says the claim ran out without a release.

```sql
-- stuck issues, longest first
SELECT repo, issue, state, step, attempt, holder, state_since, stuck_minutes,
  round(extract(epoch FROM now() - state_since) / 60) AS minutes_in_state, lease_lapsed
FROM factory.issue_state
WHERE stuck
ORDER BY state_since;
```

### Claim order

S1 names the order a claim came from in its reason: `ready and unblocked (order: owner only)` or
`(order: owner priority)` for the owner's lists, else `(order: score <n>: <factor> <+/-points>, ...)`
(`score 0` when no factor scored). The factors are `priority-label`, `bug`, `unblocks`, `closes-epic`,
`nearly-closes-epic`, `epic-started`, `waiting` and `failed-lives`, and, only while `intakeStamp` is on and the issue has a stamp, `area-factory`, `needs-owner` and `overlap`. How many claims each order gave
per day, grouped by the owner tiers and `score`, and which factors put the issues first, from the
decision log (`/persist/claude/factory-loop/<owner>__<name>/decisions-*.jsonl`, per device); a loop
before the score reads `label priority` and `number`, and groups apart:

```sh
jq -rs '[.[] | . as $d | ($d.actions // [])[] | select(.rule == "S1" and (.reason | test("order:")))
  | {day: ($d.at | tostring | .[0:10]), order: (.reason | capture("order: (?<t>[^)]*)").t), issue}
  | .tier = (.order | if startswith("score") then "score" else . end)
  | .factors = (.order | if startswith("score") then ((capture("score -?[0-9]+: (?<f>.*)").f // "") | split(", ")) else [] end)]
  | group_by([.day, .tier])[] | "\(.[0].day) \(.[0].tier): \(length) \(map({issue, factors}) | @json)"' \
  /persist/claude/factory-loop/*/decisions-*.jsonl
```

Does a high score merge sooner, in fewer lives? The `claimed` event records the claim's `score` and
`factors` in the event's `data` (read from `factory.event_store`, as no `event_log` column lifts them; events from a loop before the score carry none and stay out). One row per scored
claim, with the seconds to its issue's next `merged` (null if none yet) and how many `claimed` events
the issue has (its lives). Bucket by `score`, then count, take the median of `claim_to_merge_s` and
the mean of `lives` in code (percentiles and medians are not SQL):

```sql
SELECT c.repo, c.issue, c.ts AS claimed_at, (s.data->>'score')::int AS score, s.data->'factors' AS factors,
  extract(epoch FROM (m.ts - c.ts)) AS claim_to_merge_s,
  count(*) OVER (PARTITION BY c.repo, c.issue) AS lives
FROM factory.event_log c
JOIN factory.event_store s ON s.event_id = c.event_id
LEFT JOIN LATERAL (
  SELECT min(ts) AS ts FROM factory.event_log
  WHERE type = 'merged' AND repo = c.repo AND issue = c.issue AND ts > c.ts
) m ON true
WHERE c.type = 'claimed' AND c.issue IS NOT NULL AND s.data->>'score' IS NOT NULL
ORDER BY c.ts;
```

Did the score change how long ready work waits for a claim? One row per claim with the seconds from
the issue's last `ready` to its `claimed` and the plugin version the claim ran under; take the median
per `plugin_version` in code and compare the versions before and after the release that brought the
score (an issue with no `ready` event drops out). The second query is the loop's mean pass time per
plugin version from `loop_passes`, weighted by passes, which should not move:

```sql
SELECT c.plugin_version, c.repo, c.issue, c.ts AS claimed_at,
  extract(epoch FROM (c.ts - r.ts)) AS time_to_claim_s
FROM factory.event_log c
JOIN LATERAL (
  SELECT max(ts) AS ts FROM factory.event_log
  WHERE type = 'ready' AND repo = c.repo AND issue = c.issue AND ts <= c.ts
) r ON r.ts IS NOT NULL
WHERE c.type = 'claimed' AND c.issue IS NOT NULL
ORDER BY c.ts;
```

```sql
SELECT plugin_version, sum(passes) AS passes, round(sum(mean_ms * passes)::numeric / sum(passes)) AS mean_pass_ms
FROM factory.event_log
WHERE type = 'loop_passes' AND passes > 0
GROUP BY plugin_version
ORDER BY min(ts);
```

Which claims did a stamp factor move, and by how much? One row per factor per day from the `claimed`
events' `factors`, with the claims it appeared in and its points (`area-factory`, `needs-owner`,
`overlap`; a stamp factor that scored 0 is not listed, so the count is claims it moved):

```sql
SELECT date_trunc('day', c.ts) AS day, f->>'name' AS factor, count(*) AS claims, sum((f->>'points')::int) AS points
FROM factory.event_log c
JOIN factory.event_store s ON s.event_id = c.event_id
CROSS JOIN LATERAL jsonb_array_elements(s.data->'factors') f
WHERE c.type = 'claimed' AND jsonb_typeof(s.data->'factors') = 'array'
  AND f->>'name' IN ('area-factory', 'needs-owner', 'overlap')
GROUP BY 1, 2
ORDER BY 1, 2;
```

### Intake stamp

These queries stay empty until the loop writes `intake_stamp`: one event per finished try of one issue version, written only while `intakeStamp` is `on` (`mode` is `run`; `outcome` is `ok`, `failed` or `dropped`; a failed run's `reason` says why: `timeout`, `lost`, `spawn-failed`, or what the reader's answer lacked). The token fields are the run's transcript totals, null when it could not be read.

Stamps per repo and day by `outcome`:

```sql
SELECT date_trunc('day', ts) AS day, repo, outcome, count(*) AS stamps
FROM factory.event_log
WHERE type = 'intake_stamp'
GROUP BY 1, 2, 3
ORDER BY 1, 2, 3;
```

The `area` mix of `ok` stamps:

```sql
SELECT repo, area, count(*) AS stamps
FROM factory.event_log
WHERE type = 'intake_stamp' AND outcome = 'ok'
GROUP BY 1, 2
ORDER BY 1, 3 DESC, 2;
```

The share of `ok` stamps with `needs_owner` true, per day:

```sql
SELECT date_trunc('day', ts) AS day, count(*) AS ok_stamps,
  count(*) FILTER (WHERE needs_owner) AS needs_owner,
  round(100.0 * count(*) FILTER (WHERE needs_owner) / count(*), 1) AS needs_owner_pct
FROM factory.event_log
WHERE type = 'intake_stamp' AND outcome = 'ok'
GROUP BY 1
ORDER BY 1;
```

How often the owner overrode a stamp label (a stamp whose `labels_kept` is not empty), over all stamps, per day:

```sql
SELECT date_trunc('day', ts) AS day, count(*) AS stamps,
  count(*) FILTER (WHERE jsonb_array_length(labels_kept) > 0) AS overridden,
  round(100.0 * count(*) FILTER (WHERE jsonb_array_length(labels_kept) > 0) / count(*), 1) AS overridden_pct
FROM factory.event_log
WHERE type = 'intake_stamp'
GROUP BY 1
ORDER BY 1;
```

The share of `claimed` events per day whose `factors` include `area-factory`, `needs-owner` or `overlap`. It counts claims and complements the per-factor query under "Claim order" (which lists points per factor); `factors` are read from `factory.event_store` as there:

```sql
SELECT date_trunc('day', c.ts) AS day, count(*) AS claims,
  count(*) FILTER (WHERE jsonb_typeof(s.data->'factors') = 'array' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(s.data->'factors') f
    WHERE f->>'name' IN ('area-factory', 'needs-owner', 'overlap'))) AS stamp_moved,
  round(100.0 * count(*) FILTER (WHERE jsonb_typeof(s.data->'factors') = 'array' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(s.data->'factors') f
    WHERE f->>'name' IN ('area-factory', 'needs-owner', 'overlap'))) / count(*), 1) AS stamp_moved_pct
FROM factory.event_log c
JOIN factory.event_store s ON s.event_id = c.event_id
WHERE c.type = 'claimed'
GROUP BY 1
ORDER BY 1;
```

Intake cost per repo and day, from the token totals of the runs (`runs_without_tokens` counts the runs whose transcript could not be read):

```sql
SELECT date_trunc('day', ts) AS day, repo, count(*) AS runs,
  coalesce(sum(input_tokens), 0) AS input_tokens, coalesce(sum(output_tokens), 0) AS output_tokens,
  coalesce(sum(cache_read_tokens), 0) AS cache_read_tokens, coalesce(sum(cache_creation_tokens), 0) AS cache_creation_tokens,
  count(*) FILTER (WHERE input_tokens IS NULL) AS runs_without_tokens
FROM factory.event_log
WHERE type = 'intake_stamp' AND mode = 'run'
GROUP BY 1, 2
ORDER BY 1, 2;
```

Intake cost per issue (a try for each body version it was stamped at), the costliest first:

```sql
SELECT repo, issue, count(*) AS tries,
  coalesce(sum(input_tokens), 0) AS input_tokens, coalesce(sum(output_tokens), 0) AS output_tokens
FROM factory.event_log
WHERE type = 'intake_stamp' AND mode = 'run'
GROUP BY 1, 2
ORDER BY coalesce(sum(input_tokens), 0) + coalesce(sum(output_tokens), 0) DESC, 1, 2;
```

Why runs failed (`reason`), the most common first:

```sql
SELECT repo, coalesce(reason, 'none') AS reason, count(*) AS failed_runs
FROM factory.event_log
WHERE type = 'intake_stamp' AND mode = 'run' AND outcome = 'failed'
GROUP BY 1, 2
ORDER BY 3 DESC, 1, 2;
```

Labels the loop set against the ones it kept because the owner had changed them, per day:

```sql
SELECT date_trunc('day', ts) AS day,
  sum(jsonb_array_length(labels_set)) AS labels_set, sum(jsonb_array_length(labels_kept)) AS labels_kept
FROM factory.event_log
WHERE type = 'intake_stamp' AND mode = 'run'
GROUP BY 1
ORDER BY 1;
```

### Update refused for missing credentials

`/factory update` is refused when `dev-restart-self --check` finds the workspace cannot restart
itself (v2 SPEC 13.4.3). Each refusal is an `intervention` with cause `op:update-refused` (in act
mode); the reason is the event's `detail`.

```sql
-- refused updates per repo, device and day
SELECT repo, device, date_trunc('day', ts)::date AS day, count(*) AS refused
FROM factory.event_log
WHERE type = 'intervention' AND cause = 'op:update-refused'
GROUP BY repo, device, day
ORDER BY repo, device, day;
```

### Update restarts that failed

A failed update restart ends the update and is one `intervention` with who `loop`, cause `update-failed` and fact
`restart:<at>`; the restart's error is the event's `detail` (not a column of `event_log`; it is also in the
decision log's `control` line `update failed: ...`) (v2 SPEC 13.4.3).

```sql
-- failed update restarts per repo, device and day
SELECT repo, device, date_trunc('day', ts)::date AS day, count(*) AS failed
FROM factory.event_log
WHERE type = 'intervention' AND cause = 'update-failed'
GROUP BY repo, device, day
ORDER BY repo, device, day;
```

### Split trackers closed by the loop

When a split child merges, the loop closes the split's parent (its tracker) once every sub-issue is closed, and
logs `closed` with reason `completed` for it. Each check, closed or not, is a `close-tracker` entry in the
loop's ledger with its outcome `{parent, closed, open}` and summary (`closing #139: ...` or `kept #139 open: #190 open`).
The split itself is an `abandoned` event with reason `split`; its `split_into` field (in `data` of
`factory.event_store`, not lifted) lists the children. Per split parent, the query takes the time the last child merged
(`last_merged_at`) and the time the loop closed the tracker (`closed_at`).
`closed_at - last_merged_at` is how long the tracker stayed open after its last child merged. A parent with
`all_merged` true and a null `closed_at` is the leftover case: every child merged but the tracker is still open (the
last child's rollout was `run-it` or `keep-open`, whose issue stays open at its merge so no check ran, or the owner
closed it as another reason). A parent with `all_merged` false is still waiting on a child.

```sql
WITH splits AS (
  SELECT s.repo, s.issue AS parent, s.ts AS split_at,
         (SELECT array_agg(c::int) FROM jsonb_array_elements_text(d.data -> 'split_into') AS c) AS children
  FROM factory.event_log s
  JOIN factory.event_store d ON d.event_id = s.event_id
  WHERE s.type = 'abandoned' AND s.reason = 'split' AND s.repo = :'repo' AND s.ts >= :'since'::timestamptz
),
kids AS (
  SELECT sp.repo, sp.parent, sp.split_at, c AS child,
         (SELECT min(m.ts) FROM factory.event_log m
           WHERE m.repo = sp.repo AND m.issue = c AND m.type = 'merged') AS merged_at
  FROM splits sp, unnest(sp.children) AS c
),
agg AS (
  SELECT repo, parent, split_at, count(*) AS children, count(merged_at) AS merged,
         count(merged_at) = count(*) AS all_merged, max(merged_at) AS last_merged_at
  FROM kids
  GROUP BY repo, parent, split_at
)
SELECT a.repo, a.parent, a.split_at, a.children, a.merged, a.all_merged, a.last_merged_at,
       c.ts AS closed_at, c.ts - a.last_merged_at AS open_after_last_merge
FROM agg a
LEFT JOIN LATERAL (
  SELECT min(ts) AS ts FROM factory.event_log c
  WHERE c.repo = a.repo AND c.issue = a.parent AND c.type = 'closed' AND c.reason = 'completed' AND c.ts > a.split_at
) c ON true
ORDER BY a.split_at DESC;
```

The leftover count is the rows with `all_merged AND closed_at IS NULL`.

### Queue snapshots

The loop writes a `queue_snapshot` after each claim pass when its view of the claim queue changed, and as a heartbeat when it did not: the candidates in rank order (first 50) with score, factors, whether the claim rule would take each and, if not, a `why` code, plus the owner's controls. These queries are empty until the loop writes them. The newest queue per repo, with its age in seconds (`candidates` is the JSON list, `rest` counts the candidates past 50 by `why`):

```sql
SELECT repo, taken_at, reason, considered, free_slots, candidates, rest,
  extract(epoch FROM (now() - taken_at)) AS age_s
FROM (
  SELECT repo, taken_at, reason, considered, free_slots, candidates, rest,
    row_number() OVER (PARTITION BY repo ORDER BY taken_at DESC, ts DESC) AS n
  FROM factory.event_log
  WHERE type = 'queue_snapshot'
) t
WHERE n = 1
ORDER BY repo;
```

Snapshots per repo and day by `reason`, with the queue changes they folded in (a quiet day is about 100 snapshots, at most about 1,440 plus claims):

```sql
SELECT repo, date_trunc('day', taken_at) AS day, reason, count(*) AS snapshots, sum(folded) AS folded
FROM factory.event_log
WHERE type = 'queue_snapshot' AND taken_at >= :'since'::timestamptz
GROUP BY repo, date_trunc('day', taken_at), reason
ORDER BY day, repo, reason;
```

Do claims follow the queue? For each scored `claimed` event (score read from `factory.event_store`, as in the Claim order block above), the newest `queue_snapshot` of the same repo at or before it, that issue's score in that snapshot's top 50, and whether the two match (null when the issue is not in the top 50 or no snapshot exists):

```sql
SELECT c.repo, c.issue, c.ts AS claimed_at, (s.data->>'score')::int AS claim_score,
  q.taken_at AS snapshot_at, q.snapshot_score,
  (s.data->>'score')::int = q.snapshot_score AS match
FROM factory.event_log c
JOIN factory.event_store s ON s.event_id = c.event_id
LEFT JOIN LATERAL (
  SELECT n.taken_at,
    (SELECT (e->>'score')::int FROM jsonb_array_elements(n.candidates) e WHERE (e->>'issue')::int = c.issue LIMIT 1) AS snapshot_score
  FROM factory.event_log n
  WHERE n.type = 'queue_snapshot' AND n.repo = c.repo AND n.taken_at <= c.ts
  ORDER BY n.taken_at DESC, n.ts DESC
  LIMIT 1
) q ON true
WHERE c.type = 'claimed' AND c.issue IS NOT NULL AND s.data->>'score' IS NOT NULL
ORDER BY c.ts;
```

How often GitHub's ready listing came back empty while its issues still carried the label (the loop held the last list), with the pass and the reason:

```sh
jq -r 'select((.sources.queue // "") | startswith("failed: the ready list came back empty")) | [.at, .pass, .sources.queue] | @tsv' /persist/claude/factory-loop/*/decisions-*.jsonl
```

## 6b. Reader shadow compares

How often a reader with an old/new source switch (`reader`, such as `claim-events`) found its two
sources disagreeing. The command that compares (`tool`) writes one `shadow_read` event per compare,
not per issue (`shadow_read.v1.json`). `differences` counts keys whose answers differ with both
sides cut at the settle time, `live_differences` the same on everything read (push lag included),
and `old_ok` / `new_ok` say whether that side's central read succeeded. Both compares leave out the events of a
device older than that device's first event in the new store (its floor): the production new store holds only
dual-written events, so the old window reaches back before it begins. `scope_floor` is the writing device's floor
(null when it has none) and `out_of_scope` how many events the floor left out (`loop-facts` only), so a clean
compare can be told from one the floor cut most of; the query returns the newest `scope_floor` and the summed
`out_of_scope`. A retried write can repeat
an event, so each compare counts once per (repo, device, ts). The query reads the columns migration
0005 lifted into `factory.event_log`, and `detail` (not lifted) from the same event's `data` in
`factory.event_store`. It takes `-v repo=... -v since=...`. The producers are the factory loop's record rebuild (`reader = 'loop-records'`, `tool = 'factory-loop'`; written under the
loop setting `eventsSource` `shadow` (opt-in; the default is `new`), once per load and then at most hourly; `differences` counts issues whose
rebuilt record differs, with both sides cut 600 seconds back, and `diff_keys` holds their issue numbers), the factory loop's facts and ledger rebuild (`reader = 'loop-facts'`, same setting and cadence; `differences` counts the differing keys among the newest `reclaimed` and the newest `ready` per issue, the derived ledger entries and the once keys, with both sides cut 600 seconds back, and `diff_keys` holds them as `reclaimed:#N`, `ready:#N`, `ledger:<key>` and `once:<key>`) and the claim tools'
held rule (`images/base/claim-events.sh`): `fabriek-claim` and `fabriek-sweep` write one
event per run only when the source is set to `shadow` (`FABRIEK_CLAIM_EVENTS_SOURCE=shadow`; the default is `new`), with
`reader = 'claim-events'` and `tool` the command. `differences` counts issues whose held decision
(lifecycle class, latest claim type, claim device) differs, over the last 7 days cut 10 minutes
before now; the query groups by reader and tool.

```sql
-- per reader, tool, device and day: compares, differences, failed reads, newest difference detail, newest scope floor, events out of scope
WITH compares AS (
  SELECT e.reader, e.tool, e.device, e.ts, e.differences, e.live_differences, e.old_ok, e.new_ok,
         s.data ->> 'detail' AS detail,
         s.data ->> 'scope_floor' AS scope_floor,
         (s.data ->> 'out_of_scope')::int AS out_of_scope,
         row_number() OVER (PARTITION BY e.repo, e.device, e.ts ORDER BY e.event_id) AS dup
  FROM factory.event_log e
  JOIN factory.event_store s ON s.event_id = e.event_id
  WHERE e.type = 'shadow_read' AND e.repo = :'repo' AND e.ts >= :'since'::timestamptz
),
once AS (
  SELECT *,
         row_number() OVER (PARTITION BY reader, tool, device, date_trunc('day', ts)
                            ORDER BY (differences > 0) DESC, ts DESC) AS newest
  FROM compares
  WHERE dup = 1
)
SELECT reader, tool, device, date_trunc('day', ts) AS day,
  count(*)                                         AS compares,
  sum(differences)                                 AS differences,
  sum(live_differences)                            AS live_differences,
  count(*) FILTER (WHERE NOT old_ok OR NOT new_ok) AS failed_reads,
  max(detail) FILTER (WHERE newest = 1 AND differences > 0) AS newest_detail,
  (array_agg(scope_floor ORDER BY ts DESC) FILTER (WHERE scope_floor IS NOT NULL))[1] AS scope_floor,
  coalesce(sum(out_of_scope), 0)                   AS out_of_scope
FROM once
GROUP BY reader, tool, device, date_trunc('day', ts)
ORDER BY day DESC, reader, tool, device;
```

## 7. The waiting split

Each merged issue's wall-clock time from `ready` to `merged`, cut into two parts:

- **Dispatcher-bound**: `ready` to the first `claimed`; each `transition` to parked until the issue's
  next transition; each `transition` to merge-queue until the next `merged` or transition.
- **Agent work**: the rest (`total` minus `dispatcher_bound`).

Time a merge-queue record is held by the owner's `don't-merge` label counts as owner-bound, not
dispatcher-bound; this split does not carve it out, and section 9 has its own query ("Held time").

A dispatcher-bound second is flagged "another device idle" when, at that moment, some device other
than the issue's owner (the device of its first `claimed`) was alive and held no in-flight issue.
A device is alive for 30 minutes after any `event_log` row it logged (`usage`, `loop_entry` and
`loop_passes` included). It holds an issue from its `claimed` until that issue's next `ready`,
`requeued`, `merged`, `abandoned` or `closed`.

The pipeline-bound part and the B-or-gate rule that needed it are gone from this query: they read the
runs of a pipeline source that no longer exists. `fabriek-evaluate`'s `waiting` section keeps the
B-or-gate call with nothing pipeline-bound (see below).

Most issues have no `ready` event, because `queue-watch.sh` logs one only for issues missing from
its baseline. The `ready` time therefore comes from each issue's GitHub timeline, the last
`labeled` `ready` event before the claim. Collect them with
`fabriek-issue-read --json --timeline <n>` and put them in `ready_times`
below; an issue with no row falls back to its first `ready` event. The SQL needs PostgreSQL 14 or
later (multiranges). It is the twin of the tool's `waiting` section: the tool also clips the
"alive" window at the report's end, which the SQL does not. The transitions come within two minutes
of the old stage lines, so a total can differ from one given from the old log by a few minutes.

```sql
WITH ready_times(repo, issue, ts) AS (
  -- replace with the labeled-ready times from the timeline, e.g.
  --   VALUES ('cbundy/dev-system', 222, '2026-10-09T08:00:00Z'::timestamptz), ...
  SELECT NULL::text, NULL::int, NULL::timestamptz WHERE false
), merged AS (   -- the first merged of each issue
  SELECT repo, issue, ts AS m
  FROM (SELECT repo, issue, ts,
          row_number() OVER (PARTITION BY repo, issue ORDER BY ts, device, device_seq) AS n
        FROM factory.event_log WHERE type = 'merged' AND issue IS NOT NULL) x
  WHERE n = 1
), first_claim AS (
  SELECT repo, issue, ts AS c, device AS owner
  FROM (SELECT repo, issue, ts, device,
          row_number() OVER (PARTITION BY repo, issue ORDER BY ts, device, device_seq) AS n
        FROM factory.event_log WHERE type = 'claimed' AND issue IS NOT NULL) x
  WHERE n = 1
), tr AS (       -- one row per (issue, life, seq), with the issue's next transition
  SELECT repo, issue, to_state, seq_at,
         lead(seq_at) OVER (PARTITION BY repo, issue ORDER BY seq_at, seq) AS next_at
  FROM (SELECT repo, issue, life, seq, to_state, seq_at,
          row_number() OVER (PARTITION BY repo, issue, life, seq ORDER BY ts, device, device_seq) AS n
        FROM factory.event_log WHERE type = 'transition' AND issue IS NOT NULL) x
  WHERE n = 1
), span AS (
  SELECT m.repo, m.issue, m.m, fc.c,
    COALESCE(fc.owner, (SELECT e.device FROM factory.event_log e
                        WHERE e.repo = m.repo AND e.issue = m.issue AND e.type = 'merged'
                        ORDER BY e.ts LIMIT 1)) AS owner,
    COALESCE(
      (SELECT max(rt.ts) FROM ready_times rt
       WHERE rt.repo = m.repo AND rt.issue = m.issue AND (fc.c IS NULL OR rt.ts <= fc.c)),
      (SELECT min(e.ts) FROM factory.event_log e
       WHERE e.repo = m.repo AND e.issue = m.issue AND e.type = 'ready')) AS r
  FROM merged m LEFT JOIN first_claim fc USING (repo, issue)
), disp AS (
  SELECT repo, issue, r AS s, c AS e FROM span WHERE c IS NOT NULL
  UNION ALL     -- each park, until the issue's next transition
  SELECT s.repo, s.issue, p.seq_at, COALESCE(p.next_at, s.m)
  FROM span s JOIN tr p ON p.repo = s.repo AND p.issue = s.issue AND p.to_state = 'parked'
  UNION ALL     -- each entry to the merge queue, until the next transition or the merge
  SELECT s.repo, s.issue, p.seq_at, COALESCE(p.next_at, s.m)
  FROM span s JOIN tr p ON p.repo = s.repo AND p.issue = s.issue AND p.to_state = 'merge-queue'
), alive AS (   -- per device: alive for 30 minutes after each event
  SELECT repo, device, range_agg(tstzrange(ts, ts + interval '30 minutes')) AS mr
  FROM factory.event_log GROUP BY repo, device
), held AS (    -- per device: from each claimed until that issue's next release
  SELECT c.repo, c.device, range_agg(tstzrange(c.ts, COALESCE(
    (SELECT min(x.ts) FROM factory.event_log x
     WHERE x.repo = c.repo AND x.issue = c.issue AND x.ts > c.ts
       AND x.type IN ('ready', 'requeued', 'merged', 'abandoned', 'closed')), 'infinity'))) AS mr
  FROM factory.event_log c WHERE c.type = 'claimed' GROUP BY c.repo, c.device
), idle AS (    -- alive and holding nothing
  SELECT a.repo, a.device, a.mr - COALESCE(h.mr, '{}'::tstzmultirange) AS mr
  FROM alive a LEFT JOIN held h USING (repo, device)
), per_issue AS (
  SELECT s.repo, s.issue, s.owner, s.r, s.m,
    COALESCE((SELECT range_agg(tstzrange(LEAST(d.s, d.e), d.e)) FROM disp d
              WHERE d.repo = s.repo AND d.issue = s.issue), '{}'::tstzmultirange)
      * tstzmultirange(tstzrange(s.r, s.m)) AS disp,
    COALESCE((SELECT range_agg(r2) FROM idle i, unnest(i.mr) AS r2
              WHERE i.repo = s.repo AND i.device <> s.owner), '{}'::tstzmultirange) AS other_idle
  FROM span s WHERE s.r IS NOT NULL AND s.r < s.m
), secs AS (
  SELECT repo, issue, owner, extract(epoch FROM m - r) AS total,
    (SELECT COALESCE(sum(upper(x) - lower(x)), interval '0') FROM unnest(disp) x)              AS disp_iv,
    (SELECT COALESCE(sum(upper(x) - lower(x)), interval '0') FROM unnest(disp * other_idle) x) AS disp_idle_iv
  FROM per_issue
)
SELECT repo, issue, owner,
  extract(epoch FROM disp_iv)      AS dispatcher_bound,
  extract(epoch FROM disp_idle_iv) AS dispatcher_bound_other_idle,
  total - extract(epoch FROM disp_iv) AS agent_work,
  total
FROM secs
ORDER BY repo, issue;
```

Sum the columns for totals. `sum(dispatcher_bound_other_idle) / sum(dispatcher_bound)` is the share of
dispatcher-bound time with another device idle. The B-or-gate call is
`fabriek-evaluate`'s `waiting` section's `decision`: `B` when more
than 50% of the wait was dispatcher-bound with another device idle and `gate` otherwise.

## 7a. How waits end

A design wait (v2 SPEC 8.7) is the transition to `waiting` (T16). The answer script refuses a wait
that could never clear (a commit of another repo, a repo with no release, an issue or PR that does
not exist; #980), so after it ships the share of waits that never end should drop. This lists each
wait with the transition that ended it and how long it lasted: `ended_via` is the next transition's
`via` (the loop's own check clearing it, a tell, the owner's resume), and a null `ended_at` is a
wait still open. Time is by `seq_at`; a retried write counts once. It takes `-v repo=... -v since=...`.

```sql
-- per wait: when it began, how it ended and how long it lasted
WITH tr AS (       -- one row per (issue, life, seq), with the issue's next transition
  SELECT repo, issue, life, seq, to_state, via, seq_at, data,
         lead(seq_at) OVER (PARTITION BY repo, issue ORDER BY seq_at, seq) AS next_at,
         lead(via)    OVER (PARTITION BY repo, issue ORDER BY seq_at, seq) AS next_via
  FROM (SELECT l.repo, l.issue, l.life, l.seq, l.to_state, l.via, l.seq_at, d.data,
          row_number() OVER (PARTITION BY l.repo, l.issue, l.life, l.seq ORDER BY l.ts, l.device, l.device_seq) AS n
        FROM factory.event_log l JOIN factory.event_store d ON d.event_id = l.event_id
        WHERE l.type = 'transition' AND l.issue IS NOT NULL AND l.repo = :'repo') x
  WHERE n = 1
)
SELECT repo, issue, life, seq, seq_at AS waited_at, next_at AS ended_at, next_via AS ended_via,
  extract(epoch FROM next_at - seq_at) AS wait_seconds,
  EXISTS (SELECT 1 FROM jsonb_array_elements(data -> 'wait') w WHERE w ->> 'repo' IS NOT NULL) AS foreign
FROM tr
WHERE to_state = 'waiting' AND seq_at >= :'since'::timestamptz
ORDER BY seq_at DESC;
```

Group by `foreign` and `ended_via` for how waits end (`foreign` is true when a condition names another repo, so waits on another repo's release or issue compare with those on the loop's own), and count the rows with a null `ended_at` older than a day for
waits that look stuck.

How often, and for how long, a running release review held O3, and which waits joined it instead of starting a new task:

```sh
jq -rs '[.[] | . as $d | ($d.skipped // [])[] | select(.rule == "O3" and (.why | startswith("release review running"))) | {at: $d.at, why}] | .[] | "\(.at) \(.why)"' /persist/claude/factory-loop/*/decisions-*.jsonl
```

How often, and for how long, a started release quiets the review (first and last pass held, passes held, the entry):

```sh
jq -rs '[.[] | . as $d | ($d.skipped // [])[] | select(.rule == "O3" and (.why | startswith("release in progress"))) | {at: $d.at, why}] | group_by(.why) | .[] | "\(.[0].at) \(.[-1].at) \(length) \(.[0].why)"' /persist/claude/factory-loop/*/decisions-*.jsonl
```

A wait the loop cannot read (a failing read, or a tag condition on a repo with no release) raises the owner item
`wait-unreadable` once per 24 h period, keyed `.../wait-unreadable/<k>`. How many periods each issue hung for, from the decision log
(the planned action carries the key and the issue; the conditions are in the tell's fields in the ledger):

```sh
jq -rs '[.[] | . as $d | ($d.actions // [])[] | select(.kind == "tell" and (.key | test("/wait-unreadable/")))
  | {day: ($d.at | tostring | .[0:10]), issue, key}] | unique_by(.key) | group_by(.issue)[]
  | "\(.[0].issue): \(length) periods"' /persist/claude/factory-loop/*/decisions-*.jsonl
```

### Starved queue

A ready queue the factory cannot touch while nothing is in flight raises the owner item `starved` once the
spell is `starvedNoticeAfterMs` (default 60 min) old, and again once per 24 h period of it, keyed
`tell:starved:<since>:<k>`. What each notice named, from the decision log:

```sh
jq -rs '[.[] | . as $d | ($d.actions // [])[] | select(.kind == "tell" and (.key | startswith("tell:starved:")))
  | {since: .fields.since, minutes: (.fields.minutes | tonumber), roots: .fields.roots, why: .fields.why}]
  | unique_by(.since + .roots) | .[] | "\(.since) \(.minutes) min: \(.why)"' /persist/claude/factory-loop/*/decisions-*.jsonl
```

The pass line carries `starved: {since, minutes}` while a pass is starved, so a spell's start, end and length
show without the tell:

```sh
jq -rs 'map(select(.starved != null)) | group_by(.starved.since)[] | "\(.[0].starved.since): \((map(.starved.minutes) | max)) min"' /persist/claude/factory-loop/*/decisions-*.jsonl
```

### Upstream requests

A design that needs a change in another repo of the factory's own (v2 SPEC 8.7, `kind: "upstream"`) raises
one issue there instead of parking, on the owner's word or its own confident, non-minor bug, and waits for
it. The `upstream` action in the decision log carries `fields` (`repo`, `request`, `authority` as `owner` or
`bug`, and `source` as `note`, `issue` or `comment` for an owner authority), and its outcome the issue and
`made` (true: created now; false: found again by its marker). How often designers raise one, on whose
authority, and what became of each:

```sh
jq -rs '[.[] | . as $d | ($d.actions // [])[] | select(.kind == "upstream")
  | {at: $d.at, issue, key, repo: .fields.repo, request: .fields.request, authority: .fields.authority, source: .fields.source}]
  | unique_by(.key) | .[] | "\(.at) #\(.issue) -> \(.repo) (\(.request), \(.authority) \(.source))"' /persist/claude/factory-loop/*/decisions-*.jsonl
jq -rs '[.[] | (.outcomes // [])[] | select(.key | test("/upstream$")) | "\(.key) \(.status): \(.summary)"] | unique | .[]' /persist/claude/factory-loop/*/decisions-*.jsonl
```

How long the upstream waits last: the 7a query above, filtered to waits that name the upstream repo (the
transition note's `wait` is `issue:cbundy/dev-system#<n>`):

```text
-- add to the final WHERE of 7a
AND EXISTS (SELECT 1 FROM jsonb_array_elements(data -> 'wait') w WHERE w ->> 'repo' = 'cbundy/dev-system')
```

An answer the script refused (an authority it could not confirm) shows only in the designer's stderr, as 7b's
done refusals do.

## 7b. Done closes

The designer answers `done` when an issue's work is already merged (v2 SPEC 8.7): the loop checks the
evidence, closes the record with `why = 'done'` (row T18, `via` `done`) and closes the issue as completed.
This lists each issue the loop closed that way, newest first, with the evidence the transition's `notes` hold for
a person to read (`done: PR #N (merge <sha7>)`, `commit <sha7>`, and the run-it URL when given; never parsed), so a
count per week is `date_trunc('week', closed_at)` over the rows. A retried write counts once. It takes
`-v repo=... -v since=...`.

```sql
-- per done close: when, and on what evidence
SELECT issue, life, closed_at, evidence
FROM (SELECT issue, life, seq_at AS closed_at, notes::text AS evidence,
             row_number() OVER (PARTITION BY repo, issue, life, seq ORDER BY ts, device, device_seq) AS n
      FROM factory.event_log
      WHERE type = 'transition' AND why = 'done' AND repo = :'repo' AND seq_at >= :'since'::timestamptz) x
WHERE n = 1
ORDER BY closed_at DESC;
```

What became of each issue's branch: the done close's `delete-branch` entry (key `.../follow/delete-branch`)
is in the decision log's outcomes, with the summary `deleted issue-N` or `kept issue-N: it moved since it was
read`. A branch the close kept for its own commits, or that origin did not have, plans no `delete-branch` at all;
the done comment on the issue and the `done` tell (`fields.branch`: `deleted`, `kept` or `none`) say which:

```sh
jq -rs '[.[] | (.outcomes // [])[] | select(.key | test("/follow/delete-branch$")) | "\(.key) \(.status): \(.summary)"] | .[]' /persist/claude/factory-loop/*/decisions-*.jsonl
jq -rs '[.[] | . as $d | ($d.actions // [])[] | select(.kind == "tell" and .reason == "tell done") | "#\(.issue) branch \(.fields.branch)"] | unique | .[]' /persist/claude/factory-loop/*/decisions-*.jsonl
```

How often a done answer's evidence fails the loop's own check: the design step's unknown with `why` `bad-answer`
and a reason that starts "the done evidence ..." or "the done answer's PR ...", in the `transition` events'
notes (the retry) and in the decision log. The answer script's refusals show only in the designer's stderr.

## 8. Implementer model comparison

Sonnet against Opus as the implementer, from the split `fabriek-implementer-route` makes (see the
[factory event log reference](../images/base/README.md#factory-event-log)). Only issues the hash
routed count: an issue with any `label`, `default` or `fallback` route, or routed to both models (the
share changed while it was in flight), is left out. Each issue counts from its first
`implementer_routed` event (`routed_at`).

(a) One row per hash-routed issue, with its facts:

- `model`; `building_at`, the issue's first `transition` to building (the loop logs the route just
  after that transition, so this one is not clipped to the route); `reviewing_at`, `green_at`
  (merge-queue), `merged_at` and `setback_at` (fixing), each the first such event at or after the
  route, timed by `seq_at` for transitions.
- `fix_requests`: the transitions to fixing after the route, one per `(life, seq)`.
- `abandoned`: the issue has an `abandoned` event after the route.

(b) One row per model: `issues`, `merged`, `abandoned` (abandoned and never merged), `first_pass_pct`
(of the issues that reached merge-queue, the share with no transition to fixing before it, as in
"2. First-pass gate pass rate") and `fix_requests_per_merged` (per merged issue; an issue still in
flight would undercount).

The medians come from (a) in code, not from SQL: the median seconds of `reviewing_at - building_at`
(the implementer's own time), of `green_at - reviewing_at` (review) and of `merged_at - building_at`
(total), over the rows that have both times. The pipeline columns of the older version of this query
(runs, auto-fix rounds, failed steps, parked time and pipeline tokens) are gone.

The implementer's own token spend is in this database from the loop that writes it on (see
[Tokens per merged issue](#tokens-per-merged-issue), per issue, model and role); for older issues read it
from the implementer rows of the `spend` section of `fabriek-evaluate`, which has one row per role and model. A random split
balances easy and hard issues only over many of them, so size the noise before reading a gap as real:
run the query with `routed` replaced by a split of past building transitions by issue parity (both
halves on the same model), and treat a gap no bigger than that one as noise. To narrow to one repo or
window, filter `routed`.

```sql
WITH routed AS (   -- issues the hash split, each on one model; label, default and fallback routes are left out
  SELECT repo, issue, min(ts) AS routed_at, min(model) AS model
  FROM factory.event_log
  WHERE type = 'implementer_routed' AND issue IS NOT NULL
  GROUP BY repo, issue
  HAVING bool_and(reason = 'hash') AND count(DISTINCT model) = 1
), tr AS (         -- one row per (issue, life, seq)
  SELECT repo, issue, to_state, seq_at
  FROM (SELECT repo, issue, to_state, seq_at,
          row_number() OVER (PARTITION BY repo, issue, life, seq ORDER BY ts, device, device_seq) AS n
        FROM factory.event_log WHERE type = 'transition' AND issue IS NOT NULL) x
  WHERE n = 1
), ev AS (
  SELECT repo, issue, to_state AS what, seq_at AS at_ts FROM tr
  UNION ALL
  SELECT repo, issue, type, ts FROM factory.event_log WHERE type IN ('merged', 'abandoned') AND issue IS NOT NULL
)
SELECT x.repo, x.issue, x.model,
  min(e.at_ts) FILTER (WHERE e.what = 'building')                                AS building_at,
  min(e.at_ts) FILTER (WHERE e.what = 'reviewing'   AND e.at_ts >= x.routed_at)  AS reviewing_at,
  min(e.at_ts) FILTER (WHERE e.what = 'merge-queue' AND e.at_ts >= x.routed_at)  AS green_at,
  min(e.at_ts) FILTER (WHERE e.what = 'merged'      AND e.at_ts >= x.routed_at)  AS merged_at,
  min(e.at_ts) FILTER (WHERE e.what = 'fixing'      AND e.at_ts >= x.routed_at)  AS setback_at,
  count(*)     FILTER (WHERE e.what = 'fixing'      AND e.at_ts >= x.routed_at)  AS fix_requests,
  COALESCE(bool_or(e.what = 'abandoned' AND e.at_ts >= x.routed_at), false)      AS abandoned
FROM routed x
LEFT JOIN ev e ON e.repo = x.repo AND e.issue = x.issue
GROUP BY x.repo, x.issue, x.model
ORDER BY x.repo, x.issue;
```

(b) The per-model summary. It starts from the same `routed`, `tr` and `ev` as (a):

```sql
WITH routed AS (   -- issues the hash split, each on one model; label, default and fallback routes are left out
  SELECT repo, issue, min(ts) AS routed_at, min(model) AS model
  FROM factory.event_log
  WHERE type = 'implementer_routed' AND issue IS NOT NULL
  GROUP BY repo, issue
  HAVING bool_and(reason = 'hash') AND count(DISTINCT model) = 1
), tr AS (         -- one row per (issue, life, seq)
  SELECT repo, issue, to_state, seq_at
  FROM (SELECT repo, issue, to_state, seq_at,
          row_number() OVER (PARTITION BY repo, issue, life, seq ORDER BY ts, device, device_seq) AS n
        FROM factory.event_log WHERE type = 'transition' AND issue IS NOT NULL) x
  WHERE n = 1
), ev AS (
  SELECT repo, issue, to_state AS what, seq_at AS at_ts FROM tr
  UNION ALL
  SELECT repo, issue, type, ts FROM factory.event_log WHERE type IN ('merged', 'abandoned') AND issue IS NOT NULL
), per_issue AS (
  SELECT x.repo, x.issue, x.model,
    min(e.at_ts) FILTER (WHERE e.what = 'merge-queue' AND e.at_ts >= x.routed_at) AS green_at,
    min(e.at_ts) FILTER (WHERE e.what = 'merged'      AND e.at_ts >= x.routed_at) AS merged_at,
    min(e.at_ts) FILTER (WHERE e.what = 'fixing'      AND e.at_ts >= x.routed_at) AS setback_at,
    count(*)     FILTER (WHERE e.what = 'fixing'      AND e.at_ts >= x.routed_at) AS fix_requests,
    COALESCE(bool_or(e.what = 'abandoned' AND e.at_ts >= x.routed_at), false)     AS abandoned
  FROM routed x
  LEFT JOIN ev e ON e.repo = x.repo AND e.issue = x.issue
  GROUP BY x.repo, x.issue, x.model
)
SELECT model,
  count(*)                                                                         AS issues,
  count(merged_at)                                                                 AS merged,
  count(*) FILTER (WHERE abandoned AND merged_at IS NULL)                          AS abandoned,
  round(100.0 * count(*) FILTER (WHERE green_at IS NOT NULL AND (setback_at IS NULL OR setback_at > green_at))
        / nullif(count(green_at), 0), 1)                                           AS first_pass_pct,
  round(avg(fix_requests) FILTER (WHERE merged_at IS NOT NULL), 2)                 AS fix_requests_per_merged
FROM per_issue
GROUP BY model
ORDER BY model;
```

## 8b. Designer model comparison

The design step runs on the model `fabriek-designer-route` picks and logs as `designer_routed`;
when the route cannot run, the loop logs the same event with reason `fallback` and a null
`sonnet_pct`. Set the share of issues designed by Sonnet with `"env": { "FABRIEK_DESIGNER_SONNET_PCT": "50" }`
in the repo's `.claude/settings.json`, and keep it fixed while the comparison runs. Only
hash-routed issues count: an issue with any other reason, or routed to both models, is left out. A
timed-out route can leave a tool event and a fallback event for one attempt; the hash-only rule
excludes both. Each issue is counted from its first `designer_routed`.

- `built_clean`: the first design transition after the route is T2 (to building) with no T3 or T4 before it.
- `parked_pct`: the share of issues with a T3 question after the route.
- `splits`: issues with a T4. `waits`: issues with a T16. `merged`: a `merged` event after the route.

```sql
WITH routed AS (
  SELECT repo, issue, min(ts) AS routed_at, min(model) AS model
  FROM factory.event_log
  WHERE type = 'designer_routed'
  GROUP BY repo, issue
  HAVING count(*) FILTER (WHERE reason IS DISTINCT FROM 'hash') = 0
     AND count(DISTINCT model) = 1
),
per_issue AS (
  SELECT r.model,
    (SELECT t.table_row FROM factory.event_log t
      WHERE t.repo = r.repo AND t.issue = r.issue AND t.type = 'transition'
        AND t.seq_at >= r.routed_at AND t.table_row IN ('T2', 'T3', 'T4', 'T16')
      ORDER BY t.seq_at, t.seq LIMIT 1) = 'T2'                                      AS built_clean,
    EXISTS (SELECT 1 FROM factory.event_log t WHERE t.repo = r.repo AND t.issue = r.issue
            AND t.type = 'transition' AND t.table_row = 'T3' AND t.seq_at >= r.routed_at) AS parked,
    EXISTS (SELECT 1 FROM factory.event_log t WHERE t.repo = r.repo AND t.issue = r.issue
            AND t.type = 'transition' AND t.table_row = 'T4' AND t.seq_at >= r.routed_at) AS split,
    EXISTS (SELECT 1 FROM factory.event_log t WHERE t.repo = r.repo AND t.issue = r.issue
            AND t.type = 'transition' AND t.table_row = 'T16' AND t.seq_at >= r.routed_at) AS waited,
    EXISTS (SELECT 1 FROM factory.event_log t WHERE t.repo = r.repo AND t.issue = r.issue
            AND t.type = 'merged' AND t.ts >= r.routed_at)                            AS merged
  FROM routed r
)
SELECT model,
  count(*)                                                       AS issues,
  count(*) FILTER (WHERE built_clean)                            AS built_clean,
  round(100.0 * count(*) FILTER (WHERE parked) / count(*), 1)    AS parked_pct,
  count(*) FILTER (WHERE split)                                  AS splits,
  count(*) FILTER (WHERE waited)                                 AS waits,
  count(*) FILTER (WHERE merged)                                 AS merged
FROM per_issue
GROUP BY model
ORDER BY model;
```

## 9. Interventions, judgement calls and claim completion

The factory loop v2's effectiveness, as issue #632 asks for it, from `factory.event_log` alone. Every
query counts a retried event once (see the reading rules above), and all of them apply to any regime
that logs these types. `fabriek-evaluate` reports the same numbers over a window (its
`interventions`, `judgement_calls`, `claim_completion` and `rounds` sections). Merges, pull requests
and merge gaps are section 9c.

**Interventions** (#632 metric 1): an `intervention` event is any point where a person, the loop's judge
(`who=judge`, a control op run through the control tool) or the loop with unplanned judgement or
recovery (`who=loop`), had to step in. A merged issue is **untouched** when no
intervention of any kind names its merged work; untouched merges are the target outcome. An
intervention names the merged work by its `life` when that life began by the first `merged` (a
`transition` of the life, timed by `seq_at`, at or before it), whenever the intervention itself was
logged: the loop derives most of them a pass or more after their fact, so a hand merge's can land
after the `merged` event. One with no life (an owner op, a hand-recorded rescue, a control-file edit),
or a life no `transition` names, counts from the first `claimed` to the issue's closing `transition`
(the first to `closed` since its last claim before the merge; else the merge) plus 30 minutes.
Fleet-level interventions (no `issue`) attach to no issue. A `ci-rerun` flake row (2d) shares its
`fact` with the re-run's first row, so these queries count the pair once.

A rescue the loop cannot see is recorded by hand, in the native form, with the regime a person works in:

```sh
fabriek-event --type intervention --issue N --regime manual \
  --data '{"who":"person","cause":"rescue","life":null,"fact":null,"pr":null,"detail":"<what was done>"}'
```

Nothing infers `manual`: without `--regime` (or `FACTORY_REGIME` in the environment) the row reads
`unknown`.

```sql
-- interventions per repo and day, by who and cause; `fleet` counts those that name no issue
WITH iv AS (
  SELECT repo, issue, ts, who, cause
  FROM (
    SELECT repo, issue, ts, who, cause,
           row_number() OVER (PARTITION BY repo, coalesce(issue, 0), who, cause,
                                           coalesce(fact, event_id::text, ts::text)
                              ORDER BY ts, device, device_seq) AS n
    FROM factory.event_log
    WHERE type = 'intervention'
  ) x
  WHERE n = 1
)
SELECT repo, date_trunc('day', ts)::date AS day, who, cause,
  count(*)                              AS interventions,
  count(*) FILTER (WHERE issue IS NULL) AS fleet
FROM iv
GROUP BY repo, day, who, cause
ORDER BY repo, day, who, cause;
```

```sql
-- per merged issue: the interventions that name its merged work, and whether it was untouched
WITH iv AS (
  SELECT repo, issue, ts, who, cause, life
  FROM (
    SELECT repo, issue, ts, who, cause, life,
           row_number() OVER (PARTITION BY repo, issue, who, cause, coalesce(fact, event_id::text, ts::text)
                              ORDER BY ts, device, device_seq) AS n
    FROM factory.event_log
    WHERE type = 'intervention' AND issue IS NOT NULL
  ) x
  WHERE n = 1
), tr AS (
  SELECT repo, issue, life, seq_at, to_state
  FROM factory.event_log WHERE type = 'transition' AND issue IS NOT NULL
), merged AS (
  SELECT repo, issue, min(ts) AS merged_at
  FROM factory.event_log WHERE type = 'merged' AND issue IS NOT NULL GROUP BY repo, issue
), spans AS (
  SELECT m.repo, m.issue, m.merged_at,
    least(coalesce((SELECT min(c.ts) FROM factory.event_log c
                    WHERE c.repo = m.repo AND c.issue = m.issue AND c.type = 'claimed'), m.merged_at), m.merged_at) AS from_ts,
    greatest(m.merged_at, coalesce((
      SELECT min(t.seq_at) FROM tr t
      WHERE t.repo = m.repo AND t.issue = m.issue AND t.to_state = 'closed'
        AND t.seq_at >= coalesce((SELECT max(c.ts) FROM factory.event_log c
                                  WHERE c.repo = m.repo AND c.issue = m.issue AND c.type = 'claimed' AND c.ts <= m.merged_at),
                                 m.merged_at)), m.merged_at)) + interval '30 minutes' AS until_ts
  FROM merged m
), mine AS (
  SELECT s.repo, s.issue, iv.who, iv.cause
  FROM spans s
  JOIN iv ON iv.repo = s.repo AND iv.issue = s.issue
  WHERE CASE
    WHEN iv.life IS NOT NULL AND EXISTS (SELECT 1 FROM tr t WHERE t.repo = s.repo AND t.issue = s.issue AND t.life = iv.life)
      THEN EXISTS (SELECT 1 FROM tr t WHERE t.repo = s.repo AND t.issue = s.issue AND t.life = iv.life AND t.seq_at <= s.merged_at)
    ELSE iv.ts >= s.from_ts AND iv.ts <= s.until_ts
  END
)
SELECT s.repo, s.issue, s.merged_at,
  count(mine.cause) FILTER (WHERE mine.who = 'person') AS person,
  count(mine.cause) FILTER (WHERE mine.who = 'loop')   AS loop,
  count(mine.cause) FILTER (WHERE mine.who = 'judge')  AS judge,
  count(mine.cause) = 0                                AS untouched,
  string_agg(DISTINCT mine.cause, ',')                 AS causes
FROM spans s
LEFT JOIN mine ON mine.repo = s.repo AND mine.issue = s.issue
GROUP BY s.repo, s.issue, s.merged_at
ORDER BY s.merged_at DESC;
```

**Judgement calls** (#632 metric 2): the decisions a model made, by kind and outcome: each review
(`reviewed`, by `verdict`; one per `(issue, round, patch)`), each triage call (an `intervention` with
cause `triage`, by the choice the next triage row of the loop's table applied: `X1` retry, `X2` fix,
`X3` redesign, `X4` park, `X5` drop, else `pending`), a designer's question or split (a `transition`
by row `T3` or `T4`), a fixer's dispositions (`finding_handled` events of actor `fixer`, `fixed`
or `declined`) and a judge task (a `loop_entry` with `kind = 'task'`: a wake of the loop's model
outside a planned step; one call per `key`, timed and attributed by the key's first row, its outcome
`<wake>:<final status>` from the key's latest row by `ts`, then `device_seq`, with `none` for a null
wake). A call is **overridden** when a person intervention names its issue within an hour
after it.

```sql
WITH calls AS (
  SELECT repo, issue, ts, kind, outcome
  FROM (
    SELECT c.*, row_number() OVER (PARTITION BY repo, issue, kind, key ORDER BY ts, event_id) AS n
    FROM (
      SELECT e.repo, e.issue, e.ts, e.event_id, 'review' AS kind, e.verdict AS outcome,
             coalesce(e.round::text, '') || '/' || coalesce(e.patch, '') AS key
      FROM factory.event_log e WHERE e.type = 'reviewed'
      UNION ALL
      SELECT e.repo, e.issue, e.ts, e.event_id, 'triage',
             coalesce((SELECT CASE x.table_row
                                WHEN 'X1' THEN 'retry' WHEN 'X2' THEN 'fix' WHEN 'X3' THEN 'redesign'
                                WHEN 'X4' THEN 'park' WHEN 'X5' THEN 'drop' END
                       FROM factory.event_log x
                       WHERE x.repo = e.repo AND x.issue = e.issue AND x.type = 'transition' AND x.seq_at >= e.ts
                         AND x.table_row IN ('X1', 'X2', 'X3', 'X4', 'X5')
                       ORDER BY x.seq_at, x.seq LIMIT 1), 'pending'),
             coalesce(e.fact, e.event_id::text)
      FROM factory.event_log e
      WHERE e.type = 'intervention' AND e.who = 'loop' AND e.cause = 'triage'
      UNION ALL
      SELECT e.repo, e.issue, e.ts, e.event_id, 'design',
             CASE e.table_row WHEN 'T3' THEN 'question' ELSE 'split' END,
             e.life || '/' || e.seq
      FROM factory.event_log e
      WHERE e.type = 'transition' AND e.table_row IN ('T3', 'T4')
      UNION ALL
      SELECT e.repo, e.issue, e.ts, e.event_id, 'fix', e.outcome, e.event_id::text
      FROM factory.event_log e
      WHERE e.type = 'finding_handled' AND e.actor = 'fixer' AND e.outcome IN ('fixed', 'declined')
      UNION ALL
      SELECT f.repo, f.issue, f.ts, f.event_id, 'task', coalesce(f.wake, 'none') || ':' || f.status, f.key
      FROM (
        SELECT e.repo, e.issue, e.ts, e.event_id, e.key,
               first_value(e.wake) OVER latest AS wake, first_value(e.status) OVER latest AS status,
               row_number() OVER (PARTITION BY e.repo, e.key ORDER BY e.ts, e.device_seq) AS first_n
        FROM factory.event_log e
        WHERE e.type = 'loop_entry' AND e.kind = 'task'
        WINDOW latest AS (PARTITION BY e.repo, e.key ORDER BY e.ts DESC, e.device_seq DESC)
      ) f
      WHERE f.first_n = 1
    ) c
  ) y
  WHERE n = 1
)
SELECT c.repo, c.kind, c.outcome,
  count(*) AS calls,
  count(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM factory.event_log p
    WHERE p.repo = c.repo AND p.issue = c.issue AND p.type = 'intervention'
      AND p.who = 'person' AND p.ts > c.ts AND p.ts <= c.ts + interval '1 hour')) AS overridden
FROM calls c
GROUP BY c.repo, c.kind, c.outcome
ORDER BY c.repo, c.kind, c.outcome;
```

**Claim completion** (#632 metric 3): per issue and life, its first `claimed`, then the first of
`merged`, `abandoned` (by its `reason`: `dropped`, `split`, `triage`, `reconcile`, `rejected`,
`other`), `closed`, a release back to the queue (`requeued` or `ready`, read as `released`) or a
`transition` to parked (timed by `seq_at`); a claim with none of them yet is `open`. A claim while a
life is open is the same life (a re-claim of a lapsed claim). Open claims are censored, not failures,
so the share merged is of the resolved ones.

```sql
WITH ends AS (
  SELECT repo, issue, ts,
    CASE type WHEN 'merged' THEN 'merged' WHEN 'closed' THEN 'closed'
              WHEN 'requeued' THEN 'released' WHEN 'ready' THEN 'released'
              WHEN 'abandoned' THEN 'abandoned:' || coalesce(reason, 'unknown')
              ELSE 'parked' END AS outcome
  FROM (
    SELECT repo, issue, ts, type, reason
    FROM factory.event_log
    WHERE issue IS NOT NULL AND type IN ('merged', 'closed', 'requeued', 'ready', 'abandoned')
    UNION ALL
    SELECT repo, issue, seq_at, type, NULL
    FROM factory.event_log
    WHERE issue IS NOT NULL AND type = 'transition' AND to_state = 'parked'
  ) x
), claims AS (
  SELECT c.repo, c.issue, c.device, c.ts AS claimed_at,
         (SELECT max(e.ts) FROM ends e WHERE e.repo = c.repo AND e.issue = c.issue AND e.ts < c.ts) AS prev_end
  FROM factory.event_log c
  WHERE c.type = 'claimed' AND c.issue IS NOT NULL
), lives AS (  -- a claim starts a life when no other claim came between the last end and it
  SELECT k.* FROM claims k
  WHERE NOT EXISTS (
    SELECT 1 FROM claims o
    WHERE o.repo = k.repo AND o.issue = k.issue AND o.claimed_at < k.claimed_at
      AND o.claimed_at > coalesce(k.prev_end, '-infinity'::timestamptz))
), completion AS (  -- one row per life; select from it for the list
  SELECT l.repo, l.issue, l.device, l.claimed_at,
    coalesce((SELECT e.outcome FROM ends e
              WHERE e.repo = l.repo AND e.issue = l.issue AND e.ts > l.claimed_at
              ORDER BY e.ts LIMIT 1), 'open') AS outcome
  FROM lives l
)
SELECT repo,
  count(*)                                       AS claims,
  count(*) FILTER (WHERE outcome = 'merged')     AS merged,
  count(*) FILTER (WHERE outcome = 'open')       AS open,
  round(100.0 * count(*) FILTER (WHERE outcome = 'merged')
        / nullif(count(*) FILTER (WHERE outcome <> 'open'), 0), 1) AS merged_pct_of_resolved
FROM completion
GROUP BY repo
ORDER BY repo;
```

**Rounds and time in flight** per merged issue, from its first `claimed` to its first `merged`: review
rounds are the distinct `round` values of its `reviewed` events, fix rounds its transitions to fixing
(one per `(life, seq)`), and time in flight leaves out the time parked (a `transition` to parked until
the issue's next transition).

```sql
WITH merged AS (
  SELECT repo, issue, min(ts) AS merged_at
  FROM factory.event_log WHERE type = 'merged' AND issue IS NOT NULL GROUP BY repo, issue
), claimed AS (
  SELECT repo, issue, min(ts) AS claimed_at
  FROM factory.event_log WHERE type = 'claimed' AND issue IS NOT NULL GROUP BY repo, issue
), spans AS (
  SELECT m.repo, m.issue, least(c.claimed_at, m.merged_at) AS from_ts, m.merged_at AS to_ts
  FROM merged m LEFT JOIN claimed c ON c.repo = m.repo AND c.issue = m.issue
), tr AS (  -- one row per (issue, life, seq), with the issue's next transition
  SELECT repo, issue, seq_at, to_state, lead(seq_at) OVER (PARTITION BY repo, issue ORDER BY seq_at, seq) AS next_at
  FROM (
    SELECT repo, issue, life, seq, seq_at, to_state,
           row_number() OVER (PARTITION BY repo, issue, life, seq ORDER BY ts, device, device_seq) AS n
    FROM factory.event_log WHERE type = 'transition' AND issue IS NOT NULL
  ) x
  WHERE n = 1
)
SELECT s.repo, s.issue, s.to_ts AS merged_at,
  (SELECT count(DISTINCT r.round) FROM factory.event_log r
   WHERE r.repo = s.repo AND r.issue = s.issue AND r.type = 'reviewed'
     AND r.ts BETWEEN s.from_ts AND s.to_ts)                                  AS review_rounds,
  (SELECT count(*) FROM tr f
   WHERE f.repo = s.repo AND f.issue = s.issue AND f.to_state = 'fixing'
     AND f.seq_at BETWEEN s.from_ts AND s.to_ts)                              AS fix_rounds,
  round(extract(epoch FROM s.to_ts - s.from_ts) - coalesce((
    SELECT sum(extract(epoch FROM least(coalesce(t.next_at, s.to_ts), s.to_ts) - greatest(t.seq_at, s.from_ts)))
    FROM tr t
    WHERE t.repo = s.repo AND t.issue = s.issue AND t.to_state = 'parked'
      AND t.seq_at < s.to_ts AND coalesce(t.next_at, s.to_ts) > s.from_ts), 0)) AS in_flight_s
FROM spans s
ORDER BY s.to_ts DESC;
```

**Held time** (the owner's `don't-merge` hold, v2 SPEC 9.1): one `hold:dont-merge` person intervention
starts a hold and the next `hold:released` ends it; a hold the owner never released ends at the PR's
`merged` or at the next `transition` out of merge-queue, whichever comes first. A merge-queue record
the label holds waits on the owner, not on the loop, and a label that could not be read writes no
event, so this counts the owner's choices only.

```sql
-- per hold: how long the owner held a PR out of the queue, from each hold:dont-merge to the next
-- hold:released, merged, or transition out of merge-queue (held_s is null while the hold is open)
WITH ev AS (
  SELECT repo, issue, life, ts, cause
  FROM (
    SELECT repo, issue, life, ts, cause,
           row_number() OVER (PARTITION BY repo, issue, who, cause, coalesce(fact, event_id::text, ts::text)
                              ORDER BY ts, device, device_seq) AS n
    FROM factory.event_log
    WHERE type = 'intervention' AND who = 'person' AND cause IN ('hold:dont-merge', 'hold:released')
      AND issue IS NOT NULL
  ) x
  WHERE n = 1
), holds AS (
  SELECT repo, issue, life, ts AS held_at FROM ev WHERE cause = 'hold:dont-merge'
)
SELECT h.repo, h.issue, h.life, h.held_at,
  e.ended_at,
  round(extract(epoch FROM e.ended_at - h.held_at))::bigint AS held_s
FROM holds h
LEFT JOIN LATERAL (
  SELECT min(t) AS ended_at FROM (
    SELECT r.ts AS t FROM ev r
      WHERE r.repo = h.repo AND r.issue = h.issue AND r.life IS NOT DISTINCT FROM h.life
        AND r.cause = 'hold:released' AND r.ts > h.held_at
    UNION ALL
    SELECT m.ts FROM factory.event_log m
      WHERE m.repo = h.repo AND m.issue = h.issue AND m.type = 'merged' AND m.ts > h.held_at
    UNION ALL
    SELECT x.seq_at FROM factory.event_log x
      WHERE x.repo = h.repo AND x.issue = h.issue AND x.type = 'transition'
        AND x.life IS NOT DISTINCT FROM h.life AND x.seq_at > h.held_at AND x.to_state <> 'merge-queue'
  ) u
) e ON true
ORDER BY h.held_at DESC;
```

**Release holds** (the merge queue's hold for a release's bump PR, v2 SPEC 9.1): the loop logs one
`hold:release` loop intervention when a hold window starts, fact `hold/release/pr<p>/h<head12>/start`
(one window per head of the bump PR; the older form has no `h<head12>`), and one end, fact
`hold/release/pr<p>/h<head12>/end`, with cause `hold:release-merged`, `hold:release-closed`,
`hold:release-pushed` (a push started a new window), `hold:release-failed` (a check failed or was
cancelled) or `hold:release-timeout` (the window ran out; the owner item `release-hold` goes out too). Each device logs its own, so an event is counted once per fact. The detail
names the queue heads whose merge the hold deferred. A hold with no end yet has a null `held_s`.

```sql
-- per window: when the bump PR's hold started, how it ended and how long it lasted
WITH ev AS (
  SELECT repo, pr, fact, cause, min(ts) AS ts
  FROM factory.event_log
  WHERE type = 'intervention' AND who = 'loop' AND cause LIKE 'hold:release%'
    AND fact LIKE 'hold/release/pr%' AND pr IS NOT NULL
  GROUP BY repo, pr, fact, cause
)
SELECT s.repo, s.pr, s.ts AS held_at,
  e.ts AS ended_at,
  e.cause AS ended_by,
  round(extract(epoch FROM e.ts - s.ts))::bigint AS held_s
FROM ev s
LEFT JOIN ev e ON e.repo = s.repo AND e.pr = s.pr AND e.fact = regexp_replace(s.fact, '/start$', '/end')
WHERE s.cause = 'hold:release'
ORDER BY s.ts DESC;
```

```sql
-- per week: how many release holds ended, and the share that ran out their window (is 45 minutes enough); pushed, failed and timeout ends are counted in their own columns
WITH ends AS (
  SELECT repo, fact, cause, min(ts) AS ts
  FROM factory.event_log
  WHERE type = 'intervention' AND who = 'loop' AND cause LIKE 'hold:release-%'
    AND fact LIKE 'hold/release/pr%/end'
  GROUP BY repo, fact, cause
)
SELECT date_trunc('week', ts)::date AS week,
  count(*) AS holds,
  count(*) FILTER (WHERE cause = 'hold:release-pushed') AS pushed,
  count(*) FILTER (WHERE cause = 'hold:release-failed') AS failed,
  count(*) FILTER (WHERE cause = 'hold:release-timeout') AS timeouts,
  round(100.0 * count(*) FILTER (WHERE cause = 'hold:release-timeout') / count(*), 1) AS timeout_pct
FROM ends
GROUP BY 1
ORDER BY 1 DESC;
```


### Readers behind the loop

The loop reads `skipped_events` from the image's report (see "Readers behind the writers"). A skipped
derived event makes the pass blind (rule G2): the pass's skip line carries the error and `tell(blind)` carries
it as `error`. How often and how long a lagging image stopped the loop, and for which types:

```sh
jq -rs '[.[] | . as $d | ($d.actions // [])[] | select(.kind == "tell" and (.key | startswith("tell:blind:")))
  | {since: .fields.since, error: .fields.error}] | unique_by(.since) | .[] | "\(.since) \(.error)"' /persist/claude/factory-loop/*/decisions-*.jsonl
```

Only non-derived skips keep the loop working and raise the owner item `reader-behind`, once per set of types:

```sh
jq -rs '[.[] | . as $d | ($d.actions // [])[] | select(.kind == "tell" and (.key | startswith("tell:reader-behind:")))
  | {day: ($d.at | tostring | .[0:10]), types: .fields.types, count: .fields.count}]
  | unique_by(.types) | .[] | "\(.day) \(.types) (\(.count))"' /persist/claude/factory-loop/*/decisions-*.jsonl
```

### Loop-stopped agent unknowns

An agent step whose agent the loop itself stopped, and that gave no answer, ends `unknown:stopped`
(v2 SPEC 7.2); `unknown:agent-dead` is a death the loop did not cause. This counts both per repo and
week, to show how many agent unknowns were the loop's own stops.

```sql
-- loop-stopped versus agent-dead unknowns, per repo and week
SELECT repo, date_trunc('week', ts) AS week,
       count(*) FILTER (WHERE cause = 'unknown:stopped')    AS stopped,
       count(*) FILTER (WHERE cause = 'unknown:agent-dead') AS agent_dead
FROM factory.event_log
WHERE type = 'intervention' AND cause IN ('unknown:stopped', 'unknown:agent-dead')
GROUP BY 1, 2 ORDER BY 2, 1;
```

### Actions refusal spells

When GitHub does not start a CI job for the account's sake (failed payments, a spending limit), the
factory loop holds the PRs instead of fixing them and tells the owner once (v2 SPEC 8.5, "Refused
jobs"). A spell runs from the `actions-refused` tell to the `actions-resumed` notice that names it
(`tell:actions-resumed:<the tell's key>`). One row per spell started in the window: when it began, when
it ended (null while open), its minutes, GitHub's message (read from `event_store` as `decision_reason`
is not a column), and the refused runs and PRs the `ci-refused` interventions counted from ten minutes
before it opened (the loop logs a run when it first sees it refused, a pass before the tell) to its end.
The probes and resume re-runs are `ci-refused:probe` and `ci-refused:rerun` interventions, so
`count(*) FILTER (WHERE cause = 'ci-refused:probe')` over the same span gives the probes a spell took.

```sql
SELECT s.started_at, s.resumed_at,
  round(extract(epoch FROM coalesce(s.resumed_at, now()) - s.started_at) / 60) AS minutes,
  s.reason,
  count(DISTINCT i.fact) AS refused_runs, count(DISTINCT i.pr) AS prs
FROM (
  SELECT o.repo, o.key, o.started_at, o.reason,
    (SELECT min(r.ts) FROM factory.event_log r
     WHERE r.type = 'loop_entry' AND r.wake = 'actions-resumed' AND r.repo = o.repo
       AND r.key = 'tell:actions-resumed:' || o.key) AS resumed_at
  FROM (
    SELECT l.repo, l.key, min(l.ts) AS started_at, max(e.data->>'decision_reason') AS reason
    FROM factory.event_log l
    JOIN factory.event_store e ON e.event_id = l.event_id
    WHERE l.type = 'loop_entry' AND l.wake = 'actions-refused' AND l.repo = :'repo'
    GROUP BY l.repo, l.key
    HAVING min(l.ts) >= :'since'
  ) o
) s
LEFT JOIN factory.event_log i
  ON i.repo = s.repo AND i.type = 'intervention' AND i.cause = 'ci-refused'
 AND i.ts >= s.started_at - interval '10 minutes' AND (s.resumed_at IS NULL OR i.ts <= s.resumed_at)
GROUP BY s.repo, s.key, s.started_at, s.resumed_at, s.reason
ORDER BY s.started_at DESC;
```

### Session-stopped holds

When the owner has stopped the main session the loop holds agent starts and owner messages instead of
counting each refusal as a failure. A hold runs from a `hold:session-stopped` intervention to the
`hold:session-resumed` one with the same fact. This gives, per device, how often and how long the
loop was held, in the window.

```sql
SELECT s.repo, s.device, s.ts AS held_at, e.ts AS resumed_at,
  round(extract(epoch FROM coalesce(e.ts, now()) - s.ts) / 60) AS minutes
FROM factory.event_log s
LEFT JOIN factory.event_log e
  ON e.repo = s.repo AND e.device = s.device AND e.type = 'intervention'
 AND e.cause = 'hold:session-resumed' AND e.fact = s.fact
WHERE s.type = 'intervention' AND s.cause = 'hold:session-stopped' AND s.ts >= :'since'
ORDER BY s.ts DESC;
```

### Main-checkout tripwire notices

(#829) How often the loop told the owner that the main checkout
changed (a commit ahead of origin, a branch switch, a detached HEAD or new tracked changes; a plain
fast-forward to origin is not told). A return of false notices, for example after each hourly
upgrade, shows here.

```sql
SELECT repo, date_trunc('week', ts)::date AS week, count(*) AS notices
FROM factory.event_log
WHERE type = 'intervention' AND cause = 'tripwire'
GROUP BY repo, week
ORDER BY repo, week DESC;
```

## 9b. Permission prompts

Reads the `prompt_denied` and `prompt_waiting` events (`prompt_denied.v1.json`, `prompt_waiting.v1.json`):
an agent's tool use that the companion denied, and an agent that stopped on a permission prompt nobody
answers. Neither is a stage or progress. The companion never retries the write, so each row is one
prompt (one per `event_id`).
`tool_name`, `tool_input` and `agent_type` are the columns migration 0014 lifted; a `prompt_waiting` has
no `tool_name` (its notification names none), and its `tool_input` is the notification's message.

One block, two kinds of row told apart by `part`: `daily` is the prompts per repo and day (denied by
`tool_name` and `agent_type`, and waiting), and `blocked` is the issues with a `prompt_waiting` in the last
24 hours (issue, `agent_type`, `tool_input`, `ts`). It takes `-v repo=... -v since=...` (the daily part
only; `blocked` is always the last 24 hours).

```sql
SELECT 'daily' AS part, repo, date_trunc('day', ts)::date AS day, NULL::int AS issue,
  tool_name, agent_type, NULL::text AS tool_input, NULL::timestamptz AS ts,
  count(*) FILTER (WHERE type = 'prompt_denied') AS denied,
  count(*) FILTER (WHERE type = 'prompt_waiting') AS waiting
FROM factory.event_log
WHERE type IN ('prompt_denied', 'prompt_waiting') AND repo = :'repo' AND ts >= :'since'::timestamptz
GROUP BY repo, date_trunc('day', ts)::date, tool_name, agent_type
UNION ALL
SELECT 'blocked', repo, NULL::date, issue, NULL::text, agent_type, tool_input, ts, NULL::bigint, NULL::bigint
FROM factory.event_log
WHERE type = 'prompt_waiting' AND repo = :'repo' AND ts >= now() - interval '24 hours'
ORDER BY 1, 3 DESC, 2, 4, 5, 6;
```

## 9c. Merges, pull requests and gaps

How merges arrive and how a pull request behaves on the way: how many merges per day, how long a
pull request is open before it merges, how often it is replaced or its head moved, and where the
long quiet stretches between merges went. Every query reads `factory.event_log` only, counts a
retried event once by its type's key (a `transition` by `(issue, life, seq)`, a `reviewed` by
`(issue, round, patch)`, an `intervention` by `(issue, who, cause, fact)`), and takes
`-v repo=... -v since=...` (merges at or after `since`; `fabriek-evaluate` also takes the
window's end). Each repeats the same first CTEs (`ev`, `sig`, `mg`), so it runs on its own. They
need `recovered` as a column: migration 0021 lifts it. `fabriek-evaluate` reports the same
numbers as its `merges` (with `per_day_by_kind`), `prs`, `gaps`, `size` and `overlap` sections, from the
new events only. The size and overlap blocks (#8 to #11) read the `merged` event's `files`, `file_lines`,
`additions` and `deletions` (migration 0028).

**A merge** is one per `(repo, issue, pr)`, told by three signals: a `merged` event; a `transition`
to `closed` with `why = 'merged-by-hand'` (timed by `seq_at`); and a person `intervention` with
cause `hand-merge`. A signal whose `pr` is null takes the `pr` of the issue's latest event with a
non-null `pr` at or before it (a `transition`, `reviewed`, `intervention` or `merged`, ties by the
higher `pr`); with none it stays a merge of its own with a null `pr`. The merge's time is its
earliest signal. It is `hand` when any signal says so (`merged.by = 'hand'`, the transition or the
intervention), else `factory`. `recovered` is the `merged` event's `recovered` (true when any
`merged` event of the merge says so), and null when no `merged` event names the merge.

**Merges per day** (#0): per repo and day, by `merged_by` and `recovered`.

```sql
WITH ev AS (
  -- the events that name a pull request, a retried one counted once by its type's key
  SELECT repo, issue, type, pr, at, who, cause, to_state, why, question, life, seq, merged_by, recovered
  FROM (
    SELECT e.repo, e.issue, e.type, e.pr, e.who, e.cause, e.to_state, e.why, e.question, e.life, e.seq,
           e.by AS merged_by, e.recovered,
           CASE WHEN e.type = 'transition' THEN coalesce(e.seq_at, e.ts) ELSE e.ts END AS at,
           row_number() OVER (
             PARTITION BY e.repo, e.issue, e.type,
               CASE e.type
                 WHEN 'transition' THEN coalesce(e.life || '/' || e.seq::text, e.event_id::text)
                 WHEN 'reviewed' THEN coalesce(e.round::text, '') || '/' || coalesce(e.patch, '')
                 WHEN 'intervention' THEN coalesce(e.who, '') || '/' || coalesce(e.cause, '') || '/' || coalesce(e.fact, e.event_id::text)
                 ELSE e.event_id::text
               END
             ORDER BY e.ts, e.device, e.device_seq) AS n
    FROM factory.event_log e
    WHERE e.repo = :'repo' AND e.issue IS NOT NULL
      AND e.type IN ('transition', 'reviewed', 'intervention', 'merged')
  ) x
  WHERE n = 1
), sig AS (
  -- the three signals of a merge
  SELECT repo, issue, pr, at, coalesce(merged_by = 'hand', false) AS hand, true AS is_merged, recovered
  FROM ev WHERE type = 'merged'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean
  FROM ev WHERE type = 'transition' AND to_state = 'closed' AND why = 'merged-by-hand'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean
  FROM ev WHERE type = 'intervention' AND who = 'person' AND cause = 'hand-merge'
), mg AS (
  -- one merge per (repo, issue, pr); a signal with no pr takes the issue's latest pr at or before it
  SELECT repo, issue, pr, min(at) AS at,
         CASE WHEN bool_or(hand) THEN 'hand' ELSE 'factory' END AS merged_by,
         bool_or(recovered) FILTER (WHERE is_merged) AS recovered
  FROM (
    SELECT s.repo, s.issue, s.at, s.hand, s.is_merged, s.recovered,
           coalesce(s.pr, (SELECT p.pr FROM ev p
                           WHERE p.repo = s.repo AND p.issue = s.issue AND p.pr IS NOT NULL AND p.at <= s.at
                           ORDER BY p.at DESC, p.pr DESC LIMIT 1)) AS pr
    FROM sig s
  ) r
  GROUP BY repo, issue, pr
)
SELECT repo, (at AT TIME ZONE 'UTC')::date AS day, merged_by, recovered, count(*) AS merges
FROM mg
WHERE at >= :'since'::timestamptz
GROUP BY repo, day, merged_by, recovered
ORDER BY repo, day, merged_by, recovered;
```

**PR open to merge** (#1): per merge, the seconds from the first `transition` or `reviewed` row that
names the merge's `pr` for that issue (at or before the merge) to the merge time. That is "first seen
by the factory", not GitHub's creation time of the pull request; null when no such row exists (and
for a merge with no `pr`).

```sql
WITH ev AS (
  -- the events that name a pull request, a retried one counted once by its type's key
  SELECT repo, issue, type, pr, at, who, cause, to_state, why, question, life, seq, merged_by, recovered
  FROM (
    SELECT e.repo, e.issue, e.type, e.pr, e.who, e.cause, e.to_state, e.why, e.question, e.life, e.seq,
           e.by AS merged_by, e.recovered,
           CASE WHEN e.type = 'transition' THEN coalesce(e.seq_at, e.ts) ELSE e.ts END AS at,
           row_number() OVER (
             PARTITION BY e.repo, e.issue, e.type,
               CASE e.type
                 WHEN 'transition' THEN coalesce(e.life || '/' || e.seq::text, e.event_id::text)
                 WHEN 'reviewed' THEN coalesce(e.round::text, '') || '/' || coalesce(e.patch, '')
                 WHEN 'intervention' THEN coalesce(e.who, '') || '/' || coalesce(e.cause, '') || '/' || coalesce(e.fact, e.event_id::text)
                 ELSE e.event_id::text
               END
             ORDER BY e.ts, e.device, e.device_seq) AS n
    FROM factory.event_log e
    WHERE e.repo = :'repo' AND e.issue IS NOT NULL
      AND e.type IN ('transition', 'reviewed', 'intervention', 'merged')
  ) x
  WHERE n = 1
), sig AS (
  -- the three signals of a merge
  SELECT repo, issue, pr, at, coalesce(merged_by = 'hand', false) AS hand, true AS is_merged, recovered
  FROM ev WHERE type = 'merged'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean
  FROM ev WHERE type = 'transition' AND to_state = 'closed' AND why = 'merged-by-hand'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean
  FROM ev WHERE type = 'intervention' AND who = 'person' AND cause = 'hand-merge'
), mg AS (
  -- one merge per (repo, issue, pr); a signal with no pr takes the issue's latest pr at or before it
  SELECT repo, issue, pr, min(at) AS at,
         CASE WHEN bool_or(hand) THEN 'hand' ELSE 'factory' END AS merged_by,
         bool_or(recovered) FILTER (WHERE is_merged) AS recovered
  FROM (
    SELECT s.repo, s.issue, s.at, s.hand, s.is_merged, s.recovered,
           coalesce(s.pr, (SELECT p.pr FROM ev p
                           WHERE p.repo = s.repo AND p.issue = s.issue AND p.pr IS NOT NULL AND p.at <= s.at
                           ORDER BY p.at DESC, p.pr DESC LIMIT 1)) AS pr
    FROM sig s
  ) r
  GROUP BY repo, issue, pr
)
SELECT m.repo, m.issue, m.pr, m.at AS merged_at, f.first_seen,
       round(extract(epoch FROM m.at - f.first_seen))::bigint AS pr_open_to_merge_seconds
FROM mg m
LEFT JOIN LATERAL (
  SELECT min(e.at) AS first_seen FROM ev e
  WHERE e.repo = m.repo AND e.issue = m.issue AND e.type IN ('transition', 'reviewed')
    AND e.pr = m.pr AND e.at <= m.at
) f ON true
WHERE m.at >= :'since'::timestamptz
ORDER BY m.at, m.issue, m.pr;
```

**Pull requests per issue** (#2): per merge, the distinct non-null `pr` values on the issue's
`transition`, `reviewed`, `intervention` and `merged` events from its first `claimed` (else the merge)
to the merge time, and `supersedes`, that count minus one (never below 0): how many pull requests the
factory dropped for a new one.

```sql
WITH ev AS (
  -- the events that name a pull request, a retried one counted once by its type's key
  SELECT repo, issue, type, pr, at, who, cause, to_state, why, question, life, seq, merged_by, recovered
  FROM (
    SELECT e.repo, e.issue, e.type, e.pr, e.who, e.cause, e.to_state, e.why, e.question, e.life, e.seq,
           e.by AS merged_by, e.recovered,
           CASE WHEN e.type = 'transition' THEN coalesce(e.seq_at, e.ts) ELSE e.ts END AS at,
           row_number() OVER (
             PARTITION BY e.repo, e.issue, e.type,
               CASE e.type
                 WHEN 'transition' THEN coalesce(e.life || '/' || e.seq::text, e.event_id::text)
                 WHEN 'reviewed' THEN coalesce(e.round::text, '') || '/' || coalesce(e.patch, '')
                 WHEN 'intervention' THEN coalesce(e.who, '') || '/' || coalesce(e.cause, '') || '/' || coalesce(e.fact, e.event_id::text)
                 ELSE e.event_id::text
               END
             ORDER BY e.ts, e.device, e.device_seq) AS n
    FROM factory.event_log e
    WHERE e.repo = :'repo' AND e.issue IS NOT NULL
      AND e.type IN ('transition', 'reviewed', 'intervention', 'merged')
  ) x
  WHERE n = 1
), sig AS (
  -- the three signals of a merge
  SELECT repo, issue, pr, at, coalesce(merged_by = 'hand', false) AS hand, true AS is_merged, recovered
  FROM ev WHERE type = 'merged'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean
  FROM ev WHERE type = 'transition' AND to_state = 'closed' AND why = 'merged-by-hand'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean
  FROM ev WHERE type = 'intervention' AND who = 'person' AND cause = 'hand-merge'
), mg AS (
  -- one merge per (repo, issue, pr); a signal with no pr takes the issue's latest pr at or before it
  SELECT repo, issue, pr, min(at) AS at,
         CASE WHEN bool_or(hand) THEN 'hand' ELSE 'factory' END AS merged_by,
         bool_or(recovered) FILTER (WHERE is_merged) AS recovered
  FROM (
    SELECT s.repo, s.issue, s.at, s.hand, s.is_merged, s.recovered,
           coalesce(s.pr, (SELECT p.pr FROM ev p
                           WHERE p.repo = s.repo AND p.issue = s.issue AND p.pr IS NOT NULL AND p.at <= s.at
                           ORDER BY p.at DESC, p.pr DESC LIMIT 1)) AS pr
    FROM sig s
  ) r
  GROUP BY repo, issue, pr
)
SELECT m.repo, m.issue, m.pr, m.at AS merged_at, p.prs, greatest(p.prs - 1, 0) AS supersedes
FROM mg m
CROSS JOIN LATERAL (
  SELECT count(DISTINCT e.pr) AS prs FROM ev e
  WHERE e.pr IS NOT NULL AND e.repo = m.repo AND e.issue = m.issue AND e.at <= m.at
        AND e.at >= least(coalesce((SELECT min(c.ts) FROM factory.event_log c
                                    WHERE c.repo = m.repo AND c.issue = m.issue AND c.type = 'claimed'), m.at), m.at)
) p
WHERE m.at >= :'since'::timestamptz
ORDER BY m.at, m.issue, m.pr;
```

**Head moves** (#3): per merge, the `intervention` rows with cause `queue:patch` or `push` in the same
span, once each: the times the merge queue or a person moved the pull request's head after the review.
This is v2's equivalent of the v1 `head_mismatch`, which the translator treats as v1-only
([translator.md](factory-events/translator.md)).

```sql
WITH ev AS (
  -- the events that name a pull request, a retried one counted once by its type's key
  SELECT repo, issue, type, pr, at, who, cause, to_state, why, question, life, seq, merged_by, recovered
  FROM (
    SELECT e.repo, e.issue, e.type, e.pr, e.who, e.cause, e.to_state, e.why, e.question, e.life, e.seq,
           e.by AS merged_by, e.recovered,
           CASE WHEN e.type = 'transition' THEN coalesce(e.seq_at, e.ts) ELSE e.ts END AS at,
           row_number() OVER (
             PARTITION BY e.repo, e.issue, e.type,
               CASE e.type
                 WHEN 'transition' THEN coalesce(e.life || '/' || e.seq::text, e.event_id::text)
                 WHEN 'reviewed' THEN coalesce(e.round::text, '') || '/' || coalesce(e.patch, '')
                 WHEN 'intervention' THEN coalesce(e.who, '') || '/' || coalesce(e.cause, '') || '/' || coalesce(e.fact, e.event_id::text)
                 ELSE e.event_id::text
               END
             ORDER BY e.ts, e.device, e.device_seq) AS n
    FROM factory.event_log e
    WHERE e.repo = :'repo' AND e.issue IS NOT NULL
      AND e.type IN ('transition', 'reviewed', 'intervention', 'merged')
  ) x
  WHERE n = 1
), sig AS (
  -- the three signals of a merge
  SELECT repo, issue, pr, at, coalesce(merged_by = 'hand', false) AS hand, true AS is_merged, recovered
  FROM ev WHERE type = 'merged'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean
  FROM ev WHERE type = 'transition' AND to_state = 'closed' AND why = 'merged-by-hand'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean
  FROM ev WHERE type = 'intervention' AND who = 'person' AND cause = 'hand-merge'
), mg AS (
  -- one merge per (repo, issue, pr); a signal with no pr takes the issue's latest pr at or before it
  SELECT repo, issue, pr, min(at) AS at,
         CASE WHEN bool_or(hand) THEN 'hand' ELSE 'factory' END AS merged_by,
         bool_or(recovered) FILTER (WHERE is_merged) AS recovered
  FROM (
    SELECT s.repo, s.issue, s.at, s.hand, s.is_merged, s.recovered,
           coalesce(s.pr, (SELECT p.pr FROM ev p
                           WHERE p.repo = s.repo AND p.issue = s.issue AND p.pr IS NOT NULL AND p.at <= s.at
                           ORDER BY p.at DESC, p.pr DESC LIMIT 1)) AS pr
    FROM sig s
  ) r
  GROUP BY repo, issue, pr
)
SELECT m.repo, m.issue, m.pr, m.at AS merged_at, h.head_moves
FROM mg m
CROSS JOIN LATERAL (
  SELECT count(*) AS head_moves FROM ev e
  WHERE e.type = 'intervention' AND e.cause IN ('queue:patch', 'push') AND e.repo = m.repo AND e.issue = m.issue AND e.at <= m.at
        AND e.at >= least(coalesce((SELECT min(c.ts) FROM factory.event_log c
                                    WHERE c.repo = m.repo AND c.issue = m.issue AND c.type = 'claimed'), m.at), m.at)
) h
WHERE m.at >= :'since'::timestamptz
ORDER BY m.at, m.issue, m.pr;
```

**Merge gaps** (#4): the 10 longest gaps between consecutive merges of a repo (by merge time, ties by
the earlier start), each with the issues in flight during it. An issue is **in flight** during a gap
when its state, from its `transition` rows ordered by `seq_at` then `seq` (a state lasts to the next
transition; before the first it has none), was anything but `closed` for part of the gap. `state` is
the `to_state` it held for the most gap time, summed over its visits (a tie goes to the name that
sorts first), and `parked_with_question` says whether it held a `parked` state entered by a
`transition` with a non-null `question` during the gap. `in_flight` is a JSON list ordered by issue.

```sql
WITH ev AS (
  -- the events that name a pull request, a retried one counted once by its type's key
  SELECT repo, issue, type, pr, at, who, cause, to_state, why, question, life, seq, merged_by, recovered
  FROM (
    SELECT e.repo, e.issue, e.type, e.pr, e.who, e.cause, e.to_state, e.why, e.question, e.life, e.seq,
           e.by AS merged_by, e.recovered,
           CASE WHEN e.type = 'transition' THEN coalesce(e.seq_at, e.ts) ELSE e.ts END AS at,
           row_number() OVER (
             PARTITION BY e.repo, e.issue, e.type,
               CASE e.type
                 WHEN 'transition' THEN coalesce(e.life || '/' || e.seq::text, e.event_id::text)
                 WHEN 'reviewed' THEN coalesce(e.round::text, '') || '/' || coalesce(e.patch, '')
                 WHEN 'intervention' THEN coalesce(e.who, '') || '/' || coalesce(e.cause, '') || '/' || coalesce(e.fact, e.event_id::text)
                 ELSE e.event_id::text
               END
             ORDER BY e.ts, e.device, e.device_seq) AS n
    FROM factory.event_log e
    WHERE e.repo = :'repo' AND e.issue IS NOT NULL
      AND e.type IN ('transition', 'reviewed', 'intervention', 'merged')
  ) x
  WHERE n = 1
), sig AS (
  -- the three signals of a merge
  SELECT repo, issue, pr, at, coalesce(merged_by = 'hand', false) AS hand, true AS is_merged, recovered
  FROM ev WHERE type = 'merged'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean
  FROM ev WHERE type = 'transition' AND to_state = 'closed' AND why = 'merged-by-hand'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean
  FROM ev WHERE type = 'intervention' AND who = 'person' AND cause = 'hand-merge'
), mg AS (
  -- one merge per (repo, issue, pr); a signal with no pr takes the issue's latest pr at or before it
  SELECT repo, issue, pr, min(at) AS at,
         CASE WHEN bool_or(hand) THEN 'hand' ELSE 'factory' END AS merged_by,
         bool_or(recovered) FILTER (WHERE is_merged) AS recovered
  FROM (
    SELECT s.repo, s.issue, s.at, s.hand, s.is_merged, s.recovered,
           coalesce(s.pr, (SELECT p.pr FROM ev p
                           WHERE p.repo = s.repo AND p.issue = s.issue AND p.pr IS NOT NULL AND p.at <= s.at
                           ORDER BY p.at DESC, p.pr DESC LIMIT 1)) AS pr
    FROM sig s
  ) r
  GROUP BY repo, issue, pr
), m AS (
  SELECT repo, issue, pr, at,
         lead(at) OVER w AS next_at, lead(issue) OVER w AS next_issue, lead(pr) OVER w AS next_pr
  FROM mg
  WHERE at >= :'since'::timestamptz
  WINDOW w AS (PARTITION BY repo ORDER BY at, issue, pr)
), gaps AS (
  SELECT repo, gap_no, gap_from, gap_to, before_issue, before_pr, after_issue, after_pr
  FROM (
    SELECT repo, at AS gap_from, next_at AS gap_to, issue AS before_issue, pr AS before_pr,
           next_issue AS after_issue, next_pr AS after_pr,
           row_number() OVER (ORDER BY next_at - at DESC, at) AS gap_no
    FROM m WHERE next_at IS NOT NULL
  ) z
  WHERE gap_no <= 10
), st AS (
  -- each issue's states from its transitions: a state lasts to the next transition, the last has no end
  SELECT repo, issue, to_state, question, at AS s_from,
         coalesce(lead(at) OVER (PARTITION BY repo, issue ORDER BY at, seq, life), 'infinity'::timestamptz) AS s_to
  FROM ev WHERE type = 'transition'
), held AS (
  SELECT g.gap_no, s.issue, s.to_state,
         sum(extract(epoch FROM least(s.s_to, g.gap_to) - greatest(s.s_from, g.gap_from))) AS held_seconds,
         bool_or(s.to_state = 'parked' AND s.question IS NOT NULL) AS asked
  FROM gaps g
  JOIN st s ON s.repo = g.repo AND s.s_from < g.gap_to AND s.s_to > g.gap_from AND s.to_state <> 'closed'
  GROUP BY g.gap_no, s.issue, s.to_state
), flight AS (
  SELECT gap_no, issue, to_state,
         bool_or(asked) OVER (PARTITION BY gap_no, issue) AS asked,
         row_number() OVER (PARTITION BY gap_no, issue ORDER BY held_seconds DESC, to_state) AS n
  FROM held
)
SELECT g.repo, g.gap_from, g.gap_to, round(extract(epoch FROM g.gap_to - g.gap_from))::bigint AS gap_seconds,
       g.before_issue, g.before_pr, g.after_issue, g.after_pr,
       coalesce(jsonb_agg(jsonb_build_object('issue', f.issue, 'state', f.to_state, 'parked_with_question', f.asked)
                          ORDER BY f.issue) FILTER (WHERE f.issue IS NOT NULL), '[]'::jsonb) AS in_flight
FROM gaps g
LEFT JOIN flight f ON f.gap_no = g.gap_no AND f.n = 1
GROUP BY g.gap_no, g.repo, g.gap_from, g.gap_to, g.before_issue, g.before_pr, g.after_issue, g.after_pr
ORDER BY g.gap_no;
```

**Unrecorded merges the sweep logged** (run only; cbundy/dev-system#752): the merges to the default
branch that no `merged` event recorded and `fabriek-sweep` (rule 7) logged afterwards, per repo and
week, split by whether the sweep tied the merge to an issue. Takes `-v repo=... -v since=...`.

```sql
SELECT repo, date_trunc('week', ts)::date AS week, issue IS NULL AS no_issue, count(DISTINCT pr) AS merges
FROM factory.event_log
WHERE type = 'merged' AND actor = 'sweep' AND by = 'hand' AND coalesce(recovered, false)
  AND repo = :'repo' AND ts >= :'since'::timestamptz
GROUP BY repo, week, no_issue
ORDER BY week DESC, no_issue;
```

**Merges missing their size** (run only; cbundy/dev-system#752): the `merged` events of a pull request
whose size (`additions`) the producer could not read, per repo, week and producer (`actor`, with `by`).
Takes `-v repo=... -v since=...`.

```sql
SELECT repo, date_trunc('week', ts)::date AS week, actor, by,
       count(*) AS merges, count(*) FILTER (WHERE additions IS NULL) AS missing_size
FROM factory.event_log
WHERE type = 'merged' AND pr IS NOT NULL AND repo = :'repo' AND ts >= :'since'::timestamptz
GROUP BY repo, week, actor, by
HAVING count(*) FILTER (WHERE additions IS NULL) > 0
ORDER BY week DESC, missing_size DESC;
```

**Merges per day by regime** (#7): the same as #0, with the regime added. A merge's regime is that of its
earliest signal, the one that times it (null reads `unknown`). Summed over regime, the merges of a day,
`merged_by` and `recovered` are #0's.

```sql
WITH ev AS (
  -- the events that name a pull request, a retried one counted once by its type's key
  SELECT repo, issue, type, pr, at, who, cause, to_state, why, question, life, seq, merged_by, recovered, regime
  FROM (
    SELECT e.repo, e.issue, e.type, e.pr, e.who, e.cause, e.to_state, e.why, e.question, e.life, e.seq,
           e.by AS merged_by, e.recovered, e.regime,
           CASE WHEN e.type = 'transition' THEN coalesce(e.seq_at, e.ts) ELSE e.ts END AS at,
           row_number() OVER (
             PARTITION BY e.repo, e.issue, e.type,
               CASE e.type
                 WHEN 'transition' THEN coalesce(e.life || '/' || e.seq::text, e.event_id::text)
                 WHEN 'reviewed' THEN coalesce(e.round::text, '') || '/' || coalesce(e.patch, '')
                 WHEN 'intervention' THEN coalesce(e.who, '') || '/' || coalesce(e.cause, '') || '/' || coalesce(e.fact, e.event_id::text)
                 ELSE e.event_id::text
               END
             ORDER BY e.ts, e.device, e.device_seq) AS n
    FROM factory.event_log e
    WHERE e.repo = :'repo' AND e.issue IS NOT NULL
      AND e.type IN ('transition', 'reviewed', 'intervention', 'merged')
  ) x
  WHERE n = 1
), sig AS (
  -- the three signals of a merge
  SELECT repo, issue, pr, at, coalesce(merged_by = 'hand', false) AS hand, true AS is_merged, recovered, regime
  FROM ev WHERE type = 'merged'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean, regime
  FROM ev WHERE type = 'transition' AND to_state = 'closed' AND why = 'merged-by-hand'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean, regime
  FROM ev WHERE type = 'intervention' AND who = 'person' AND cause = 'hand-merge'
), mg AS (
  -- one merge per (repo, issue, pr); a signal with no pr takes the issue's latest pr at or before it
  SELECT repo, issue, pr, min(at) AS at,
         CASE WHEN bool_or(hand) THEN 'hand' ELSE 'factory' END AS merged_by,
         bool_or(recovered) FILTER (WHERE is_merged) AS recovered,
         (array_agg(coalesce(regime, 'unknown') ORDER BY at, coalesce(regime, 'unknown')))[1] AS regime
  FROM (
    SELECT s.repo, s.issue, s.at, s.hand, s.is_merged, s.recovered, s.regime,
           coalesce(s.pr, (SELECT p.pr FROM ev p
                           WHERE p.repo = s.repo AND p.issue = s.issue AND p.pr IS NOT NULL AND p.at <= s.at
                           ORDER BY p.at DESC, p.pr DESC LIMIT 1)) AS pr
    FROM sig s
  ) r
  GROUP BY repo, issue, pr
)
SELECT repo, (at AT TIME ZONE 'UTC')::date AS day, regime, merged_by, recovered, count(*) AS merges
FROM mg
WHERE at >= :'since'::timestamptz
GROUP BY repo, day, regime, merged_by, recovered
ORDER BY repo, day, regime, merged_by, recovered;
```

**What is a code file** (used by the size, overlap and hottest-files blocks below, and by
`fabriek-evaluate`'s `NON_CODE_RE`, which these blocks repeat literally): a path is not a code file when
it ends in `.md`; its base name is `CHANGELOG` (with or without an extension) or `VERSION`; it is under a
`release-notes/` directory; or its base name is one of `package.json`, `package-lock.json`,
`npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.toml`, `Cargo.lock`, `go.mod`, `go.sum`,
`Gemfile`, `Gemfile.lock`, `poetry.lock`, `pyproject.toml`, `requirements*.txt`, `composer.json` or
`composer.lock`. As one expression, which JS `RegExp` and PostgreSQL `~` read alike:

```text
(\.md$|(^|\/)(CHANGELOG(\.[^/]*)?|VERSION)$|(^|\/)release-notes\/|(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|Gemfile|Gemfile\.lock|poetry\.lock|pyproject\.toml|requirements[^/]*\.txt|composer\.json|composer\.lock)$)
```

**Issue size** (#8; cbundy/dev-system#1219): one row per merge in the window, from the merge's earliest
`merged` event whose `files` is not null. `files` is the number of changed paths and `lines` is
`additions + deletions`; `code_files` and `code_lines` count only the code files, `code_lines` summing the
`file_lines` entries of those paths. Every count is null when no such event exists (the merge's size is
unknown, left out of the stats), and `code_lines` is null when that event has no `file_lines`. Medians and
90th percentiles (nearest rank) are taken in code.

```sql
WITH ev AS (
  -- the events that name a pull request, a retried one counted once by its type's key
  SELECT repo, issue, type, pr, at, who, cause, to_state, why, question, life, seq, merged_by, recovered, files, file_lines, additions, deletions
  FROM (
    SELECT e.repo, e.issue, e.type, e.pr, e.who, e.cause, e.to_state, e.why, e.question, e.life, e.seq,
           e.by AS merged_by, e.recovered,
           CASE WHEN jsonb_typeof(e.files) = 'array' THEN e.files END AS files,
           CASE WHEN jsonb_typeof(e.file_lines) = 'array' THEN e.file_lines END AS file_lines,
           e.additions, e.deletions,
           CASE WHEN e.type = 'transition' THEN coalesce(e.seq_at, e.ts) ELSE e.ts END AS at,
           row_number() OVER (
             PARTITION BY e.repo, e.issue, e.type,
               CASE e.type
                 WHEN 'transition' THEN coalesce(e.life || '/' || e.seq::text, e.event_id::text)
                 WHEN 'reviewed' THEN coalesce(e.round::text, '') || '/' || coalesce(e.patch, '')
                 WHEN 'intervention' THEN coalesce(e.who, '') || '/' || coalesce(e.cause, '') || '/' || coalesce(e.fact, e.event_id::text)
                 ELSE e.event_id::text
               END
             ORDER BY e.ts, e.device, e.device_seq) AS n
    FROM factory.event_log e
    WHERE e.repo = :'repo' AND e.issue IS NOT NULL
      AND e.type IN ('transition', 'reviewed', 'intervention', 'merged')
  ) x
  WHERE n = 1
), sig AS (
  -- the three signals of a merge
  SELECT repo, issue, pr, at, coalesce(merged_by = 'hand', false) AS hand, true AS is_merged, recovered,
         files, file_lines, additions, deletions
  FROM ev WHERE type = 'merged'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean, NULL::jsonb, NULL::jsonb, NULL::int, NULL::int
  FROM ev WHERE type = 'transition' AND to_state = 'closed' AND why = 'merged-by-hand'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean, NULL::jsonb, NULL::jsonb, NULL::int, NULL::int
  FROM ev WHERE type = 'intervention' AND who = 'person' AND cause = 'hand-merge'
), mg AS (
  -- one merge per (repo, issue, pr); a signal with no pr takes the issue's latest pr at or before it
  SELECT repo, issue, pr, min(at) AS at,
         CASE WHEN bool_or(hand) THEN 'hand' ELSE 'factory' END AS merged_by,
         bool_or(recovered) FILTER (WHERE is_merged) AS recovered,
         -- the size: that of the merge's earliest merged event with files
         (array_agg(jsonb_build_object('files', files, 'file_lines', file_lines, 'additions', additions, 'deletions', deletions)
                    ORDER BY at, files::text) FILTER (WHERE is_merged AND files IS NOT NULL))[1] AS sz
  FROM (
    SELECT s.repo, s.issue, s.at, s.hand, s.is_merged, s.recovered, s.files, s.file_lines, s.additions, s.deletions,
           coalesce(s.pr, (SELECT p.pr FROM ev p
                           WHERE p.repo = s.repo AND p.issue = s.issue AND p.pr IS NOT NULL AND p.at <= s.at
                           ORDER BY p.at DESC, p.pr DESC LIMIT 1)) AS pr
    FROM sig s
  ) r
  GROUP BY repo, issue, pr
), sized AS (
  SELECT repo, issue, pr, at, sz -> 'files' AS files,
         CASE WHEN jsonb_typeof(sz -> 'file_lines') = 'array' THEN sz -> 'file_lines' END AS file_lines,
         (sz ->> 'additions')::int AS additions, (sz ->> 'deletions')::int AS deletions
  FROM mg
  WHERE at >= :'since'::timestamptz
)
SELECT repo, issue, pr, at,
       jsonb_array_length(files) AS files,
       additions + deletions AS lines,
       CASE WHEN files IS NOT NULL THEN
         (SELECT count(*) FROM jsonb_array_elements_text(files) f(path) WHERE f.path !~ '(\.md$|(^|\/)(CHANGELOG(\.[^/]*)?|VERSION)$|(^|\/)release-notes\/|(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|Gemfile|Gemfile\.lock|poetry\.lock|pyproject\.toml|requirements[^/]*\.txt|composer\.json|composer\.lock)$)')
       END AS code_files,
       CASE WHEN file_lines IS NOT NULL THEN
         (SELECT coalesce(sum((l ->> 'additions')::int + (l ->> 'deletions')::int), 0)
          FROM jsonb_array_elements(file_lines) l WHERE (l ->> 'path') !~ '(\.md$|(^|\/)(CHANGELOG(\.[^/]*)?|VERSION)$|(^|\/)release-notes\/|(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|Gemfile|Gemfile\.lock|poetry\.lock|pyproject\.toml|requirements[^/]*\.txt|composer\.json|composer\.lock)$)')
       END AS code_lines
FROM sized
ORDER BY at, issue, pr;
```

**Overlap** (#9): per merge in the window with known files, whether it overlapped another issue's merge.
A merge's window runs from its issue's first `claimed` event (at any time, not bounded by `since`) to the
merge, and is the merge instant when the issue has no claim. `overlapping` is true when a merge of a
different issue, with known files (at any time), has a window that meets this one
(`a.from < b.at AND b.from < a.at`, or both are the same instant) and shares at least one code file with
it; `overlaps` names those issues. Only merged work is covered: in-flight work that has not merged has no
known files.

```sql
WITH ev AS (
  -- the events that name a pull request, a retried one counted once by its type's key
  SELECT repo, issue, type, pr, at, who, cause, to_state, why, question, life, seq, merged_by, recovered, files, file_lines, additions, deletions
  FROM (
    SELECT e.repo, e.issue, e.type, e.pr, e.who, e.cause, e.to_state, e.why, e.question, e.life, e.seq,
           e.by AS merged_by, e.recovered,
           CASE WHEN jsonb_typeof(e.files) = 'array' THEN e.files END AS files,
           CASE WHEN jsonb_typeof(e.file_lines) = 'array' THEN e.file_lines END AS file_lines,
           e.additions, e.deletions,
           CASE WHEN e.type = 'transition' THEN coalesce(e.seq_at, e.ts) ELSE e.ts END AS at,
           row_number() OVER (
             PARTITION BY e.repo, e.issue, e.type,
               CASE e.type
                 WHEN 'transition' THEN coalesce(e.life || '/' || e.seq::text, e.event_id::text)
                 WHEN 'reviewed' THEN coalesce(e.round::text, '') || '/' || coalesce(e.patch, '')
                 WHEN 'intervention' THEN coalesce(e.who, '') || '/' || coalesce(e.cause, '') || '/' || coalesce(e.fact, e.event_id::text)
                 ELSE e.event_id::text
               END
             ORDER BY e.ts, e.device, e.device_seq) AS n
    FROM factory.event_log e
    WHERE e.repo = :'repo' AND e.issue IS NOT NULL
      AND e.type IN ('transition', 'reviewed', 'intervention', 'merged')
  ) x
  WHERE n = 1
), sig AS (
  -- the three signals of a merge
  SELECT repo, issue, pr, at, coalesce(merged_by = 'hand', false) AS hand, true AS is_merged, recovered,
         files, file_lines, additions, deletions
  FROM ev WHERE type = 'merged'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean, NULL::jsonb, NULL::jsonb, NULL::int, NULL::int
  FROM ev WHERE type = 'transition' AND to_state = 'closed' AND why = 'merged-by-hand'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean, NULL::jsonb, NULL::jsonb, NULL::int, NULL::int
  FROM ev WHERE type = 'intervention' AND who = 'person' AND cause = 'hand-merge'
), mg AS (
  -- one merge per (repo, issue, pr); a signal with no pr takes the issue's latest pr at or before it
  SELECT repo, issue, pr, min(at) AS at,
         CASE WHEN bool_or(hand) THEN 'hand' ELSE 'factory' END AS merged_by,
         bool_or(recovered) FILTER (WHERE is_merged) AS recovered,
         -- the size: that of the merge's earliest merged event with files
         (array_agg(jsonb_build_object('files', files, 'file_lines', file_lines, 'additions', additions, 'deletions', deletions)
                    ORDER BY at, files::text) FILTER (WHERE is_merged AND files IS NOT NULL))[1] AS sz
  FROM (
    SELECT s.repo, s.issue, s.at, s.hand, s.is_merged, s.recovered, s.files, s.file_lines, s.additions, s.deletions,
           coalesce(s.pr, (SELECT p.pr FROM ev p
                           WHERE p.repo = s.repo AND p.issue = s.issue AND p.pr IS NOT NULL AND p.at <= s.at
                           ORDER BY p.at DESC, p.pr DESC LIMIT 1)) AS pr
    FROM sig s
  ) r
  GROUP BY repo, issue, pr
), cl AS (
  -- the first claim of each issue, at any time
  SELECT issue, min(ts) AS at
  FROM factory.event_log
  WHERE type = 'claimed' AND repo = :'repo' AND issue IS NOT NULL
  GROUP BY issue
), w AS (
  -- each merge with known files and its window: from the issue's first claim (the merge itself with none)
  SELECT m.repo, m.issue, m.pr, m.at, least(coalesce(c.at, m.at), m.at) AS from_at, m.sz -> 'files' AS files
  FROM mg m LEFT JOIN cl c ON c.issue = m.issue
  WHERE m.sz IS NOT NULL
), hit AS (
  -- a code file that a merge shares with a merge of another issue whose window meets its own
  SELECT a.issue, a.pr, a.at, b.issue AS other_issue, f.path
  FROM w a
  JOIN w b ON b.issue <> a.issue
   AND ((a.from_at < b.at AND b.from_at < a.at) OR (a.from_at = a.at AND b.from_at = b.at AND a.at = b.at))
  CROSS JOIN LATERAL jsonb_array_elements_text(a.files) f(path)
  WHERE f.path !~ '(\.md$|(^|\/)(CHANGELOG(\.[^/]*)?|VERSION)$|(^|\/)release-notes\/|(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|Gemfile|Gemfile\.lock|poetry\.lock|pyproject\.toml|requirements[^/]*\.txt|composer\.json|composer\.lock)$)' AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(b.files) bf(path) WHERE bf.path = f.path)
)
SELECT w.repo, w.issue, w.pr, w.at,
       EXISTS (SELECT 1 FROM hit h WHERE h.issue = w.issue AND h.pr IS NOT DISTINCT FROM w.pr) AS overlapping,
       coalesce((SELECT array_agg(DISTINCT h.other_issue ORDER BY h.other_issue) FROM hit h
                 WHERE h.issue = w.issue AND h.pr IS NOT DISTINCT FROM w.pr), '{}') AS overlaps
FROM w
WHERE w.at >= :'since'::timestamptz
ORDER BY w.at, w.issue, w.pr;
```

**Hottest files** (#10): the code files behind #9, the 10 with the most issues. A file's count is the
number of distinct issues merged in the window that touch it and have an overlapping merge of another
issue that also touches it. Ranked by count descending, ties by path.

```sql
WITH ev AS (
  -- the events that name a pull request, a retried one counted once by its type's key
  SELECT repo, issue, type, pr, at, who, cause, to_state, why, question, life, seq, merged_by, recovered, files, file_lines, additions, deletions
  FROM (
    SELECT e.repo, e.issue, e.type, e.pr, e.who, e.cause, e.to_state, e.why, e.question, e.life, e.seq,
           e.by AS merged_by, e.recovered,
           CASE WHEN jsonb_typeof(e.files) = 'array' THEN e.files END AS files,
           CASE WHEN jsonb_typeof(e.file_lines) = 'array' THEN e.file_lines END AS file_lines,
           e.additions, e.deletions,
           CASE WHEN e.type = 'transition' THEN coalesce(e.seq_at, e.ts) ELSE e.ts END AS at,
           row_number() OVER (
             PARTITION BY e.repo, e.issue, e.type,
               CASE e.type
                 WHEN 'transition' THEN coalesce(e.life || '/' || e.seq::text, e.event_id::text)
                 WHEN 'reviewed' THEN coalesce(e.round::text, '') || '/' || coalesce(e.patch, '')
                 WHEN 'intervention' THEN coalesce(e.who, '') || '/' || coalesce(e.cause, '') || '/' || coalesce(e.fact, e.event_id::text)
                 ELSE e.event_id::text
               END
             ORDER BY e.ts, e.device, e.device_seq) AS n
    FROM factory.event_log e
    WHERE e.repo = :'repo' AND e.issue IS NOT NULL
      AND e.type IN ('transition', 'reviewed', 'intervention', 'merged')
  ) x
  WHERE n = 1
), sig AS (
  -- the three signals of a merge
  SELECT repo, issue, pr, at, coalesce(merged_by = 'hand', false) AS hand, true AS is_merged, recovered,
         files, file_lines, additions, deletions
  FROM ev WHERE type = 'merged'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean, NULL::jsonb, NULL::jsonb, NULL::int, NULL::int
  FROM ev WHERE type = 'transition' AND to_state = 'closed' AND why = 'merged-by-hand'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean, NULL::jsonb, NULL::jsonb, NULL::int, NULL::int
  FROM ev WHERE type = 'intervention' AND who = 'person' AND cause = 'hand-merge'
), mg AS (
  -- one merge per (repo, issue, pr); a signal with no pr takes the issue's latest pr at or before it
  SELECT repo, issue, pr, min(at) AS at,
         CASE WHEN bool_or(hand) THEN 'hand' ELSE 'factory' END AS merged_by,
         bool_or(recovered) FILTER (WHERE is_merged) AS recovered,
         -- the size: that of the merge's earliest merged event with files
         (array_agg(jsonb_build_object('files', files, 'file_lines', file_lines, 'additions', additions, 'deletions', deletions)
                    ORDER BY at, files::text) FILTER (WHERE is_merged AND files IS NOT NULL))[1] AS sz
  FROM (
    SELECT s.repo, s.issue, s.at, s.hand, s.is_merged, s.recovered, s.files, s.file_lines, s.additions, s.deletions,
           coalesce(s.pr, (SELECT p.pr FROM ev p
                           WHERE p.repo = s.repo AND p.issue = s.issue AND p.pr IS NOT NULL AND p.at <= s.at
                           ORDER BY p.at DESC, p.pr DESC LIMIT 1)) AS pr
    FROM sig s
  ) r
  GROUP BY repo, issue, pr
), cl AS (
  -- the first claim of each issue, at any time
  SELECT issue, min(ts) AS at
  FROM factory.event_log
  WHERE type = 'claimed' AND repo = :'repo' AND issue IS NOT NULL
  GROUP BY issue
), w AS (
  -- each merge with known files and its window: from the issue's first claim (the merge itself with none)
  SELECT m.repo, m.issue, m.pr, m.at, least(coalesce(c.at, m.at), m.at) AS from_at, m.sz -> 'files' AS files
  FROM mg m LEFT JOIN cl c ON c.issue = m.issue
  WHERE m.sz IS NOT NULL
), hit AS (
  -- a code file that a merge shares with a merge of another issue whose window meets its own
  SELECT a.issue, a.pr, a.at, b.issue AS other_issue, f.path
  FROM w a
  JOIN w b ON b.issue <> a.issue
   AND ((a.from_at < b.at AND b.from_at < a.at) OR (a.from_at = a.at AND b.from_at = b.at AND a.at = b.at))
  CROSS JOIN LATERAL jsonb_array_elements_text(a.files) f(path)
  WHERE f.path !~ '(\.md$|(^|\/)(CHANGELOG(\.[^/]*)?|VERSION)$|(^|\/)release-notes\/|(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|Gemfile|Gemfile\.lock|poetry\.lock|pyproject\.toml|requirements[^/]*\.txt|composer\.json|composer\.lock)$)' AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(b.files) bf(path) WHERE bf.path = f.path)
)
SELECT path, count(DISTINCT issue) AS issues
FROM hit
WHERE at >= :'since'::timestamptz
GROUP BY path
ORDER BY issues DESC, path COLLATE "C"
LIMIT 10;
```

**All merges to main by kind** (#11): per repo, day and `kind`. `unlinked` is a `merged` event with no
issue (one per `pr`, a retried event counted once) or a merge above whose issue has no `claimed` event at
or before the merge; `hand` is any other merge that is `hand`; `factory` is the rest. Summed over `kind`,
the merges with an issue are #0's per day.

```sql
WITH ev AS (
  -- the events that name a pull request, a retried one counted once by its type's key
  SELECT repo, issue, type, pr, at, who, cause, to_state, why, question, life, seq, merged_by, recovered
  FROM (
    SELECT e.repo, e.issue, e.type, e.pr, e.who, e.cause, e.to_state, e.why, e.question, e.life, e.seq,
           e.by AS merged_by, e.recovered,
           CASE WHEN e.type = 'transition' THEN coalesce(e.seq_at, e.ts) ELSE e.ts END AS at,
           row_number() OVER (
             PARTITION BY e.repo, e.issue, e.type,
               CASE e.type
                 WHEN 'transition' THEN coalesce(e.life || '/' || e.seq::text, e.event_id::text)
                 WHEN 'reviewed' THEN coalesce(e.round::text, '') || '/' || coalesce(e.patch, '')
                 WHEN 'intervention' THEN coalesce(e.who, '') || '/' || coalesce(e.cause, '') || '/' || coalesce(e.fact, e.event_id::text)
                 ELSE e.event_id::text
               END
             ORDER BY e.ts, e.device, e.device_seq) AS n
    FROM factory.event_log e
    WHERE e.repo = :'repo' AND e.issue IS NOT NULL
      AND e.type IN ('transition', 'reviewed', 'intervention', 'merged')
  ) x
  WHERE n = 1
), sig AS (
  -- the three signals of a merge
  SELECT repo, issue, pr, at, coalesce(merged_by = 'hand', false) AS hand, true AS is_merged, recovered
  FROM ev WHERE type = 'merged'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean
  FROM ev WHERE type = 'transition' AND to_state = 'closed' AND why = 'merged-by-hand'
  UNION ALL
  SELECT repo, issue, pr, at, true, false, NULL::boolean
  FROM ev WHERE type = 'intervention' AND who = 'person' AND cause = 'hand-merge'
), mg AS (
  -- one merge per (repo, issue, pr); a signal with no pr takes the issue's latest pr at or before it
  SELECT repo, issue, pr, min(at) AS at,
         CASE WHEN bool_or(hand) THEN 'hand' ELSE 'factory' END AS merged_by,
         bool_or(recovered) FILTER (WHERE is_merged) AS recovered
  FROM (
    SELECT s.repo, s.issue, s.at, s.hand, s.is_merged, s.recovered,
           coalesce(s.pr, (SELECT p.pr FROM ev p
                           WHERE p.repo = s.repo AND p.issue = s.issue AND p.pr IS NOT NULL AND p.at <= s.at
                           ORDER BY p.at DESC, p.pr DESC LIMIT 1)) AS pr
    FROM sig s
  ) r
  GROUP BY repo, issue, pr
), cl AS (
  -- the first claim of each issue, at any time
  SELECT issue, min(ts) AS at
  FROM factory.event_log
  WHERE type = 'claimed' AND repo = :'repo' AND issue IS NOT NULL
  GROUP BY issue
), un AS (
  -- merges to main that name no issue: one per pr (a retried event counted once), at its earliest event
  SELECT min(ts) AS at
  FROM factory.event_log
  WHERE type = 'merged' AND issue IS NULL AND repo = :'repo'
  GROUP BY coalesce(pr::text, event_id::text)
)
SELECT repo, day, kind, count(*) AS merges
FROM (
  SELECT m.repo, (m.at AT TIME ZONE 'UTC')::date AS day,
         CASE WHEN c.at IS NULL OR c.at > m.at THEN 'unlinked'
              WHEN m.merged_by = 'hand' THEN 'hand'
              ELSE 'factory' END AS kind
  FROM mg m LEFT JOIN cl c ON c.issue = m.issue
  WHERE m.at >= :'since'::timestamptz
  UNION ALL
  SELECT :'repo', (at AT TIME ZONE 'UTC')::date, 'unlinked'
  FROM un
  WHERE at >= :'since'::timestamptz
) k
GROUP BY repo, day, kind
ORDER BY repo, day, kind;
```

**How late the sweep recorded recovered merges** (#12, run only; cbundy/dev-system#1263): per repo and week,
the delay between GitHub's merge time (`merged_at`) and the sweep writing the `merged` event (`ts`), for the
merges the sweep recovered that carry `merged_at`. A reader that places a merge by time uses
`coalesce(merged_at, ts)`, since `ts` of a recovered merge is the time of the sweep, not of the merge.
Takes `-v repo=... -v since=...`.

```sql
SELECT repo, date_trunc('week', ts)::date AS week, count(DISTINCT pr) AS merges,
       min(ts - merged_at) AS min_delay, avg(ts - merged_at) AS avg_delay, max(ts - merged_at) AS max_delay
FROM factory.event_log
WHERE type = 'merged' AND actor = 'sweep' AND merged_at IS NOT NULL
  AND repo = :'repo' AND ts >= :'since'::timestamptz
GROUP BY repo, week
ORDER BY week DESC;
```

**Merges on the merge train** (#13, run only; cbundy/dev-system#1308): per repo and week, the factory's merges
by `train` value - `rode` (the merge skipped its own update and CI run because CI had passed its tree),
`dropped` (a built train was given up, with `train_reason`) and `none` (no train) - with the count of
`tree_matched = false` (a train merge that left main on a tree other than the tested one, which should be 0),
the `waiting_for_merge` minutes of that row's merges (merge-queue to merged, as in section 1), sorted. Take the
median in code (medians are not SQL): of the `rode` rows' minutes against the `dropped` and `none` rows' together,
per week. One merged event per `(pr, head)`,
placed by `coalesce(merged_at, ts)`. Takes `-v repo=... -v since=...`.

```sql
WITH mg AS (
  -- one merged event per pull request and head, a retried one counted once
  SELECT repo, issue, coalesce(merged_at, ts) AS at, coalesce(train, 'none') AS train, train_reason, tree_matched
  FROM (
    SELECT e.*, row_number() OVER (PARTITION BY e.repo, coalesce(e.pr::text, e.event_id::text), e.head ORDER BY e.ts, e.device, e.device_seq) AS n
    FROM factory.event_log e
    WHERE e.type = 'merged' AND e.repo = :'repo'
  ) x
  WHERE n = 1 AND coalesce(merged_at, ts) >= :'since'::timestamptz
), q AS (
  -- the first time each issue reached the merge queue
  SELECT repo, issue, min(seq_at) AS at
  FROM factory.event_log
  WHERE type = 'transition' AND to_state = 'merge-queue' AND repo = :'repo' AND issue IS NOT NULL
  GROUP BY repo, issue
), m AS (
  SELECT mg.*, date_trunc('week', mg.at)::date AS week,
         extract(epoch FROM mg.at - q.at) / 60 AS wait_min
  FROM mg LEFT JOIN q ON q.repo = mg.repo AND q.issue = mg.issue AND q.at <= mg.at
)
SELECT repo, week, train, train_reason, count(*) AS merges,
       count(*) FILTER (WHERE tree_matched = false) AS tree_mismatches,
       array_agg(round(wait_min::numeric, 1) ORDER BY wait_min) FILTER (WHERE wait_min IS NOT NULL) AS waiting_for_merge_min
FROM m
GROUP BY repo, week, train, train_reason
ORDER BY week DESC, train, train_reason;
```

`fabriek-evaluate` reads `claimed` from its input, so a fleet export cut at `since` can make an issue
claimed before `since` read unlinked and shorten its overlap window; the saved queries above look at all
time.

## 10. Releases

Reads the `released` and `milestone_state` events and loop_entry's `wake` and `decision`. The
factory loop writes them: rule O4 logs each new release tag through `fabriek-released`, a device's
push loop is the second producer (`fabriek-released --collect` writes the `released` event a repo's CI
attached to its GitHub Release), and rule
O5 logs one `milestone_state` per change of the Next release milestone's reading (docs/factory-loop/v2/SPEC.md
11). A repo with no Next release milestone logs neither. Count a release once by `(repo, tag)`.

Releases per week and the pull requests each carried. A `released` row also has the view columns
`issues`, `issues_closed` and `headlines` (jsonb arrays, migration 0029); the query counts them and
shows the first headline:

```sql
SELECT date_trunc('week', ts)::date AS week, repo, tag, previous_tag,
  jsonb_array_length(prs) AS pr_count, prs,
  jsonb_array_length(issues) AS issue_count,
  jsonb_array_length(issues_closed) AS issues_closed_count,
  headlines ->> 0 AS first_headline
FROM factory.event_log
WHERE type = 'released'
ORDER BY week DESC, ts DESC;
```

How long Next sat full before each release (from the first milestone with closed work after the
previous release to the release):

```sql
WITH rel AS (
  SELECT repo, tag, min(ts) AS ts,
    lag(min(ts)) OVER (PARTITION BY repo ORDER BY min(ts)) AS prev_ts
  FROM factory.event_log
  WHERE type = 'released'
  GROUP BY repo, tag
)
SELECT r.repo, r.tag, r.ts AS released_at,
  r.ts - (
    SELECT min(m.ts) FROM factory.event_log m
    WHERE m.type = 'milestone_state' AND m.repo = r.repo AND m.milestone_closed > 0
      AND (r.prev_ts IS NULL OR m.ts > r.prev_ts) AND m.ts <= r.ts
  ) AS sat_full
FROM rel r
ORDER BY r.ts DESC;
```

How often the judge held, per week (wakes that decided hold, and the milestone states where holding
turned true):

```sql
WITH judged AS (
  SELECT date_trunc('week', ts)::date AS week, count(*) AS wakes_held
  FROM factory.event_log
  WHERE type = 'loop_entry' AND wake = 'release' AND decision = 'hold'
  GROUP BY 1
), states AS (
  SELECT ts, holding, lag(holding) OVER (PARTITION BY repo ORDER BY ts) AS was_holding
  FROM factory.event_log
  WHERE type = 'milestone_state'
), turned AS (
  SELECT date_trunc('week', ts)::date AS week, count(*) AS holds_started
  FROM states
  WHERE holding AND coalesce(was_holding, false) = false
  GROUP BY 1
)
SELECT coalesce(j.week, t.week) AS week,
  coalesce(j.wakes_held, 0) AS wakes_held, coalesce(t.holds_started, 0) AS holds_started
FROM judged j FULL JOIN turned t ON j.week = t.week
ORDER BY 1 DESC;
```

Why the judge held, per week (the release wake's reason, one line of at most 200 characters, read
from `event_store` as `decision_reason` is not a column):

```sql
SELECT date_trunc('week', l.ts)::date AS week, s.data->>'decision_reason' AS reason, count(*) AS holds
FROM factory.event_log l
JOIN factory.event_store s ON s.event_id = l.event_id
WHERE l.type = 'loop_entry' AND l.wake = 'release' AND l.decision = 'hold'
GROUP BY 1, 2
ORDER BY 1 DESC, 3 DESC;
```

Releases by who cut them (`source` is `workflow` for a CI release, `loop` for one the loop's release task cut,
`manual` for one logged by hand; counted once by `(repo, tag)`; read from `event_store` as `source` is not a column):

```sql
WITH rel AS (
  SELECT l.repo, l.tag, min(s.data->>'source') AS source
  FROM factory.event_log l
  JOIN factory.event_store s ON s.event_id = l.event_id
  WHERE l.type = 'released'
  GROUP BY l.repo, l.tag
)
SELECT repo, source, count(*) AS releases
FROM rel
GROUP BY repo, source
ORDER BY repo, releases DESC;
```

## Main after merge

Reads the `main_state` events. The factory loop writes one (rule M1) when the state of the default
branch it read differs from the last one it logged; it reads the branch every `mainEveryMs` (5
minutes) in act mode. Count a state once by `(repo, device, observed_at)`.

Main's newest state per repo:

```sql
SELECT s.repo, s.branch, s.head, s.pr, s.observed_at, s.green, s.changed
FROM factory.event_log s
WHERE s.type = 'main_state'
  AND s.observed_at = (
    SELECT max(n.observed_at) FROM factory.event_log n
    WHERE n.type = 'main_state' AND n.repo = s.repo)
GROUP BY s.repo, s.branch, s.head, s.pr, s.observed_at, s.green, s.changed
ORDER BY s.repo;
```

Did main stay green after each merge? `first_green` is the first state observed at or after the
merge and `first_observed_at` is when it was observed; `settled_green` is the newest state of that pull request, before main's head moved on. Both
are null when no state was observed. The join is on `pr`, not `head`: a squash merge's commit on
main is not the head that `merged` records.

```sql
SELECT m.repo, m.pr, m.ts AS merged_at,
  (SELECT f.green FROM factory.event_log f
    WHERE f.type = 'main_state' AND f.repo = m.repo AND f.pr = m.pr AND f.ts >= m.ts
    ORDER BY f.observed_at ASC LIMIT 1) AS first_green,
  (SELECT l.green FROM factory.event_log l
    WHERE l.type = 'main_state' AND l.repo = m.repo AND l.pr = m.pr
    ORDER BY l.observed_at DESC LIMIT 1) AS settled_green,
  (SELECT f.observed_at FROM factory.event_log f
    WHERE f.type = 'main_state' AND f.repo = m.repo AND f.pr = m.pr AND f.ts >= m.ts
    ORDER BY f.observed_at ASC LIMIT 1) AS first_observed_at
FROM factory.event_log m
WHERE m.type = 'merged' AND m.pr IS NOT NULL
ORDER BY m.ts DESC;
```

## Workers

The [base image's worker heartbeat reference](../images/base/README.md#worker-heartbeat)
owns the row fields, state rules, staleness threshold and notifications.

Fleet status:

```sql
SELECT device, state, stale, age, base_image, dev_image, plugin_version,
       jsonb_array_length(in_flight) AS in_flight_count, critical_failures
FROM factory.workers_status
ORDER BY stale, device;
```

Live Claude sessions and sub-agents, with the context window when known:

```sql
SELECT w.device, s->>'session_id' AS session_id, s->>'parent_session_id' AS parent_session_id,
       (s->>'context_window')::int AS context_window
FROM factory.workers_status w, jsonb_array_elements(w.sessions) s
WHERE NOT w.stale AND w.state <> 'stopped';
```

Latest machine load per worker (the stats columns are NULL until a worker's first beat after the
[migration](../images/base/README.md#machine-stats)):

```sql
SELECT device, state, stale, cpu_pct, cpu_limit_cores, cpu_quota_set,
       round(mem_used_bytes / 1048576.0) AS mem_used_mib, round(mem_limit_bytes / 1048576.0) AS mem_limit_mib,
       claude_interactive, claude_headless, claude_procs, procs, stats_at,
       mem_max_events, mem_max_rate_per_min, mem_oom_kills, mem_psi_some_avg10, mem_psi_full_avg10
FROM factory.workers_status
ORDER BY stale, device;
```

Load trend per device, hourly over the last day (samples are kept 30 days):

```sql
SELECT device, date_trunc('hour', sampled_at) AS hour,
       round(avg(cpu_pct)::numeric, 1) AS cpu_avg, max(cpu_pct) AS cpu_max,
       round(avg(mem_used_bytes) / 1048576.0) AS mem_avg_mib, round(max(mem_used_bytes) / 1048576.0) AS mem_max_mib
FROM factory.worker_samples
WHERE sampled_at > now() - interval '1 day'
GROUP BY device, hour
ORDER BY device, hour;
```

Memory pressure per device, hourly over the last day (the rate is how often the container hit its memory
limit per minute; `psi_full` is the percent of time all tasks stalled on memory, and a rate above 0, any
OOM kill or `psi_full` of 10 or more means the machine is short of memory; the columns are NULL on cgroup v1):

```sql
SELECT device, date_trunc('hour', sampled_at) AS hour,
       max(mem_max_rate_per_min) AS max_rate_per_min,
       max(mem_psi_full_avg10) AS psi_full_max, round(avg(mem_psi_full_avg10)::numeric, 2) AS psi_full_avg,
       max(mem_oom_kills) - min(mem_oom_kills) AS oom_kills_growth
FROM factory.worker_samples
WHERE sampled_at > now() - interval '1 day'
GROUP BY device, hour
ORDER BY device, hour;
```

Latest GitHub health per worker (the REST "core" and GraphQL budgets of the device's login, when each resets,
and the GitHub API errors its factory loop hit in the last hour; every column is NULL where the device cannot
fill it: no GitHub login, no loop running, an older image):

```sql
SELECT device, state, stale, github_at,
       github_core_remaining, github_core_limit, github_core_reset_at,
       github_graphql_remaining, github_graphql_limit, github_graphql_reset_at, github_errors_1h
FROM factory.workers_status
ORDER BY stale, device;
```

GitHub health per device, hourly over the last day (the lowest budget left and the most errors in any hour
window; a device that ran short of budget or hit errors shows it here):

```sql
SELECT device, date_trunc('hour', sampled_at) AS hour,
       min(github_core_remaining) AS core_remaining_min, min(github_graphql_remaining) AS graphql_remaining_min,
       max(github_errors_1h) AS errors_1h_max
FROM factory.worker_samples
WHERE sampled_at > now() - interval '1 day'
GROUP BY device, hour
ORDER BY device, hour;
```

## Settings

Settings the loop runs on. A `settings_changed` event records one change of one setting (see
[REFERENCE.md](factory-events/REFERENCE.md)); `factory.workers.config` holds each worker's latest
settings snapshot, written by each worker's heartbeat (images/base/README.md, "Settings snapshot"). The loop writes
`settings_changed` (rule N1): each acting pass compares its settings with the last it kept and logs one event per
setting that differs (at most 50 per pass), with `who` (person, judge, repo or plugin) and the `layer` of the new value
(null for a derived value such as `derived.gateConcurrency`). The first pass after a start logs none, only keeps the snapshot.

Settings changes over time, newest first (one row per `fact`, the once key; the same change seen by two
devices counts once):

```sql
SELECT ts, repo, device, key, layer, who, old_value, new_value
FROM (
  SELECT e.*, row_number() OVER (PARTITION BY e.fact ORDER BY e.ts, e.device) AS n
  FROM factory.event_log e
  WHERE e.type = 'settings_changed') c
WHERE n = 1
ORDER BY ts DESC, key;
```

Settings in force per worker. `config` is null while a worker has no snapshot (no loop settings file, or one that
is unreadable, invalid or oversize). Judge how fresh a snapshot is by `config->>'at'`, the loop's last observing
pass, never by `last_seen`: a worker keeps beating after its loop stops writing the snapshot:

```sql
SELECT device, repo, config->>'at' AS settings_at,
  now() - (config->>'at')::timestamptz AS settings_age, config->'settings' AS settings
FROM factory.workers_status
ORDER BY device;
```

## Spend by login

A `usage` event ([REFERENCE.md](factory-events/REFERENCE.md)) taken on an API key records dollars, not window
percentages. `auth` says which login the reading was taken under (`subscription` or `api-key`). A spend reading has
`source` `spend`, `available` true and null window fields; `spend_usd` is the dollars spent in the current budget period,
`budget_usd` the budget for that period and `budget_resets_at` when the period resets. All four are null on every
other usage event. The factory loop writes one every `usageEveryMs` while its workspace is on an API key (parameter
`claude_login` = `api-key`), from a tally of the session's own cost against the workspace's monthly budget
(parameters `claude_budget_usd` and `claude_budget_reset_day`). When it cannot give a reading it writes an
unavailable one (`available` false, `auth` `api-key`, one code in `reasons`) and holds new work at `stop-new`:
`spend:no-budget`, `spend:bad-reset-day`, `spend:no-session-cost`, `spend:bad-tally` or `spend:stale`. The tally sees
only that loop session and its agents, not other Claude sessions on the same key, and each repo's loop has its own.
The reason codes are in the event's `reasons` list, which is not a view column, so the breakdown by reason (the last
query below) reads it from `factory.event_store`.

Spend per day against the budget, per repo and device: the day's last reading, its percent of the budget (null when
there is no budget) and `spent_that_day`, the day's last spend less the previous day's last spend in the same budget
period (the same `budget_resets_at`), else the day's own last spend:

```sql
WITH last_per_day AS (
  SELECT repo, device, date_trunc('day', ts) AS day, spend_usd, budget_usd, budget_resets_at
  FROM (
    SELECT e.*, row_number() OVER (PARTITION BY e.repo, e.device, date_trunc('day', e.ts) ORDER BY e.ts DESC) AS n
    FROM factory.event_log e
    WHERE e.type = 'usage' AND e.available AND e.auth = 'api-key' AND e.spend_usd IS NOT NULL
      AND e.repo = :'repo' AND e.ts >= :'since'::timestamptz) r
  WHERE n = 1)
SELECT day::date AS day, repo, device, spend_usd, budget_usd,
  round(100 * spend_usd / nullif(budget_usd, 0)) AS pct_of_budget,
  CASE WHEN lag(day) OVER w IS NOT NULL AND lag(budget_resets_at) OVER w IS NOT DISTINCT FROM budget_resets_at
       THEN spend_usd - lag(spend_usd) OVER w
       ELSE spend_usd END AS spent_that_day
FROM last_per_day
WINDOW w AS (PARTITION BY repo, device ORDER BY day)
ORDER BY repo, device, day;
```

Time in each tier while on an API key, per repo and device. The tier is worked out from `100 * spend_usd / budget_usd`
against the default thresholds 85 / 90 / 95 (slow, stop-new, stop-all); they mirror
`plugins/factory-loop/hooks/config.ts` (`usageSlowPct`, `usageStopNewPct`, `usageStopAllPct`) and are edited here when
the loop's are. A reading lasts until the next reading of the same device, at most 15 minutes (`usageStaleMs`); an
unavailable reading counts as `stop-new`, as the loop holds new work then, and an available one with no spend or no
budget counts as `unknown`. For loops that write `usage_tier`, [Usage tier in force](#usage-tier-in-force) gives the tier the loop actually used:

```sql
SELECT repo, device,
  CASE WHEN NOT available THEN 'stop-new'
       WHEN pct IS NULL THEN 'unknown'
       WHEN pct >= 95 THEN 'stop-all'
       WHEN pct >= 90 THEN 'stop-new'
       WHEN pct >= 85 THEN 'slow'
       ELSE 'normal' END AS tier,
  sum(held) AS time_in_tier
FROM (
  SELECT repo, device, available, 100 * spend_usd / nullif(budget_usd, 0) AS pct,
    least(coalesce(lead(ts) OVER (PARTITION BY repo, device ORDER BY ts), now()) - ts, interval '15 minutes') AS held
  FROM factory.event_log
  WHERE type = 'usage' AND auth = 'api-key'
    AND repo = :'repo' AND ts >= :'since'::timestamptz) r
GROUP BY repo, device, tier
ORDER BY repo, device, tier;
```

Why API-key readings were unavailable, per repo, device and reason: one row per code in the event's `reasons` list
(read from `factory.event_store`, as no `event_log` column lifts it), counted over the unavailable readings. A reading
with several codes counts once under each. `spend:bad-tally` counts the times the tally was lost and restarted:

```sql
SELECT e.repo, e.device, r.reason, count(*) AS readings, min(e.ts) AS first_at, max(e.ts) AS last_at
FROM factory.event_log e
JOIN factory.event_store s ON s.event_id = e.event_id
CROSS JOIN LATERAL jsonb_array_elements_text(s.data->'reasons') AS r(reason)
WHERE e.type = 'usage' AND NOT e.available AND e.auth = 'api-key'
  AND e.repo = :'repo' AND e.ts >= :'since'::timestamptz
GROUP BY e.repo, e.device, r.reason
ORDER BY e.repo, e.device, readings DESC, r.reason;
```

On a subscription login the reading is a different one. A `usage` event taken under it has `auth` `subscription`. The factory loop also gives it its
running what-if dollar total for the calendar month: what its work would have cost at API prices, from the same local
tally of the session's cost as the API-key one, kept under its own key per repo. It is not a bill. `spend_usd` is that
total and `budget_resets_at` the 00:00 UTC on the 1st when it restarts; `budget_usd` is always null, as a subscription
has no dollar budget, and the total never changes the loop's usage tier (the plan's windows alone do). The loop passes
the total to `usage-check.sh`, which writes the event; a reading taken outside the loop has none. Events from before
this change have `auth` null on a subscription and are not counted by these queries.

The reason codes are in `reasons`, after any window reasons of an unavailable reading: `spend:subscription-no-budget`
on every subscription reading, and, when `spend_usd` is null, one of `spend:no-tally` (nothing was passed: a reading
taken by hand, or by an older loop), `spend:no-session-cost` (the session gave no cost), `spend:bad-tally` (the stored
tally did not parse and was restarted) or `spend:bad-input` (a value passed did not parse).

What-if spend per day on a subscription, per repo and device: the day's last total and `spent_that_day`, that total
less the previous day's last total in the same month (the same `budget_resets_at`), else the day's own total:

```sql
WITH last_per_day AS (
  SELECT repo, device, date_trunc('day', ts) AS day, spend_usd, budget_resets_at
  FROM (
    SELECT e.*, row_number() OVER (PARTITION BY e.repo, e.device, date_trunc('day', e.ts) ORDER BY e.ts DESC) AS n
    FROM factory.event_log e
    WHERE e.type = 'usage' AND e.auth = 'subscription' AND e.spend_usd IS NOT NULL
      AND e.repo = :'repo' AND e.ts >= :'since'::timestamptz) r
  WHERE n = 1)
SELECT day::date AS day, repo, device, spend_usd,
  CASE WHEN lag(day) OVER w IS NOT NULL AND lag(budget_resets_at) OVER w IS NOT DISTINCT FROM budget_resets_at
       THEN spend_usd - lag(spend_usd) OVER w
       ELSE spend_usd END AS spent_that_day
FROM last_per_day
WINDOW w AS (PARTITION BY repo, device ORDER BY day)
ORDER BY repo, device, day;
```

Subscription readings with no what-if spend, per repo, device and reason (read from `factory.event_store`, as no
`event_log` column lifts `reasons`). A reading with several spend codes counts once under each:

```sql
SELECT e.repo, e.device, r.reason, count(*) AS readings, min(e.ts) AS first_at, max(e.ts) AS last_at
FROM factory.event_log e
JOIN factory.event_store s ON s.event_id = e.event_id
CROSS JOIN LATERAL jsonb_array_elements_text(s.data->'reasons') AS r(reason)
WHERE e.type = 'usage' AND e.auth = 'subscription' AND e.spend_usd IS NULL
  AND r.reason LIKE 'spend:%' AND r.reason <> 'spend:subscription-no-budget'
  AND e.repo = :'repo' AND e.ts >= :'since'::timestamptz
GROUP BY e.repo, e.device, r.reason
ORDER BY e.repo, e.device, readings DESC, r.reason;
```

## Tokens per merged issue

An agent step's `loop_entry` ([REFERENCE.md](factory-events/REFERENCE.md)) carries, when the step has ended
(`done`, `failed`, `timed-out` or `lost`), `input_tokens`, `output_tokens`, `cache_read_tokens` and
`cache_creation_tokens`, and `model`, the full id of the model the step's agent actually ran on. The loop reads them
from the step agent's transcript when the entry ends: usage once per distinct `requestId` (the last line of a streamed
response wins, as in [Token and wake definitions](#token-and-wake-definitions)), plus every agent nested under the
step agent. They are null on a running event, on every other kind, on events from a loop older than this field, and
when the transcript could not be found (the decision log then names the step key and "transcript not found").

The queries count each agent once: the newest ended `loop_entry` of an agent step per `(repo, agent_id)` that has
tokens, so a re-logged end, a restart and a repaired agent (the repair resumes the same agent) are one agent, and a
retry is a new agent. They take every attempt of a merged issue in every life. A merged issue is one with a `merged`
event in the window; `since` narrows by when it merged. `steps_without_tokens` counts the ended agent steps (one per
key) of those issues with no counted agent behind them, so a gap is visible rather than silently low.

What they leave out: the loop's own main-session turns (see [Orchestrator session tokens](#orchestrator-session-tokens)), the tells, and any agent outside
the loop's steps; only the step agents the loop spawned are here. A step's `role` is read from its key: `i<N>/l<life>/s<seq>/<step>/a<n>`
or, for a review, `i<N>/l<life>/review/<patch>/r<round>/a<n>`.

Per merged issue, the four token sums and their total over all its attempts:

```sql
WITH merged AS (
  SELECT repo, issue, min(ts) AS merged_at
  FROM factory.event_log
  WHERE type = 'merged' AND issue IS NOT NULL AND repo = :'repo' AND ts >= :'since'::timestamptz
  GROUP BY repo, issue),
steps AS (
  SELECT e.*, row_number() OVER (PARTITION BY e.repo, e.key ORDER BY e.ts DESC, e.device_seq DESC) AS n
  FROM factory.event_log e
  WHERE e.type = 'loop_entry' AND e.kind = 'agent-step' AND e.status IN ('done', 'failed', 'timed-out', 'lost')
    AND e.repo = :'repo'),
counted AS (
  SELECT s.*, row_number() OVER (PARTITION BY s.repo, s.agent_id ORDER BY s.ts DESC, s.device_seq DESC) AS rn
  FROM factory.event_log s
  WHERE s.type = 'loop_entry' AND s.kind = 'agent-step' AND s.status IN ('done', 'failed', 'timed-out', 'lost')
    AND s.repo = :'repo' AND s.agent_id IS NOT NULL AND s.input_tokens IS NOT NULL),
tokens AS (SELECT * FROM counted WHERE rn = 1),
gaps AS (
  SELECT s.repo, s.issue, count(*) AS steps_without_tokens
  FROM steps s
  WHERE s.n = 1
    AND NOT EXISTS (SELECT 1 FROM tokens t WHERE t.repo = s.repo AND t.agent_id = s.agent_id)
  GROUP BY s.repo, s.issue)
SELECT m.repo, m.issue, m.merged_at,
  count(t.agent_id) AS agents,
  coalesce(sum(t.input_tokens), 0) AS input_tokens,
  coalesce(sum(t.output_tokens), 0) AS output_tokens,
  coalesce(sum(t.cache_read_tokens), 0) AS cache_read_tokens,
  coalesce(sum(t.cache_creation_tokens), 0) AS cache_creation_tokens,
  coalesce(sum(t.input_tokens + t.output_tokens + t.cache_read_tokens + t.cache_creation_tokens), 0) AS total_tokens,
  coalesce(max(g.steps_without_tokens), 0) AS steps_without_tokens
FROM merged m
LEFT JOIN tokens t ON t.repo = m.repo AND t.issue = m.issue
LEFT JOIN gaps g ON g.repo = m.repo AND g.issue = m.issue
GROUP BY m.repo, m.issue, m.merged_at
ORDER BY m.merged_at, m.issue;
```

The same split per model (the full id the agent ran on; `unknown` for an agent whose transcript held no model):

```sql
WITH merged AS (
  SELECT repo, issue
  FROM factory.event_log
  WHERE type = 'merged' AND issue IS NOT NULL AND repo = :'repo' AND ts >= :'since'::timestamptz
  GROUP BY repo, issue),
counted AS (
  SELECT s.*, row_number() OVER (PARTITION BY s.repo, s.agent_id ORDER BY s.ts DESC, s.device_seq DESC) AS rn
  FROM factory.event_log s
  WHERE s.type = 'loop_entry' AND s.kind = 'agent-step' AND s.status IN ('done', 'failed', 'timed-out', 'lost')
    AND s.repo = :'repo' AND s.agent_id IS NOT NULL AND s.input_tokens IS NOT NULL)
SELECT t.repo, coalesce(t.model, 'unknown') AS model,
  count(*) AS agents,
  sum(t.input_tokens) AS input_tokens,
  sum(t.output_tokens) AS output_tokens,
  sum(t.cache_read_tokens) AS cache_read_tokens,
  sum(t.cache_creation_tokens) AS cache_creation_tokens,
  sum(t.input_tokens + t.output_tokens + t.cache_read_tokens + t.cache_creation_tokens) AS total_tokens
FROM counted t
JOIN merged m ON m.repo = t.repo AND m.issue = t.issue
WHERE t.rn = 1
GROUP BY t.repo, coalesce(t.model, 'unknown')
ORDER BY t.repo, total_tokens DESC;
```

The same split per step role, with the steps that have no tokens:

```sql
WITH merged AS (
  SELECT repo, issue
  FROM factory.event_log
  WHERE type = 'merged' AND issue IS NOT NULL AND repo = :'repo' AND ts >= :'since'::timestamptz
  GROUP BY repo, issue),
steps AS (
  SELECT e.*, row_number() OVER (PARTITION BY e.repo, e.key ORDER BY e.ts DESC, e.device_seq DESC) AS n
  FROM factory.event_log e
  WHERE e.type = 'loop_entry' AND e.kind = 'agent-step' AND e.status IN ('done', 'failed', 'timed-out', 'lost')
    AND e.repo = :'repo'),
counted AS (
  SELECT s.*, row_number() OVER (PARTITION BY s.repo, s.agent_id ORDER BY s.ts DESC, s.device_seq DESC) AS rn
  FROM factory.event_log s
  WHERE s.type = 'loop_entry' AND s.kind = 'agent-step' AND s.status IN ('done', 'failed', 'timed-out', 'lost')
    AND s.repo = :'repo' AND s.agent_id IS NOT NULL AND s.input_tokens IS NOT NULL),
tokens AS (SELECT * FROM counted WHERE rn = 1),
roles AS (
  SELECT s.repo, s.issue,
    CASE WHEN split_part(s.key, '/', 3) ~ '^s[0-9]+$' THEN split_part(s.key, '/', 4) ELSE split_part(s.key, '/', 3) END AS role,
    t.agent_id AS counted_agent, t.input_tokens, t.output_tokens, t.cache_read_tokens, t.cache_creation_tokens
  FROM steps s
  LEFT JOIN tokens t ON t.repo = s.repo AND t.agent_id = s.agent_id
  WHERE s.n = 1)
SELECT r.repo, r.role,
  count(r.counted_agent) AS agents,
  coalesce(sum(r.input_tokens), 0) AS input_tokens,
  coalesce(sum(r.output_tokens), 0) AS output_tokens,
  coalesce(sum(r.cache_read_tokens), 0) AS cache_read_tokens,
  coalesce(sum(r.cache_creation_tokens), 0) AS cache_creation_tokens,
  count(*) FILTER (WHERE r.counted_agent IS NULL) AS steps_without_tokens
FROM roles r
JOIN merged m ON m.repo = r.repo AND m.issue = r.issue
GROUP BY r.repo, r.role
ORDER BY r.repo, r.role;
```

The first split again, by regime: the regime of each counted agent's `loop_entry` (null reads `unknown`), so
an issue with agents in two regimes gives one row per regime, and an issue with no counted agent gives one
`unknown` row of zeros. Summed over regime, an issue's token sums are the first query's. It leaves out
`steps_without_tokens`, which belongs to the issue, not to a regime.

```sql
WITH merged AS (
  SELECT repo, issue, min(ts) AS merged_at
  FROM factory.event_log
  WHERE type = 'merged' AND issue IS NOT NULL AND repo = :'repo' AND ts >= :'since'::timestamptz
  GROUP BY repo, issue),
counted AS (
  SELECT s.*, row_number() OVER (PARTITION BY s.repo, s.agent_id ORDER BY s.ts DESC, s.device_seq DESC) AS rn
  FROM factory.event_log s
  WHERE s.type = 'loop_entry' AND s.kind = 'agent-step' AND s.status IN ('done', 'failed', 'timed-out', 'lost')
    AND s.repo = :'repo' AND s.agent_id IS NOT NULL AND s.input_tokens IS NOT NULL),
tokens AS (SELECT * FROM counted WHERE rn = 1)
SELECT m.repo, m.issue, m.merged_at, coalesce(t.regime, 'unknown') AS regime,
  count(t.agent_id) AS agents,
  coalesce(sum(t.input_tokens), 0) AS input_tokens,
  coalesce(sum(t.output_tokens), 0) AS output_tokens,
  coalesce(sum(t.cache_read_tokens), 0) AS cache_read_tokens,
  coalesce(sum(t.cache_creation_tokens), 0) AS cache_creation_tokens,
  coalesce(sum(t.input_tokens + t.output_tokens + t.cache_read_tokens + t.cache_creation_tokens), 0) AS total_tokens
FROM merged m
LEFT JOIN tokens t ON t.repo = m.repo AND t.issue = m.issue
GROUP BY m.repo, m.issue, m.merged_at, coalesce(t.regime, 'unknown')
ORDER BY m.merged_at, m.issue, regime;
```

## What-if cost per merged issue

An ended agent step's `loop_entry` and an `intake_stamp` carry `cost_usd`
([REFERENCE.md](factory-events/REFERENCE.md)). On an event whose `engine` is `opencode` it is what the provider charged,
and null when OpenCode had no price for a model, got no token counts, or a call was cut off before it was counted (the
tokens are then those that OpenCode did count, and the decision log says which it was).
On `claude-code`, and on older events, which name no engine, it is what the step would have cost at Anthropic's public
API prices, not a bill (the loop runs on a subscription), and the rest of this paragraph is about those. The loop prices each request of the step agent and of every agent nested
under it at that request's own model, from the table in `plugins/factory-loop/hooks/v2/prices.ts` (rates per
million tokens, with their source and the date they were taken; keep it current), and adds them up. `cost_usd` is
null on a running event, on every other kind, on events from a loop older than this field, when the transcript could
not be read, and when a request ran on a model the table does not know (the token totals are still written, and the
decision log says `unpriced model <id>`).

The queries use the same counting rule as [Tokens per merged issue](#tokens-per-merged-issue): the newest ended
`loop_entry` of an agent step per `(repo, agent_id)` that has tokens, over every attempt in every life of a merged
issue, plus every `intake_stamp` of that issue that has a cost (a try is a stamp; a retried stamp costs again). A
step's role is read from its key, and the stamps are role `intake`; a stamp's model is the alias the stamp ran on
(for example `haiku`), not a full id. A per-model split groups by the event's own `model`, so a nested agent that ran on another model is counted under its step agent's model: it is the step agents' split, not an exact one.

Per merged issue, the total and the cost by role:

```sql
WITH merged AS (
  SELECT repo, issue, min(ts) AS merged_at
  FROM factory.event_log
  WHERE type = 'merged' AND issue IS NOT NULL AND repo = :'repo' AND ts >= :'since'::timestamptz
  GROUP BY repo, issue),
counted AS (
  SELECT s.*, row_number() OVER (PARTITION BY s.repo, s.agent_id ORDER BY s.ts DESC, s.device_seq DESC) AS rn
  FROM factory.event_log s
  WHERE s.type = 'loop_entry' AND s.kind = 'agent-step' AND s.status IN ('done', 'failed', 'timed-out', 'lost')
    AND s.repo = :'repo' AND s.agent_id IS NOT NULL AND s.input_tokens IS NOT NULL),
tokens AS (SELECT * FROM counted WHERE rn = 1),
costed AS (SELECT * FROM tokens WHERE cost_usd IS NOT NULL),
parts AS (
  SELECT c.repo, c.issue, c.model,
    CASE WHEN split_part(c.key, '/', 3) ~ '^s[0-9]+$' THEN split_part(c.key, '/', 4) ELSE split_part(c.key, '/', 3) END AS role,
    c.cost_usd
  FROM costed c
  UNION ALL
  SELECT i.repo, i.issue, i.model, 'intake', i.cost_usd
  FROM factory.event_log i
  WHERE i.type = 'intake_stamp' AND i.repo = :'repo' AND i.issue IS NOT NULL AND i.cost_usd IS NOT NULL),
by_role AS (
  SELECT repo, issue, role, sum(cost_usd) AS cost_usd
  FROM parts
  GROUP BY repo, issue, role)
SELECT m.repo, m.issue, m.merged_at,
  coalesce(sum(r.cost_usd), 0) AS total_cost_usd,
  coalesce(jsonb_object_agg(r.role, r.cost_usd) FILTER (WHERE r.role IS NOT NULL), '{}'::jsonb) AS cost_by_role
FROM merged m
LEFT JOIN by_role r ON r.repo = m.repo AND r.issue = m.issue
GROUP BY m.repo, m.issue, m.merged_at
ORDER BY m.merged_at, m.issue;
```

The same cost per model:

```sql
WITH merged AS (
  SELECT repo, issue, min(ts) AS merged_at
  FROM factory.event_log
  WHERE type = 'merged' AND issue IS NOT NULL AND repo = :'repo' AND ts >= :'since'::timestamptz
  GROUP BY repo, issue),
counted AS (
  SELECT s.*, row_number() OVER (PARTITION BY s.repo, s.agent_id ORDER BY s.ts DESC, s.device_seq DESC) AS rn
  FROM factory.event_log s
  WHERE s.type = 'loop_entry' AND s.kind = 'agent-step' AND s.status IN ('done', 'failed', 'timed-out', 'lost')
    AND s.repo = :'repo' AND s.agent_id IS NOT NULL AND s.input_tokens IS NOT NULL),
tokens AS (SELECT * FROM counted WHERE rn = 1),
costed AS (SELECT * FROM tokens WHERE cost_usd IS NOT NULL),
parts AS (
  SELECT c.repo, c.issue, c.model,
    CASE WHEN split_part(c.key, '/', 3) ~ '^s[0-9]+$' THEN split_part(c.key, '/', 4) ELSE split_part(c.key, '/', 3) END AS role,
    c.cost_usd
  FROM costed c
  UNION ALL
  SELECT i.repo, i.issue, i.model, 'intake', i.cost_usd
  FROM factory.event_log i
  WHERE i.type = 'intake_stamp' AND i.repo = :'repo' AND i.issue IS NOT NULL AND i.cost_usd IS NOT NULL)
SELECT p.repo, coalesce(p.model, 'unknown') AS model, count(*) AS steps, sum(p.cost_usd) AS cost_usd
FROM parts p
JOIN merged m ON m.repo = p.repo AND m.issue = p.issue
GROUP BY p.repo, coalesce(p.model, 'unknown')
ORDER BY p.repo, cost_usd DESC;
```

The gaps: `steps_without_cost` counts the ended agent steps (one per key) of the merged issues with no priced agent
behind them, so a missing cost is visible rather than silently low:

```sql
WITH merged AS (
  SELECT repo, issue, min(ts) AS merged_at
  FROM factory.event_log
  WHERE type = 'merged' AND issue IS NOT NULL AND repo = :'repo' AND ts >= :'since'::timestamptz
  GROUP BY repo, issue),
steps AS (
  SELECT e.*, row_number() OVER (PARTITION BY e.repo, e.key ORDER BY e.ts DESC, e.device_seq DESC) AS n
  FROM factory.event_log e
  WHERE e.type = 'loop_entry' AND e.kind = 'agent-step' AND e.status IN ('done', 'failed', 'timed-out', 'lost')
    AND e.repo = :'repo'),
counted AS (
  SELECT s.*, row_number() OVER (PARTITION BY s.repo, s.agent_id ORDER BY s.ts DESC, s.device_seq DESC) AS rn
  FROM factory.event_log s
  WHERE s.type = 'loop_entry' AND s.kind = 'agent-step' AND s.status IN ('done', 'failed', 'timed-out', 'lost')
    AND s.repo = :'repo' AND s.agent_id IS NOT NULL AND s.input_tokens IS NOT NULL),
costed AS (SELECT * FROM counted WHERE rn = 1 AND cost_usd IS NOT NULL)
SELECT m.repo, m.issue, m.merged_at,
  count(s.key) FILTER (WHERE NOT EXISTS (SELECT 1 FROM costed c WHERE c.repo = s.repo AND c.agent_id = s.agent_id)) AS steps_without_cost
FROM merged m
LEFT JOIN steps s ON s.repo = m.repo AND s.issue = m.issue AND s.n = 1
GROUP BY m.repo, m.issue, m.merged_at
ORDER BY m.merged_at, m.issue;
```

The table lagging behind a new model: per model, the ended agent steps (and intake stamps) that have tokens but no
cost, with the newest such end. A model in this list needs a row in `prices.ts`, or on `opencode` a cost in OpenCode's
config, unless the decision log says that a call was cut off:

```sql
SELECT e.repo, coalesce(e.model, 'unknown') AS model, count(*) AS unpriced_steps, max(e.ts) AS last_seen
FROM factory.event_log e
WHERE e.repo = :'repo' AND e.ts >= :'since'::timestamptz
  AND ((e.type = 'loop_entry' AND e.kind = 'agent-step' AND e.status IN ('done', 'failed', 'timed-out', 'lost'))
    OR e.type = 'intake_stamp')
  AND e.input_tokens IS NOT NULL AND e.cost_usd IS NULL
GROUP BY e.repo, coalesce(e.model, 'unknown')
ORDER BY unpriced_steps DESC, e.repo, model;
```

## Observe time per pass

A `loop_passes` event ([REFERENCE.md](factory-events/REFERENCE.md)) summarises one UTC minute of the loop's passes. Four
optional fields split the time of each pass's observe call: `observe_mean_ms` (the mean wall time),
`observe_commands_mean_ms` (the mean time with at least one read in flight), `observe_in_process_mean_ms` (the mean
in-process time) and `observe_in_process_max_ms` (the longest in-process time). All four are null when no pass in the
minute had a measure, and absent from older loops' events. The loop writes them from this release on.

Per hour, repo and device, the pass-weighted mean of each (`sum(x * passes) / sum(passes)`, so a busy minute counts for
more than a quiet one) and the longest in-process time, from the minutes that have a measure:

```sql
SELECT date_trunc('hour', from_at) AS hour, repo, device,
  sum(passes) AS passes,
  round(sum(observe_mean_ms::numeric * passes) / sum(passes)) AS observe_ms,
  round(sum(observe_commands_mean_ms::numeric * passes) / sum(passes)) AS commands_ms,
  round(sum(observe_in_process_mean_ms::numeric * passes) / sum(passes)) AS in_process_ms,
  max(observe_in_process_max_ms) AS in_process_max_ms
FROM factory.event_log
WHERE type = 'loop_passes' AND observe_mean_ms IS NOT NULL AND passes > 0
  AND repo = :'repo' AND from_at >= :'since'::timestamptz
GROUP BY 1, repo, device
ORDER BY 1, repo, device;
```

## Orchestrator session tokens

The `loop_passes` event also carries the tokens the loop's own main session (the orchestrator) spent in the minute:
`input_tokens`, `output_tokens`, `cache_read_tokens` and `cache_creation_tokens`. The loop reads them from its own
transcript, only the bytes added since the previous minute, once per request; step agents are not in them (they are on
`loop_entry`, see "Tokens per merged issue"). The first read after a loop starts counts the requests made since the loop started (a new session: all
of its requests), so a restart leaves no empty minute. They are null only when the transcript could not be read (or its last
4 MiB hold only requests since the start), and in events of older loops. It also carries `cost_usd`, the
what-if cost of those same requests (see [What-if cost of the loop's own work](#what-if-cost-of-the-loops-own-work)).

Per hour, repo and device, the four sums, and `minutes_without_tokens`, the minutes sent with null tokens, so a gap shows
rather than reading low:

```sql
SELECT date_trunc('hour', from_at) AS hour, repo, device,
  coalesce(sum(input_tokens), 0) AS input_tokens,
  coalesce(sum(output_tokens), 0) AS output_tokens,
  coalesce(sum(cache_read_tokens), 0) AS cache_read_tokens,
  coalesce(sum(cache_creation_tokens), 0) AS cache_creation_tokens,
  count(*) FILTER (WHERE input_tokens IS NULL) AS minutes_without_tokens
FROM factory.event_log
WHERE type = 'loop_passes' AND repo = :'repo' AND from_at >= :'since'::timestamptz
GROUP BY 1, repo, device
ORDER BY 1, repo, device;
```

## What-if cost of the loop's own work

The loop's own main session (the orchestrator) is priced too, under Claude Code at Anthropic's public API prices, not a
bill (the loop runs on a subscription), with the table of [What-if cost per merged issue](#what-if-cost-per-merged-issue). Two events carry it:

- `loop_passes` carries `cost_usd` for each minute: the cost of the same requests its token fields count, each priced at its
  own model. It is null when the tokens are null, when a model is unpriced and in events of older loops.
- An ended `task` or `tell` `loop_entry` (a wake) carries `cost_usd`: the main session's requests whose time falls between
  the wake's `started_at` and `ended_at`. The window is attributed by time from the shared main session, so it can include
  other main-session turns in it (a judge wake, for example) and over-count where wakes overlap. It is null on a running
  event, for an owner notice that ran no wake turn, when the transcript could not be read or is older than the read tail,
  and when a model is unpriced (the decision log says `loop event <key>: unpriced model <id>`).

Per repo and UTC day, the sum of the minutes' cost and `minutes_without_cost`, the minutes sent with a null cost, so a gap
shows rather than reading low:

```sql
SELECT repo, date_trunc('day', from_at AT TIME ZONE 'UTC') AS day,
  coalesce(sum(cost_usd), 0) AS cost_usd,
  count(*) FILTER (WHERE cost_usd IS NULL) AS minutes_without_cost
FROM factory.event_log
WHERE type = 'loop_passes' AND repo = :'repo' AND from_at >= :'since'::timestamptz
GROUP BY 1, 2
ORDER BY 1, 2;
```

Per repo and wake, the ended task and tell wakes (the newest ended event of each key; running rows are not counted), their
summed cost and how many have no cost (unpriced or unread):

```sql
WITH ended AS (
  SELECT e.*, row_number() OVER (PARTITION BY e.repo, e.key ORDER BY e.ts DESC, e.device_seq DESC) AS rn
  FROM factory.event_log e
  WHERE e.type = 'loop_entry' AND e.kind IN ('task', 'tell') AND e.status <> 'running'
    AND e.repo = :'repo' AND e.ts >= :'since'::timestamptz)
SELECT repo, kind, coalesce(wake, 'none') AS wake, count(*) AS wakes,
  coalesce(sum(cost_usd), 0) AS cost_usd,
  count(*) FILTER (WHERE cost_usd IS NULL) AS without_cost
FROM ended
WHERE rn = 1
GROUP BY 1, 2, 3
ORDER BY 1, 2, 3;
```

## Usage tier in force

The `loop_passes` event also says which usage throttle tier the loop planned with at the end of the minute
(`usage_tier`: `normal`, `slow`, `stop-new` or `stop-all`) and whether an owner override held it at normal
(`usage_tier_overridden`). They are the tier of the last pass in the minute that reached a plan, the state the loop's rules
acted on, not one worked out from usage readings. They are null when no pass in the minute reached a plan, and in events
of older loops.

Minutes in each tier, per repo and device (`unknown` is a minute with a null tier):

```sql
SELECT repo, device, coalesce(usage_tier, 'unknown') AS tier, bool_or(usage_tier_overridden) AS overridden, count(*) AS minutes
FROM factory.event_log
WHERE type = 'loop_passes' AND repo = :'repo' AND from_at >= :'since'::timestamptz
GROUP BY 1, 2, 3
ORDER BY 1, 2, 3;
```

The current state, the newest minute's tier per repo and device:

```sql
SELECT repo, device, from_at, usage_tier, usage_tier_overridden
FROM (
  SELECT repo, device, from_at, usage_tier, usage_tier_overridden,
    row_number() OVER (PARTITION BY repo, device ORDER BY from_at DESC) AS n
  FROM factory.event_log
  WHERE type = 'loop_passes' AND repo = :'repo') r
WHERE n = 1
ORDER BY repo, device;
```

## Pass time

A pass no longer waits for the sweep, the heartbeat or a merge: all run off the pass ([v2 SPEC 13.6.1](factory-loop/v2/SPEC.md#1361-catalogue)),
so passes over 20 s should be rare from this release on. Per hour, repo and device, from the `loop_passes` events (`mean_ms` and
`max_ms` are one minute's mean and longest pass): the passes, their pass-weighted mean, the longest pass, and the minutes
whose longest pass was over 20 s (a restart held for a running merge shows as the decision log's R2 skip line `update due: waiting on <keys>`, passes before the restart):

```sql
SELECT date_trunc('hour', from_at) AS hour, repo, device,
  sum(passes) AS passes,
  round(sum(mean_ms::numeric * passes) / sum(passes)) AS mean_ms,
  max(max_ms) AS max_ms,
  count(*) FILTER (WHERE max_ms > 20000) AS minutes_over_20s
FROM factory.event_log
WHERE type = 'loop_passes' AND mean_ms IS NOT NULL AND passes > 0
  AND repo = :'repo' AND from_at >= :'since'::timestamptz
GROUP BY 1, repo, device
ORDER BY 1, repo, device;
```

With trace mode on, each record lists the off-pass commands that finished since the last record (`offPass`: `cmd`, `key`, `ms`,
`exit`, `endedAt`). How long they ran, per command, from a day's trace file in the loop dir:

```sh
jq -s '[.[].offPass[]?] | group_by(.cmd) | map({cmd: .[0].cmd, runs: length, failed: (map(select(.exit != 0)) | length),
  mean_ms: (map(.ms) | add / length | round), max_ms: (map(.ms) | max)})' trace-2026-10-21.jsonl
```

The session title's rename is one of these commands (`cmd: "title"`), so the same query shows how long renames
take. The renames that failed or timed out, with the reason:

```sh
jq -c '.offPass[]? | select(.cmd == "title" and .error != null)' trace-2026-10-21.jsonl
```

## Shadow runs (source switch)

Shadow is opt-in for `fabriek-evaluate` and `heartbeat-state` since their default moved to `new` on 2026-10-18 ([replay.md](factory-events/replay.md#defaults-moved-to-new)); set `--source shadow` to record. Records of the source switch's shadow mode ([replay.md](factory-events/replay.md#source-switch)) are
kept per device in `factory/.shadow/<tool>.jsonl` under the events folder. The exceptions write `shadow_read` events instead and are read by [6b](#6b-reader-shadow-compares): the claim tools, and the factory loop's record rebuild (`eventsSource`, written only when set to `shadow`, as the claim tools' are). Per tool since a given time:
runs, clean runs (`differences == 0` and no `new_error`), runs with differences, runs with a new error,
and the most frequent differing paths:

```sh
jq -s --arg since 2026-10-18T00:00:00Z '
  map(select(.ts >= $since)) | group_by(.tool) | map({
    tool: .[0].tool,
    runs: length,
    clean: map(select(.differences == 0 and .new_error == null)) | length,
    with_differences: map(select((.differences // 0) > 0)) | length,
    with_new_error: map(select(.new_error != null)) | length,
    top_paths: ([.[].paths[]?.path] | group_by(.) | map({path: .[0], n: length}) | sort_by(-.n) | .[:5])
  })' "${CALLUM_EVENTS_DIR:-/persist/events}"/factory/.shadow/*.jsonl
```

For one tool, `fabriek-evaluate`, the share of runs that agree per day, and the most common
differing paths (a run whose new side was skipped or failed has `new_error` set and is not counted as agreeing):

```sh
jq -s --arg since 2026-10-18T00:00:00Z '
  map(select(.tool == "evaluate" and .ts >= $since)) | {
    per_day: (group_by(.ts[:10]) | map({day: .[0].ts[:10], runs: length,
      agree_pct: (100 * (map(select(.differences == 0 and .new_error == null)) | length) / length | round)})),
    top_paths: ([.[].paths[]?.path] | group_by(.) | map({path: .[0], n: length}) | sort_by(-.n) | .[:5])
  }' "${CALLUM_EVENTS_DIR:-/persist/events}"/factory/.shadow/evaluate.jsonl
```

For `heartbeat-state` (it runs on every beat, so its agreeing runs are sampled: a clean record is written at most once per
`FABRIEK_HEARTBEAT_STATE_SHADOW_QUIET_SECONDS`, default 600, while every difference and every failed new read is
written), per day: records, those with differences, those with a new error, the most common differing paths and the
slowest new read:

```sh
jq -s --arg since 2026-10-18T00:00:00Z '
  map(select(.tool == "heartbeat-state" and .ts >= $since)) | group_by(.ts[:10]) | map({
    day: .[0].ts[:10], records: length,
    with_differences: map(select((.differences // 0) > 0)) | length,
    with_new_error: map(select(.new_error != null)) | length,
    top_paths: ([.[].paths[]?.path] | group_by(.) | map({path: .[0], n: length}) | sort_by(-.n) | .[:5]),
    max_new_ms: (map(.new_ms) | max)
  })' "${CALLUM_EVENTS_DIR:-/persist/events}"/factory/.shadow/heartbeat-state.jsonl
```

## Offline computation: `fabriek-evaluate`

`fabriek-evaluate --repo <owner/name> --since <ISO> [--until <ISO>] [--format json|markdown]
[--events <file>] [--ready-times <file>] [--regime <value>]` (base image, `images/base/fabriek-evaluate`)
computes the numbers of queries 1 to 4, 6, 7 and 9 for a time window from an events file (`--events`,
default the local event log; a `factory.events` export covers every device), plus token spend, waste
numbers from Claude Code transcripts. It reads no no-mistakes data. It reads the
old event log, not the factory database. It is read-only, makes no network calls and is
deterministic. The `evaluate-sessions` skill runs it and writes the report; every number in a report
comes from this tool. Differences from the SQL above: the SQL reads the factory database; the window
selects issues by their `merged` event (query 1) or first `merge_ready` (query 2) and verdicts by
their own timestamp (query 3), and the events file is the one device's log unless a `factory.events`
export is passed (see the skill).

- `throughput` (query 1) takes each issue's pipeline start from its first `transition` to reviewing
  (the factory loop v2); `run_started` events are never read for a timestamp. Each lead-time row
  carries `run_source`: `transition` or `none`. With no such transition, `implementation` and
  `pipeline` are `null`, never a number from the events, and nothing is pipeline-bound in the
  `waiting` split (query 7).
- `--nm-state <file>` and `--nm-export <file>` are retired: they are still accepted, their value is
  never read, and `sources` gets one `no-mistakes` entry that says so. The report has no `pipeline`
  section, no `window.pipeline_runs` and no `window.scope.pipeline`, and `spend` holds no
  `pipeline:<step>` rows.
- `per_device` (query 4, plus claims and `claim_lost` per device) and `claims` (query 6:
  `double_claims`, `claim_lost`, `reclaimed`, `stuck`) read each event's `device`. The stuck test
  is evaluated at the window's end; its lease comes from `FABRIEK_LEASE_MINUTES` (default 120).
- `waiting` (query 7) gives each merged issue's split and the totals, `other_idle_pct_of_wait`
  and a `decision`: `B` when more than 50% of the wait was dispatcher-bound with another device
  idle, `gate` otherwise.
- `interventions`, `judgement_calls`, `claim_completion` and `rounds` are section 9's numbers over
  the window: interventions logged in the window by who and cause, per day (with the fleet-level
  ones) and per merged issue (`untouched` when none named its merged work, as section 9 defines it);
  judgement calls made in the window by kind and outcome, with those overridden; the lives claimed
  in the window and how each ended (`open` when it had not by the window's end, censored); and per
  merged issue its review and fix rounds and its time in flight less the time parked. Each counts a
  retried event once, as section 9 does.
- `merges`, `prs` and `gaps` are section 9c's numbers over the window, from the new events' `pr`, `by`
  and `recovered` fields: the merges whose time is in the window (a `merged` event, a hand-merge
  transition or a person `hand-merge` intervention, one per issue and `pr`) by `by` and `recovered`,
  per day and per merge; per merge the seconds from the first `transition` or `reviewed` naming its
  `pr` to the merge ("first seen by the factory"), the pull requests it went through, how many it
  superseded and its head moves (`queue:patch` and `push` interventions), with the median and max
  computed in code; and the 10 longest gaps between consecutive in-window merges, each with the
  issues in flight. They read `n/a` with a reason for no events, for 0 merges (`gaps`: fewer than 2)
  and under `--source old`. `merges` also lists `per_day_by_kind` (day, `kind`, merges): `unlinked`
  (a `merged` event with no issue, or a merge whose issue has no `claimed` event at or before it),
  `hand` or `factory`; its other fields are unchanged.
- `size` and `overlap` are section 9c's issue size, overlap and hottest-files numbers over the same
  merges, from the `merged` event's `files`, `file_lines`, `additions` and `deletions`, with the one code-file
  rule `NON_CODE_RE`. `size`: `merges`, `known` (those with `files`), `code_lines_known`, the median and
  p90 (nearest rank) of `files`, `lines`, `code_files` and `code_lines`, and per merge its counts. `overlap`:
  the merges with known files, how many `overlapping` and their `share`, per merge the issues it
  overlaps, and the `hottest_files` (10 shown). A merge without `files` is unknown and left out; both
  read `n/a` when no merge has `files`, and the code-only line stats read `n/a` when none has
  `file_lines`. Evaluate reads `claimed` from its input, so a fleet export cut at `since` can make an
  issue claimed before `since` read unlinked and shorten its overlap window.
- `--source old|new|shadow` (else `FABRIEK_EVALUATE_SOURCE`, else `new`; `old` is the way back) picks the event store
  ([source switch](factory-events/replay.md#source-switch)). `old` is the behaviour above. `new` reads the
  new events, from `${CALLUM_EVENTS_DIR:-/persist/events}/factory/<owner>__<name>.jsonl`, or with
  `--new-events <file>` from a file of `factory.event_log` rows (`--events` is ignored under `new`).
  `shadow` prints the `old` report and appends one record to `factory/.shadow/evaluate.jsonl`; it
  skips the new side when `--events` is given without `--new-events`, and a failing new side never fails
  the tool. See "Reading the new events" below.
- `--ready-times <file>` is a JSON object `{"<issue>": "<ISO>" | ["<ISO>", ...]}` of the times
  each issue got its `ready` label, from the GitHub timeline. The tool takes the last one at or
  before the issue's first `claimed`, and falls back to the first `ready` event (each lead-time
  row says which as `ready_source`). Merged issues with neither read `n/a` and are counted in
  `issues_without_ready`, so a report can state how many lead times it could not compute.

### Regimes

`--regime <factory_loop_v2|testbed|manual|unknown>` keeps only the events whose `regime` equals the value
(a null, empty or missing regime is `unknown`; any other value, or none, exits 2 with the usage line). The
filter runs before the event metrics are computed, and `window.regime` says
which value was given, or `all`. Without the flag, `throughput.by_regime` lists per regime `merged_issues` (the
throughput derivation on that regime's events), `closed_issues` (distinct issues with a `closed` event in the
window) and `claims` (`claimed` events in the window), and `spend.by_regime` lists the spend rows of each regime
(for a role and model they add up to `spend.rows`); both hold exactly the regimes that appear among the window's
events or attributed turns, sorted by name, and are omitted with `--regime`, where they would repeat the totals.

A transcript turn has no regime of its own. It takes one through the transcript's session (a sub-agent takes its
parent's): the regime of the latest regime-carrying event of that session at or before the turn's time, the first
such event's regime for an earlier turn, and `unknown` when no event of the session carries one. With
`--regime R`, `spend.rows` counts only the turns attributed to R. `waste` and
`sub_agent_model_mismatches` are not filtered by regime. A regime is never guessed from a device, workspace name
or path. Events written before v0.81.0 carry no `regime` or `session_id` and read as `unknown` and no session.
The shadow and replay comparisons leave both `by_regime` keys out (the old source's records carry no regime).

### Reading the new events

Under `--source new` one mapping (`images/base/evaluate-new-events.js`) turns each new event, from the
local log (payload under `data`) or from a `factory.event_log` row (flat columns), into the record the
derivations above already read, so there is one copy of every metric. A transition logged more than
once counts once per (issue, life, seq), the first kept.

| New event | Becomes |
|---|---|
| `transition` | a `transition` timed by its `seq_at`, with `life`, `seq`, `row` (`table_row`), `from`, `to`, `via`, `why` and `question` (`yes` when the transition has one) |
| `transition` into `building`, `fixing`, `merge-queue` (from another state) | also `delegated`, `fix_requested`, `merge_ready`, timed by `seq_at` |
| `finding_handled` | `verdict`: `fixed` is `CORRECT`, `declined` is `WRONG` |
| `claim_renewed`, `requeued` | `renewed`, `reclaimed` |
| `loop_entry`, `loop_passes` | `loop`, with `kind`, `key`, `status` and `wake` |
| `intervention` | `intervention` with `who`, `cause`, `life`, `fact` |
| `reviewed` | `reviewed` with `verdict`, `round`, `patch` |
| `merged` | `merged` with `by` and `recovered` |
| `test_weakened` | `test_weakened` with `restored` (no step: always `none` under v2) |
| `abandoned` | `abandoned` with `reason` |
| `ready`, `claimed`, `claim_lost`, `closed`, `implementer_routed`, `untrusted_stripped`, `usage` | the same name |

Every record also carries the event's `pr` (null when it has none) and its `device_seq` (a view
row's; the local log has none, so file order breaks ties), which the 9c sections read.

Metrics that need a v1-only state read `n/a`, never 0, and `sources` names each one and why:
`waiting` (needs `run_started` and `parked`), `adjudicator_agreement` (pairs verdicts by the v1 `run_id`).
`first_pass` keeps its number but counts only `fix_requested` as a setback, as `failed` is v1 only
(`sources` says so). The per-issue lead-time stages `design`, `implementation`, `pipeline` and
`waiting_for_merge` can differ by seconds from `old`, which times `delegated` and `merge_ready` by the
line's write time; the shadow comparison leaves them out, with the `sources` block, the two `n/a` metrics and the
`merges`, `prs`, `gaps`, `size` and `overlap` sections (they read `n/a` under `--source old`: "needs the new events' pr, by and recovered fields").
A view export carries `reviewed.patch` and `test_weakened.restored` from migration 0006, and `merged.recovered`
from migration 0021. The fleet export is
`dev-query --factory -At -c "SELECT row_to_json(e) FROM factory.event_log e WHERE repo = :'repo' AND ts >= :'since'" -v repo=<owner/name> -v since=<ISO>`.

#### Readers behind the writers

An image that lags the writers skips an event whose type or version `factory-event-shapes.json` does not
list as current, and counts it, instead of failing the read. See what was skipped with
`fabriek-factory-state --format json | jq .skipped_events` (`derived: true` means the `factory.issue_state` view reads
that type, so a state may be stale), and
`fabriek-evaluate --source new --format json | jq '.sources[] | select(.kind == "new-events-skipped")'`
(`path` is `<type> v<N>`, `rows` the count). `heartbeat-state` prints the same as `skipped_events`. The loop's reaction is in "Readers behind the loop".

### Scope

Every report says which scope each source covers, in `window.scope` (one `Scope:` line under
`window` in markdown):

- `events`: `workspace` for the local event log, `fleet` when `--events` is given (a
  `factory.events` export is expected there).
- `transcripts`: always `workspace`.

The tool finds the transcripts of this checkout from the git toplevel of the directory it runs in,
its `<toplevel>--*` worktree folders, and any `--projects-dir`. It makes no network call.

### Token and wake definitions

- **Turn**: one distinct `requestId` among a transcript's assistant lines, with the last usage seen
  for that `requestId` (never summed per line, as one model response is streamed as several lines).
  Lines outside the window are dropped by `timestamp`. The same rule as mealplanning's
  `analyze-agent-run.ts`.
- **Tokens**: input, output, cache_read and cache_creation tokens, reported separately; a "wake's
  tokens" is the sum of the four over its turns.
- **Regime**: a turn's regime comes from its session's events, see "Regimes" above; the `unknown` rule and the
  attribution apply to every spend row.
- **Role**: the main session is `orchestrator`; a sub-agent's role is its `agent-<id>.meta.json`
  `agentType`, else `unknown`.
- **Wake**: a user line carrying a `<task-notification>`, a `scheduled_task_fire` system line, or
  an owner prompt, in the main session. Kind: `monitor-event`, `monitor-timeout` (a Monitor that
  ended or a task stopped), `agent-done`, `bash-done`, `cron` or `owner`, from the notification
  summary. The wake's turns are those until the next wake.
- **Idle wake**: a non-owner wake with at least one turn and no action call. Action calls are
  `Agent`, `Edit`, `Write`, or a `Bash` call matching `gh (issue|pr) (create|comment|edit|merge|close|ready)`,
  `gh workflow run`, `git (commit|push|rebase)`, `axi (run|respond|abort)` or
  `fabriek-(claim|merge|event|fix-linkage)`.
- **Re-arm**: an idle wake whose only calls relaunch a Monitor or a background `Bash` (calls to
  `ToolSearch` and `TaskStop` alongside are ignored). Counted within idle wakes.
- **Stale wake**: a notification for a task id that already notified `completed`, or whose text
  names an issue (`#N`) or a run id whose `merged` event is earlier than the wake.
- **Repeated check**: an identical, whitespace-normalised `Bash` command repeated within 10 minutes
  with no action call in between. Its tokens are those of the turns containing a repeat.

The 10-minute window and the action list are constants in the script; tune them after real use.
Idle, re-arm and stale wakes overlap (a re-arm is idle, a stale wake can be idle).

### Startup schema migrates

`factory-db-migrate` (run by `dev-init` before the loop starts, cbundy/dev-system#888) writes one
`loop_entry` per run that found the migrator secret: a `task` with key `task:migrate:<to_version>`,
wake `migrate`, status `done`, `failed` or `timed-out`, and the payload fields `database`,
`from_version`, `to_version`, `duration_ms`, `outcome` (`migrated`, `current`, `failed`,
`timed-out`) and `error`. They are not columns of `factory.event_log`, so the query reads
`factory.event_store.data`. It answers when each database moved to each version, how long a migrate
takes, how often it fails, and how long a database sat behind the newest image: the first attempt,
the first success, the failed attempts and the time between them, per `database` and `to_version`.
Take the time a migrate takes (p50, p95) in code from `duration_ms`. A join with
`factory.schema_migrations.applied_at` (a query against that one database) confirms when the version landed. While a status is
`failed` or `timed-out` the loop stays in observe and tells the owner once (`TELL schema-behind`).

```sql
SELECT s.data->>'database' AS database, (s.data->>'to_version')::int AS to_version,
  min(l.ts) AS first_attempt,
  min(l.ts) FILTER (WHERE s.data->>'outcome' IN ('migrated', 'current')) AS first_done,
  count(*) FILTER (WHERE s.data->>'outcome' IN ('failed', 'timed-out')) AS failed_attempts,
  round(extract(epoch FROM
    min(l.ts) FILTER (WHERE s.data->>'outcome' IN ('migrated', 'current')) - min(l.ts)) / 60) AS minutes_behind
FROM factory.event_log l
JOIN factory.event_store s ON s.event_id = l.event_id
WHERE l.type = 'loop_entry' AND l.kind = 'task' AND s.data->>'wake' = 'migrate'
GROUP BY 1, 2
ORDER BY first_attempt DESC;
```
