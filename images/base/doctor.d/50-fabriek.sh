# shellcheck shell=bash
# shellcheck disable=SC2154 # workspace and av_rc are dev-doctor's
#
# doctor.d/50-fabriek.sh: the factory's health checks. A dev-doctor drop-in: dev-doctor
# sources it after its own agentsview and transcript checks. It reports through
# dev-doctor's ok, warn, info and fail, reads its $workspace and $av_rc (0 when an
# agentsview PostgreSQL URL is configured) and DEV_SYSTEM_SHARE, and never exits.
#
# In order: treehouse, the factory database, evidence storage and UI capture, the two
# factory event logs, the worker heartbeat, the trusted GitHub authors.

if command -v treehouse >/dev/null 2>&1; then
  ok "treehouse is on PATH"
else
  fail "treehouse is not on PATH" "the image is broken - pull a fresh ghcr.io/cbundy/dev-system/base"
fi

# Factory database (cbundy/dev-system#647): per role, the secret and the database behind it.
# The check logic is factory_db_check in factory-db.sh; this only maps its result onto the
# report. Not configured is a WARN while nothing uses the database.
# shellcheck source=../factory-db.sh
. "$DEV_SYSTEM_SHARE/factory-db.sh"
for fdb_role in writer reader; do
  fdb_rc=0
  fdb_out=$(factory_db_check "$fdb_role") || fdb_rc=$?
  fdb_msg=$(printf '%s\n' "$fdb_out" | sed -n '1s/^[A-Z]* *//p')
  fdb_fix=$(printf '%s\n' "$fdb_out" | sed -n '2s/^fix: //p')
  case "$fdb_rc" in
    0) ok "$fdb_msg" ;;
    1) warn "$fdb_msg" "$fdb_fix" ;;
    *) fail "$fdb_msg" "$fdb_fix" ;;
  esac
done
unset fdb_role fdb_rc fdb_out fdb_msg fdb_fix

# Evidence storage (cbundy/dev-system#914): the workspace repo's container and SAS pair, checked
# by fabriek-evidence-upload --check in the checkout. Not configured is a WARN; a setup that
# is wrong (an account SAS, a wrong scope, a missing file) is a FAIL with the tool's message.
if [ -f "$workspace/.callum-dev/evidence-off" ]; then
  info "evidence collection is off for this repo (.callum-dev/evidence-off)"
elif command -v fabriek-evidence-upload >/dev/null 2>&1 \
  && git -C "$workspace" remote get-url origin >/dev/null 2>&1; then
  evs_rc=0
  evs_out=$(cd "$workspace" && fabriek-evidence-upload --check 2>&1) || evs_rc=$?
  evs_msg=$(printf '%s\n' "$evs_out" | sed -n -e '1s/^fabriek-evidence-upload: //p' -e '1s/^callum-flow-evidence-upload: //p')
  case "$evs_rc" in
    0) ok "evidence storage: ${evs_msg#OK }" ;;
    78) warn "evidence storage is not configured for this repo" \
      "see docs/evidence-storage.md (${evs_msg})" ;;
    *) fail "evidence storage: $evs_msg" "see docs/evidence-storage.md" ;;
  esac
  unset evs_rc evs_out evs_msg
  # UI capture policy (same rules and wording as `callum-dev check`): a repo that runs the
  # factory loop and needs UI evidence sets uiCapture in .claude/factory-loop.json.
  uic_file="$workspace/.claude/factory-loop.json"
  if [ -f "$uic_file" ]; then
    uic_claude=$(tr '\n' ' ' <"$workspace/CLAUDE.md" 2>/dev/null |
      sed -n 's/.*e2e visual verification tooling (\([^)]*\)).*/\1/p' |
      sed 's/^ *//; s/ *$//' | tr '[:upper:]' '[:lower:]')
    if [ "$uic_claude" = "n/a - no ui" ]; then
      info "UI capture: not required (CLAUDE.md says n/a - no UI)"
    else
      uic_fix="set \"uiCapture\" in .claude/factory-loop.json to the repo's capture command, or to \"none\" when the repo has no capture tooling; or, to turn evidence collection off completely, create .callum-dev/evidence-off"
      if ! jq -e . "$uic_file" >/dev/null 2>&1; then
        fail "UI capture: .claude/factory-loop.json is not valid JSON" "$uic_fix"
      else
        uic_type=$(jq -r '.uiCapture | type' "$uic_file")
        uic_val=$(jq -r '.uiCapture | strings' "$uic_file")
        uic_trim=$(printf '%s' "$uic_val" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
        if [ "$uic_type" = "null" ]; then
          fail "UI capture: \"uiCapture\" is not set in .claude/factory-loop.json" "$uic_fix"
        elif [ "$uic_type" != "string" ] || [ -z "$uic_trim" ]; then
          fail "UI capture: \"uiCapture\" in .claude/factory-loop.json is not a non-empty string" "$uic_fix"
        else
          uic_npm=$(printf '%s' "$uic_trim" | sed -n 's/^npm run \([^[:space:]]\{1,\}\).*/\1/p')
          if [ -n "$uic_npm" ] &&
            ! jq -e --arg n "$uic_npm" '.scripts[$n] | strings' "$workspace/package.json" >/dev/null 2>&1; then
            fail "UI capture: \"uiCapture\" runs npm script \"$uic_npm\", which package.json does not define" "$uic_fix"
          else
            ok "UI capture: $uic_trim"
          fi
        fi
      fi
    fi
  fi
  unset uic_file uic_claude uic_fix uic_type uic_val uic_trim uic_npm
else
  info "evidence storage: no workspace checkout with an origin remote, not checked"
fi

# The old factory event log (cbundy/dev-system#218): when it was last written and last
# pushed, and how many lines still wait. Information only, and history: fabriek-event
# writes no new lines to it (cbundy/dev-system#1143) and dev-init no longer starts its push
# loop, so a count that waits does not mean anything is wrong. The one failure here is a
# configured database with no psql to push the new log with.
ev_dir="${CALLUM_EVENTS_DIR:-/persist/events}"
ev_lines=0
ev_pushed=0
ev_waiting=0
ev_last_written=0
ev_last_pushed=0
for ev_f in "$ev_dir"/*.jsonl; do
  [ -f "$ev_f" ] || continue
  ev_n=$(wc -l < "$ev_f" | tr -d ' ')
  ev_p=$(cat "$ev_dir/.pushed/$(basename "$ev_f")" 2>/dev/null || echo 0)
  case "$ev_p" in '' | *[!0-9]*) ev_p=0 ;; esac
  ev_lines=$((ev_lines + ev_n))
  ev_pushed=$((ev_pushed + ev_p))
  if [ "$ev_p" -gt "$ev_n" ]; then
    warn "event log $ev_f has $ev_n lines but $ev_p were pushed - the file was replaced under the push loop" \
      "nothing to do: event-push-loop pushes it again from the start (rows with an event_id dedup)"
  else
    ev_waiting=$((ev_waiting + ev_n - ev_p))
  fi
  ev_m=$(stat -c %Y "$ev_f" 2>/dev/null || echo 0)
  [ "$ev_m" -le "$ev_last_written" ] || ev_last_written=$ev_m
  ev_m=$(stat -c %Y "$ev_dir/.pushed/$(basename "$ev_f")" 2>/dev/null || echo 0)
  [ "$ev_m" -le "$ev_last_pushed" ] || ev_last_pushed=$ev_m
done
ev_when() { if [ "$1" -gt 0 ]; then date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ; else echo never; fi; }
info "old factory event log (gets no new lines): $ev_lines recorded (last written $(ev_when "$ev_last_written")), $ev_pushed pushed (last pushed $(ev_when "$ev_last_pushed")), $ev_waiting waiting"
if [ "$av_rc" -eq 0 ]; then
  if ! command -v psql >/dev/null 2>&1; then
    fail "psql is not on PATH, so factory events cannot be pushed" "the image is broken - pull a fresh ghcr.io/cbundy/dev-system/base"
  fi
fi

# Factory event log, new format (cbundy/dev-system#740): the same counts over
# factory/*.jsonl, with the lines the database refused (factory/.refused/) set aside.
nl_dir="$ev_dir/factory"
nl_lines=0
nl_pushed=0
nl_waiting=0
nl_refused=0
nl_last_written=0
nl_last_pushed=0
for nl_f in "$nl_dir"/*.jsonl; do
  [ -f "$nl_f" ] || continue
  nl_b=$(basename "$nl_f")
  nl_n=$(wc -l < "$nl_f" | tr -d ' ')
  nl_p=$(cat "$nl_dir/.pushed/$nl_b" 2>/dev/null || echo 0)
  case "$nl_p" in '' | *[!0-9]*) nl_p=0 ;; esac
  nl_lines=$((nl_lines + nl_n))
  nl_pushed=$((nl_pushed + nl_p))
  if [ "$nl_p" -gt "$nl_n" ]; then
    warn "event log $nl_f has $nl_n lines but $nl_p were pushed - the file was replaced under the push loop" \
      "nothing to do: factory-event-push-loop pushes it again from the start (rows with an event_id dedup)"
  else
    nl_waiting=$((nl_waiting + nl_n - nl_p))
  fi
  if [ -s "$nl_dir/.refused/$nl_b" ]; then
    nl_r=$(wc -l < "$nl_dir/.refused/$nl_b" | tr -d ' ')
    nl_refused=$((nl_refused + nl_r))
    warn "$nl_r line(s) of $nl_f were refused by the database and set aside in $nl_dir/.refused/$nl_b" \
      "read $nl_dir/.refused/$nl_b (line, error, text); the lines stay set aside"
  fi
  nl_m=$(stat -c %Y "$nl_f" 2>/dev/null || echo 0)
  [ "$nl_m" -le "$nl_last_written" ] || nl_last_written=$nl_m
  nl_m=$(stat -c %Y "$nl_dir/.pushed/$nl_b" 2>/dev/null || echo 0)
  [ "$nl_m" -le "$nl_last_pushed" ] || nl_last_pushed=$nl_m
done
info "factory events (new log): $nl_lines recorded (last written $(ev_when "$nl_last_written")), $nl_pushed pushed (last pushed $(ev_when "$nl_last_pushed")), $nl_waiting waiting, $nl_refused set aside"
if factory_db_url writer >/dev/null 2>&1 && flock -n /tmp/dev-factory-event-push.lock true 2>/dev/null; then
  fail "factory event push (new log) is not running" "run: dev-init (log: /tmp/dev-factory-event-push.log)"
fi

# Worker heartbeat (cbundy/dev-system#339): when the last beat was written and
# the state it reported. A configured URL (either database) whose loop is not running is a failure.
hb_state=/tmp/dev-heartbeat.state
hb_last=$(sed -n 's/^last_beat=//p' "$hb_state" 2>/dev/null | sed -n 1p)
hb_st=$(sed -n 's/^state=//p' "$hb_state" 2>/dev/null | sed -n 1p)
case "$hb_last" in '' | *[!0-9]*) hb_when=never ;; *) hb_when=$(date -u -d "@$hb_last" +%Y-%m-%dT%H:%M:%SZ) ;; esac
info "worker heartbeat: last beat $hb_when, state ${hb_st:-unknown}"
if { [ "$av_rc" -eq 0 ] || factory_db_url writer >/dev/null 2>&1; } && flock -n /tmp/dev-heartbeat.lock true 2>/dev/null; then
  fail "heartbeat is not running" "run: dev-init (log: /tmp/dev-heartbeat.log)"
fi

unset ev_dir ev_lines ev_pushed ev_last_written ev_last_pushed ev_f ev_m

# The trusted GitHub authors (cbundy/dev-system#307): fabriek-issue-read fails
# closed without them, and once the factory reads through it, so does every agent.
# The image bakes no list - the Coder template and the desktop devcontainer
# templates provision FABRIEK_TRUSTED_AUTHORS (or the older CALLUM_FLOW_TRUSTED_AUTHORS) - so a missing or malformed value
# is a FAIL here, before anything enforces it.
# shellcheck source=../fabriek-env.sh
. "$DEV_SYSTEM_SHARE/fabriek-env.sh"
# shellcheck source=../trusted-authors.sh
. "$DEV_SYSTEM_SHARE/trusted-authors.sh"
if ta_msg=$(trusted_authors_check); then
  if gh_token_mode; then
    # Token mode (cbundy/dev-system#728): the token account joins the variable's entries.
    ta_list=$(trusted_authors_effective)
    ok "trusted authors (token mode): $ta_list ($(printf '%s\n' "$ta_list" | tr ',' '\n' | wc -l | tr -d ' ') trusted author(s))"
    unset ta_list
  else
    ok "FABRIEK_TRUSTED_AUTHORS is set ($(printf '%s\n' "$FABRIEK_TRUSTED_AUTHORS" | tr ',' '\n' | wc -l | tr -d ' ') trusted author(s))"
  fi
else
  fail "$ta_msg" \
    "Coder: set trusted_authors = \"<login>:<numeric id>\" (e.g. cbundy:13131067) in coder/dev-system/terraform.tfvars and push both templates, then restart the workspace; desktop: export CALLUM_FLOW_TRUSTED_AUTHORS=<login>:<numeric id> on the host (the synced devcontainer.json forwards it) and rebuild the container; look an id up with: gh api users/<login> --jq .id"
fi
unset ta_msg
