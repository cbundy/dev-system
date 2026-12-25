# shellcheck shell=bash
# shellcheck disable=SC2016,SC2154
#
# The factory on OpenCode with nothing but Docker (cbundy/dev-system#1413): docs/run-with-docker.md, whose own
# commands these are, with a PostgreSQL beside it. There is no Coder, no Claude login and no way to a model service:
# GitHub, the repository on it and the model are stand-ins (opencode/), and what starts the model is a start-up step
# of the test's own. Sourced by test.sh after cbundy/agent-stack's lib.sh, which provides IMAGE, RUN_ID, check,
# wait_until and the rest; never run directly.

echo "== factory 5. opencode"

oc=$RUN_ID-fabriek
oc_page=$TEST_DIR/../../../docs/run-with-docker.md
oc_mocks=$TEST_DIR/factory/opencode
OC_KEY="sk-or-$RUN_ID-key"
OC_TOKEN="ghp_$RUN_ID-token"

# What the page's reader does not add: the stand-ins, and no way to OpenRouter.
oc_more="--label $RUN_ID --add-host openrouter.ai:127.0.0.1 -v $RUN_ID-remote:/srv:ro \
-v $oc_mocks/gh:/home/node/.local/bin/gh:ro -v $oc_mocks/git:/home/node/.local/bin/git:ro \
-v $oc_mocks/model.mjs:/opt/test/model.mjs:ro \
-v $oc_mocks/init.sh:/usr/local/share/dev-system/init.d/90-test.sh:ro \
-v $oc_mocks/doctor.sh:/usr/local/share/dev-system/doctor.d/90-test.sh:ro"

# page <name>: the commands of the page's block of that name, with this run's own names. The image under test is in
# no registry, so it is not pulled. The factory gets every default of the image: lib.sh's docker would change one.
page() {
  awk -v want="<!-- test: $1 -->" '$0 == want { f = 1; next } f == 1 && /^```bash$/ { f = 2; next } f == 2 && /^```$/ { exit } f == 2' "$oc_page" \
    | sed -e "s#^IMAGE=.*#IMAGE='$IMAGE'#" -e '/^docker pull /d' \
      -e "s#https://github.com/you/your-repo#https://github.com/acme/widgets#" \
      -e "s#^docker run -d --name fabriek #command docker run -d --name $oc $oc_more #" -e "s#--name fabriek-db #--name $oc-db --label $RUN_ID #" \
      -e "s#network create fabriek#network create --label $RUN_ID $oc#" -e "s#--network fabriek#--network $oc#" \
      -e "s#@fabriek-db:#@$oc-db:#" -e "s#-v fabriek-#-v $oc-#g" \
      -e "s#docker \(logs\|exec\|exec -it\|stop\|rm\|restart\) fabriek#docker \1 $oc#g"
}
# follow <name>: runs them in this shell, as the page's reader does.
follow() {
  local commands
  commands=$(page "$1")
  [ -n "$commands" ] || { echo "$oc_page has no block '$1'"; return 1; }
  eval "$commands"
}

# oc_in <script> [argument]: runs a script in the factory's container, with the argument in $0
oc_in() { docker exec "$oc" bash -c "$@"; }
# oc_is <wanted> <query>: whether that is what the database answers
oc_psql() { docker exec "$oc-db" psql -U postgres -d factory -tAc "$1"; }
oc_is() { [ "$(oc_psql "$2")" = "$1" ]; }
# oc_api <method> <path> [body]: asks the factory's server, from inside the container
oc_api() {
  docker exec -i "$oc" bash -c '
    file=$HOME/.local/state/opencode/service.json; body=$(cat)
    curl -sf --max-time 30 -u "opencode:$(jq -r .password "$file")" -X "$0" "$(jq -r .url "$file")/api/$1" \
      ${body:+-H "content-type: application/json" -d "$body"}' "$1" "$2" <<< "${3:-}"
}
oc_conversation() { oc_api GET 'session?limit=100' | jq -r '[.data[] | select(.agent == "factory") | .id] | join(" ")'; }
oc_said() { oc_api GET "session/$(oc_conversation)/message?limit=50"; }
oc_says() { oc_said | grep -qF -- "$1"; }
oc_server() { oc_in 'jq .pid ~/.local/state/opencode/service.json'; }
oc_loop=/persist/opencode/config/factory-loop/acme__widgets
# oc_passes: how many passes the loop has made, in every container that had this volume
oc_passes() { oc_in "cat $oc_loop/decisions-*.jsonl" 2> /dev/null | jq -s '[.[] | select(.pass != null)] | length'; }
oc_passed() { [ "$(oc_passes)" -gt "$1" ]; }
# oc_runs <times>: whether the log has said so often that the factory runs
oc_runs() { [ "$(docker logs "$oc" 2>&1 | grep -c 'fabriek-start: the factory runs, on OpenCode')" -ge "$1" ]; }
oc_logs() { docker logs "$oc" 2>&1 | tail -n 40; }

# --- the page, up to a factory that runs --------------------------------------------------------------------

oc_bootstrap() { follow database && wait_until 60 docker exec "$oc-db" pg_isready -U postgres -h 127.0.0.1 && follow bootstrap; }
check "page: a PostgreSQL, the factory's database in it, and its addresses on the volumes" oc_bootstrap
oc_secrets() { follow secrets < <(printf '%s\n%s\n' "$OC_TOKEN" "$OC_KEY"); }
check "page: the token and the key are written to files" oc_secrets

# The repository on GitHub, and OpenCode's settings with the scripted model, as an owner could have put them there.
oc_prepare() {
  docker run --rm --user root --entrypoint "" -v "$RUN_ID-remote:/srv" "$IMAGE" bash -c '
    git init -q -b main /tmp/seed && cd /tmp/seed && echo widgets > README.md && git add -A &&
    git -c user.name=t -c user.email=t@example.com commit -qm first &&
    git clone -q --bare /tmp/seed /srv/widgets.git && chown -R 1000:1000 /srv' || return 1
  docker run --rm -i --entrypoint "" -v "$oc-persist:/persist" "$IMAGE" bash -c '
    mkdir -p /persist/opencode/config && cat > /persist/opencode/config/opencode.json' <<'JSON'
{
  "model": "scripted/default",
  "providers": {
    "scripted": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:4999/v1", "apiKey": "none" },
      "models": { "default": {} }
    }
  },
  "plugins": [{ "package": "/opt/fabriek/plugins/factory-loop-opencode", "options": { "mainModel": "scripted/default" } }]
}
JSON
}
check "(the test's own repository, and the scripted model)" oc_prepare

oc_start() {
  follow start || return 1
  if wait_until 180 oc_runs 1 && wait_until 60 oc_passed 0; then return 0; fi
  oc_logs
  return 1
}
check "page: the factory starts: its plugin is active, and the loop makes a pass" oc_start

oc_look() {
  local out want
  # the first heartbeat and the event push may still be on their way
  wait_until 90 docker exec "$oc" dev-doctor > /dev/null 2>&1
  out=$(follow look 2>&1) || { echo "$out"; return 1; }
  for want in "the model key is there (/run/secrets/dev-system/openrouter-api-key)" "the budget is set: 50 dollars" \
    "OpenCode 2." "the factory's plugin is active in /workspaces/widgets" "factory database (writer)" \
    "factory database (reader)" "a check of the test's own"; do
    grep -qF -- "OK   $want" <<< "$out" || { echo "$out"; echo "no: $want"; return 1; }
  done
}
check "page: dev-doctor finds everything in order, a check that was dropped in included" oc_look
check "a start-up step that was dropped in ran" oc_in 'test -e /tmp/test-init-ran'

oc_bare() {
  if docker exec "$oc" env | grep -iE '^(CODER|HAPPIER|ANTHROPIC|DEV_CODER)'; then return 1; fi
  if docker logs "$oc" 2>&1 | grep -v 'not needed' | grep -iE '(claude|codex).*(log(ged)? ?in|sign)|dev-login'; then return 1; fi
  oc_in '! test -e /persist/claude/.credentials.json && ! pgrep -a -x claude'
}
check "there is nothing of Coder, Happier or Claude, and no login is asked for" oc_bare

oc_observes() {
  local seen
  seen=$(oc_in "cat $oc_loop/decisions-*.jsonl" | jq -c 'select(.pass != null) | {mode, executed, device}' | sort -u)
  echo "$seen"
  [ "$seen" = '{"mode":"observe","executed":false,"device":"my-factory"}' ]
}
check "the loop observes, under the factory's own name, and does nothing" oc_observes

# In observe mode the loop keeps its events to itself. What reaches the database is the entry of the start, and the
# heartbeat with the loop's settings in it.
oc_database() {
  wait_until 120 oc_is 'my-factory|acme/widgets|observe' "select device, repo, config->'settings'->>'mode' from factory.workers" &&
    wait_until 60 oc_is loop_entry "select distinct type from factory.event_store where device = 'my-factory' and type = 'loop_entry'" &&
    wait_until 90 oc_is '[]' 'select critical_failures from factory.workers' && return 0
  oc_psql "select device, repo, state, critical_failures, config->'settings'->>'mode' from factory.workers"
  oc_psql 'select type, device from factory.event_store'
  return 1
}
check "its log entries and its heartbeat reach the database, with the loop's settings and nothing wrong" oc_database

oc_talk() {
  local out server
  server=$(oc_server)
  # a terminal, for ten seconds
  out=$(sleep 10 | TERM=xterm-256color timeout 10 script -qec "stty cols 160 rows 45; $(page talk)" /dev/null 2>&1 | tr -d '\000')
  grep -qF widgets <<< "$out" || { cat -v <<< "$out" | tail -c 3000; return 1; }
  [ "$(oc_server)" = "$server" ] || { echo "another server runs"; return 1; }
}
check "page: the client opens the factory's conversation, on the same server" oc_talk

oc_update() {
  local passes
  passes=$(oc_passes)
  oc_api POST "session/$(oc_conversation)/command" '{"name":"factory","text":"update now"}' &&
    wait_until 30 oc_says 'this container cannot restart itself: not running in a Coder workspace' &&
    wait_until 30 oc_says 'start it again from the newer image, on the same volumes' && wait_until 150 oc_passed "$passes" && return 0
  oc_said
  return 1
}
check "/factory update says that this container cannot restart itself, and what to do; the loop goes on" oc_update

# --- who can reach what -------------------------------------------------------------------------------------

oc_closed() {
  oc_in 'for d in .config .local/share .local/state; do [ "$(stat -Lc %m ~/$d/opencode)" = /persist ] || exit 1; done' || return 1
  [ "$(oc_in 'curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:4096/api/session')" = 401 ] || return 1
  [ -z "$(docker port "$oc")" ] || return 1
  if docker run --rm --network "$oc" --entrypoint "" "$IMAGE" curl -s --max-time 5 "http://$oc:4096/api/session"; then return 1; fi
}
check "what OpenCode keeps is on the volume; its server wants its password, and only the container reaches it" oc_closed

# The scripted model runs `env` when it is asked for the environment, with the tool that every agent has.
oc_agent() {
  local out
  if ! oc_api POST "session/$(oc_conversation)/prompt" '{"text":"Show the environment."}' > /dev/null ||
    ! wait_until 60 oc_says 'FABRIEK_ENGINE=opencode'; then oc_said; return 1; fi
  out=$(oc_said)
  if grep -oE "OPENROUTER_API_KEY=.{8}|$OC_KEY|$OC_TOKEN" <<< "$out"; then return 1; fi
}
check "an agent's command does not have the model key" oc_agent

oc_secret() {
  local password
  password=$(docker exec "$oc-db" printenv POSTGRES_PASSWORD) || return 1
  if docker logs "$oc" 2>&1 | grep -F -e "$OC_KEY" -e "$OC_TOKEN" -e "$password"; then return 1; fi
  if docker inspect "$oc" | grep -F -e "$OC_KEY" -e "$OC_TOKEN" -e "$password"; then return 1; fi
  # in the container: the server has it, and so has a helper that it starts for its terminals; no other process does,
  # and no file but its own
  docker exec -i "$oc" bash -c '
    read -r key; rc=0
    has() { tr "\0" "\n" 2> /dev/null < "$1" | grep -qF -- "$key"; }
    has "/proc/$0/environ" || { echo "the server has no key"; rc=1; }
    for p in /proc/[0-9]*; do
      case "$(readlink "$p/exe")" in */opencode-pty) continue ;; esac
      [ "$p" = "/proc/$0" ] || ! has "$p/environ" || { echo "in the environment of: $(tr "\0" " " < "$p/cmdline")"; rc=1; }
      ! has "$p/cmdline" || { echo "on the command line of process ${p#/proc/}"; rc=1; }
    done
    if grep -rlF -- "$key" /persist /workspaces /tmp /home/node 2> /dev/null; then rc=1; fi
    exit $rc' "$(oc_server)" <<< "$OC_KEY"
}
check "the model key is in the server and its own terminal helper alone: in no log, no other process and no other file" oc_secret

# --- it carries on ------------------------------------------------------------------------------------------

# oc_goes_on <times that the log says it runs> <conversation> <passes>
oc_goes_on() {
  if wait_until 180 oc_runs "$1" && wait_until 90 oc_passed "$3" && [ "$(oc_conversation)" = "$2" ]; then return 0; fi
  echo "the conversation was $2, and is $(oc_conversation)"
  oc_logs
  return 1
}
oc_restart() {
  local was passes
  was=$(oc_conversation) && [ -n "$was" ] && passes=$(oc_passes) && docker restart -t 60 "$oc" && oc_goes_on 2 "$was" "$passes" &&
    docker logs "$oc" 2>&1 | grep -F "fabriek-start: stopping OpenCode"
}
check "after docker restart it goes on, with the same conversation" oc_restart
oc_renew() {
  local was passes
  was=$(oc_conversation) && [ -n "$was" ] && passes=$(oc_passes) && follow update && follow start && oc_goes_on 1 "$was" "$passes"
}
check "page: a new container on the same volumes goes on, with the same conversation" oc_renew
oc_password() { oc_in 'jq -er .password ~/.local/state/opencode/service.json'; }
oc_another() {
  local was now
  was=$(oc_password) && follow password || return 1
  if ! wait_until 180 oc_runs 2 || ! now=$(oc_password); then oc_logs; return 1; fi
  [ "$was" != "$now" ] || { echo "it is still the same"; return 1; }
}
check "page: the server gets another password" oc_another

# --- what goes wrong ----------------------------------------------------------------------------------------

# A second container on the same checkout, as far as the first can tell: one that has the loop's lock.
oc_waits() {
  local out
  docker stop -t 60 "$oc" > /dev/null &&
    run_bg --name "$oc-other" --entrypoint "" -v "$oc-workspaces:/workspaces" "$IMAGE" flock /workspaces/widgets/.git/factory-loop.lock sleep 600 &&
    docker start "$oc" > /dev/null || return 1
  wait_until 180 logs_have "$oc" "the factory does NOT run: its loop waits: another copy of the plugin runs the loop of this checkout" || { oc_logs; return 1; }
  if out=$(docker exec "$oc" dev-doctor 2>&1); then echo "$out"; return 1; fi
  grep -F 'FAIL the factory does not run: its loop waits: another copy of the plugin' <<< "$out" || { echo "$out"; return 1; }
  docker rm -f "$oc-other" > /dev/null
  wait_until 60 oc_runs 3 || { oc_logs; return 1; }
}
check "while another container runs the loop of the same checkout, the log and dev-doctor say that this one does not" oc_waits

oc_broken() {
  local out
  docker rm -f "$oc" > /dev/null
  docker run --rm --user root --entrypoint "" -v "$RUN_ID-plugins:/plugins" "$IMAGE" bash -c '
    cp -r /opt/fabriek/plugins/. /plugins/ && echo "throw new Error(\"broken on purpose\")" > /plugins/factory-loop-opencode/index.ts' || return 1
  oc_more="$oc_more -v $RUN_ID-plugins:/opt/test/plugins:ro -e FABRIEK_OPENCODE_PLUGIN=/opt/test/plugins/factory-loop-opencode"
  follow start || return 1
  wait_until 180 logs_have "$oc" "the factory does NOT run: its plugin did not load" || { oc_logs; return 1; }
  if out=$(docker exec "$oc" dev-doctor 2>&1); then echo "$out"; return 1; fi
  grep -E 'FAIL the factory does not run: its plugin did not load: .*broken on purpose' <<< "$out" || { echo "$out"; return 1; }
}
check "with its plugin broken dev-doctor fails, and says why" oc_broken

oc_typo() {
  run_bg --name "$RUN_ID-typo" -e FABRIEK_ENGINE=opencod "$IMAGE" &&
    wait_until 60 logs_have "$RUN_ID-typo" "FABRIEK_ENGINE is 'opencod', which is neither claude-code nor opencode: no factory is started" || return 1
  sleep 2
  [ "$(docker inspect -f '{{.State.Running}}' "$RUN_ID-typo")" = true ] && stops_within "$RUN_ID-typo" 10
}
check "an engine that does not exist starts nothing, says so, and leaves the container up" oc_typo
