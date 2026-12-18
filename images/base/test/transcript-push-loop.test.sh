#!/bin/bash
#
# Tests for images/base/transcript-push-loop: the raw session archive push
# (transcripts.sh; protocol: cbundy/network ai/transcript-sink/PROTOCOL.md),
# one round at a time (--once) against a local stand-in server
# (transcript-sink-fake.py). Covers: off and half configured, the backfill of
# every session file in pieces, appending to a grown file, a 409 offset
# conflict, a file rewritten smaller, names the archive does not take, a
# server error, a wrong token, the machine name, and that the token is in no
# command line and no log.
[ -n "${BASH_VERSION:-}" ] || exec bash "$0" "$@"
set -eu

SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(CDPATH='' cd -- "$SCRIPT_DIR/../../.." && pwd)
LOOP="$ROOT/images/base/transcript-push-loop"
FAKE="$SCRIPT_DIR/transcript-sink-fake.py"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

command -v python3 > /dev/null 2>&1 || { echo "transcript-push-loop tests skipped: no python3"; exit 0; }
command -v jq > /dev/null 2>&1 || fail "jq is not on PATH"

tmp=$(mktemp -d)
srvpid=''
cleanup() {
  [ -z "$srvpid" ] || kill "$srvpid" 2> /dev/null || :
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

TOKEN="tok-$$-secret-value"
STORE="$tmp/store"
mkdir -p "$STORE" "$tmp/secrets" "$tmp/claude/projects" "$tmp/codex" "$tmp/bin" "$tmp/tmp"
python3 -I "$FAKE" "$STORE" "$TOKEN" "$tmp/port" "$tmp/server.log" &
srvpid=$!
for _ in $(seq 1 100); do [ -s "$tmp/port" ] && break; sleep 0.05; done
[ -s "$tmp/port" ] || fail "the fake server did not start"
URL="http://127.0.0.1:$(cat "$tmp/port")"

# A curl shim that records every command line, to prove the token is in none.
real_curl=$(command -v curl)
cat > "$tmp/bin/curl" << EOF
#!/bin/sh
printf '%s\n' "\$*" >> "$tmp/curl-args.log"
exec "$real_curl" "\$@"
EOF
chmod +x "$tmp/bin/curl"

# run_once [env assignments...]: one round; status in $rc, output in $tmp/out.
run_once() {
  rc=0
  env -u TRANSCRIPTS_URL -u TRANSCRIPTS_TOKEN \
    PATH="$tmp/bin:$PATH" TMPDIR="$tmp/tmp" HOME="$tmp" \
    DEV_SYSTEM_SHARE="$ROOT/images/base" DEV_SECRETS_DIR="$tmp/secrets" \
    CLAUDE_CONFIG_DIR="$tmp/claude" CODEX_HOME="$tmp/codex" \
    DEV_MACHINE_NAME=coder-test DEV_TRANSCRIPTS_PIECE_BYTES=7 \
    "$@" "$LOOP" --once > "$tmp/out" 2>&1 || rc=$?
  cat "$tmp/out" >> "$tmp/all-output.log"
}

same() { cmp -s "$1" "$2" || fail "$3: $(od -c "$2" 2>&1 | head -n 3)"; }

# 1. Off: no files and no environment - exit 2 in --once, no request made.
run_once
[ "$rc" = 2 ] || fail "off: expected exit 2, got $rc ($(cat "$tmp/out"))"
grep -q 'no archive URL and token' "$tmp/out" || fail "off: no message: $(cat "$tmp/out")"
[ ! -e "$tmp/server.log" ] || fail "off: a request was made"

# 2. Half configured: only the URL file.
printf '%s\n' "$URL" > "$tmp/secrets/transcripts-url"
run_once
[ "$rc" = 2 ] || fail "half: expected exit 2, got $rc"
grep -q 'transcripts-token is missing' "$tmp/out" || fail "half: no message: $(cat "$tmp/out")"
printf '%s\n' "$TOKEN" > "$tmp/secrets/transcripts-token"
chmod 0600 "$tmp/secrets/transcripts-token"

# 3. Backfill: every session file of both tools, in 7-byte pieces; other
#    files and bad names stay behind.
P="$tmp/claude/projects"
mkdir -p "$P/-workspaces-net" "$P/-workspaces-net/0a1b/subagents" "$P/.hidden" \
  "$tmp/codex/sessions/2026/12/18" "$tmp/codex/archived_sessions"
printf '{"type":"user","n":1}\n{"type":"assistant","n":2}\n' > "$P/-workspaces-net/s1.jsonl"
printf '{"agent":1}\n' > "$P/-workspaces-net/0a1b/subagents/agent-x.jsonl"
printf '{"x":1}\n' > "$P/.hidden/s.jsonl"
printf 'not a session\n' > "$P/-workspaces-net/notes.txt"
: > "$P/-workspaces-net/empty.jsonl"
printf '{"codex":1}\n' > "$tmp/codex/sessions/2026/12/18/rollout-1.jsonl"
printf '{"codex":2}\n' > "$tmp/codex/archived_sessions/rollout-0.jsonl"
printf '{"history":1}\n' > "$tmp/codex/history.jsonl"
run_once
[ "$rc" = 0 ] || fail "backfill: expected exit 0, got $rc ($(cat "$tmp/out"))"
S="$STORE/coder-test"
same "$P/-workspaces-net/s1.jsonl" "$S/claude/-workspaces-net/s1.jsonl" "backfill: s1 differs"
same "$P/-workspaces-net/0a1b/subagents/agent-x.jsonl" "$S/claude/-workspaces-net/0a1b/subagents/agent-x.jsonl" "backfill: subagent differs"
same "$tmp/codex/sessions/2026/12/18/rollout-1.jsonl" "$S/codex/sessions/2026/12/18/rollout-1.jsonl" "backfill: codex session differs"
same "$tmp/codex/archived_sessions/rollout-0.jsonl" "$S/codex/archived_sessions/rollout-0.jsonl" "backfill: codex archive differs"
[ ! -e "$S/codex/history.jsonl" ] || fail "backfill: codex history.jsonl was sent"
[ ! -e "$S/claude/-workspaces-net/notes.txt" ] || fail "backfill: a non-jsonl file was sent"
[ ! -e "$S/claude/.hidden" ] || fail "backfill: a bad name was sent"
grep -q 'skipped 1 file' "$tmp/out" || fail "backfill: the bad name was not reported: $(cat "$tmp/out")"
[ "$(grep -c '^PATCH /v1/files/coder-test/claude/-workspaces-net/s1.jsonl' "$tmp/server.log")" -ge 7 ] \
  || fail "backfill: s1 was not sent in 7-byte pieces"

# 4. Nothing new: no PATCH at all.
: > "$tmp/server.log"
run_once
[ "$rc" = 0 ] || fail "idle: exit $rc"
! grep -q '^PATCH' "$tmp/server.log" || fail "idle: something was sent: $(cat "$tmp/server.log")"

# 5. A grown file: only the new bytes go, from the archive's size on.
before=$(wc -c < "$S/claude/-workspaces-net/s1.jsonl")
printf '{"type":"user","n":3}\n' >> "$P/-workspaces-net/s1.jsonl"
: > "$tmp/server.log"
run_once
[ "$rc" = 0 ] || fail "append: exit $rc ($(cat "$tmp/out"))"
same "$P/-workspaces-net/s1.jsonl" "$S/claude/-workspaces-net/s1.jsonl" "append: s1 differs"
first=$(grep -m 1 '^PATCH' "$tmp/server.log" | awk '{print $3}')
[ "$first" = "$before" ] || fail "append: first piece at offset $first, expected $before"

# 6. A 409: the listing says less than the archive holds (another container
#    sent it meanwhile); the loop carries on from the offset the 409 gives.
printf '{"type":"assistant","n":4}\n' >> "$P/-workspaces-net/s1.jsonl"
printf '{"coder-test/claude/-workspaces-net/s1.jsonl": 10}\n' > "$STORE.stale.json"
: > "$tmp/server.log"
run_once
rm -f "$STORE.stale.json"
[ "$rc" = 0 ] || fail "409: exit $rc ($(cat "$tmp/out"))"
grep -q '^PATCH /v1/files/coder-test/claude/-workspaces-net/s1.jsonl 10 ' "$tmp/server.log" || fail "409: no PATCH at the stale offset"
same "$P/-workspaces-net/s1.jsonl" "$S/claude/-workspaces-net/s1.jsonl" "409: s1 differs"

# 7. Rewritten smaller here: the original stays, the file goes up whole under
#    a new name, and later growth follows it there.
cp "$S/claude/-workspaces-net/s1.jsonl" "$tmp/s1-archived"
printf '{"compacted":true}\n' > "$P/-workspaces-net/s1.jsonl"
run_once
[ "$rc" = 0 ] || fail "rewrite: exit $rc ($(cat "$tmp/out"))"
same "$tmp/s1-archived" "$S/claude/-workspaces-net/s1.jsonl" "rewrite: the archived original changed"
set -- "$S"/claude/-workspaces-net/s1.rewritten-*.jsonl
if [ "$#" != 1 ] || [ ! -e "$1" ]; then fail "rewrite: expected one rewritten copy, got: $*"; fi
rewritten=$1
same "$P/-workspaces-net/s1.jsonl" "$rewritten" "rewrite: the copy differs"
grep -q "^claude	-workspaces-net/s1.jsonl	-workspaces-net/s1.rewritten-" "$tmp/claude/transcript-push-state.tsv" \
  || fail "rewrite: not in the state file"
printf '{"after":1}\n' >> "$P/-workspaces-net/s1.jsonl"
run_once
[ "$rc" = 0 ] || fail "rewrite growth: exit $rc"
set -- "$S"/claude/-workspaces-net/s1.rewritten-*.jsonl
[ "$#" = 1 ] || fail "rewrite growth: a second copy was made: $*"
same "$P/-workspaces-net/s1.jsonl" "$rewritten" "rewrite growth: the copy differs"
same "$tmp/s1-archived" "$S/claude/-workspaces-net/s1.jsonl" "rewrite growth: the original changed"

# 8. A server error stops the round with exit 2; the next round catches up.
printf '{"later":1}\n' > "$P/-workspaces-net/s2.jsonl"
touch "$STORE.fail"
run_once
rm -f "$STORE.fail"
[ "$rc" = 2 ] || fail "503: expected exit 2, got $rc"
grep -q 'stopping the round' "$tmp/out" || fail "503: no message: $(cat "$tmp/out")"
run_once
[ "$rc" = 0 ] || fail "after 503: exit $rc"
same "$P/-workspaces-net/s2.jsonl" "$S/claude/-workspaces-net/s2.jsonl" "after 503: s2 differs"

# 9. A wrong token: exit 2, nothing written.
printf '{"n":1}\n' > "$P/-workspaces-net/s3.jsonl"
run_once TRANSCRIPTS_TOKEN=wrong-token
[ "$rc" = 2 ] || fail "bad token: expected exit 2, got $rc"
grep -q 'refused the token' "$tmp/out" || fail "bad token: no message: $(cat "$tmp/out")"
[ ! -e "$S/claude/-workspaces-net/s3.jsonl" ] || fail "bad token: a file was written"

# 10. The machine name is cleaned to the protocol's rule; the environment
#     overrides the URL file.
printf 'http://127.0.0.1:9/nowhere\n' > "$tmp/secrets/transcripts-url"
run_once DEV_MACHINE_NAME='-Coder My_WS!' TRANSCRIPTS_URL="$URL/"
[ "$rc" = 0 ] || fail "machine: exit $rc ($(cat "$tmp/out"))"
same "$P/-workspaces-net/s3.jsonl" "$STORE/coder-my_ws-/claude/-workspaces-net/s3.jsonl" "machine: not under the cleaned name"
printf '%s\n' "$URL" > "$tmp/secrets/transcripts-url"

# 11. The token never reached a command line or a log line.
! grep -qF "$TOKEN" "$tmp/curl-args.log" || fail "the token is on a curl command line"
! grep -qF "$TOKEN" "$tmp/all-output.log" || fail "the token is in the loop's output"
grep -q ' auth$' "$tmp/server.log" || fail "the server never saw the token"
[ -z "$(find "$tmp/tmp" -mindepth 1 -print -quit)" ] || fail "the work directory was left behind: $(ls -A "$tmp/tmp")"

echo "transcript-push-loop: all tests passed"
