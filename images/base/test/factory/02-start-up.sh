# shellcheck shell=bash
# shellcheck disable=SC2016,SC2154
#
# The factory's start-up steps (init.d/50-fabriek.sh) and its default plugin.
# Sourced by test.sh after cbundy/agent-stack's lib.sh, which provides IMAGE, RUN_ID, SECRET,
# check, in_image and the rest; never run directly.

echo "== factory 2. start-up and default plugin"
# A volume that predates the factory's directory (cbundy/dev-system#269): /persist is root-owned
# 0755 and holds only the base's tool dirs, so node cannot mkdir /persist/events. Docker copies the
# image's /persist into an EMPTY volume only, so the seed makes it non-empty first, then drops the
# directory and hands /persist to root - what a workspace from before the factory event log has.
# dev-init, reading the factory's persist-dirs.d entry, must create it, and fabriek-event then
# records into it. The mechanism itself is cbundy/agent-stack's and is tested there.
oldvol=$(docker volume create --label "$RUN_ID")
docker run --rm --user root -v "$oldvol:/persist" "$IMAGE" bash -c '
  rm -rf /persist/events
  for t in claude codex gh agentsview; do touch /persist/$t/.seed; done
  chown root:root /persist && chmod 0755 /persist'
check "dev-init creates /persist/events as 1000:1000 0700 on a volume that predates it, fabriek-event records into it, and a second run is quiet" in_image '
  out=$( { dev-init; echo "rc=$?"; } 2>&1 ); echo "$out"
  echo "$out" | grep -qx "rc=0" || exit 1
  [ "$(stat -c %u:%g:%a /persist/events)" = 1000:1000:700 ] || { echo "/persist/events: $(stat -c %u:%g:%a /persist/events)"; exit 1; }
  fabriek-event ready --issue 1 --repo a/b 2>&1 | tee /tmp/ev.out
  ! grep -q "event not recorded" /tmp/ev.out && [ "$(cat /persist/events/factory/*.jsonl | wc -l)" = 1 ] || exit 1
  out2=$( { dev-init; echo "rc=$?"; } 2>&1 ); echo "$out2"
  echo "$out2" | grep -qx "rc=0" && ! echo "$out2" | grep -q "dev-init: WARNING: /persist"' \
  -v "$oldvol:/persist" --entrypoint ""
# The worker heartbeat (#466): with a URL configured dev-init starts heartbeat-loop, which holds its lock and
# writes its pidfile even when the database is unreachable (the beat just fails and retries).
check "dev-init starts the heartbeat loop when a URL is configured: its lock is held and its pidfile is written" in_image '
  out=$(dev-init 2>&1); echo "$out"
  echo "$out" | grep -qF "dev-init: started worker heartbeat (log: /tmp/dev-heartbeat.log)" || exit 1
  for _ in $(seq 1 20); do [ -s /tmp/dev-heartbeat.pid ] && break; sleep 0.5; done
  ! flock -n /tmp/dev-heartbeat.lock true && [ -s /tmp/dev-heartbeat.pid ] && kill -0 "$(cat /tmp/dev-heartbeat.pid)"' \
  -e AGENTSVIEW_PG_URL=postgres://u:p@no-such-host.invalid/db --entrypoint ""
check "dev-init starts no heartbeat loop without a URL" in_image '
  dev-init >/dev/null 2>&1; flock -n /tmp/dev-heartbeat.lock true && [ ! -e /tmp/dev-heartbeat.pid ]' --entrypoint ""
# The old event-push-loop is gone from dev-init (#1143): fabriek-event writes no old log lines.
check "dev-init starts no event-push-loop even with a database URL configured" in_image '
  out=$(dev-init 2>&1); echo "$out"
  ! echo "$out" | grep -qF "started factory event push (log:" && flock -n /tmp/dev-event-push.lock true &&
  [ ! -e /tmp/dev-event-push.log ]' \
  -e AGENTSVIEW_PG_URL=postgres://u:p@no-such-host.invalid/db --entrypoint ""
# The new factory event log push (#740): a writer URL (a closed port is enough) starts factory-event-push-loop.
check "dev-init starts the factory event push loop when FACTORY_DB_WRITER_URL is set: its lock is held" in_image '
  out=$(dev-init 2>&1); echo "$out"
  echo "$out" | grep -qF "dev-init: started factory event push (new log) (log: /tmp/dev-factory-event-push.log)" || exit 1
  ! flock -n /tmp/dev-factory-event-push.lock true' \
  -e FACTORY_DB_WRITER_URL=postgres://w:p@127.0.0.1:1/db --entrypoint ""
check "dev-init starts no factory event push loop without a writer URL" in_image '
  out=$(env -u FACTORY_DB_WRITER_URL dev-init 2>&1); echo "$out"
  ! echo "$out" | grep -q "factory event push (new log)" && flock -n /tmp/dev-factory-event-push.lock true' --entrypoint ""
check "the factory's start-up, health check and stop drop-ins are installed" in_image '
  s=/usr/local/share/dev-system
  test -r $s/init.d/50-fabriek.sh && test -r $s/doctor.d/50-fabriek.sh && test -x $s/stop.d/50-fabriek' --entrypoint ""
check "the image's default Claude plugins are fabriek from cbundy/dev-system, and plugins.sh is baked in" bash -c "
  docker image inspect -f '{{json .Config.Env}}' '$IMAGE' | jq -e 'any(.[]; test(\"^DEV_DEFAULT_PLUGINS=fabriek@callum=cbundy/dev-system#v[0-9][^ ]*$\"))' &&
  docker run --rm --entrypoint '' '$IMAGE' test -f /usr/local/share/dev-system/plugins.sh"
# The one real install (the network, GitHub and the real claude CLI, no
# login): a workspace with every setting at its default and no repo comes up
# with the fabriek skills installed and enabled - under callum-flow@callum while
# the image's pinned release predates the rename (plugins.sh falls back to the old name),
# and never both. command docker keeps the image's DEV_DEFAULT_PLUGINS.
check "a fresh workspace with no repo gets the real fabriek plugin and its skills" command docker run --rm \
  --entrypoint "" "$IMAGE" bash -c '
  out=$(dev-init 2>&1); rc=$?; echo "$out" | grep -A1 -i plugin
  list=$(cd / && claude plugin list --json); echo "$list"
  [ $rc = 0 ] &&
  [ "$(echo "$list" | jq "[.[] | select(.id == \"fabriek@callum\" or .id == \"callum-flow@callum\")] | length")" = 1 ] &&
  id=$(echo "$list" | jq -r ".[] | select((.id == \"fabriek@callum\" or .id == \"callum-flow@callum\") and .enabled == true) | .id") && [ -n "$id" ] &&
  echo "$out" | grep -qE "^dev-init: installed Claude plugin $id( \(|$)" &&
  skills=$(ls "$(echo "$list" | jq -r ".[] | select(.id == \"$id\") | .installPath")/skills") && echo "$skills" &&
  for s in onboard update-dev; do echo "$skills" | grep -qxF "$s" || exit 1; done &&
  echo "$out" | grep -qxF "dev-doctor: OK   default Claude plugins are installed: fabriek@callum"'
