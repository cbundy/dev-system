# shellcheck shell=bash
# shellcheck disable=SC2016,SC2154
#
# Section 3 of the base image container tests. Sourced by test.sh after lib.sh, which
# provides IMAGE, RUN_ID, SECRET, check, in_image and the rest; never run directly.

echo "== 3. persistence contract"
check "env vars point at /persist/*" in_image '
  [ "$CLAUDE_CONFIG_DIR" = /persist/claude ] && [ -z "${CLAUDE_SECURESTORAGE_CONFIG_DIR+set}" ] &&
  [ "$CODEX_HOME" = /persist/codex ] &&
  [ "$GH_CONFIG_DIR" = /persist/gh ] &&
  [ "$AGENTSVIEW_DATA_DIR" = /persist/agentsview ]'
check "every /persist dir exists, is owned 1000:1000 with mode 0700 and is writable by node" in_image '
  [ -n "$NAMES" ] || exit 1
  for n in $NAMES; do
    d=/persist/$n
    [ "$(stat -c %u:%g:%a "$d")" = 1000:1000:700 ] || { echo "$d: $(stat -c %u:%g:%a "$d")"; exit 1; }
    touch "$d/.probe" && rm "$d/.probe" || exit 1
  done' -e NAMES="$PERSIST_NAMES"
check "the image ships /persist empty (no build-time state baked in)" in_image '
  [ -z "$(find /persist -mindepth 2 | head -n 1)" ] || { find /persist -mindepth 2; exit 1; }' \
  --entrypoint ""
check "no tool binary lives under /persist" in_image '
  for b in claude codex gh git treehouse uv uvx agentsview node; do
    p=$(command -v $b) || continue # only the factory image has treehouse; section 2 checks what is installed
    case "$(readlink -f "$p")" in /persist/*) echo "$b under /persist"; exit 1 ;; esac
  done'
# The list is the image's own file, then the first word of each line an image built on it added
# in persist-dirs.d (the factory image adds /persist/events).
check "the persistence list (with persist-dirs.d), the label and PERSIST_NAMES agree on the dirs" bash -c "
  want=\$(for n in $PERSIST_NAMES; do printf '/persist/%s,' \"\$n\"; done); want=\${want%,}
  [ \"\$(docker image inspect -f '{{index .Config.Labels \"dev.cbundy.persist\"}}' '$IMAGE')\" = \"\$want\" ] &&
  [ \"\$(docker run --rm --entrypoint '' '$IMAGE' sh -c 'cd /usr/local/share/dev-system && cat persist-dirs && cat persist-dirs.d/* 2>/dev/null | cut -d\" \" -f1' | paste -sd,)\" = \"\$want\" ]"
factory_check "the factory image adds /persist/events through persist-dirs.d, relocated by CALLUM_EVENTS_DIR" in_image '
  [ "$(cat /usr/local/share/dev-system/persist-dirs.d/50-fabriek)" = "/persist/events CALLUM_EVENTS_DIR" ] &&
  ! grep -q events /usr/local/share/dev-system/persist-dirs &&
  . /usr/local/share/dev-system/persist.sh &&
  persist_dirs | grep -qxF /persist/events &&
  CALLUM_EVENTS_DIR=/tmp/ev persist_dirs | grep -qxF /tmp/ev' --entrypoint ""
check "the runtime secrets mount point is empty, node-owned, 0700, and named by DEV_SECRETS_DIR" in_image '
  [ "$DEV_SECRETS_DIR" = /run/secrets/dev-system ] &&
  [ "$(stat -c %u:%g:%a "$DEV_SECRETS_DIR")" = 1000:1000:700 ] &&
  [ -z "$(ls -A "$DEV_SECRETS_DIR")" ]' --entrypoint ""
check "image declares no VOLUME" bash -c "
  [ \"\$(docker image inspect -f '{{json .Config.Volumes}}' '$IMAGE')\" = null ]"
check "OCI labels carry source, revision, version, created and the mutability note" bash -c "
  labels=\$(docker image inspect -f '{{json .Config.Labels}}' '$IMAGE')
  for k in source revision version created; do
    echo \"\$labels\" | jq -e --arg k \"org.opencontainers.image.\$k\" '.[\$k] | length > 0' >/dev/null || { echo \"missing \$k\"; exit 1; }
  done
  echo \"\$labels\" | jq -e '.\"org.opencontainers.image.description\" | test(\"mutable\")' >/dev/null"
check "Claude login state (.claude.json) lands inside CLAUDE_CONFIG_DIR" in_image '
  timeout 60 claude -p hi >/dev/null 2>&1 || true
  test -f /persist/claude/.claude.json && ! test -e "$HOME/.claude.json"'
# A shared Claude login relies on CLAUDE_SECURESTORAGE_CONFIG_DIR, which is
# not in Claude Code's public docs, to keep the login apart from the rest of
# Claude's state: every build proves the Claude it ships reads the login from
# there when a runtime sets it, and from CLAUDE_CONFIG_DIR when it does not.
check "Claude reads its login from CLAUDE_SECURESTORAGE_CONFIG_DIR when set, and from CLAUDE_CONFIG_DIR when not" in_image '
  printf "%s\n" "{\"claudeAiOauth\":{\"accessToken\":\"sk-ant-oat01-test\",\"refreshToken\":\"r\",\"expiresAt\":4102444800000,\"scopes\":[\"user:inference\"],\"subscriptionType\":\"max\"}}" \
    > /persist/claude-auth/.credentials.json
  claude auth status --json | jq -e ".loggedIn == true and .authMethod == \"claude.ai\"" || exit 1
  [ ! -e /persist/claude/.credentials.json ] || { echo "Claude wrote a login into CLAUDE_CONFIG_DIR"; exit 1; }
  mv /persist/claude-auth/.credentials.json /persist/claude/.credentials.json
  claude auth status --json | jq -e ".loggedIn == false" || exit 1
  env -u CLAUDE_SECURESTORAGE_CONFIG_DIR claude auth status --json | jq -e ".loggedIn == true"' \
  -e CLAUDE_SECURESTORAGE_CONFIG_DIR=/persist/claude-auth --entrypoint ""
