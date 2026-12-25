# shellcheck shell=bash
# shellcheck disable=SC2154 # WARN_ONLY is dev-doctor's
#
# doctor.d/60-opencode.sh: the health checks of a factory on OpenCode (FABRIEK_ENGINE=opencode). A dev-doctor
# drop-in like 50-fabriek.sh. On Claude Code it says nothing.
#
# In order: the engine, the model key, the budget, the database's addresses, and the running factory: its server,
# the version of it, the plugin, and whether that runs the loop. dev-init runs dev-doctor before the factory starts:
# then the last is no failure.

case "${FABRIEK_ENGINE:-claude-code}" in
  claude-code) ;;
  opencode)
    # shellcheck source=../workspace.sh
    . "$DEV_SYSTEM_SHARE/workspace.sh"
    # shellcheck source=../factory-db.sh
    . "$DEV_SYSTEM_SHARE/factory-db.sh"
    # shellcheck source=../opencode.sh
    . "$DEV_SYSTEM_SHARE/opencode.sh"

    if opencode_key > /dev/null; then
      ok "the model key is there ($(opencode_key_from))"
    else
      fail "there is no model key, or it cannot be read: no agent can work" \
        "put it in the file openrouter-api-key in ${DEV_SECRETS_DIR:-/run/secrets/dev-system}, readable by $(id -un), or in OPENROUTER_API_KEY, and start the container again"
    fi

    if oc_problem=$(opencode_budget_problem); then
      fail "$oc_problem: the factory takes no work" \
        "set FABRIEK_BUDGET_USD (dollars a month) and FABRIEK_BUDGET_RESET_DAY (1 to 31), and start the container again"
    else
      ok "the budget is set: ${FABRIEK_BUDGET_USD:-${DEV_CLAUDE_BUDGET_USD:-}} dollars a month"
    fi

    # whether the database answers is 50-fabriek.sh's check
    for oc_role in writer reader; do
      oc_rc=0
      factory_db_url "$oc_role" > /dev/null || oc_rc=$?
      [ "$oc_rc" -ne 1 ] || fail "the factory has no database ($oc_role)" \
        "give it a PostgreSQL: factory-db-bootstrap makes its database and the file factory-db-$oc_role-url (docs/run-with-docker.md)"
    done

    if flock -n "$OPENCODE_LOCK" true 2>/dev/null; then
      if [ "$WARN_ONLY" = true ]; then
        info "the factory has not started yet (fabriek-start)"
      else
        fail "the factory is not running" "start the container again, or run: fabriek-start --post-start"
      fi
    elif oc_problem=$(opencode_in_the_way); then
      fail "the factory is not started: $oc_problem" "do that, and start the container again"
    elif ! oc_main=$(opencode_main); then
      fail "the factory waits for its main checkout: ${DEV_WORKSPACE:-DEV_WORKSPACE} is no git checkout" \
        "set DEV_REPO_URL to the repository, and log gh in when it is private"
    elif ! oc_state=$(opencode_plugin_state "$oc_main"); then
      fail "the OpenCode server does not answer on 127.0.0.1:$OPENCODE_PORT" \
        "it may still be starting; if not, see the container's log, and $OPENCODE_DIR/data/log/opencode.log"
    else
      oc_runs=$(jq -r '.version // empty' "$OPENCODE_DIR/state/service.json" 2>/dev/null)
      oc_pins=$(jq -r '.dependencies["@opencode/cli"] // empty' "$OPENCODE_PLUGIN/package.json" 2>/dev/null)
      if [ "$oc_runs" = "$oc_pins" ]; then
        ok "OpenCode $oc_runs answers on 127.0.0.1:$OPENCODE_PORT"
      else
        fail "OpenCode is version ${oc_runs:-unknown}, and the factory's plugin needs $oc_pins" "start the container again"
      fi
      case "$oc_state" in
        active) ok "the factory's plugin is active in $oc_main, and runs the loop" ;;
        waits*) fail "the factory does not run: its loop waits: ${oc_state#waits: }" "only one container at a time may run the factory of a checkout: stop the other one. If there is none, ask again in a minute, and see $OPENCODE_DIR/config/factory-loop/opencode.log" ;;
        failed*) fail "the factory does not run: its plugin did not load: ${oc_state#failed: }" "repair it, and start the container again ($OPENCODE_PLUGIN)" ;;
        missing) fail "the factory does not run: OpenCode does not load its plugin" "see plugins in $OPENCODE_DIR/config/opencode.json, and start the container again" ;;
        *) fail "the factory's plugin is not active yet: $oc_state" "ask again in a minute; if it stays so, see $OPENCODE_DIR/data/log/opencode.log" ;;
      esac
    fi
    unset oc_problem oc_role oc_rc oc_main oc_state oc_runs oc_pins
    ;;
  *)
    fail "FABRIEK_ENGINE is '$FABRIEK_ENGINE', which is neither claude-code nor opencode: no factory is started" \
      "set it right, and start the container again"
    ;;
esac
