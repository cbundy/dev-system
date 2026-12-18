#!/bin/sh
# agent-stack-sync: keeps this repo's copies of the agent-stack base image's files in step with
# the release the factory image is built on (cbundy/dev-system#1401).
#
# The pin is `ARG AGENT_STACK_VERSION=` in images/base/Dockerfile. The files are the ones
# images/base/AGENT_STACK_FILES names. The source is cbundy/agent-stack at the git tag
# v<pin>, which that repo's release puts on the commit the image of that version is built from.
#
# usage: sh scripts/agent-stack-sync.sh           copy each file from the pinned release
#        sh scripts/agent-stack-sync.sh --check   change nothing; exit 1 when a copy differs
#
# --check prints one line per file that differs, is missing here or is missing in the release.
# When the release cannot be fetched (no network) it prints a note and exits 0, unless
# AGENT_STACK_REQUIRE=1 (set in CI), which makes that a failure. AGENT_STACK_SOURCE=<directory>
# reads the release from a checkout of cbundy/agent-stack instead of fetching (tests).
set -u

cd "$(dirname "$0")/.." || exit 1

mode=sync
case "${1:-}" in
  "") ;;
  --check) mode=check ;;
  *)
    echo "usage: agent-stack-sync.sh [--check]" >&2
    exit 2
    ;;
esac

list=images/base/AGENT_STACK_FILES
version=$(sed -n 's/^ARG AGENT_STACK_VERSION=//p' images/base/Dockerfile | sed -n 1p)
case "$version" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *)
    echo "agent-stack-sync: no ARG AGENT_STACK_VERSION=X.Y.Z in images/base/Dockerfile (got '$version')" >&2
    exit 1
    ;;
esac

tmp=""
# shellcheck disable=SC2317,SC2329 # invoked by the trap
cleanup() {
  [ -z "$tmp" ] || rm -rf "$tmp"
}
trap cleanup EXIT

if [ -n "${AGENT_STACK_SOURCE:-}" ]; then
  src=$AGENT_STACK_SOURCE
else
  tmp=$(mktemp -d) || exit 1
  src=$tmp/agent-stack
  if ! GIT_TERMINAL_PROMPT=0 git clone --quiet --depth 1 --branch "v$version" \
    "${AGENT_STACK_REPO:-https://github.com/cbundy/agent-stack.git}" "$src" 2> "$tmp/err"; then
    if [ "$mode" = check ] && [ "${AGENT_STACK_REQUIRE:-}" != 1 ]; then
      echo "agent-stack-sync: could not fetch cbundy/agent-stack v$version, copies not checked ($(sed -n 1p "$tmp/err"))"
      exit 0
    fi
    echo "agent-stack-sync: could not fetch cbundy/agent-stack v$version: $(sed -n 1p "$tmp/err")" >&2
    exit 1
  fi
fi
if [ ! -d "$src/images/base" ]; then
  echo "agent-stack-sync: $src has no images/base" >&2
  exit 1
fi

failed=0
count=0
while IFS= read -r name || [ -n "$name" ]; do
  case "$name" in '' | '#'*) continue ;; esac
  count=$((count + 1))
  from=$src/images/base/$name
  to=images/base/$name
  if [ ! -f "$from" ]; then
    echo "agent-stack-sync: $name is not in cbundy/agent-stack v$version: take it out of $list" >&2
    failed=$((failed + 1))
    continue
  fi
  if [ "$mode" = check ]; then
    if [ ! -f "$to" ]; then
      echo "agent-stack-sync: $to is missing (run: sh scripts/agent-stack-sync.sh)" >&2
      failed=$((failed + 1))
    elif ! cmp -s "$from" "$to"; then
      echo "agent-stack-sync: $to differs from cbundy/agent-stack v$version (never edit it here; run: sh scripts/agent-stack-sync.sh)" >&2
      failed=$((failed + 1))
    fi
  else
    # cp -p keeps the mode: the scripts are executable in the release.
    cp -p "$from" "$to" || failed=$((failed + 1))
  fi
done < "$list"

if [ "$count" -eq 0 ]; then
  echo "agent-stack-sync: $list names no file" >&2
  exit 1
fi
if [ "$failed" -gt 0 ]; then
  exit 1
fi
if [ "$mode" = sync ]; then
  echo "agent-stack-sync: $count file(s) are those of cbundy/agent-stack v$version"
fi
exit 0
