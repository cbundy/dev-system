# shellcheck shell=bash
# shellcheck disable=SC2016,SC2154
#
# The factory's health checks (doctor.d/50-fabriek.sh).
# Sourced by test.sh after cbundy/agent-stack's lib.sh, which provides IMAGE, RUN_ID, SECRET,
# check, in_image and the rest; never run directly.

echo "== factory 3. dev-doctor"
check "dev-doctor WARNs, naming both files and docs/factory-db.md, when no factory database secret is set, and factory-db.sh is installed" in_image '
  test -f /usr/local/share/dev-system/factory-db.sh
  out=$(env -u FACTORY_DB_WRITER_URL -u FACTORY_DB_READER_URL -u AGENTSVIEW_PG_URL dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "WARN factory database (writer) is not configured.*factory-db-writer-url" &&
  echo "$out" | grep -q "WARN factory database (reader) is not configured" &&
  echo "$out" | grep -q "fix: put the writer URL in .*factory-db-writer-url.*factory-db-reader-url.*docs/factory-db.md" &&
  ! echo "$out" | grep -q "FAIL factory database"' --entrypoint ""
check "dev-doctor WARNs, naming docs/evidence-storage.md, when evidence storage is not configured" in_image '
  d=$(mktemp -d); git init -q "$d"; git -C "$d" remote add origin https://github.com/o/r.git
  out=$(cd "$d" && env -u ARTIFACT_SAS DEV_WORKSPACE=$d DEV_SECRETS_DIR=$(mktemp -d) DEV_WORKSPACE_SECRETS_DIR=$(mktemp -d) dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "WARN evidence storage is not configured" &&
  echo "$out" | grep -q "fix: see docs/evidence-storage.md" &&
  ! echo "$out" | grep -q "FAIL evidence storage"' --entrypoint ""
check "dev-doctor strips the fabriek- and the callum-flow- prefix from the evidence upload message" in_image '
  d=$(mktemp -d); git init -q "$d"; git -C "$d" remote add origin https://github.com/o/r.git
  s=$(mktemp -d)
  run_dd() { (cd "$d" && env PATH=$s:$PATH DEV_WORKSPACE=$d DEV_SECRETS_DIR=$(mktemp -d) DEV_WORKSPACE_SECRETS_DIR=$(mktemp -d) dev-doctor --warn-only 2>&1); }
  for p in fabriek callum-flow; do
    printf "#!/bin/sh\necho \"$p-evidence-upload: OK container o/r\"\n" > "$s/fabriek-evidence-upload"
    chmod +x "$s/fabriek-evidence-upload"
    out=$(run_dd); echo "$out"
    echo "$out" | grep -q "OK   evidence storage: container o/r" || exit 1
  done
  printf "#!/bin/sh\necho \"fabriek-evidence-upload: bad scope\"\nexit 1\n" > "$s/fabriek-evidence-upload"
  out=$(run_dd); echo "$out"
  echo "$out" | grep -q "FAIL evidence storage: bad scope"' --entrypoint ""
check "dev-doctor FAILs an unset uiCapture,naming uiCapture and the marker, and OKs none" in_image '
  d=$(mktemp -d); git init -q "$d"; git -C "$d" remote add origin https://github.com/o/r.git
  mkdir -p "$d/.claude"; echo "{}" > "$d/.claude/factory-loop.json"
  run_dd() { (cd "$d" && env -u ARTIFACT_SAS DEV_WORKSPACE=$d DEV_SECRETS_DIR=$(mktemp -d) DEV_WORKSPACE_SECRETS_DIR=$(mktemp -d) dev-doctor --warn-only 2>&1); }
  out=$(run_dd); echo "$out"
  echo "$out" | grep -q "FAIL UI capture: \"uiCapture\" is not set" &&
  echo "$out" | grep -q "fix: set \"uiCapture\".*evidence-off" || exit 1
  echo "{\"uiCapture\":\"none\"}" > "$d/.claude/factory-loop.json"
  run_dd | grep -q "OK   UI capture: none"' --entrypoint ""
check "dev-doctor prints one INFO line, and no evidence storage line, with the evidence-off marker" in_image '
  d=$(mktemp -d); git init -q "$d"; git -C "$d" remote add origin https://github.com/o/r.git
  mkdir -p "$d/.claude" "$d/.callum-dev"; echo "{}" > "$d/.claude/factory-loop.json"; : > "$d/.callum-dev/evidence-off"
  out=$(cd "$d" && env DEV_WORKSPACE=$d DEV_SECRETS_DIR=$(mktemp -d) DEV_WORKSPACE_SECRETS_DIR=$(mktemp -d) dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "INFO evidence collection is off for this repo (.callum-dev/evidence-off)" &&
  ! echo "$out" | grep -q "evidence storage" && ! echo "$out" | grep -q "UI capture"' --entrypoint ""
check "dev-doctor prints no UI capture line when the repo has no factory-loop.json" in_image '
  d=$(mktemp -d); git init -q "$d"; git -C "$d" remote add origin https://github.com/o/r.git
  out=$(cd "$d" && env DEV_WORKSPACE=$d DEV_SECRETS_DIR=$(mktemp -d) DEV_WORKSPACE_SECRETS_DIR=$(mktemp -d) dev-doctor --warn-only 2>&1); echo "$out"
  ! echo "$out" | grep -q "UI capture"' --entrypoint ""
check "github-health.sh (the heartbeat's GitHub budget probe) is installed" in_image '
  test -f /usr/local/share/dev-system/github-health.sh' --entrypoint ""
check "dev-doctor WARNs, naming the file, when an event log has fewer lines than its .pushed marker" in_image '
  d=$(mktemp -d); mkdir -p "$d/.pushed"
  printf "%s\n%s\n" a b > "$d/o__r.jsonl"; echo 5 > "$d/.pushed/o__r.jsonl"
  out=$(CALLUM_EVENTS_DIR="$d" dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "WARN event log $d/o__r.jsonl has 2 lines but 5 were pushed" &&
  echo "$out" | grep -q "INFO old factory event log (gets no new lines): 2 recorded.*, 0 waiting"' --entrypoint ""
check "dev-doctor reports the new event log's counts and WARNs, naming the file, for a set-aside line" in_image '
  d=$(mktemp -d); mkdir -p "$d/factory/.pushed" "$d/factory/.refused"
  printf "%s\n%s\n%s\n" a b c > "$d/factory/o__r.jsonl"; echo 2 > "$d/factory/.pushed/o__r.jsonl"
  echo "{}" > "$d/factory/.refused/o__r.jsonl"
  out=$(CALLUM_EVENTS_DIR="$d" dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "INFO factory events (new log): 3 recorded.*, 2 pushed.*, 1 waiting, 1 set aside" &&
  echo "$out" | grep -q "WARN 1 line(s) of $d/factory/o__r.jsonl were refused"' --entrypoint ""
check "dev-doctor raises no old-push failure with only AGENTSVIEW_PG_URL set, and FAILs when the new-log push is down" in_image '
  out=$(AGENTSVIEW_PG_URL=postgres://x@127.0.0.1:1/x dev-doctor --warn-only 2>&1); echo "$out"
  ! echo "$out" | grep -q "factory event push is not running" || exit 1
  out=$(FACTORY_DB_WRITER_URL=postgres://x@127.0.0.1:1/x dev-doctor 2>&1); echo "$out"
  echo "$out" | grep -q "FAIL factory event push (new log) is not running"' --entrypoint ""
check "dev-doctor FAILs, naming the fix, for a missing /persist/events and /persist/dev-restart-self" in_image '
  sudo -n rm -rf /persist/events /persist/dev-restart-self
  sudo -n chown root:root /persist
  out=$(dev-doctor 2>&1); echo "$out"
  for d in events dev-restart-self; do
    echo "$out" | grep -q "FAIL $d state dir /persist/$d is missing or not writable" &&
    echo "$out" | grep -qF "fix: sudo install -d -o 1000 -g 1000 -m 0700 /persist/$d" || exit 1
  done' --entrypoint ""
check "the factory image's stamp is its own, and names the default plugin's release and the agent-stack base it was built on" in_image '
  f=/usr/local/share/dev-system/image-release
  sed -n "s/^DEV_PLUGIN_REF=//p" "$f" | grep -q "^v[0-9]" &&
  [ "$(sed -n "s/^AGENT_IMAGE=//p" "$f")" = ghcr.io/cbundy/agent-stack/base ] &&
  [ "$(sed -n "s/^AGENT_VERSION=//p" "$f")" = "$WANT_AGENT_VERSION" ] &&
  [ -n "$(sed -n "s/^AGENT_REVISION=//p" "$f")" ] &&
  [ "$(sed -n "s/^IMAGE=//p" "$f")" = ghcr.io/cbundy/dev-system/base ] &&
  [ "$(grep -c "^IMAGE=" "$f")" = 1 ] && [ "$(grep -c "^VERSION=" "$f")" = 1 ]' -e WANT_AGENT_VERSION="$AGENT_STACK_VERSION" --entrypoint ""
# The worker heartbeat (#466): dev-doctor reports the last beat, and fails when a URL is configured and the loop is not running.
check "dev-doctor prints the heartbeat line, and fails when a configured URL has no running heartbeat loop" in_image '
  printf "last_beat=%s\nstate=busy\n" "$(date +%s)" > /tmp/dev-heartbeat.state
  out=$(dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "INFO worker heartbeat: last beat 20.*, state busy" &&
  echo "$out" | grep -q "FAIL heartbeat is not running" &&
  echo "$out" | grep -qF "fix: run: dev-init (log: /tmp/dev-heartbeat.log)"' \
  -e AGENTSVIEW_PG_URL=postgres://u:p@no-such-host.invalid/db --entrypoint ""
check "dev-doctor fails a heartbeat that is not running when only the factory database writer URL is configured" in_image '
  out=$(dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "FAIL heartbeat is not running"' \
  -e FACTORY_DB_WRITER_URL=postgres://u:p@no-such-host.invalid/db --entrypoint ""
check "dev-doctor reports no heartbeat failure without a URL" in_image '
  out=$(dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "INFO worker heartbeat: last beat never" && ! echo "$out" | grep -q "FAIL heartbeat"' --entrypoint ""
