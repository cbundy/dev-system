#!/bin/bash
# shellcheck disable=SC2015,SC2030,SC2031,SC2317,SC2329
# SC2015: `a && b || fail` is meant: fail when either is false. SC2030 and SC2031: each case runs in a
# subshell with its own environment. SC2317 and SC2329: log is called by the sourced library.
#
# Plain-shell test for hindsight.sh (cbundy/dev-system#1394): when Hindsight counts as configured,
# which server address is reported, and the MCP server entry dev-init keeps in Claude's
# .claude.json (added while configured, removed when not, a user's own server of the same name
# never touched). Also the shape of Claude's machine-wide settings file. No container, no network.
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
unset HINDSIGHT_API_URL HINDSIGHT_CONFIG
export HOME="$tmp/home" HINDSIGHT_CLIENT_DIR="$tmp/client"
mkdir -p "$HOME" "$HINDSIGHT_CLIENT_DIR/dist"
: > "$HINDSIGHT_CLIENT_DIR/dist/mcp-server.js"
log() { echo "log: $*"; }
# shellcheck source=../hindsight.sh
. "$BASE/hindsight.sh"
SERVER="$HINDSIGHT_CLIENT_DIR/dist/mcp-server.js"

# 1. Configured: by HINDSIGHT_API_URL, or by a non-empty config file (HINDSIGHT_CONFIG or the default path).
! hindsight_configured || fail "1: configured with no URL and no file"
(export HINDSIGHT_API_URL=http://h.example; hindsight_configured) || fail "1: a URL must count"
mkdir -p "$HOME/.hindsight"
: > "$HOME/.hindsight/coding-agent.json"
! hindsight_configured || fail "1: an empty config file must not count"
echo '{"apiUrl":"http://file.example"}' > "$HOME/.hindsight/coding-agent.json"
hindsight_configured || fail "1: the default config file must count"
[ "$(hindsight_api_url)" = http://file.example ] || fail "1: the file's apiUrl: $(hindsight_api_url)"
[ "$(HINDSIGHT_API_URL=http://env.example hindsight_api_url)" = http://file.example ] || fail "1: the file wins over the environment"
echo '{"bankId":"b"}' > "$tmp/other.json"
[ "$(HINDSIGHT_CONFIG="$tmp/other.json" HINDSIGHT_API_URL=http://env.example hindsight_api_url)" = http://env.example ] \
  || fail "1: a file without apiUrl leaves the environment's"
[ -z "$(HINDSIGHT_CONFIG="$tmp/other.json" hindsight_api_url)" ] || fail "1: no address anywhere must print nothing"
rm -f "$HOME/.hindsight/coding-agent.json"

# 2. The MCP entry. Not configured: nothing is added and the file is not rewritten.
cfg="$tmp/claude.json"
echo '{"installMethod":"native"}' > "$cfg"
before=$(stat -c %i "$cfg")
out=$(hindsight_seed_mcp "$cfg")
[ -z "$out" ] && [ "$(stat -c %i "$cfg")" = "$before" ] && [ "$(jq -c . "$cfg")" = '{"installMethod":"native"}' ] || fail "2: not configured: $out $(cat "$cfg")"
# Configured: the entry is added as `claude mcp add --scope user` writes it, other keys kept.
export HINDSIGHT_API_URL=http://h.example
out=$(hindsight_seed_mcp "$cfg")
want=$(jq -cn --arg s "$SERVER" '{installMethod: "native", mcpServers: {hindsight: {type: "stdio", command: "node", args: [$s], env: {HINDSIGHT_MCP_HARNESS: "claude-code"}}}}')
[ "$(jq -c . "$cfg")" = "$want" ] || fail "2: added entry: $(cat "$cfg")"
case "$out" in "log: registered the Hindsight MCP server"*) ;; *) fail "2: log: $out" ;; esac
# A second run changes nothing and says nothing.
before=$(stat -c %i "$cfg")
out=$(hindsight_seed_mcp "$cfg")
[ -z "$out" ] && [ "$(stat -c %i "$cfg")" = "$before" ] || fail "2: second run: $out"
# No longer configured: this image's entry is taken out, other servers and keys stay.
jq '.mcpServers.other = {command: "x"}' "$cfg" > "$cfg.n" && mv "$cfg.n" "$cfg"
unset HINDSIGHT_API_URL
out=$(hindsight_seed_mcp "$cfg")
[ "$(jq -c . "$cfg")" = '{"installMethod":"native","mcpServers":{"other":{"command":"x"}}}' ] || fail "2: removed entry: $(cat "$cfg")"
case "$out" in "log: removed the Hindsight MCP server"*) ;; *) fail "2: removal log: $out" ;; esac
# A server the user registered under the same name is never replaced or removed.
jq '.mcpServers.hindsight = {command: "mine"}' "$cfg" > "$cfg.n" && mv "$cfg.n" "$cfg"
mine=$(jq -c . "$cfg")
out=$(hindsight_seed_mcp "$cfg"; HINDSIGHT_API_URL=http://h.example hindsight_seed_mcp "$cfg")
[ -z "$out" ] && [ "$(jq -c . "$cfg")" = "$mine" ] || fail "2: the user's own server: $out $(cat "$cfg")"
# No client in the image, a missing file or bad JSON: nothing happens.
echo '{"installMethod":"native"}' > "$cfg"
(export HINDSIGHT_API_URL=http://h.example HINDSIGHT_CLIENT_DIR="$tmp/none"; hindsight_seed_mcp "$cfg")
[ "$(jq -c . "$cfg")" = '{"installMethod":"native"}' ] || fail "2: no client: $(cat "$cfg")"
(export HINDSIGHT_API_URL=http://h.example; hindsight_seed_mcp "$tmp/missing.json") || fail "2: a missing file must not fail"
echo 'not json' > "$cfg"
(export HINDSIGHT_API_URL=http://h.example; hindsight_seed_mcp "$cfg") || fail "2: bad JSON must not fail"
[ "$(cat "$cfg")" = 'not json' ] || fail "2: bad JSON was rewritten"

# 3. Claude's machine-wide settings: valid JSON, exactly the three hook events, each one command
#    that runs a file of the client under its fixed path; and dev-init calls the seed after it
#    seeds .claude.json.
ms="$BASE/claude-managed-settings.json"
[ "$(jq -c '.hooks | keys' "$ms")" = '["SessionStart","Stop","UserPromptSubmit"]' ] || fail "3: hook events: $(jq -c '.hooks | keys' "$ms")"
[ "$(jq -r '[.hooks[][].hooks[].command] | length' "$ms")" = 3 ] || fail "3: one command per event"
while IFS= read -r cmd; do
  case "$cmd" in 'node "/opt/hindsight/coding-agents/dist/claude-'*'.js"') ;; *) fail "3: unexpected hook command: $cmd" ;; esac
done < <(jq -r '.hooks[][].hooks[].command' "$ms")
order=$(grep -nE '^(seed_claude_config|seed_hindsight_mcp)$' "$BASE/dev-init" | cut -d: -f2 | tr '\n' ' ')
[ "$order" = "seed_claude_config seed_hindsight_mcp " ] || fail "3: dev-init order: $order"

echo "hindsight.test.sh: all checks passed"
