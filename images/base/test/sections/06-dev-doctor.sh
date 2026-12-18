# shellcheck shell=bash
# shellcheck disable=SC2016,SC2154
#
# Section 6 of the base image container tests. Sourced by test.sh after lib.sh, which
# provides IMAGE, RUN_ID, SECRET, check, in_image and the rest; never run directly.

echo "== 6. dev-doctor"
check "dev-doctor exits non-zero with no auth and prints a hint per failure" bash -c "
  out=\$(docker run --rm '$IMAGE' dev-doctor 2>&1); rc=\$?
  echo \"\$out\"
  [ \$rc -ne 0 ] || exit 1
  fails=\$(echo \"\$out\" | grep -c 'FAIL ' || true)
  warns=\$(echo \"\$out\" | grep -c 'WARN ' || true)
  hints=\$(echo \"\$out\" | grep -c 'fix: ' || true)
  [ \"\$fails\" -ge 3 ] && [ \"\$((fails + warns))\" = \"\$hints\" ] &&
  echo \"\$out\" | grep -q 'claude auth login' &&
  echo \"\$out\" | grep -q 'codex login' &&
  echo \"\$out\" | grep -q 'gh auth login'"
factory_check "dev-doctor WARNs, naming both files and docs/factory-db.md, when no factory database secret is set, and factory-db.sh is installed" in_image '
  test -f /usr/local/share/dev-system/factory-db.sh
  out=$(env -u FACTORY_DB_WRITER_URL -u FACTORY_DB_READER_URL -u AGENTSVIEW_PG_URL dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "WARN factory database (writer) is not configured.*factory-db-writer-url" &&
  echo "$out" | grep -q "WARN factory database (reader) is not configured" &&
  echo "$out" | grep -q "fix: put the writer URL in .*factory-db-writer-url.*factory-db-reader-url.*docs/factory-db.md" &&
  ! echo "$out" | grep -q "FAIL factory database"' --entrypoint ""
factory_check "dev-doctor WARNs, naming docs/evidence-storage.md, when evidence storage is not configured" in_image '
  d=$(mktemp -d); git init -q "$d"; git -C "$d" remote add origin https://github.com/o/r.git
  out=$(cd "$d" && env -u ARTIFACT_SAS DEV_WORKSPACE=$d DEV_SECRETS_DIR=$(mktemp -d) DEV_WORKSPACE_SECRETS_DIR=$(mktemp -d) dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "WARN evidence storage is not configured" &&
  echo "$out" | grep -q "fix: see docs/evidence-storage.md" &&
  ! echo "$out" | grep -q "FAIL evidence storage"' --entrypoint ""
factory_check "dev-doctor strips the fabriek- and the callum-flow- prefix from the evidence upload message" in_image '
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
factory_check "dev-doctor FAILs an unset uiCapture,naming uiCapture and the marker, and OKs none" in_image '
  d=$(mktemp -d); git init -q "$d"; git -C "$d" remote add origin https://github.com/o/r.git
  mkdir -p "$d/.claude"; echo "{}" > "$d/.claude/factory-loop.json"
  run_dd() { (cd "$d" && env -u ARTIFACT_SAS DEV_WORKSPACE=$d DEV_SECRETS_DIR=$(mktemp -d) DEV_WORKSPACE_SECRETS_DIR=$(mktemp -d) dev-doctor --warn-only 2>&1); }
  out=$(run_dd); echo "$out"
  echo "$out" | grep -q "FAIL UI capture: \"uiCapture\" is not set" &&
  echo "$out" | grep -q "fix: set \"uiCapture\".*evidence-off" || exit 1
  echo "{\"uiCapture\":\"none\"}" > "$d/.claude/factory-loop.json"
  run_dd | grep -q "OK   UI capture: none"' --entrypoint ""
factory_check "dev-doctor prints one INFO line, and no evidence storage line, with the evidence-off marker" in_image '
  d=$(mktemp -d); git init -q "$d"; git -C "$d" remote add origin https://github.com/o/r.git
  mkdir -p "$d/.claude" "$d/.callum-dev"; echo "{}" > "$d/.claude/factory-loop.json"; : > "$d/.callum-dev/evidence-off"
  out=$(cd "$d" && env DEV_WORKSPACE=$d DEV_SECRETS_DIR=$(mktemp -d) DEV_WORKSPACE_SECRETS_DIR=$(mktemp -d) dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "INFO evidence collection is off for this repo (.callum-dev/evidence-off)" &&
  ! echo "$out" | grep -q "evidence storage" && ! echo "$out" | grep -q "UI capture"' --entrypoint ""
factory_check "dev-doctor prints no UI capture line when the repo has no factory-loop.json" in_image '
  d=$(mktemp -d); git init -q "$d"; git -C "$d" remote add origin https://github.com/o/r.git
  out=$(cd "$d" && env DEV_WORKSPACE=$d DEV_SECRETS_DIR=$(mktemp -d) DEV_WORKSPACE_SECRETS_DIR=$(mktemp -d) dev-doctor --warn-only 2>&1); echo "$out"
  ! echo "$out" | grep -q "UI capture"' --entrypoint ""
check "dev-doctor warns, without failing, for each /persist dir with no volume behind it" bash -c "
  vol=\$(docker volume create --label '$RUN_ID')
  out=\$(docker run --rm --entrypoint '' -v \"\$vol:/persist/claude\" '$IMAGE' dev-doctor 2>&1)
  echo \"\$out\"
  for t in $PERSIST_PLAIN_NAMES; do
    echo \"\$out\" | grep -q \"WARN \$t state dir /persist/\$t is writable but not on a volume\" || { echo \"no WARN for \$t\"; exit 1; }
  done
  for t in dev-restart-self; do
    echo \"\$out\" | grep -q \"OK   \$t state dir /persist/\$t is writable\" || { echo \"no OK for \$t\"; exit 1; }
  done
  echo \"\$out\" | grep -q 'OK   claude state dir /persist/claude is writable' &&
  [ \"\$(echo \"\$out\" | grep -c 'FAIL ')\" = \"\$(echo \"\$out\" | sed -n 's/^dev-doctor: \\([0-9]*\\) check(s) failed\$/\\1/p')\" ]"
check "dev-doctor prints one memory line (INFO or WARN) and mem-pressure.sh is installed, when the cgroup has memory.events" in_image '
  test -f /usr/local/share/dev-system/mem-pressure.sh
  out=$(dev-doctor --warn-only 2>&1); echo "$out"
  if [ -r /sys/fs/cgroup/memory.events ] || [ -r /sys/fs/cgroup/memory.pressure ]; then
    [ "$(echo "$out" | grep -cE "(INFO|WARN) memory: ")" = 1 ] &&
    echo "$out" | grep -qE "memory: .* MiB / (no limit|[0-9]+ MiB), max events .*OOM kills .*PSI avg10 some .* / full "
  else
    ! echo "$out" | grep -q "memory: "
  fi' --entrypoint ""
factory_check "github-health.sh (the heartbeat's GitHub budget probe) is installed" in_image '
  test -f /usr/local/share/dev-system/github-health.sh' --entrypoint ""
factory_check "dev-doctor WARNs, naming the file, when an event log has fewer lines than its .pushed marker" in_image '
  d=$(mktemp -d); mkdir -p "$d/.pushed"
  printf "%s\n%s\n" a b > "$d/o__r.jsonl"; echo 5 > "$d/.pushed/o__r.jsonl"
  out=$(CALLUM_EVENTS_DIR="$d" dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "WARN event log $d/o__r.jsonl has 2 lines but 5 were pushed" &&
  echo "$out" | grep -q "INFO old factory event log (gets no new lines): 2 recorded.*, 0 waiting"' --entrypoint ""
factory_check "dev-doctor reports the new event log's counts and WARNs, naming the file, for a set-aside line" in_image '
  d=$(mktemp -d); mkdir -p "$d/factory/.pushed" "$d/factory/.refused"
  printf "%s\n%s\n%s\n" a b c > "$d/factory/o__r.jsonl"; echo 2 > "$d/factory/.pushed/o__r.jsonl"
  echo "{}" > "$d/factory/.refused/o__r.jsonl"
  out=$(CALLUM_EVENTS_DIR="$d" dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "INFO factory events (new log): 3 recorded.*, 2 pushed.*, 1 waiting, 1 set aside" &&
  echo "$out" | grep -q "WARN 1 line(s) of $d/factory/o__r.jsonl were refused"' --entrypoint ""
factory_check "dev-doctor raises no old-push failure with only AGENTSVIEW_PG_URL set, and FAILs when the new-log push is down" in_image '
  out=$(AGENTSVIEW_PG_URL=postgres://x@127.0.0.1:1/x dev-doctor --warn-only 2>&1); echo "$out"
  ! echo "$out" | grep -q "factory event push is not running" || exit 1
  out=$(FACTORY_DB_WRITER_URL=postgres://x@127.0.0.1:1/x dev-doctor 2>&1); echo "$out"
  echo "$out" | grep -q "FAIL factory event push (new log) is not running"' --entrypoint ""
factory_check "dev-doctor FAILs, naming the fix, for a missing /persist/events and /persist/dev-restart-self" in_image '
  sudo -n rm -rf /persist/events /persist/dev-restart-self
  sudo -n chown root:root /persist
  out=$(dev-doctor 2>&1); echo "$out"
  for d in events dev-restart-self; do
    echo "$out" | grep -q "FAIL $d state dir /persist/$d is missing or not writable" &&
    echo "$out" | grep -qF "fix: sudo install -d -o 1000 -g 1000 -m 0700 /persist/$d" || exit 1
  done' --entrypoint ""
vol=$(docker volume create --label "$RUN_ID")
check "dev-doctor: no persistence WARN with one volume for all of /persist (the k8s / Coder shape)" in_image '
  out=$(dev-doctor --warn-only); echo "$out"
  ! echo "$out" | grep -q "WARN .*state dir"' \
  -v "$vol:/persist"
check "dev-doctor --warn-only exits 0 with the same failures" in_image '
  out=$(dev-doctor --warn-only); rc=$?
  echo "$out"; [ $rc -eq 0 ] && echo "$out" | grep -q "FAIL "'

check "dev-init exits 0 on a repo git refuses (dubious ownership) and dev-doctor fails it with the fix" bash -c "
  out=\$(docker run --rm --user root '$IMAGE' bash -c '
    git init -q /ws
    su node -c \"cd /ws && dev-init; echo dev-init-rc=\\\$?; dev-doctor\"' 2>&1)
  echo \"\$out\"
  echo \"\$out\" | grep -qx 'dev-init-rc=0' &&
  echo \"\$out\" | grep -q 'FAIL git cannot read the repo at /ws' &&
  echo \"\$out\" | grep -q 'safe.directory /ws'"

# dev-version (cbundy/dev-system#271): the image stamps its own release info from the build
# args, and the command and its dev-doctor summary degrade to UNKNOWN offline.
check "the image carries a release stamp with non-empty keys" in_image '
  f=/usr/local/share/dev-system/image-release; cat "$f"
  for k in IMAGE VERSION REVISION CREATED AGENTSVIEW_VERSION CODER_VERSION HINDSIGHT_AGENTS_VERSION; do
    [ -n "$(sed -n "s/^$k=//p" "$f")" ] || { echo "empty $k"; exit 1; }
  done
  [ "$(sed -n "s/^IMAGE=//p" "$f")" = "$WANT_IMAGE" ]' -e WANT_IMAGE="$IMAGE_NAME" --entrypoint ""
factory_check "the factory image's stamp names the default plugin's release and the agent base it was built on" in_image '
  f=/usr/local/share/dev-system/image-release
  sed -n "s/^DEV_PLUGIN_REF=//p" "$f" | grep -q "^v[0-9]" &&
  [ "$(sed -n "s/^AGENT_IMAGE=//p" "$f")" = ghcr.io/cbundy/dev-system/agent ] &&
  [ "$(grep -c "^IMAGE=" "$f")" = 1 ]' --entrypoint ""
check "dev-version offline: every network line UNKNOWN, exit 0, within 5s" in_image '
  start=$(date +%s)
  out=$(dev-version); rc=$?
  echo "$out"
  [ $rc -eq 0 ] && [ $(($(date +%s) - start)) -le 5 ] &&
  ! echo "$out" | grep -q "^dev-version: STALE " &&
  echo "$out" | grep -q "^dev-version: UNKNOWN base-image" &&
  echo "$out" | grep -q "^dev-version: INFO image-layers none"' --network none --entrypoint ""
check "dev-doctor reports a STALE base image as WARN with the rebuild fix, without changing its exit status" in_image '
  # The test container has unrelated FAILs (not logged in), so compare exit codes of a
  # run with an all-OK dev-version against one with a STALE base image: they must match.
  mkdir -p /tmp/stub
  printf "#!/bin/sh\necho \"dev-version: OK base-image running=aaaaaaa latest=aaaaaaa\"\n" > /tmp/stub/dev-version
  chmod +x /tmp/stub/dev-version
  ok_out=$(PATH=/tmp/stub:$PATH dev-doctor 2>&1); ok_rc=$?
  printf "#!/bin/sh\necho \"dev-version: STALE base-image running=aaaaaaa latest=bbbbbbb (x)\"\necho \"dev-version: STALE claude running=1 latest=2\"\n" > /tmp/stub/dev-version
  out=$(PATH=/tmp/stub:$PATH dev-doctor 2>&1); rc=$?
  echo "$out"
  echo "ok run rc=$ok_rc, stale run rc=$rc"
  [ "$ok_rc" -eq "$rc" ] &&
  ! echo "$ok_out" | grep -q "WARN image is out of date" &&
  echo "$out" | grep -q "dev-doctor: WARN image is out of date: STALE base-image" &&
  echo "$out" | grep -A1 "WARN image is out of date" | grep -q "fix: rebuild the container" &&
  ! echo "$out" | grep -q "WARN image is out of date: STALE claude" &&
  [ "$(echo "$out" | grep -c "WARN image is out of date")" = 1 ] &&
  echo "$out" | grep -q "dev-doctor: INFO versions: 1 stale"' --entrypoint ""
check "dev-doctor prints the versions INFO line and still exits 0 offline" in_image '
  out=$(dev-doctor --warn-only); rc=$?
  echo "$out"; [ $rc -eq 0 ] && echo "$out" | grep -q "dev-doctor: INFO versions: "' --network none
# The worker heartbeat (#466): dev-doctor reports the last beat, and fails when a URL is configured and the loop is not running.
factory_check "dev-doctor prints the heartbeat line, and fails when a configured URL has no running heartbeat loop" in_image '
  printf "last_beat=%s\nstate=busy\n" "$(date +%s)" > /tmp/dev-heartbeat.state
  out=$(dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "INFO worker heartbeat: last beat 20.*, state busy" &&
  echo "$out" | grep -q "FAIL heartbeat is not running" &&
  echo "$out" | grep -qF "fix: run: dev-init (log: /tmp/dev-heartbeat.log)"' \
  -e AGENTSVIEW_PG_URL=postgres://u:p@no-such-host.invalid/db --entrypoint ""
factory_check "dev-doctor fails a heartbeat that is not running when only the factory database writer URL is configured" in_image '
  out=$(dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "FAIL heartbeat is not running"' \
  -e FACTORY_DB_WRITER_URL=postgres://u:p@no-such-host.invalid/db --entrypoint ""
factory_check "dev-doctor reports no heartbeat failure without a URL" in_image '
  out=$(dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "INFO worker heartbeat: last beat never" && ! echo "$out" | grep -q "FAIL heartbeat"' --entrypoint ""
# Coder credentials (#1343): dev-restart-self --check, only inside a Coder workspace.
check "dev-doctor WARNs, naming coder_login and a fix, in a Coder workspace with no token, and never FAILs on it" in_image '
  out=$(dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "WARN coder credentials: .*no Coder session token" &&
  echo "$out" | grep -A1 "WARN coder credentials" | grep -q "fix: .*coder_login.*Coder CLI" &&
  ! echo "$out" | grep -q "FAIL coder credentials"' \
  -e CODER_WORKSPACE_ID=00000000-0000-0000-0000-000000000001 -e CODER_URL=http://coder.invalid \
  -e CODER_SESSION_TOKEN= --entrypoint ""
check "dev-doctor OKs the Coder credentials, naming env, when a token and URL are set, and prints no token" in_image '
  out=$(dev-doctor --warn-only 2>&1); echo "$out"
  echo "$out" | grep -q "OK   coder credentials: credentials found (token from env)" &&
  ! echo "$out" | grep -q "tok-not-printed"' \
  -e CODER_WORKSPACE_ID=00000000-0000-0000-0000-000000000001 -e CODER_URL=http://coder.invalid \
  -e CODER_SESSION_TOKEN=tok-not-printed --entrypoint ""
check "dev-doctor prints no Coder credentials line outside a Coder workspace" in_image '
  out=$(env -u CODER_WORKSPACE_ID dev-doctor --warn-only 2>&1); echo "$out"
  ! echo "$out" | grep -q "coder credentials"' --entrypoint ""

# Health check drop-ins (doctor.d): an image built on this one adds checks of its own. One added by
# hand stands in for it: its FAIL counts and its lines carry dev-doctor's prefix.
check "dev-doctor runs a doctor.d drop-in: its lines are reported and its FAIL counts" in_image '
  before=$(dev-doctor --warn-only 2>&1 | sed -n "s/^dev-doctor: \([0-9]*\) check(s) failed$/\1/p")
  printf "%s\n" "info \"drop-in sees \$workspace\"" "fail \"drop-in check failed\" \"drop-in fix\"" |
    sudo -n tee /usr/local/share/dev-system/doctor.d/90-test.sh >/dev/null
  out=$(dev-doctor --warn-only 2>&1); echo "$out"
  after=$(echo "$out" | sed -n "s/^dev-doctor: \([0-9]*\) check(s) failed$/\1/p")
  echo "$out" | grep -q "^dev-doctor: INFO drop-in sees /" &&
  echo "$out" | grep -qF "dev-doctor: FAIL drop-in check failed" &&
  echo "$out" | grep -qF "dev-doctor:        fix: drop-in fix" &&
  [ "$after" -eq "$((${before:-0} + 1))" ]' --entrypoint ""

# Hindsight memory (cbundy/dev-system#1394): information only, off without an address or a config file.
check "dev-doctor: Hindsight off is an INFO line, an address nothing listens on is reported as INFO, and a config file counts" in_image '
  out=$(env -u HINDSIGHT_API_URL dev-doctor --warn-only 2>&1); echo "$out" | grep -i hindsight
  echo "$out" | grep -q "^dev-doctor: INFO Hindsight memory is off (HINDSIGHT_API_URL is not set and there is no /home/node/.hindsight/coding-agent.json)" || exit 1
  out=$(HINDSIGHT_API_URL=http://127.0.0.1:1 dev-doctor --warn-only 2>&1); echo "$out" | grep -i hindsight
  echo "$out" | grep -q "^dev-doctor: INFO Hindsight memory is on: http://127.0.0.1:1, NOT reachable" || exit 1
  echo "{\"apiUrl\":\"http://127.0.0.1:2\"}" > /tmp/hs.json
  out=$(env -u HINDSIGHT_API_URL HINDSIGHT_CONFIG=/tmp/hs.json dev-doctor --warn-only 2>&1); echo "$out" | grep -i hindsight
  echo "$out" | grep -q "^dev-doctor: INFO Hindsight memory is on: http://127.0.0.1:2, NOT reachable" &&
  ! echo "$out" | grep -q "FAIL.*Hindsight"' --entrypoint ""
