# shellcheck shell=bash
# A start-up step of the container test's own (05-opencode.sh), dropped in init.d: it starts the scripted model.
touch /tmp/test-init-ran
setsid -f node /opt/test/model.mjs > /tmp/test-model.log 2>&1 < /dev/null
