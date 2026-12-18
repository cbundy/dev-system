# shellcheck shell=bash
#
# transcripts.sh: settings shared by dev-init, dev-doctor and
# transcript-push-loop, the raw session archive push: this machine's Claude
# Code and codex session files (*.jsonl), byte for byte, sent to a
# transcript-sink server that only ever appends. Sourced, not run.
#
# The push is on when both the archive's URL and its token are configured:
# the files transcripts-url and transcripts-token in DEV_SECRETS_DIR (a
# read-only mount, like agentsview-pg-url), or TRANSCRIPTS_URL and
# TRANSCRIPTS_TOKEN in the environment, each of which wins over its file. The
# token is a secret: it is never exported, never put on a command line and
# never logged. The protocol is cbundy/network ai/transcript-sink/PROTOCOL.md.

transcripts_url_file() {
  echo "${DEV_SECRETS_DIR:-/run/secrets/dev-system}/transcripts-url"
}

transcripts_token_file() {
  echo "${DEV_SECRETS_DIR:-/run/secrets/dev-system}/transcripts-token"
}

# _transcripts_read <file>: prints the file's value, surrounding whitespace
# and line ends trimmed. 1: no such file, 2: unreadable or empty.
_transcripts_read() {
  local v
  [ -e "$1" ] || return 1
  v=$(cat -- "$1" 2>/dev/null) || return 2
  v="${v#"${v%%[![:space:]]*}"}"
  v="${v%"${v##*[![:space:]]}"}"
  [ -n "$v" ] || return 2
  printf '%s\n' "$v"
}

# transcripts_config: sets transcripts_url (no trailing /) and
# transcripts_token in the caller's shell (not exported) and returns 0 when
# both are there. Returns 1 when neither is configured (the push is off) and
# 2 when only one is, or one is unreadable or empty; transcripts_problem then
# says which.
# shellcheck disable=SC2034 # the variables are for the caller
transcripts_config() {
  local url_rc=0 token_rc=0
  transcripts_url='' transcripts_token='' transcripts_problem=''
  if [ -n "${TRANSCRIPTS_URL:-}" ]; then
    transcripts_url=$TRANSCRIPTS_URL
  else
    transcripts_url=$(_transcripts_read "$(transcripts_url_file)") || url_rc=$?
  fi
  if [ -n "${TRANSCRIPTS_TOKEN:-}" ]; then
    transcripts_token=$TRANSCRIPTS_TOKEN
  else
    transcripts_token=$(_transcripts_read "$(transcripts_token_file)") || token_rc=$?
  fi
  transcripts_url=${transcripts_url%/}
  if [ "$url_rc" -eq 0 ] && [ "$token_rc" -eq 0 ]; then
    return 0
  fi
  if [ "$url_rc" -eq 1 ] && [ "$token_rc" -eq 1 ]; then
    return 1
  fi
  case "$url_rc" in
    1) transcripts_problem="$(transcripts_url_file) is missing (no TRANSCRIPTS_URL either)" ;;
    2) transcripts_problem="$(transcripts_url_file) is empty or not readable by $(id -un)" ;;
  esac
  case "$token_rc" in
    1) transcripts_problem="${transcripts_problem:+$transcripts_problem; }$(transcripts_token_file) is missing (no TRANSCRIPTS_TOKEN either)" ;;
    2) transcripts_problem="${transcripts_problem:+$transcripts_problem; }$(transcripts_token_file) is empty or not readable by $(id -un)" ;;
  esac
  transcripts_token=''
  return 2
}

# transcripts_machine: this machine's name in the archive. DEV_MACHINE_NAME,
# else desktop-<checkout folder> on the desktop (the label agentsview gets,
# dev-init step 8), else the hostname; lower-cased, every character other
# than a-z 0-9 . _ - turned into -, leading ones that may not start a name
# dropped, at most 63 characters (the protocol's machine rule).
transcripts_machine() {
  local name=''
  if [ -n "${DEV_MACHINE_NAME:-}" ]; then
    name=$DEV_MACHINE_NAME
  elif [ "${DEV_DESKTOP:-0}" = 1 ] && command -v workspace >/dev/null 2>&1; then
    # shellcheck disable=SC2119 # the argument is optional; none means the default
    name="desktop-$(basename "$(workspace)")"
  fi
  [ -n "$name" ] || name=$(hostname 2>/dev/null || cat /etc/hostname 2>/dev/null || echo unknown)
  name=$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9._-]/-/g; s/^[^a-z0-9]+//')
  name=${name:0:63}
  [ -n "$name" ] || name=unknown
  printf '%s\n' "$name"
}
