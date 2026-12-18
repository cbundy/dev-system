# shellcheck shell=bash
#
# init.d/50-fabriek.sh: the factory's start-up steps. A dev-init drop-in: dev-init
# sources it (run_init_dropins, in a subshell) once the repo is cloned and the
# agentsview and transcript pushes have started. It uses dev-init's log and
# DEV_SYSTEM_SHARE, and is never run on its own.
#
# In order: bring the factory database's schema up to this image's version, start the
# factory event push, start the worker heartbeat.

# Held by the running loops; container-local on purpose. The factory's dev-doctor
# checks (doctor.d/50-fabriek.sh) read the same paths.
FACTORY_EVENT_PUSH_LOCK=/tmp/dev-factory-event-push.lock
FACTORY_EVENT_PUSH_LOG=/tmp/dev-factory-event-push.log
HEARTBEAT_LOCK=/tmp/dev-heartbeat.lock
HEARTBEAT_LOG=/tmp/dev-heartbeat.log

# run_factory_db_migrate: bring the factory database's schema up to this image's version before
# the loop starts (cbundy/dev-system#888). factory-db-migrate does nothing without the migrator's
# secret, bounds itself (DEV_FACTORY_DB_MIGRATE_TIMEOUT, default 120s), records its outcome in
# ${DEV_FACTORY_DB_MIGRATE_STATUS:-/tmp/dev-factory-db-migrate.json}, which the loop's schema rail
# reads, and always exits 0 here. An image without the command is skipped.
run_factory_db_migrate() {
  local out line
  if ! command -v factory-db-migrate > /dev/null 2>&1; then
    log "factory-db-migrate is not in this image, skipping the schema migrate"
    return 0
  fi
  out=$(factory-db-migrate 2>&1) || log "WARNING: factory-db-migrate exited $?"
  while IFS= read -r line; do
    [ -z "$line" ] || log "$line"
  done <<< "$out"
}

# 8b. The factory event log push (cbundy/dev-system#740): with the writer
#      secret of the factory database, keep factory-event-push-loop running so
#      the lines callum-flow-event appends to <events dir>/factory reach
#      factory.event_store. The old event-push-loop is no longer started: callum-flow-event
#      writes no old log lines (cbundy/dev-system#1143), so factory.events gets no new rows.
start_factory_event_push() {
  local rc=0
  # shellcheck source=../factory-db.sh
  . "$DEV_SYSTEM_SHARE/factory-db.sh"
  factory_db_url writer >/dev/null || rc=$?
  case "$rc" in
    0) ;;
    1) return 0 ;;
    *) log "WARNING: $(factory_db_url_file writer) is empty or not readable - factory event push (new log) not started."; return 0 ;;
  esac
  command -v psql >/dev/null 2>&1 || { log "WARNING: psql is not on PATH - factory event push (new log) not started. This image is older than the base image that ships postgresql-client: rebuild the container (dev-restart-self, or Rebuild Container); do not install it by hand."; return 0; }
  [ -w "${CALLUM_EVENTS_DIR:-/persist/events}" ] || { log "WARNING: ${CALLUM_EVENTS_DIR:-/persist/events} is not writable - factory event push (new log) not started."; return 0; }
  flock -n "$FACTORY_EVENT_PUSH_LOCK" true 2>/dev/null || return 0
  : > "$FACTORY_EVENT_PUSH_LOG"
  setsid nohup flock -n "$FACTORY_EVENT_PUSH_LOCK" "$DEV_SYSTEM_SHARE/factory-event-push-loop" \
    >> "$FACTORY_EVENT_PUSH_LOG" 2>&1 < /dev/null &
  log "started factory event push (new log) (log: $FACTORY_EVENT_PUSH_LOG)"
}

# 8d. The worker heartbeat (cbundy/dev-system#339): with either the agentsview
#     PostgreSQL URL or the factory database writer URL, keep heartbeat-loop
#     running so this device's factory.workers row (in each configured database)
#     says it is alive, what it runs and whether it is busy.
start_heartbeat() {
  # shellcheck source=../factory-db.sh
  . "$DEV_SYSTEM_SHARE/factory-db.sh"
  # off, or unreadable counts as not configured (steps 8 and 8c already warned)
  if ! agentsview_pg_url >/dev/null 2>&1 && ! factory_db_url writer >/dev/null 2>&1; then return 0; fi
  command -v psql >/dev/null 2>&1 || { log "WARNING: psql is not on PATH - worker heartbeat not started. This image is older than the base image that ships postgresql-client: rebuild the container (dev-restart-self, or Rebuild Container); do not install it by hand."; return 0; }
  flock -n "$HEARTBEAT_LOCK" true 2>/dev/null || return 0
  : > "$HEARTBEAT_LOG"
  setsid nohup flock -n "$HEARTBEAT_LOCK" "$DEV_SYSTEM_SHARE/heartbeat-loop" \
    >> "$HEARTBEAT_LOG" 2>&1 < /dev/null &
  log "started worker heartbeat (log: $HEARTBEAT_LOG)"
}

run_factory_db_migrate
start_factory_event_push
start_heartbeat
