---
title: 'Quickstart'
sidebar_label: 'Quickstart (from source)'
description: 'Bring up the infrastructure, the backend, and the web client, then sign in for the first time.'
# Diátaxis mode: tutorial
---

This page runs the developer stack: Aran built and started from source, with
the dev server on port 5173 and a seeded development account. Use it to change
Aran's code. To install and use Aran, follow [Install](./install.md) instead,
which runs the standalone stack from one Compose file.

By the end of this page, the whole Aran stack runs locally and you are signed
in to the workspace. It takes one command. The first run takes a few minutes
more, because the script builds a Python environment and compiles the backend.

## Before you start

| You need | Version | Why |
| --- | --- | --- |
| JDK | 25 | The backend needs Java 25 language features. `ScopedValue` is required. |
| Node.js | 22 or newer | The web client and its dev server |
| Docker | 24+ with Compose v2 | PostgreSQL, Keycloak, Fuseki, and the lake's object store |
| Python | 3.12 | `aran-lake` and the FREYJA sidecar |
| `make` | any | The commands below |

Docker must be running before you start. On the first run the stack downloads
container images, builds a Python virtual environment, and compiles the
backend (Gradle downloads the dependencies, and a JDK 25 when it finds none),
which takes a few minutes or more. Later runs take seconds.

## Step 1: Start everything

From the repository root:

```bash
make all
```

This runs `scripts/startup.sh`, which starts the pieces in dependency order:

1. The lake's Docker dependencies (Garage object store, the lake's PostgreSQL)
2. The Python virtual environment, if `aran-lake/.venv` does not exist yet
3. The lake's database migrations (alembic)
4. `aran-lake`, the FastAPI service, on port 8085
5. The FREYJA profiling sidecar on port 8086
6. The Vite dev server on port 5173
7. The platform's infrastructure: PostgreSQL, Keycloak, Fuseki, waiting until
   each container reports healthy
8. Compiling the backend and every module it runs
   (`./gradlew :aran-application:bootJar :aran-adapters:aran-adapter-persistence:seedClasspath`),
   with no time limit, because the first compile includes the dependency downloads
9. The Spring Boot backend on port 8081

Each step reports when it completes, and the script health-checks each service
it starts. The backend gets 120 seconds to answer its health check once everything
it runs is compiled. When it finishes, it opens the UI.

:::tip[Why not just `docker compose up` and `bootRun`]
Those two commands start the backend without `aran-lake` or FREYJA. The backend
starts and the UI loads, but you cannot ingest, profile or discover joins,
because the services that do that work are not running. `make all` starts all
of them.
:::

## Step 2: Check what came up

| Service | URL |
| --- | --- |
| Web UI | http://localhost:5173 |
| Backend API | http://localhost:8081/api |
| Lake API | http://localhost:8085 |
| FREYJA sidecar | http://localhost:8086 |
| Keycloak | http://localhost:8080 |
| Fuseki | http://localhost:3030 |

The containers publish their ports on `127.0.0.1` only, because they run with
published development passwords. To reach them from another machine on purpose,
set `ARAN_DEV_BIND=0.0.0.0` before `make all`, and only on a network you trust.

```bash
make health     # the backend's health, from its actuator on port 8082
./aran status   # the lake, FREYJA, the Vite dev server and the backend together
```

If a service is missing, check its log in the repository root. The startup
script writes ten: `backend-build.log`, `backend.log`, `frontend.log`,
`aran-lake.log`, `freyja-sidecar.log`, `docker-infra.log`, `docker-lake.log`,
`migrations.log`, `venv-bootstrap.log` and `aran-web/npm-install.log`. You will
read `backend.log` (the Spring Boot backend) and `frontend.log` (the Vite dev
server) most often; `backend-build.log` holds the compile.

## Step 3: Sign in

Open http://localhost:5173. Aran shows its own sign-in page. Click
**continue with single sign-on** to reach the Keycloak sign-in form.

- **Username:** `alice`
- **Password:** `aran`

Two dev-only systems create Alice. The Keycloak realm import
(`keycloak/import/aran-realm.json`, mounted by `docker-compose.yml`) creates
her account and the password `aran`, and a Flyway seed script (`db/seed/`,
added to the migration locations only under the `dev` Spring profile) creates
the demo organisation and her membership in it. Alice holds the `OWNER` role,
so she can create projects, register repositories and invoke operators
immediately. Neither seed reaches a production artifact, and the standalone
install generates its owner's password instead. See
[Run Aran standalone](../run/standalone.md).

Keycloak's admin console is at http://localhost:8080, with `admin` / `admin` as
its credentials. Nothing in this documentation needs it.

## Step 4: Confirm the workspace works

After you sign in, the dashboard opens. Two checks confirm that the stack works
end to end:

1. Go to **Projects** and create one. If it appears in the table, the
   backend, its database and your organisation membership all work.
2. Go to **Datasets**. The page loads with an **Add datasets** button and
   an empty table. This view reads across projects and repositories, so it
   exercises more of the API than the dashboard does.

The instance works and is empty.

`make all` runs the backend with `ARAN_LICENSING_MODE=unlimited`, as the
standalone install does: no cap on users or projects. Set the variable before
`make all` to try another mode. See
[Licence configuration](../run/license-configuration.md).

## The `./aran` CLI

The repository ships a small CLI that wraps the same scripts `make` calls:

```bash
./aran start      # = make all (also: ./aran up)
./aran stop       # = make stop (also: ./aran down)
./aran restart    # stop, then start
./aran status     # health dashboard: probes each service, prints ONLINE/OFFLINE
./aran install    # checks the prerequisites, puts `aran` on your PATH, adds zsh completion
./aran help
```

`./aran install` reports what is missing. It installs uv or Node.js only when
you answer `y` to its question, which names the exact command it would run
(Homebrew, or Astral's install script for uv); with no terminal to ask on, it
installs nothing and prints the command instead. It links `aran` into
`/usr/local/bin` (asking before it uses `sudo`) or adds an alias to your shell
startup file, and in zsh adds a completion line that does nothing until
`compinit` has run.

`./aran status` probes the lake (8085), FREYJA (8086), the Vite dev server
(5173) and the backend's actuator (8082). An unknown command prints the usage
and exits 1. The recovery command `./aran admin reset-password` is
documented on the [standalone page](../run/standalone.md).

## Look around in demo mode

The web client has a demo mode: a guided tour of a populated workspace that
needs no Aran backend. It is a labelled simulation. It runs in your browser
over invented data built into the client, and nothing reaches the engine:
query results are canned rows, not computed, and a query that names a class
the scenario lacks is refused. A badge says so on every screen. The demo
account is read-only: creating, editing and heavy operations show a message
instead of running.

It still signs in through the development Keycloak. From the repository root:

```bash
docker compose up -d keycloak
cd aran-web
npm ci
npm run dev:demo
```

Open http://localhost:5173, click **continue with single sign-on**, and sign
in as `demo` with the password `demo`. Demo mode needs port 8080 for Keycloak
and port 5173 for the dev server, so stop the standalone stack or `make all`
first if either is running.

## Stopping

```bash
make stop        # or: ./aran stop
```

This stops the background servers (uvicorn, Vite, the backend) and the Docker
containers. It stops only what `make all` started: the process groups recorded
under `.run/`, plus anything still listening on the dev ports (8081, 8082,
8085, 8086, 5173). An e2e run on its offset ports is left alone. Data stays in
Docker volumes, and no `make` target removes volumes. To wipe the data:

```bash
docker compose down -v
docker compose -f aran-lake/docker-compose.yml down -v
```

To remove build outputs and the Python venv:

```bash
make clean       # build outputs, node_modules, logs
make clean-all   # additionally removes the Python venv (~640 MB)
```

## What next

- [Full walkthrough](./walkthrough.md): integrate three real datasets and
  query across them. It turns the empty instance into a working integration.
- [Core concepts](./core-concepts.md): the vocabulary, if you want it
  before you start.

## If something did not start

| Symptom | Likely cause |
| --- | --- |
| The script stops at "Checking Python virtual env" | No Python 3.12 on `PATH`. `scripts/startup.sh` prefers `python3.12` and falls back to `python3`. A much older interpreter fails during dependency install. |
| Lake health check fails | Port 8085 in use, or the lake's PostgreSQL (port 5433) did not start. Check `aran-lake.log`. |
| FREYJA health check fails | Its dependencies install into the lake's venv on first run. Check `freyja-sidecar.log`. |
| The script stops at "Compiling the backend" | Gradle could not download a dependency (or the JDK), or the code does not compile. Check `backend-build.log`. |
| Signing in ends on **Aran did not accept your sign-in** | Every request returns 401: Keycloak was not ready when the backend started, or the address you opened does not match `ARAN_PUBLIC_URL`. `make stop && make all`. |
| Signing in ends on **No organization yet** | The account holds no Aran membership. Sign in as `alice`, not the Keycloak admin. The admin belongs to no organisation. For anyone else, the page shows an account ID to hand to an owner, who adds the account by it ([how](../run/troubleshooting.md#authenticated-but-every-tenant-scoped-request-fails-loudly); **Administration › Members** cannot add an account that has already signed in). Then they press **Check again**. |

More in [Operational troubleshooting](../run/troubleshooting.md).
