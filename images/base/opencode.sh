# shellcheck shell=bash
# shellcheck disable=SC2034 # some of these are only for those who source it
#
# opencode.sh: what fabriek-start, the `opencode` command and dev-doctor share about the factory on OpenCode
# (FABRIEK_ENGINE=opencode): where its things are, and how to ask its server. Sourced, not run.
#
#   FABRIEK_OPENCODE_PLUGIN  the plugin's folder, with the other plugins beside it (default: this image's own copy).
#                            Another copy brings the OpenCode version that it pins.
#   FABRIEK_OPENCODE_PORT    the server's port on 127.0.0.1 (default 4096)
#   FABRIEK_OPENCODE_DIR     what OpenCode keeps: config, data and state (default /persist/opencode)

# written as OpenCode's list of plugins has it: absolute, with no slash at its end, and its links as they are
OPENCODE_PLUGIN=$(realpath -ms "${FABRIEK_OPENCODE_PLUGIN:-/opt/fabriek/plugins/factory-loop-opencode}")
OPENCODE_PORT=${FABRIEK_OPENCODE_PORT:-4096}
OPENCODE_DIR=${FABRIEK_OPENCODE_DIR:-/persist/opencode}
# held by fabriek-start while it runs; container-local on purpose
OPENCODE_LOCK=${FABRIEK_OPENCODE_LOCK:-/tmp/fabriek-start.lock}

# what OpenCode keeps, and where it looks for it in the home directory
OPENCODE_FOLDERS=(config:.config data:.local/share state:.local/state)

# opencode_in_the_way: names a folder of the home directory's own that is where one of the links has to be. Nothing,
# and a failure, when there is none.
opencode_in_the_way() {
  local pair at
  for pair in "${OPENCODE_FOLDERS[@]}"; do
    at=$HOME/${pair#*:}/opencode
    if [ -d "$at" ] && [ ! -L "$at" ]; then
      echo "$at is a folder of its own, where a link to $OPENCODE_DIR/${pair%%:*} has to be: move what is in it there, or mount it there"
      return 0
    fi
  done
  return 1
}

# opencode_folders: puts OpenCode's three folders on the volume. The home directory is the container's own, so
# each is a link there: a new container finds them again. Fails, and prints why, when it cannot.
opencode_folders() {
  local pair at
  for pair in "${OPENCODE_FOLDERS[@]}"; do
    at=$HOME/${pair#*:}/opencode
    [ -L "$at" ] || rmdir "$at" 2>/dev/null
  done
  if opencode_in_the_way; then return 1; fi
  for pair in "${OPENCODE_FOLDERS[@]}"; do
    at=$HOME/${pair#*:}/opencode
    if ! { mkdir -p "$OPENCODE_DIR/${pair%%:*}" "${at%/*}" && ln -sfnT "$OPENCODE_DIR/${pair%%:*}" "$at"; }; then
      echo "cannot keep OpenCode's folders in $OPENCODE_DIR: put a volume there that $(id -un) can write"
      return 1
    fi
  done
}

# opencode_binary [--install]: the path of the OpenCode that the plugin pins: this image's copy, else the user's,
# which --install downloads when it is not there.
opencode_binary() {
  local find=$OPENCODE_PLUGIN/bin/opencode.mjs path
  path=$(XDG_CACHE_HOME=/opt/fabriek/cache node "$find" 2>/dev/null || node "$find" "$@") && [ -n "$path" ] && printf '%s\n' "$path"
}

# opencode_main: the factory's main checkout (DEV_WORKSPACE, workspace.sh), by its path without links: OpenCode and
# the plugin have to know it by the same one. Fails while no git checkout is there.
opencode_main() {
  [ -n "${DEV_WORKSPACE:-}" ] && git -C "$DEV_WORKSPACE" rev-parse --git-dir >/dev/null 2>&1 && (cd "$DEV_WORKSPACE" && pwd -P)
}

# opencode_key_from: where the model key is: the variable OPENROUTER_API_KEY, else the file openrouter-api-key in
# the workspace's own secrets, else in the shared ones. Fails when it is nowhere.
opencode_key_from() {
  local dir
  if [ -n "${OPENROUTER_API_KEY:-}" ]; then
    echo OPENROUTER_API_KEY
    return 0
  fi
  for dir in "${DEV_WORKSPACE_SECRETS_DIR:-/run/secrets/dev-system-workspace}" "${DEV_SECRETS_DIR:-/run/secrets/dev-system}"; do
    if [ -e "$dir/openrouter-api-key" ]; then
      echo "$dir/openrouter-api-key"
      return 0
    fi
  done
  return 1
}

# opencode_key: the model key itself. Fails when there is none, or its file is empty or not readable.
opencode_key() {
  local from key
  from=$(opencode_key_from) || return 1
  case "$from" in
    /*) key=$(tr -d '[:space:]' 2>/dev/null < "$from") ;;
    *) key=$OPENROUTER_API_KEY ;;
  esac
  [ -n "$key" ] && printf '%s\n' "$key"
}

# opencode_budget_problem: what is wrong with the budget; nothing, and a failure, when it is right. The loop's own
# rule is budgetOf in plugins/factory-loop/hooks/spend.ts.
opencode_budget_problem() {
  local usd=${FABRIEK_BUDGET_USD:-${DEV_CLAUDE_BUDGET_USD:-}} day=${FABRIEK_BUDGET_RESET_DAY:-${DEV_CLAUDE_BUDGET_RESET_DAY:-}}
  if ! [[ "$usd" =~ ^[0-9]+(\.[0-9]+)?$ && "$usd" =~ [1-9] ]]; then
    echo "FABRIEK_BUDGET_USD is not set to an amount in dollars"
  elif ! [[ "$day" =~ ^0*([1-9]|[12][0-9]|3[01])$ ]]; then
    echo "FABRIEK_BUDGET_RESET_DAY is not set to a day of the month"
  else
    return 1
  fi
}

# opencode_get WHAT MAIN: asks the server for something of the main checkout. The password goes in on stdin.
opencode_get() {
  local file=$OPENCODE_DIR/state/service.json url password
  url=$(jq -r '.url // empty' "$file" 2>/dev/null) && password=$(jq -r '.password // empty' "$file" 2>/dev/null) && [ -n "$url" ] || return 1
  printf 'user = "opencode:%s"\n' "$password" | curl -sf --max-time 30 -K - -G "$url/api/$1" --data-urlencode "location[directory]=$2"
}

# opencode_has_lock MAIN: whether the server that runs has the lock of that checkout, without which its plugin runs no
# loop. A child of the server holds it, which is `cat` once it does (plugins/factory-loop-opencode/lock.ts).
opencode_has_lock() {
  local server lock child fd
  server=$(jq -r '.pid // empty' "$OPENCODE_DIR/state/service.json" 2>/dev/null) && [ -n "$server" ] || return 1
  lock=$(git -C "$1" rev-parse --absolute-git-dir 2>/dev/null)/factory-loop.lock
  for child in $(pgrep -P "$server" -x cat); do
    for fd in "/proc/$child/fd/"*; do
      [ ! "$fd" -ef "$lock" ] || return 0
    done
  done
  return 1
}

# opencode_plugin_state MAIN: one line on the factory's plugin in the server that runs: `active`, `failed: <why>`,
# `missing`, `loading`, or `waits: <why>` when it is active and its loop does not run: it has no lock, or did not start.
# Fails when the server does not answer.
opencode_plugin_state() {
  local all state why log=$OPENCODE_DIR/data/log/opencode.log
  all=$(opencode_get plugin "$1") || return 1
  # shellcheck disable=SC2016 # jq's own variables
  state=$(jq -r --arg plugin "$OPENCODE_PLUGIN" '
    .data
    | if length == 0 then "loading"
      else ([.[] | select((.source.path // "") | . == $plugin or startswith($plugin + "/"))][0].state
        | if . == null then "missing" elif .status != "failed" then .status
          else "failed: \(.error // "" | tostring | gsub("\\s+"; " "))\(if .ref then " (\(.ref))" else "" end)" end)
      end' <<< "$all") || return 1
  # one that could not be read at all has no more than a reference to the reason, which is in OpenCode's own log
  if [[ "$state" =~ ^failed:.*\(([^\(\)]+)\)$ ]]; then
    why=$(grep -F -- "${BASH_REMATCH[1]}" "$log" 2>/dev/null | tail -n 1 | cut -c1-1000)
    [ -z "$why" ] || state="failed: $why"
  elif [ "$state" = active ]; then
    # the plugin's own log says why its loop waits. With the lock, only a start that failed counts: another container
    # that waits for the lock may write there too
    if opencode_has_lock "$1"; then why='it did not start'; else why='' state='waits: it has no lock yet'; fi
    why=$(sed -n -e "s/^[^ ]* the loop waits: \($why\)/\1/p" -e 's/^[^ ]* the loop started$//p' "$OPENCODE_DIR/config/factory-loop/opencode.log" 2>/dev/null | tail -n 1 | cut -c1-1000)
    [ -z "$why" ] || state="waits: $why"
  fi
  printf '%s\n' "$state"
}
