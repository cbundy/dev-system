# shellcheck shell=bash
#
# Sourced by dev-init and dev-doctor. The persistence contract's directory
# list lives in one place, the image's PERSIST_DIRS build ARG, shipped as
# /usr/local/share/dev-system/persist-dirs (one path per line); the dev.cbundy.persist label
# and the build-time install come from the same ARG (cbundy/dev-system#269).
#
# An image built on this one adds directories of its own as files in
# /usr/local/share/dev-system/persist-dirs.d/, read after the list in name order: one
# directory per line, optionally followed by the name of the environment variable that
# relocates it (/persist/thing THING_DIR). Blank lines and lines starting with # are
# skipped. It creates the directories in its own Dockerfile, as this image does.

PERSIST_LIST=${DEV_PERSIST_LIST:-/usr/local/share/dev-system/persist-dirs}

# Prints every contract directory, one per line, honouring the env var that
# relocates a tool's directory. With --volume, prints only the directories
# that are meant to have a volume behind them: dev-restart-self has no per-dir
# volume in the desktop devcontainer templates and lives in the container layer
# there (events has one since cbundy/dev-system#229).
persist_dirs() {
  local d var f own=${1:-}
  for f in "$PERSIST_LIST" "$PERSIST_LIST".d/*; do
    if [ ! -f "$f" ] || [ ! -r "$f" ]; then continue; fi
    while read -r d var || [ -n "$d" ]; do
      case "$d" in '' | '#'*) continue ;; esac
      if [ "$own" = --volume ]; then
        case "$d" in /persist/dev-restart-self) continue ;; esac
      fi
      case "$d" in
        /persist/claude) d=${CLAUDE_CONFIG_DIR:-$d} ;;
        # Claude's login directory counts only once a runtime opts in to it.
        /persist/claude-auth) d=${CLAUDE_SECURESTORAGE_CONFIG_DIR-} ;;
        /persist/codex) d=${CODEX_HOME:-$d} ;;
        /persist/gh) d=${GH_CONFIG_DIR:-$d} ;;
        /persist/agentsview) d=${AGENTSVIEW_DATA_DIR:-$d} ;;
        /persist/events) d=${CALLUM_EVENTS_DIR:-$d} ;;
        /persist/dev-restart-self) d=${DEV_RESTART_SELF_DIR:-$d} ;;
      esac
      # A drop-in line's own variable, when it names one that is set and not empty.
      case "$var" in
        '' | *[!A-Za-z0-9_]* | [0-9]*) ;;
        *) d=${!var:-$d} ;;
      esac
      [ -n "$d" ] && printf '%s\n' "$d"
    done < "$f"
  done
}

# The fix to show when a directory cannot be created or written.
persist_fix_cmd() { printf 'sudo install -d -o 1000 -g 1000 -m 0700 %s' "$1"; }
