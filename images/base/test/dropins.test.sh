#!/bin/bash
# shellcheck disable=SC2016,SC2034,SC2317,SC2329
# SC2016: the drop-in fixtures are written with literal $ on purpose. SC2034, SC2317 and SC2329:
# the variables and functions set up here are used by the code sourced from the fixtures.
#
# Plain-shell test for the drop-in points an image built on this one uses: persist.sh's
# persist-dirs.d (extra persistence directories), dev-init's run_init_dropins (init.d) and
# dev-doctor's doctor.d loop. The functions are cut out of the scripts and run against
# fixture directories. No container, no network.
[ -n "${BASH_VERSION:-}" ] || exec bash "$0" "$@"
set -eu

SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
BASE="$SCRIPT_DIR/.."

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# 1. persist-dirs.d: the list first, then each drop-in file in name order; a line's variable
#    relocates its directory when it is set; blank and comment lines are skipped.
list="$tmp/persist-dirs"
printf '%s\n' /persist/claude /persist/dev-restart-self > "$list"
dirs() (
  unset CLAUDE_CONFIG_DIR CLAUDE_SECURESTORAGE_CONFIG_DIR DEV_RESTART_SELF_DIR THING_DIR
  DEV_PERSIST_LIST="$list"
  # shellcheck source=../persist.sh
  . "$BASE/persist.sh"
  "$@"
)
[ "$(dirs persist_dirs | paste -sd,)" = /persist/claude,/persist/dev-restart-self ] || fail "1: no persist-dirs.d: $(dirs persist_dirs | paste -sd,)"
mkdir "$list.d"
printf '%s\n' '# a comment' '' '/persist/thing THING_DIR' '/persist/plain' > "$list.d/20-b"
printf '%s\n' '/persist/first' > "$list.d/10-a"
[ "$(dirs persist_dirs | paste -sd,)" = /persist/claude,/persist/dev-restart-self,/persist/first,/persist/thing,/persist/plain ] \
  || fail "1: with persist-dirs.d: $(dirs persist_dirs | paste -sd,)"
[ "$(dirs persist_dirs --volume | paste -sd,)" = /persist/claude,/persist/first,/persist/thing,/persist/plain ] \
  || fail "1: --volume: $(dirs persist_dirs --volume | paste -sd,)"
moved() { THING_DIR=/elsewhere/thing persist_dirs ""; }
[ "$(dirs moved | paste -sd,)" = /persist/claude,/persist/dev-restart-self,/persist/first,/elsewhere/thing,/persist/plain ] \
  || fail "1: a relocated directory: $(dirs moved | paste -sd,)"
printf '%s\n' '/persist/odd not-a-name' > "$list.d/30-c"
dirs persist_dirs | grep -qxF /persist/odd || fail "1: a second word that is no variable name must leave the directory as it is"

# 2. init.d: every readable *.sh runs, in name order, with dev-init's log and DEV_SYSTEM_SHARE; one
#    that exits non-zero is reported and stops neither the next one nor dev-init; what a drop-in
#    sets does not leak into dev-init.
funcs="$tmp/funcs.sh"
sed -n '/^run_init_dropins() {/,/^}/p' "$BASE/dev-init" > "$funcs"
[ "$(grep -c '^run_init_dropins() {' "$funcs")" = 1 ] || fail "2: run_init_dropins not found in dev-init"
share="$tmp/share"
mkdir -p "$share/init.d"
printf '%s\n' 'log "one in $DEV_SYSTEM_SHARE"' 'leaked=yes' 'exit 3' > "$share/init.d/10-one.sh"
printf '%s\n' 'log "two"' > "$share/init.d/20-two.sh"
printf '%s\n' 'log "not a drop-in"' > "$share/init.d/30-three.txt"
out=$(
  set -u
  log() { echo "dev-init: $*"; }
  DEV_SYSTEM_SHARE="$share"
  # shellcheck source=/dev/null
  . "$funcs"
  rc=0
  run_init_dropins || rc=$?
  echo "leaked=${leaked:-no} rc=$rc"
)
want="dev-init: one in $share
dev-init: WARNING: start-up drop-in $share/init.d/10-one.sh exited 3 - carrying on
dev-init: two
leaked=no rc=0"
[ "$out" = "$want" ] || fail "2: init.d run: $out"
out=$(
  log() { echo "dev-init: $*"; }
  DEV_SYSTEM_SHARE="$tmp/none"
  # shellcheck source=/dev/null
  . "$funcs"
  rc=0
  run_init_dropins || rc=$?
  echo "rc=$rc"
)
[ "$out" = "rc=0" ] || fail "2: no init.d directory: $out"

# 3. doctor.d: every readable *.sh is sourced in dev-doctor's own shell, in name order, so its fail
#    counts and it sees workspace and av_rc.
loop="$tmp/loop.sh"
sed -n '/^for doctor_dropin in /,/^unset doctor_dropin$/p' "$BASE/dev-doctor" > "$loop"
[ "$(grep -c '^unset doctor_dropin$' "$loop")" = 1 ] || fail "3: the doctor.d loop not found in dev-doctor"
mkdir -p "$share/doctor.d"
printf '%s\n' 'info "one sees $workspace and $av_rc"' 'fail "one failed" "fix one"' > "$share/doctor.d/10-one.sh"
printf '%s\n' 'ok "two"' > "$share/doctor.d/20-two.sh"
out=$(
  set -u
  FAILURES=0
  ok() { echo "OK $1"; }
  info() { echo "INFO $1"; }
  fail() { echo "FAIL $1 / $2"; FAILURES=$((FAILURES + 1)); }
  DEV_SYSTEM_SHARE="$share" workspace=/ws av_rc=1
  # shellcheck source=/dev/null
  . "$loop"
  echo "failures=$FAILURES dropin=${doctor_dropin:-unset}"
)
want="INFO one sees /ws and 1
FAIL one failed / fix one
OK two
failures=1 dropin=unset"
[ "$out" = "$want" ] || fail "3: doctor.d run: $out"

# 4. The scripts call them where the drop-ins belong, and the factory's steps and checks are in
#    its drop-ins, not in dev-init or dev-doctor.
grep -qx 'run_init_dropins' "$BASE/dev-init" || fail "4: dev-init never calls run_init_dropins"
for name in start_heartbeat start_factory_event_push run_factory_db_migrate; do
  ! grep -q "$name" "$BASE/dev-init" || fail "4: $name is still in dev-init"
  grep -qx "$name" "$BASE/init.d/50-fabriek.sh" || fail "4: $name is not called in init.d/50-fabriek.sh"
done
for text in 'factory-db.sh' 'trusted-authors.sh' 'treehouse is on PATH' 'heartbeat is not running'; do
  ! grep -qF -- "$text" "$BASE/dev-doctor" || fail "4: '$text' is still in dev-doctor"
  grep -qF -- "$text" "$BASE/doctor.d/50-fabriek.sh" || fail "4: '$text' is not in doctor.d/50-fabriek.sh"
done

echo "dropins.test.sh: all checks passed"
