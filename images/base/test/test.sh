#!/bin/bash
# Container scripts are single-quoted on purpose: they expand inside the image.
# shellcheck disable=SC2016
#
# Container tests for the dev-system base image, the factory image (cbundy/dev-system#1401).
#
# Usage: images/base/test/test.sh <image> [group ...]
#        images/base/test/test.sh --list-groups
#
# The image is built on cbundy/agent-stack's base image, so it is tested in two parts:
#
# - The base's own suite, cbundy/agent-stack's images/base/test/test.sh at the release the
#   Dockerfile pins (AGENT_STACK_VERSION), run against this image in its mode for an image built
#   on the base (IMAGE_DERIVED=1): every check of the base's behaviour must still hold with the
#   factory added. Its groups are BASE_GROUPS below.
# - The factory's checks, the files in factory/ beside this script, which use that suite's
#   helpers (its lib.sh: check, in_image, put_secret and the rest). Their groups are in
#   FACTORY_GROUPS_TABLE below.
#
# With no group it runs everything, the base's groups first: the single entrypoint for a Docker
# host. publish-base-image.yml runs one group per parallel job against the same built image, and
# its matrix lists exactly the groups --list-groups prints (groups.test.sh, part of `npm test`).
#
# cbundy/agent-stack is read from AGENT_STACK_DIR (the workflow checks it out at the pinned
# tag). Unset, it is fetched at that tag into .agent-stack/ at the repo root (gitignored).
#
# Runs on a Docker host against an already-built image. The factory's sections need the network
# (section 2's real plugin install fetches fabriek from GitHub) and a throwaway postgres (sections 4 and 5).
set -euo pipefail

# The groups of cbundy/agent-stack's suite at the pinned release. A run checks this list against
# the suite's own --list-groups, so a base release that changes its groups cannot go unnoticed.
BASE_GROUPS="basics init-plugins devcontainer-telemetry entrypoint agentsview-repo logins"

# Factory group -> section numbers in factory/. Every section is in exactly one group
# (groups.test.sh). Needs: 2 the network, 4 and 5 a throwaway postgres.
FACTORY_GROUPS_TABLE="
factory: 1 2 3
factory-database: 4
factory-opencode: 5
"

# shellcheck disable=SC2086 # the group names are split on purpose
base_groups() {
  printf '%s\n' $BASE_GROUPS
}

factory_groups() {
  printf '%s\n' "$FACTORY_GROUPS_TABLE" | sed -n 's/^\([a-z-]*\):.*/\1/p'
}

if [ "${1:-}" = --list-groups ]; then
  base_groups
  factory_groups
  exit 0
fi

IMAGE="${1:?usage: test.sh <image> [group ...]}"
shift
TEST_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$TEST_DIR/../../.." && pwd)"

# Sort the arguments into the base's groups and the factory's; no arguments means all of them.
# An unknown group is refused here, before anything is fetched or run.
base_wanted=""
factory_wanted=""
if [ "$#" -eq 0 ]; then
  base_wanted=$BASE_GROUPS
  factory_wanted=$(factory_groups | tr '\n' ' ')
else
  for arg in "$@"; do
    if base_groups | grep -qxF -- "$arg"; then
      base_wanted="$base_wanted $arg"
    elif factory_groups | grep -qxF -- "$arg"; then
      factory_wanted="$factory_wanted $arg"
    else
      echo "test.sh: unknown group '$arg' (groups: $BASE_GROUPS $(factory_groups | tr '\n' ' '))" >&2
      exit 2
    fi
  done
fi

# cbundy/agent-stack at the pinned release.
AGENT_STACK_VERSION=$(sed -n 's/^ARG AGENT_STACK_VERSION=//p' "$ROOT/images/base/Dockerfile" | sed -n 1p)
[ -n "$AGENT_STACK_VERSION" ] || {
  echo "test.sh: no ARG AGENT_STACK_VERSION= in images/base/Dockerfile" >&2
  exit 2
}
export AGENT_STACK_VERSION
AGENT_STACK_DIR="${AGENT_STACK_DIR:-$ROOT/.agent-stack}"
if [ ! -f "$AGENT_STACK_DIR/images/base/test/test.sh" ]; then
  rm -rf "$AGENT_STACK_DIR"
  git clone --quiet --depth 1 --branch "v$AGENT_STACK_VERSION" https://github.com/cbundy/agent-stack.git "$AGENT_STACK_DIR"
fi
have=$(tr -d '[:space:]' < "$AGENT_STACK_DIR/images/base/VERSION")
if [ "$have" != "$AGENT_STACK_VERSION" ]; then
  echo "test.sh: $AGENT_STACK_DIR is cbundy/agent-stack $have, but the Dockerfile pins $AGENT_STACK_VERSION (remove the directory, or check out v$AGENT_STACK_VERSION there)" >&2
  exit 2
fi
BASE_TEST="$AGENT_STACK_DIR/images/base/test"
if [ "$("$BASE_TEST/test.sh" --list-groups | sort | tr '\n' ' ')" != "$(base_groups | sort | tr '\n' ' ')" ]; then
  echo "test.sh: cbundy/agent-stack $AGENT_STACK_VERSION has the groups [$("$BASE_TEST/test.sh" --list-groups | tr '\n' ' ')], not BASE_GROUPS [$BASE_GROUPS]: bring BASE_GROUPS and the workflow's matrix in step" >&2
  exit 2
fi

status=0

# The base's suite, against this image as one built on the base: its base-only checks are
# skipped, /persist/events is the directory this image adds, the release stamp names this
# image, and the devcontainer check uses this repo's template (which also mounts events).
if [ -n "${base_wanted// /}" ]; then
  # shellcheck disable=SC2086 # the group names are split on purpose
  IMAGE_DERIVED=1 PERSIST_EXTRA_NAMES=events IMAGE_NAME=ghcr.io/cbundy/dev-system/base \
    DEVCONTAINER_TEMPLATE="$ROOT/templates/.devcontainer/devcontainer.base-image.json" \
    "$BASE_TEST/test.sh" "$IMAGE" $base_wanted || status=1
fi

# The factory's sections, with the base suite's helpers.
if [ -n "${factory_wanted// /}" ]; then
  wanted=""
  for g in $factory_wanted; do
    wanted="$wanted $(sed -n "s/^$g: *//p" <<< "$FACTORY_GROUPS_TABLE")"
  done
  # shellcheck source=/dev/null
  . "$BASE_TEST/lib.sh"
  for n in $wanted; do
    # shellcheck source=/dev/null
    . "$TEST_DIR"/factory/"$(printf '%02d' "$((10#$n))")"-*.sh
  done
  echo
  echo "$PASSES passed, $FAILURES failed, $SKIPS skipped (factory sections)"
  [ "$FAILURES" -eq 0 ] || status=1
fi

exit "$status"
