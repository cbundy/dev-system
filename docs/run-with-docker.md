# Run the factory with Docker

This page takes you from an empty machine to a factory that works on one of your GitHub repositories. You label an
issue `ready`; it designs, builds and reviews the change, and merges the pull request once your checks have passed.

It runs on [OpenCode](https://opencode.ai), and calls its models through [OpenRouter](https://openrouter.ai). You need:

- a Linux machine (x86-64) with Docker, and 4 GB of memory to spare;
- a **GitHub token** for the repository. A classic token with the scopes `repo` and `workflow`. For a public
  repository a fine-grained one does too, that may read and write its contents, issues, pull requests and workflows,
  and read its actions and commit statuses. GitHub lets no fine-grained token read the checks of a private one. The
  factory works as this token's account, and reads nobody else's issues and comments ([more people](#settings));
- an **OpenRouter key** with some credit. Give the key a limit there: it is the one limit that nothing here can pass.

Two containers do it all: the factory, and a PostgreSQL that keeps its history.

## 1. The database

<!-- test: database -->
```bash
IMAGE=ghcr.io/cbundy/dev-system/base:2
DB_PASSWORD=$(openssl rand -hex 24)
docker network create fabriek
docker run -d --name fabriek-db --network fabriek --restart unless-stopped \
  -v fabriek-db:/var/lib/postgresql/data -e POSTGRES_PASSWORD="$DB_PASSWORD" postgres:17
```

Give it a few seconds to start. Then this makes the factory's own database in it, and writes the addresses that the
factory needs, passwords included, to two volumes:

<!-- test: bootstrap -->
```bash
export FACTORY_DB_ADMIN_URL="postgresql://postgres:$DB_PASSWORD@fabriek-db:5432/postgres"
docker run --rm --network fabriek --user root --entrypoint factory-db-bootstrap -e FACTORY_DB_ADMIN_URL \
  -v fabriek-secrets:/run/secrets/dev-system -v fabriek-migrator:/run/secrets/dev-system-migrator "$IMAGE" \
  --db factory --secrets-dir /run/secrets/dev-system --migrator-dir /run/secrets/dev-system-migrator
```

It ends with `database factory ready`. Do this in the same shell as the step before, which knows the password: nothing
needs that one again.

## 2. The token and the key

This asks for each of them, and writes it to a file that only the factory reads:

<!-- test: secrets -->
```bash
for name in gh-token openrouter-api-key; do
  read -rsp "$name: " value && echo
  printf '%s\n' "$value" | docker run --rm -i --user root --entrypoint "" -v fabriek-secrets:/run/secrets/dev-system "$IMAGE" \
    sh -c "umask 077 && cat > /run/secrets/dev-system/$name && chown 1000:1000 /run/secrets/dev-system/$name"
done
unset value
```

## 3. The factory

Put in your repository, a name for this factory, and what it may spend in a month, in dollars:

<!-- test: start -->
```bash
docker run -d --name fabriek --network fabriek --restart unless-stopped \
  -v fabriek-persist:/persist -v fabriek-workspaces:/workspaces \
  -v fabriek-secrets:/run/secrets/dev-system:ro -v fabriek-migrator:/run/secrets/dev-system-migrator:ro \
  -e FABRIEK_ENGINE=opencode -e FABRIEK_NAME=my-factory -e DEV_ROLE=orchestrator \
  -e FABRIEK_BUDGET_USD=50 -e FABRIEK_BUDGET_RESET_DAY=1 \
  -e DEV_REPO_URL=https://github.com/you/your-repo -e DEV_GH_TOKEN_FILE=/run/secrets/dev-system/gh-token \
  "$IMAGE"
```

It clones the repository and starts. See how it does:

<!-- test: look -->
```bash
docker logs fabriek
docker exec fabriek dev-doctor
```

The log says `the factory runs` within a minute or two. When it does not, it says why, and `dev-doctor` checks every
part and names the fix for each that fails.

## 4. Talk to it

<!-- test: talk -->
```bash
docker exec -it fabriek opencode
```

This opens the factory's own conversation. `/factory status` there says what it is doing, `/factory help` what else
you can tell it, and Ctrl-C leaves it. The factory goes on without you.

**It starts by watching only.** It reads the issues, plans, and does nothing: its title ends in `observe`. Look at a
few of its plans with `/factory status`.

**Before it works**, the repository needs a label `ready`, checks that run on every pull request, since the factory
merges nothing without them, and its own settings for the factory. [Onboarding](onboarding.md) goes through them. Then
let it work with `/factory mode act`, and label a small issue `ready`. `/factory mode observe` stops it from starting
anything new.

## Stop it, update it

`docker stop fabriek` stops it, and `docker start fabriek` lets it go on where it was. A server that dies in between is
started again by itself.

A container cannot replace itself, so `/factory update` refuses here and says so. To update it, get the newer image,
remove the container, and run the command of [step 3](#3-the-factory) again. All that it knows is on its volumes, so
the new one goes on where the old one was, with the same conversation:

<!-- test: update -->
```bash
IMAGE=ghcr.io/cbundy/dev-system/base:2
docker pull "$IMAGE"
docker stop fabriek && docker rm fabriek
```

## Settings

All of these are environment variables of the container.

| Setting | What it does |
| --- | --- |
| `FABRIEK_ENGINE=opencode` | What the factory runs on. Without it the image starts Claude Code, which wants a Claude login. |
| `FABRIEK_NAME` | Its name, in its claims and in the database. Every factory has one of its own, which stays the same in every new container. |
| `DEV_ROLE=orchestrator` | That this container is a factory, which may work. Without it the factory only watches, whatever its mode says. |
| `FABRIEK_BUDGET_USD`, `FABRIEK_BUDGET_RESET_DAY` | Dollars a month, and the day a month starts. Without them the factory looks and plans, and takes no work. |
| `DEV_REPO_URL` | The repository. |
| `DEV_GH_TOKEN_FILE` | The file with the GitHub token. |
| `FABRIEK_TRUSTED_AUTHORS` | Whose issues and comments it reads beside the token's own account: `login:id,login:id` (`gh api users/<login> --jq .id`). It never shows a model what anyone else wrote. |
| `FABRIEK_OPENCODE_PORT` | The server's port, 4096 when it is not set. |
| `FABRIEK_OPENCODE_PLUGIN` | A folder with another copy of the factory's plugin (`plugins/factory-loop-opencode` in a checkout), to try a change without an image. |

A key or an address may also come in a variable in the place of its file: `OPENROUTER_API_KEY`,
`FACTORY_DB_WRITER_URL` and `FACTORY_DB_READER_URL`. The files are better: `docker inspect` and every program in the
container can read a variable.

No command that an agent runs gets the model key in its environment. The agents do run as the same user as the
server, so one that went looking for the key could find it: that is what the key's own limit is for.

The loop's own settings are in `/persist/opencode/config/factory-loop/config.json`, which starts out empty
([the list](../plugins/factory-loop/README.md)), and OpenCode's in `/persist/opencode/config/opencode.json`. The
factory writes its own part of the second at each start, and leaves the rest as it is.

## Reach it from another program

The factory is an OpenCode server at `http://127.0.0.1:4096` in its container, and only there: nothing outside the
container can reach it. The user is `opencode`, and the password is in `~/.local/state/opencode/service.json` while the
server runs.

Whoever has that password can run commands in the container, and **it stays the same**, also after a restart and in a
new container: OpenCode makes it once, and keeps it on the volume. This gives the factory another one:

<!-- test: password -->
```bash
docker exec fabriek rm /persist/opencode/config/service.json
docker restart fabriek
```

## Steps of your own at the start

A file in `/usr/local/share/dev-system/init.d/` runs at each start, and one in `/usr/local/share/dev-system/doctor.d/`
adds a check to `dev-doctor`: mount it there, or build an image on this one. What such a file looks like is in
[the agent-stack base's README](https://github.com/cbundy/agent-stack/blob/main/images/base/README.md#start-up-steps-and-health-checks-of-your-own).

## Remove it

```bash
docker rm -f fabriek fabriek-db
docker volume rm fabriek-persist fabriek-workspaces fabriek-secrets fabriek-migrator fabriek-db
docker network rm fabriek
```
