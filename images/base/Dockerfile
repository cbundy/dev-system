# syntax=docker/dockerfile:1
#
# Two images from one file (cbundy/dev-system#1391):
#
#   agent    ghcr.io/cbundy/dev-system/agent - the agent base. A prebuilt agent dev
#            environment - Node LTS, Claude Code, codex, uv, agentsview, gh and git -
#            plus a fixed persistence contract under /persist, a /shared mount point
#            for NAS file sharing and the start-up that brings up Remote Control.
#            Nothing of the factory is in it.
#   factory  ghcr.io/cbundy/dev-system/base - the agent base plus the factory: the
#            fabriek-* commands, the factory database tooling, the event push, the
#            worker heartbeat, treehouse, psql and the fabriek plugin. The default
#            target, and what every repo on the factory builds on.
#
# See images/base/README.md for the contract, the tag policy and how to extend
# these images. Build context is the repo root, so the factory image can reuse the
# callum-tools feature scripts instead of forking them:
#
#   docker build -f images/base/Dockerfile .                  # the factory image
#   docker build -f images/base/Dockerfile --target agent .   # the agent base
#
# Which stage a file belongs to is decided here and nowhere else: the agent stage's
# COPY lists are the agent base, the factory stage's the factory.

ARG BASE_IMAGE=mcr.microsoft.com/devcontainers/javascript-node:24-trixie
FROM ${BASE_IMAGE} AS agent

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Changing this value (the publish workflow passes the run date) invalidates
# every layer below it, so a scheduled rebuild really does pick up fresh OS
# packages and the latest tools instead of replaying cached layers.
ARG CACHE_BUST=static

# OS packages: security updates on top of the base image, the GitHub CLI from
# its official apt repo, the few utilities an agent uses, and tini as
# PID 1 (signal forwarding to dev-entrypoint, which forwards to the command,
# and zombie reaping).
RUN echo "cache bust: ${CACHE_BUST}" \
  && install -d -m 0755 /etc/apt/keyrings \
  && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
    -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
  && chmod 0644 /etc/apt/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update \
  && apt-get upgrade -y \
  && apt-get install -y --no-install-recommends gh jq less openssh-client ripgrep shellcheck tini tmux \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/*

# Persistence contract: one directory per tool, owned by node (1000:1000) so a
# Docker named volume mounted here copies that ownership on first use. No
# VOLUME instruction on purpose - it would silently drop child images' changes
# under /persist and leave anonymous volumes behind.
#
# The one list of these directories (cbundy/dev-system#269): this ARG drives the
# install below, the dev.cbundy.persist label and /usr/local/share/dev-system/
# persist-dirs, which dev-init and dev-doctor read (persist.sh). A new
# /persist/<tool> is a one-word change here; dev-init then creates it on
# existing volumes at the next start. An image built on this one adds its own
# through persist-dirs.d (persist.sh), as the factory stage does for /persist/events.
ARG PERSIST_DIRS="/persist/claude,/persist/claude-auth,/persist/codex,/persist/gh,/persist/agentsview,/persist/dev-restart-self"
RUN install -d -m 0755 /persist /usr/local/share/dev-system \
  && echo "$PERSIST_DIRS" | tr ',' '\n' > /usr/local/share/dev-system/persist-dirs \
  && chmod 0644 /usr/local/share/dev-system/persist-dirs \
  && install -d -o 1000 -g 1000 -m 0700 $(tr '\n' ' ' < /usr/local/share/dev-system/persist-dirs)

# Hindsight memory (cbundy/dev-system#1394): where the client is installed below, owned by node
# so the install runs without root, and the directory of Claude Code's machine-wide settings.
RUN install -d -o 1000 -g 1000 -m 0755 /opt/hindsight \
  && install -d -m 0755 /etc/claude-code

# Shared files: an empty mount point for a NAS share (NFS) beside the code -
# build artifacts and exchange files, never repo checkouts or tool state. The
# image has no default mount (the NAS is site-specific; the runtime supplies
# it) and, as for /persist, no VOLUME. Owned by node, so a plain Docker volume
# mounted here is writable too.
RUN install -d -o 1000 -g 1000 -m 0755 /shared

# Runtime secrets (cbundy/dev-system#103): an empty mount point for a
# read-only secrets directory the runtime supplies - the shared
# dev-system-secrets volume on Docker, a host directory on Coder, a Secret on
# Kubernetes. Never anything in the image: it is public. Owned by node with
# mode 0700, so a new Docker volume mounted here copies that and only node
# can read it. dev-init reads agentsview-pg-url from it (agentsview.sh).
RUN install -d -m 0755 /run/secrets \
  && install -d -o 1000 -g 1000 -m 0700 /run/secrets/dev-system

# Repo checkouts: dev-init clones DEV_REPO_URL into /workspaces/<repo name>
# (cbundy/dev-system#77). An empty mount point for the runtime's workspace
# volume (no VOLUME), owned by node so a Docker named volume mounted here
# copies that ownership and node can clone into it. A checkout lives in a
# directory of its own below it, so a volume root that is never empty (ext4's
# lost+found) does not get in the way. Desktop dev containers bind-mount their
# checkout at /workspaces/<folder> too.
RUN install -d -o 1000 -g 1000 -m 0755 /workspaces

# Agent toolchain, installed as node so every tool can update itself without
# root. Binaries live under /home/node and /usr/local/share/npm-global, never
# under /persist, so pulling a new image always brings fresh binaries.
USER node
ENV PATH=/home/node/.local/bin:${PATH}

# Claude Code: native installer -> ~/.local/bin/claude, versions under
# ~/.local/share/claude. Both are node-owned, so the built-in auto-updater
# works in a running container. DISABLE_AUTOUPDATER is deliberately not set.
# The installer's own config and download cache in ~ are dropped: at run time
# Claude keeps its state in CLAUDE_CONFIG_DIR.
RUN mkdir -p /home/node/.local/bin \
  && curl -fsSL https://claude.ai/install.sh | bash \
  && claude --version \
  && rm -rf /home/node/.claude /home/node/.claude.json

# codex: npm global install, checked to include its helper binaries (a
# standalone codex once shipped without codex-code-mode-host - dev-system#19).
# The base image's npm prefix is node-owned (setgid npm group), which keeps
# `npm i -g` and codex's own updates rootless.
RUN npm install -g @openai/codex \
  && codex --version \
  && find "$(npm prefix -g)/lib/node_modules/@openai/codex" -name codex-code-mode-host -type f -perm -u+x | grep -q .

# uv (cbundy/dev-system#149): the Python bootstrapper, so a Python repo runs
# its gates with `uv run --with ...` / `uvx` and needs no per-repo image just
# for pip or venv (the Debian python3 ships neither). Its official installer
# puts uv and uvx in ~/.local/bin, already on PATH, and leaves the shell
# profiles alone. Its cache (~/.cache/uv), tools and managed Pythons
# (~/.local/share/uv) stay in node's home, never under /persist, and the
# install receipt in ~/.config/uv keeps `uv self update` working.
RUN curl -LsSf https://astral.sh/uv/install.sh \
    | env UV_NO_MODIFY_PATH=1 UV_INSTALL_DIR=/home/node/.local/bin sh \
  && uv --version \
  && uvx --version

# The Hindsight memory client (cbundy/dev-system#1394; images/base/hindsight.sh): the hooks and
# the MCP server that give Claude a memory of each repo's past sessions. Pinned by version, at a
# fixed path that Claude's machine-wide settings (below) and a repo's own .mcp.json can name. A
# real directory, not a symlink into node_modules: the MCP server does not start through one.
# The image carries no server address; with none set at run time the hooks do nothing.
ARG HINDSIGHT_AGENTS_VERSION=0.9.1
RUN npm install --prefix /opt/hindsight --no-audit --no-fund "@vectorize-io/hindsight-coding-agents@${HINDSIGHT_AGENTS_VERSION}" \
  && mv /opt/hindsight/node_modules/@vectorize-io/hindsight-coding-agents /opt/hindsight/coding-agents \
  && rm -rf /opt/hindsight/node_modules /opt/hindsight/package.json /opt/hindsight/package-lock.json \
  && test -f /opt/hindsight/coding-agents/dist/mcp-server.js \
  && test -f /opt/hindsight/coding-agents/dist/claude-hook.js \
  && npm cache clean --force

# Scripts come after the tool installs, so editing one (or bumping the
# feature version) does not re-download every tool on the next build.
USER root

# Claude Code's machine-wide settings: the three Hindsight hooks. Here and not in a repo's
# .claude/settings.json because a Remote Control session runs in a worktree of its own, on a branch
# that may not have that file. The hook paths are the client's, so they change with its version
# above. An image built on this one that needs machine-wide settings of its own replaces this file
# and keeps the hooks in its copy.
COPY --chmod=0644 images/base/claude-managed-settings.json /etc/claude-code/managed-settings.json

# agentsview: pushes this machine's Claude and codex sessions to a central
# PostgreSQL that one `agentsview pg serve` reads (see images/base/README.md).
# Pinned by version and checksum rather than tracking latest: the pushers and
# the central server share a database schema, so an upgrade is a deliberate
# bump here, made together with the server.
ARG AGENTSVIEW_VERSION=0.52.0
ARG AGENTSVIEW_SHA256_AMD64=2435b7ef4029297aeeee9dd3c36cfd9a0b77f83562d8fe763849d97c18c38489
ARG AGENTSVIEW_SHA256_ARM64=215795f34084ec63c41e08c45a23310608be72bf710757d75a14187f17fdf741
RUN arch=$(dpkg --print-architecture) \
  && case "$arch" in \
    amd64) sha256="$AGENTSVIEW_SHA256_AMD64" ;; \
    arm64) sha256="$AGENTSVIEW_SHA256_ARM64" ;; \
    *) echo "agentsview: unsupported architecture $arch" >&2; exit 1 ;; \
  esac \
  && tmp=$(mktemp -d) \
  && curl -fsSL -o "$tmp/agentsview.tar.gz" \
    "https://github.com/kenn-io/agentsview/releases/download/v${AGENTSVIEW_VERSION}/agentsview_${AGENTSVIEW_VERSION}_linux_${arch}.tar.gz" \
  && echo "$sha256  $tmp/agentsview.tar.gz" | sha256sum -c - \
  && tar -xzf "$tmp/agentsview.tar.gz" -C "$tmp" agentsview \
  && install -m 0755 "$tmp/agentsview" /usr/local/bin/agentsview \
  && rm -rf "$tmp" \
  && agentsview --version

# Coder CLI: talks to the Coder deployment this workspace runs on. Pinned by
# version and checksum to the deployment's server version
# (`curl -s "$CODER_AGENT_URL/api/v2/buildinfo"`): a mismatched CLI silently
# ignored --parameter before (cbundy/dev-system#108). Bump all three ARGs
# together when the server is upgraded (checksums: coder_<version>_checksums.txt
# in the release).
ARG CODER_VERSION=2.36.6
ARG CODER_SHA256_AMD64=5579b42bb03e6aa646a9f190862e65a3dadfa6353296ba99553fe95b850329c2
ARG CODER_SHA256_ARM64=8e87fd117dd76fbddd16be757803a58ae0cf11f52791d2ee97765d294e15bf9c
RUN arch=$(dpkg --print-architecture) \
  && case "$arch" in \
    amd64) sha256="$CODER_SHA256_AMD64" ;; \
    arm64) sha256="$CODER_SHA256_ARM64" ;; \
    *) echo "coder: unsupported architecture $arch" >&2; exit 1 ;; \
  esac \
  && tmp=$(mktemp -d) \
  && curl -fsSL -o "$tmp/coder.tar.gz" \
    "https://github.com/coder/coder/releases/download/v${CODER_VERSION}/coder_${CODER_VERSION}_linux_${arch}.tar.gz" \
  && echo "$sha256  $tmp/coder.tar.gz" | sha256sum -c - \
  && tar -xzf "$tmp/coder.tar.gz" -C "$tmp" ./coder \
  && install -m 0755 "$tmp/coder" /usr/local/bin/coder \
  && rm -rf "$tmp" \
  && coder version

# The agent base's own scripts. systemctl replaces the base image's shim of the
# same name, which reports success without systemd (see the script,
# cbundy/dev-system#101).
COPY --chmod=0755 \
  images/base/dev-init \
  images/base/dev-doctor \
  images/base/dev-entrypoint \
  images/base/dev-remote-control \
  images/base/dev-prune-worktrees \
  images/base/dev-restart-self \
  images/base/dev-remote-sessions \
  images/base/dev-version \
  images/base/dev-login \
  images/base/dev-claude-api-key \
  images/base/systemctl \
  /usr/local/bin/
COPY --chmod=0755 images/base/agentsview-push-loop images/base/transcript-push-loop /usr/local/share/dev-system/
COPY --chmod=0644 images/base/dev-login-page.js images/base/workspace.sh images/base/claude-config.sh images/base/agentsview.sh images/base/transcripts.sh images/base/mem-pressure.sh \
  images/base/telemetry.sh images/base/codex-otel.sh images/base/hindsight.sh \
  images/base/gh.sh images/base/claude-auth.sh images/base/exec-hint.sh images/base/plugins.sh images/base/persist.sh \
  /usr/local/share/dev-system/
# Drop-in points, empty here: the start-up steps dev-init sources (init.d), the health checks
# dev-doctor sources (doctor.d), the commands dev-entrypoint runs when the container stops (stop.d)
# and the extra persistence directories (persist-dirs.d). An image built on this one adds its own
# (images/base/README.md, "Start-up steps and health checks of your own").
RUN install -d -m 0755 /usr/local/share/dev-system/init.d /usr/local/share/dev-system/doctor.d \
    /usr/local/share/dev-system/stop.d /usr/local/share/dev-system/persist-dirs.d

# Opt-in OpenTelemetry export (cbundy/dev-system#68): telemetry.sh turns
# Claude Code's export on only when the runtime sets
# OTEL_EXPORTER_OTLP_ENDPOINT. Login shells (coder ssh, tmux windows) read
# /etc/profile.d and interactive bash (docker exec -it ... bash) reads
# /etc/bash.bashrc, so a claude started by hand gets it too;
# dev-remote-control sources it itself.
RUN printf '%s\n' '# Opt-in OpenTelemetry export (cbundy/dev-system#68), see telemetry.sh.' \
    '. /usr/local/share/dev-system/telemetry.sh' > /etc/profile.d/dev-system-telemetry.sh \
  && chmod 0644 /etc/profile.d/dev-system-telemetry.sh \
  && printf '\n%s\n' '. /etc/profile.d/dev-system-telemetry.sh' >> /etc/bash.bashrc

USER node

# Point each tool at its /persist directory. Set after the installs so no
# installer writes into /persist at build time - the directories ship empty.
# agentsview's anonymous telemetry ping and update check are off: the image
# pins its version, and these containers report nothing they were not asked to.
# HINDSIGHT_AUTO_INJECT=pages: once Hindsight is configured, a session's first prompt gets the
# repo's memory pages, not a server-side reflect call (the client's default); a config file's
# own autoInject wins.
# DEV_SHARED_DIR names the shared files mount point, so scripts and agents
# never hard-code /shared; DEV_SECRETS_DIR names the runtime secrets mount
# point the same way.
# CLAUDE_SECURESTORAGE_CONFIG_DIR is deliberately not set here: Claude's
# login stays in CLAUDE_CONFIG_DIR unless the runtime opts in to a shared
# login, by setting it to /persist/claude-auth and mounting a shared volume
# there. It moves only .credentials.json and the locks Claude takes around a
# token refresh, so session history and settings stay per container. The
# variable is not in Claude Code's public docs, so the image tests check that
# every build still honours it.
ENV CLAUDE_CONFIG_DIR=/persist/claude \
  CODEX_HOME=/persist/codex \
  GH_CONFIG_DIR=/persist/gh \
  AGENTSVIEW_DATA_DIR=/persist/agentsview \
  AGENTSVIEW_TELEMETRY_ENABLED=0 \
  AGENTSVIEW_DISABLE_UPDATE_CHECK=1 \
  HINDSIGHT_AUTO_INJECT=pages \
  DEV_SHARED_DIR=/shared \
  DEV_SECRETS_DIR=/run/secrets/dev-system

# The Claude plugins every workspace gets (DEV_DEFAULT_PLUGINS, cbundy/dev-system#148):
# none in the agent base. A whitespace-separated list of
# <plugin>@<marketplace>=<marketplace source> entries (see plugins.sh), which
# dev-init installs on every start. An image built on this one
# (ENV DEV_DEFAULT_PLUGINS=...), or the runtime's environment, sets it; the
# factory stage below sets the fabriek plugin.
ENV DEV_DEFAULT_PLUGINS=

# Headless runs (docker run, Kubernetes, Coder) start Claude with Remote
# Control by default: dev-entrypoint runs dev-init, then the command, which
# defaults to dev-remote-control. tini is PID 1, so docker stop / pod deletion
# reaches dev-entrypoint at once and orphans are reaped; dev-entrypoint runs the
# command as a child, forwards the signal to it and sends the heartbeat's final
# beat once it has exited. A command
# (docker run IMAGE bash, k8s args:) replaces only the CMD.
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/dev-entrypoint"]
CMD ["dev-remote-control"]

# Desktop dev containers never run that entrypoint: the devcontainer CLI and
# VS Code replace it (overrideCommand). The metadata's postStartCommand runs
# dev-init, then starts Remote Control only if the consumer sets
# DEV_REMOTE_CONTROL=1 in containerEnv; the default 0 here also keeps it off
# for a consumer that sets overrideCommand false. DEV_DESKTOP=1 marks these
# containers for dev-doctor: they open the bind-mounted checkout, so a
# missing DEV_REPO_URL is expected there.
#
# devcontainer.metadata sets updateRemoteUserUID false: on a Linux host whose
# user is not UID 1000, the devcontainer CLI would otherwise renumber node to
# the host UID, and node could no longer write the 1000-owned /persist volumes.
#
# Its mounts are the volumes shared by every repo on the Docker host: gh, and
# dev-system-secrets read-only at DEV_SECRETS_DIR, so a secret written into
# it once (the agentsview URL, cbundy/dev-system#103) reaches every repo; an
# absent volume is created empty, which leaves the push off. The string form
# is the one that can say readonly. The other
# /persist volumes must be per repo (cbundy/dev-system#73), and the
# devcontainer CLI expands no variables such as ${devcontainerId} in image
# metadata - they come out empty, so every repo would share them - so the
# consumer's devcontainer.json declares those (see README.md).
ARG VERSION=0.0.0-dev
ARG REVISION=unknown
ARG CREATED=unknown
# The image's own release stamp (cbundy/dev-system#271): the same values as the OCI labels
# below, so dev-version compares the running image with the newest one published on GHCR
# without diffing files. A per-repo image layer stamps itself the same way, as
# image-release.d/<name> (see README.md, "Tags and versioning"). Late, so a changed
# revision invalidates only this layer.
USER root
RUN mkdir -p /usr/local/share/dev-system \
  && printf '%s\n' \
    "IMAGE=ghcr.io/cbundy/dev-system/agent" \
    "VERSION=${VERSION}" \
    "REVISION=${REVISION}" \
    "CREATED=${CREATED}" \
    "AGENTSVIEW_VERSION=${AGENTSVIEW_VERSION}" \
    "CODER_VERSION=${CODER_VERSION}" \
    "HINDSIGHT_AGENTS_VERSION=${HINDSIGHT_AGENTS_VERSION}" \
    > /usr/local/share/dev-system/image-release \
  && chmod 0644 /usr/local/share/dev-system/image-release
USER node
LABEL org.opencontainers.image.source="https://github.com/cbundy/dev-system" \
  org.opencontainers.image.revision="${REVISION}" \
  org.opencontainers.image.version="${VERSION}" \
  org.opencontainers.image.created="${CREATED}" \
  org.opencontainers.image.title="dev-system agent base" \
  org.opencontainers.image.description="Prebuilt agent dev environment: Node LTS, Claude Code, codex, uv, agentsview, gh, git, with tool state persisted under /persist. Tags are mutable; pin by digest if you need reproducibility." \
  dev.cbundy.persist="${PERSIST_DIRS}" \
  dev.cbundy.shared="/shared" \
  dev.cbundy.secrets="/run/secrets/dev-system" \
  devcontainer.metadata="[{\"remoteUser\":\"node\",\"updateRemoteUserUID\":false,\"containerEnv\":{\"CLAUDE_CONFIG_DIR\":\"/persist/claude\",\"CODEX_HOME\":\"/persist/codex\",\"GH_CONFIG_DIR\":\"/persist/gh\",\"DEV_SHARED_DIR\":\"/shared\",\"DEV_SECRETS_DIR\":\"/run/secrets/dev-system\",\"DEV_REMOTE_CONTROL\":\"0\",\"DEV_DESKTOP\":\"1\",\"AGENTSVIEW_DATA_DIR\":\"/persist/agentsview\",\"AGENTSVIEW_TELEMETRY_ENABLED\":\"0\",\"AGENTSVIEW_DISABLE_UPDATE_CHECK\":\"1\"},\"postStartCommand\":\"dev-init && dev-remote-control --post-start\",\"mounts\":[{\"type\":\"volume\",\"source\":\"dev-system-gh\",\"target\":\"/persist/gh\"},\"type=volume,source=dev-system-secrets,target=/run/secrets/dev-system,readonly\"]}]"

# ---------------------------------------------------------------------------
# The factory image: ghcr.io/cbundy/dev-system/base. The agent base above plus
# everything the factory needs. It keeps the agent base's ENTRYPOINT, CMD, user,
# /persist contract and devcontainer metadata.
FROM agent AS factory

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

USER root

# psql: the factory event push, the worker heartbeat, dev-query and the factory
# database tooling all talk to PostgreSQL with it.
RUN apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/*

# The factory event log's directory joins the persistence contract through
# persist-dirs.d (persist.sh): CALLUM_EVENTS_DIR relocates it.
RUN install -d -o 1000 -g 1000 -m 0700 /persist/events \
  && echo "/persist/events CALLUM_EVENTS_DIR" > /usr/local/share/dev-system/persist-dirs.d/50-fabriek \
  && chmod 0644 /usr/local/share/dev-system/persist-dirs.d/50-fabriek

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
  /usr/local/bin/
COPY --chmod=0755 images/base/event-push-loop images/base/factory-event-push-loop images/base/heartbeat-loop images/base/heartbeat-state /usr/local/share/dev-system/
# The migrations factory-db-bootstrap applies (cbundy/dev-system#646); it finds them here.
COPY --chmod=0644 images/base/factory-db/migrations/*.sql /usr/local/share/dev-system/factory-db/migrations/
# The claim rule fabriek-claim and fabriek-sweep share (cbundy/dev-system#660), and fabriek-env.sh / fabriek-env.js,
# the FABRIEK_ settings' fallback to the old CALLUM_FLOW_ names every factory command loads.
COPY --chmod=0644 images/base/claim-events.sh images/base/fabriek-env.sh images/base/fabriek-env.js /usr/local/share/dev-system/
COPY --chmod=0644 images/base/factory-db.sh images/base/github-health.sh \
  images/base/factory-event-translate.js images/base/factory-source.js images/base/evaluate-new-events.js images/base/factory-event-write.js images/base/release-contents.js images/base/factory-event-shapes.json \
  images/base/trusted-authors.sh \
  /usr/local/share/dev-system/
# The factory's drop-ins: its start-up steps (schema migrate, event push, heartbeat), its health
# checks, and the heartbeat's final beat when the container stops.
COPY --chmod=0644 images/base/init.d/50-fabriek.sh /usr/local/share/dev-system/init.d/
COPY --chmod=0644 images/base/doctor.d/50-fabriek.sh /usr/local/share/dev-system/doctor.d/
COPY --chmod=0755 images/base/stop.d/50-fabriek /usr/local/share/dev-system/stop.d/
# COPY --chmod gives the directories it creates the files' mode, so node could not traverse them (cbundy/dev-system#797).
RUN chmod 0755 /usr/local/share/dev-system/factory-db /usr/local/share/dev-system/factory-db/migrations

USER node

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

# The factory image's release stamp replaces the agent base's (cbundy/dev-system#271): dev-version
# and the fleet read image-release as "the base image", which for a factory container is this one.
# Version, revision and date are the agent base's (one build makes both); AGENT_IMAGE records what
# it was built on.
ARG VERSION=0.0.0-dev
ARG REVISION=unknown
ARG CREATED=unknown
USER root
RUN f=/usr/local/share/dev-system/image-release \
  && agent_image=$(sed -n 's/^IMAGE=//p' "$f") \
  && { echo "IMAGE=ghcr.io/cbundy/dev-system/base"; grep -v '^IMAGE=' "$f"; \
       echo "DEV_PLUGIN_REF=${DEV_PLUGIN_REF}"; echo "AGENT_IMAGE=${agent_image}"; } > "$f.new" \
  && mv "$f.new" "$f" \
  && chmod 0644 "$f"
USER node
LABEL org.opencontainers.image.source="https://github.com/cbundy/dev-system" \
  org.opencontainers.image.revision="${REVISION}" \
  org.opencontainers.image.version="${VERSION}" \
  org.opencontainers.image.created="${CREATED}" \
  org.opencontainers.image.title="dev-system base" \
  org.opencontainers.image.description="The dev-system agent base plus the factory: fabriek commands, factory database tooling, event push, worker heartbeat, treehouse and psql. Tags are mutable; pin by digest if you need reproducibility." \
  dev.cbundy.persist="/persist/claude,/persist/claude-auth,/persist/codex,/persist/gh,/persist/agentsview,/persist/dev-restart-self,/persist/events"
