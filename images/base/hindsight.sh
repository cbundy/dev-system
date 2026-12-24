# shellcheck shell=bash
#
# hindsight.sh: Hindsight memory in a dev-system workspace (cbundy/dev-system#1394), for
# dev-init and dev-doctor. Sourced, not run.
#
# The image ships the Hindsight client (@vectorize-io/hindsight-coding-agents, pinned) at
# /opt/hindsight/coding-agents and the list of its three Claude Code hooks (hindsight-hooks.json),
# which dev-init keeps in Claude's user settings, so they run in every session, a Remote Control
# worktree included. The image holds no server address: the client is configured at run time,
# by HINDSIGHT_API_URL in the environment or by a config file (HINDSIGHT_CONFIG, default
# ~/.hindsight/coding-agent.json; a file wins over the environment, field by field). With
# neither, the hooks do nothing and memory is off. With no bank set, each git repo gets a bank of
# its own, coding-agent::<repo directory name>, and its worktrees share it.
#
# The hooks are not in Claude's machine-wide settings (/etc/claude-code/managed-settings.json),
# where they were up to 1.1.0: that file makes Claude Code treat the machine as one an organization
# manages, and it then keeps the plugins a person installed out of some hooks (SubagentStart and
# SubagentStop among them), without an error in the session.

HINDSIGHT_CLIENT_DIR=${HINDSIGHT_CLIENT_DIR:-/opt/hindsight/coding-agents}
HINDSIGHT_HOOKS_FILE=${HINDSIGHT_HOOKS_FILE:-/usr/local/share/dev-system/hindsight-hooks.json}
CLAUDE_MANAGED_SETTINGS=${CLAUDE_MANAGED_SETTINGS:-/etc/claude-code/managed-settings.json}

# For jq, with $dir the client's directory: is_client tells whether a hook runs the client, and
# client_hooks takes a settings file's hooks down to the groups that do.
# shellcheck disable=SC2016 # $dir is jq's
HINDSIGHT_JQ='
  def is_client: (.command // "") | contains($dir + "/dist/claude-");
  def client_hooks: (.hooks // {}) | map_values(map(select(any(.hooks[]?; is_client)))) | with_entries(select(.value != []));'

# hindsight_config_file: the client's config file path, whether or not it exists.
hindsight_config_file() {
  printf '%s\n' "${HINDSIGHT_CONFIG:-$HOME/.hindsight/coding-agent.json}"
}

# hindsight_configured: true when the runtime configured the client, by URL or by config file.
hindsight_configured() {
  [ -n "${HINDSIGHT_API_URL:-}" ] || [ -s "$(hindsight_config_file)" ]
}

# hindsight_api_url: the server address in use: the config file's apiUrl when it has one, else
# HINDSIGHT_API_URL. Prints nothing when neither names one.
hindsight_api_url() {
  local file url=""
  file=$(hindsight_config_file)
  [ ! -s "$file" ] || url=$(jq -r '.apiUrl // empty' "$file" 2>/dev/null) || url=""
  printf '%s\n' "${url:-${HINDSIGHT_API_URL:-}}"
}

# hindsight_seed_mcp <.claude.json>: keep the client's MCP server (the hindsight_* tools)
# registered for the user while the client is configured, and take the entry back out when it is
# not, so a workspace with memory off shows no dead tools. Only an entry that runs this image's
# client is ever replaced or removed: a server the user registered under the same name stays.
# The caller defines log.
hindsight_seed_mcp() {
  local cfg="$1" server="$HINDSIGHT_CLIENT_DIR/dist/mcp-server.js" tmp want=absent
  [ -f "$cfg" ] && [ -w "$cfg" ] || return 0
  if hindsight_configured && [ -f "$server" ]; then want=present; fi
  # Nothing to do: ours is there and wanted, or not there and not wanted, or the name is the user's own.
  case "$(jq -r --arg s "$server" '
      if (.mcpServers.hindsight // null) == null then "none"
      elif (.mcpServers.hindsight.args // []) == [$s] then "ours"
      else "other" end' "$cfg" 2>/dev/null)" in
    ours) [ "$want" = absent ] || return 0 ;;
    none) [ "$want" = present ] || return 0 ;;
    *) return 0 ;;
  esac
  tmp=$(mktemp "$cfg.XXXXXX") || return 0
  if [ "$want" = present ]; then
    jq --arg s "$server" '.mcpServers.hindsight = {type: "stdio", command: "node", args: [$s], env: {HINDSIGHT_MCP_HARNESS: "claude-code"}}' \
      "$cfg" > "$tmp" 2>/dev/null && mv "$tmp" "$cfg" && log "registered the Hindsight MCP server for Claude in $cfg"
  else
    jq 'del(.mcpServers.hindsight)' "$cfg" > "$tmp" 2>/dev/null && mv "$tmp" "$cfg" \
      && log "removed the Hindsight MCP server from $cfg (Hindsight is not configured)"
  fi
  rm -f "$tmp"
}

# hindsight_hooks_managed: true when Claude's machine-wide settings already run the client's hooks,
# as an image built on this one that has such a file may do. They must not run twice.
hindsight_hooks_managed() {
  jq -e --arg dir "$HINDSIGHT_CLIENT_DIR" "$HINDSIGHT_JQ client_hooks != {}" "$CLAUDE_MANAGED_SETTINGS" >/dev/null 2>&1
}

# hindsight_hooks_ready <settings.json>: true when Claude runs the client's hooks: the image's list
# is in the user settings as it is, or the machine-wide settings have them.
hindsight_hooks_ready() {
  hindsight_hooks_managed ||
    jq -e --arg dir "$HINDSIGHT_CLIENT_DIR" --slurpfile image "$HINDSIGHT_HOOKS_FILE" \
      "$HINDSIGHT_JQ client_hooks == \$image[0].hooks" "$1" >/dev/null 2>&1
}

# hindsight_seed_hooks <settings.json>: keep the image's list of the client's hooks in Claude's user
# settings, whether or not the client is configured yet (a repo's config file can arrive later, and
# until then the hooks do nothing), and take them out when the machine-wide settings run them. Only
# hooks that run the client are ever changed: every other setting and hook stays.
# The caller defines log.
hindsight_seed_hooks() {
  local cfg="$1" want='{}' new tmp
  [ -w "$(dirname "$cfg")" ] || return 0
  if [ -f "$HINDSIGHT_CLIENT_DIR/dist/claude-hook.js" ] && [ -f "$HINDSIGHT_HOOKS_FILE" ] && ! hindsight_hooks_managed; then
    want=$(jq -c .hooks "$HINDSIGHT_HOOKS_FILE") || return 0
  fi
  if [ ! -s "$cfg" ]; then
    [ "$want" != '{}' ] || return 0
    (umask 077 && echo '{}' > "$cfg") || return 0
  fi
  # Prints the new settings, or nothing when they are right already.
  if ! new=$(jq --arg dir "$HINDSIGHT_CLIENT_DIR" --argjson want "$want" "$HINDSIGHT_JQ"'
      if client_hooks == $want then empty else
        .hooks = ((.hooks // {})
          | map_values(map(if any(.hooks[]?; is_client) then .hooks |= map(select(is_client | not)) | select(.hooks != []) else . end))
          | with_entries(select(.value != []))
          | reduce ($want | to_entries[]) as $e (.; .[$e.key] += $e.value))
        | if .hooks == {} then del(.hooks) else . end
      end' "$cfg" 2>/dev/null); then
    log "WARNING: could not read the hooks in $cfg (is it valid JSON?) - the Hindsight hooks are not kept up to date there"
    return 0
  fi
  [ -n "$new" ] || return 0
  tmp=$(umask 077 && mktemp "$cfg.XXXXXX") || return 0
  if printf '%s\n' "$new" > "$tmp" && mv -f "$tmp" "$cfg"; then
    if [ "$want" != '{}' ]; then
      log "registered the Hindsight hooks for Claude in $cfg"
    else
      log "removed the Hindsight hooks from $cfg"
    fi
  fi
  rm -f "$tmp"
}
