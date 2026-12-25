# syntax=docker/dockerfile:1
#
# dev-system base image: ghcr.io/cbundy/dev-system/base - the factory image.
#
# It is built on the agent-stack base image, ghcr.io/cbundy/agent-stack/base
# (cbundy/agent-stack): the agent environment - Node LTS, Claude Code, codex, uv,
# agentsview, gh, git, the Hindsight client, the /persist contract and the start-up
# that brings up Remote Control. This file adds everything the factory needs: the
# fabriek-* commands, the factory database tooling, the event push, the worker
# heartbeat, treehouse, psql and the fabriek plugin. It keeps the base's ENTRYPOINT,
# CMD, user, /persist contract and devcontainer metadata, and adds to its start-up,
# health check and stop through the base's drop-in folders (init.d, doctor.d, stop.d,
# persist-dirs.d).
#
# See images/base/README.md for the factory's part and cbundy/agent-stack's
# images/base/README.md for the base's. Build context is the repo root, so the image
# can reuse the callum-tools feature scripts instead of forking them:
#
#   docker build -f images/base/Dockerfile .
#
# AGENT_STACK_VERSION is the one pin of the base: this file builds on the image of
# that version, and scripts/agent-stack-sync.sh keeps this repo's copies of the base's
# files (images/base/AGENT_STACK_FILES) at the git tag of the same version. To move to
# a newer base, raise it here and run `sh scripts/agent-stack-sync.sh`. The image tag
# is mutable: the base rebuilds each released version weekly with fresh OS packages.
ARG AGENT_STACK_VERSION=1.1.1
FROM ghcr.io/cbundy/agent-stack/base:${AGENT_STACK_VERSION}

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

USER root

# Changing this value (the publish workflow passes the run date) invalidates
# every layer below it, so a scheduled rebuild really does pick up fresh OS
# packages and the latest treehouse instead of replaying cached layers.
ARG CACHE_BUST=static

# psql: the factory event push, the worker heartbeat, dev-query and the factory
# database tooling all talk to PostgreSQL with it.
RUN echo "cache bust: ${CACHE_BUST}" \
  && apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/*

# The factory event log's directory joins the persistence contract through
# persist-dirs.d (persist.sh): CALLUM_EVENTS_DIR relocates it.
RUN install -d -o 1000 -g 1000 -m 0700 /persist/events \
  && echo "/persist/events CALLUM_EVENTS_DIR" > /usr/local/share/dev-system/persist-dirs.d/50-fabriek \
  && chmod 0644 /usr/local/share/dev-system/persist-dirs.d/50-fabriek

# On OpenCode (FABRIEK_ENGINE, fabriek-start) one more directory: OpenCode's settings, its sessions and the
# loop's state. It has a list of its own, the base's with this one behind it (fabriek-engine), since a container
# on Claude Code has no use for the directory and would report a missing volume for it.
RUN install -d -o 1000 -g 1000 -m 0700 /persist/opencode \
  && cd /usr/local/share/dev-system \
  && { cat persist-dirs; echo "/persist/opencode FABRIEK_OPENCODE_DIR"; } > persist-dirs-opencode \
  && chmod 0644 persist-dirs-opencode \
  && ln -s persist-dirs.d persist-dirs-opencode.d

# The OpenCode server at the version that the factory's plugin pins, fetched and checked by the plugin's own
# script. The plugins themselves come with the scripts, below, from the same commit.
COPY plugins/factory-loop-opencode/package.json /opt/fabriek/plugins/factory-loop-opencode/
COPY plugins/factory-loop-opencode/bin/opencode.mjs /opt/fabriek/plugins/factory-loop-opencode/bin/
RUN XDG_CACHE_HOME=/opt/fabriek/cache node /opt/fabriek/plugins/factory-loop-opencode/bin/opencode.mjs --install \
  && chown -R root:root /opt/fabriek \
  && chmod -R a+rX /opt/fabriek

USER node

# treehouse uses the repo's own installer, not its upstream one: that one asks
# api.github.com for the latest tag, and the anonymous rate limit (403) made
# image builds flake (#356). This one reads the releases/latest redirect.
COPY --chown=node:node --chmod=0755 features/src/callum-tools/install-treehouse.sh /tmp/install-treehouse.sh
RUN /tmp/install-treehouse.sh /home/node/.local/bin \
  && rm -f /tmp/install-treehouse.sh \
  && treehouse --version

# Scripts come after the tool install, so editing one does not download
# treehouse again on the next build.
USER root

# Shared scripts from the callum-tools feature, staged at the same path the
# feature uses (the callum-flow skills call the watchers and usage-check.sh
# there). usage-check.sh is image-only: the deprecated feature does not ship it.
COPY --chmod=0755 \
  features/src/callum-tools/check-pr-linkage.sh \
  features/src/callum-tools/queue-watch.sh \
  features/src/callum-tools/usage-check.sh \
  /usr/local/share/callum-tools/

COPY --chmod=0755 \
  images/base/dev-query \
  images/base/fabriek-event \
  images/base/callum-flow-event \
  images/base/fabriek-dual-write-check \
  images/base/callum-flow-dual-write-check \
  images/base/fabriek-merge-guard \
  images/base/callum-flow-merge-guard \
  images/base/fabriek-patch-id \
  images/base/callum-flow-patch-id \
  images/base/fabriek-test-weakening \
  images/base/callum-flow-test-weakening \
  images/base/fabriek-rollout \
  images/base/callum-flow-rollout \
  images/base/fabriek-merge \
  images/base/callum-flow-merge \
  images/base/fabriek-claim \
  images/base/callum-flow-claim \
  images/base/fabriek-milestone \
  images/base/callum-flow-milestone \
  images/base/fabriek-released \
  images/base/callum-flow-released \
  images/base/fabriek-implementer-route \
  images/base/callum-flow-implementer-route \
  images/base/fabriek-designer-route \
  images/base/callum-flow-designer-route \
  images/base/fabriek-issue-read \
  images/base/callum-flow-issue-read \
  images/base/fabriek-sweep \
  images/base/callum-flow-sweep \
  images/base/fabriek-evaluate \
  images/base/callum-flow-evaluate \
  images/base/fabriek-factory-state \
  images/base/callum-flow-factory-state \
  images/base/factory-db-bootstrap \
  images/base/factory-db-migrate \
  images/base/fabriek-evidence-upload \
  images/base/callum-flow-evidence-upload \
  images/base/fabriek-capture \
  images/base/callum-flow-capture \
  images/base/fabriek-start \
  images/base/opencode \
  /usr/local/bin/
COPY --chmod=0755 images/base/event-push-loop images/base/factory-event-push-loop images/base/heartbeat-loop images/base/heartbeat-state images/base/fabriek-engine /usr/local/share/dev-system/
# The migrations factory-db-bootstrap applies (cbundy/dev-system#646); it finds them here.
COPY --chmod=0644 images/base/factory-db/migrations/*.sql /usr/local/share/dev-system/factory-db/migrations/
# The claim rule fabriek-claim and fabriek-sweep share (cbundy/dev-system#660), and fabriek-env.sh / fabriek-env.js,
# the FABRIEK_ settings' fallback to the old CALLUM_FLOW_ names every factory command loads.
COPY --chmod=0644 images/base/claim-events.sh images/base/fabriek-env.sh images/base/fabriek-env.js /usr/local/share/dev-system/
COPY --chmod=0644 images/base/factory-db.sh images/base/github-health.sh \
  images/base/factory-event-translate.js images/base/factory-source.js images/base/evaluate-new-events.js images/base/factory-event-write.js images/base/release-contents.js images/base/factory-event-shapes.json \
  images/base/trusted-authors.sh images/base/opencode.sh \
  /usr/local/share/dev-system/
# The factory's plugins, for the engine that loads them from a folder (OpenCode). They are root's, so that no agent
# changes them.
COPY plugins /opt/fabriek/plugins
# The factory's drop-ins: its start-up steps (schema migrate, event push, heartbeat), its health
# checks, and the heartbeat's final beat when the container stops.
COPY --chmod=0644 images/base/init.d/50-fabriek.sh /usr/local/share/dev-system/init.d/
COPY --chmod=0644 images/base/doctor.d/50-fabriek.sh images/base/doctor.d/60-opencode.sh /usr/local/share/dev-system/doctor.d/
COPY --chmod=0755 images/base/stop.d/50-fabriek /usr/local/share/dev-system/stop.d/
# COPY --chmod gives the directories it creates the files' mode, so node could not traverse them (cbundy/dev-system#797).
RUN chmod 0755 /usr/local/share/dev-system/factory-db /usr/local/share/dev-system/factory-db/migrations

USER node

# The base's own commands go through the engine's switch, which is ahead of them on the PATH (fabriek-engine).
RUN for c in dev-init dev-doctor dev-login dev-remote-control; do \
    ln -s /usr/local/share/dev-system/fabriek-engine "/home/node/.local/bin/$c" || exit 1; \
  done

# The Claude plugins every factory workspace gets (cbundy/dev-system#148): dev-init
# installs each one on every start, with or without a repo, so the fabriek
# skills (onboard, update-dev and the rest) are in
# every first Claude session. fabriek was named callum-flow: plugins.sh treats
# callum-flow@callum as its twin and keeps exactly one of the two installed. A whitespace-separated list of
# <plugin>@<marketplace>=<marketplace source> entries (see plugins.sh). A
# per-repo image (ENV DEV_DEFAULT_PLUGINS=...) or the runtime's environment
# can change it; empty installs none. The default is pinned to the plugin
# release current at image build (DEV_PLUGIN_REF, a tag such as v0.10.0, set by
# publish-base-image.yml, which fails without one), so a repo with no
# settings file gets a release, not main. A repo's committed .claude/settings.json
# that declares a ref wins over this pin (cbundy/dev-system#215); one that
# declares the marketplace with no ref takes this pin (#373).
# The empty default is only for ad-hoc local builds; published images always set it.
ARG DEV_PLUGIN_REF=
ENV DEV_DEFAULT_PLUGINS=fabriek@callum=cbundy/dev-system${DEV_PLUGIN_REF:+#$DEV_PLUGIN_REF}

# The factory image's release stamp replaces the base's (cbundy/dev-system#271): dev-version
# and the fleet read image-release as "the base image", which for a factory container is this
# one. Version, revision and date are this image's own; the pins of the tools the base installs
# (agentsview, coder, the Hindsight client) are carried over from the base's stamp, and
# AGENT_IMAGE, AGENT_VERSION and AGENT_REVISION record the base it was built on.
ARG VERSION=0.0.0-dev
ARG REVISION=unknown
ARG CREATED=unknown
USER root
RUN f=/usr/local/share/dev-system/image-release \
  && get() { sed -n "s/^$1=//p" "$f" | sed -n 1p; } \
  && agent_image=$(get IMAGE) && agent_version=$(get VERSION) && agent_revision=$(get REVISION) \
  && [ -n "$agent_image" ] && [ -n "$agent_version" ] \
  && { printf '%s\n' \
         "IMAGE=ghcr.io/cbundy/dev-system/base" \
         "VERSION=${VERSION}" \
         "REVISION=${REVISION}" \
         "CREATED=${CREATED}"; \
       grep -vE '^(IMAGE|VERSION|REVISION|CREATED)=' "$f"; \
       printf '%s\n' \
         "DEV_PLUGIN_REF=${DEV_PLUGIN_REF}" \
         "AGENT_IMAGE=${agent_image}" \
         "AGENT_VERSION=${agent_version}" \
         "AGENT_REVISION=${agent_revision}"; } > "$f.new" \
  && mv "$f.new" "$f" \
  && chmod 0644 "$f"
USER node
LABEL org.opencontainers.image.source="https://github.com/cbundy/dev-system" \
  org.opencontainers.image.revision="${REVISION}" \
  org.opencontainers.image.version="${VERSION}" \
  org.opencontainers.image.created="${CREATED}" \
  org.opencontainers.image.title="dev-system base" \
  org.opencontainers.image.description="The agent-stack base image plus the factory: fabriek commands, factory database tooling, event push, worker heartbeat, treehouse and psql. Tags are mutable; pin by digest if you need reproducibility." \
  dev.cbundy.persist="/persist/claude,/persist/claude-auth,/persist/codex,/persist/gh,/persist/agentsview,/persist/dev-restart-self,/persist/events"
