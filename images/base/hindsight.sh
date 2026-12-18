# shellcheck shell=bash
#
# hindsight.sh: Hindsight memory in a dev-system workspace (cbundy/dev-system#1394), for
# dev-init and dev-doctor. Sourced, not run.
#
# The image ships the Hindsight client (@vectorize-io/hindsight-coding-agents, pinned) at
# /opt/hindsight/coding-agents and its three Claude Code hooks in Claude's machine-wide settings
# (/etc/claude-code/managed-settings.json), so they run in every session, a Remote Control
# worktree included. The image holds no server address: the client is configured at run time,
# by HINDSIGHT_API_URL in the environment or by a config file (HINDSIGHT_CONFIG, default
# ~/.hindsight/coding-agent.json; a file wins over the environment, field by field). With
# neither, the hooks do nothing and memory is off. With no bank set, each git repo gets a bank of
# its own, coding-agent::<repo directory name>, and its worktrees share it.

HINDSIGHT_CLIENT_DIR=${HINDSIGHT_CLIENT_DIR:-/opt/hindsight/coding-agents}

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
