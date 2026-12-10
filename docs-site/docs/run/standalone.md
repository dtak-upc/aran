---
title: 'Run Aran standalone'
sidebar_label: 'Run standalone'
description: 'The supported single-node topology: one compose file, one command, one origin.'
# Diátaxis mode: how-to
---

The standalone topology runs the whole platform from one compose file. It is
the supported way to deploy Aran on a single node, and the quickest way to
evaluate it. This page covers starting it, the first sign-in, verifying the
install, and the defaults to override before other people use it.

```bash
docker compose -f compose.standalone.yml up --build
```

Then open http://localhost:8080 and sign in. In v0.1.0 that address (or the
port you set with `ARAN_HTTP_PORT`, below) is the only one sign-in works from
(see
[Reaching it from another machine](#reaching-it-from-another-machine)).

`--build` builds the three Aran images from your checkout. Without it,
Compose pulls them from `ghcr.io/dtak-upc` at the version your checkout
declares (`ARAN_VERSION` overrides the tag) and falls back to building
whenever the pull fails.

## What is running

Seven services and one one-shot job, on one Compose network:

| Service | Image | Role |
| --- | --- | --- |
| `postgres` | `postgres:17-alpine` | Three databases: `aran`, and `aran_lake` and `keycloak`, which `deploy/standalone/init-db.sh` creates on first start |
| `keycloak` | `quay.io/keycloak/keycloak:26.2` | Authentication. Users should never see it, see [the `/auth` proxy](#the-auth-same-origin-proxy) |
| `fuseki` | `stain/jena-fuseki:5.1.0` | The schema graph, one dataset per organisation |
| `garage` | `dxflrs/garage:v1.0.1` | S3-compatible object storage for snapshots |
| `aran-lake` | `ghcr.io/dtak-upc/aran-lake`, or built from `./aran-lake` | Snapshot service. Publishes no host port |
| `freyja` | `ghcr.io/dtak-upc/aran-freyja`, or built from `./freyja` | Profiling, join discovery and constraint discovery, which supply the evidence behind integration suggestions and the query planner's costs. Publishes no host port |
| `aran-app` | `ghcr.io/dtak-upc/aran`, or built from `./Dockerfile` | The API and the UI, one origin |
| `garage-init` | one-shot job | Creates the bucket and access key on first start, then exits |

Only `aran-app` publishes a port, and only on loopback by default:
`"${ARAN_BIND:-127.0.0.1}:${ARAN_HTTP_PORT:-8080}:8081"`. Nothing else needs
to be reachable from the host. Aran is the only thing that talks to the lake,
and in this topology the network enforces that.

If port 8080 is taken on the host, pick another one before the first start:

```bash
ARAN_HTTP_PORT=9090 docker compose -f compose.standalone.yml up --build
```

`ARAN_PUBLIC_URL` then defaults to `http://localhost:9090`, and the realm's
sign-in redirect is built from it, so open http://localhost:9090. Keep the
same `ARAN_HTTP_PORT` for every later command: for Compose (`up`, `logs`) a
`.env` file beside `compose.standalone.yml` does it, but the smoke test and
`./aran admin reset-password` read the shell's environment, so export it
there too. The realm reads the URL only at first start, see
[What applies at first start only](#what-applies-at-first-start-only).

Data lives in four named volumes: `standalone-pg`, `standalone-fuseki`,
`standalone-garage-meta`, `standalone-garage-data`. Keycloak keeps its
accounts and passwords in the `keycloak` database, so they live in
`standalone-pg` too: `docker compose -f compose.standalone.yml down` and `up`
keep every user, and only `down -v` removes them.

:::caution[Upgrading an install created before Keycloak used Postgres]
Earlier versions of this file kept Keycloak's data inside its container.
Moving to this version recreates that container, so the accounts it held are
gone, and `init-db.sh` runs only on an empty Postgres volume, so an existing
`standalone-pg` has no `keycloak` database and Keycloak does not become
healthy until you create it.

Keycloak then imports the realm file afresh. That brings back `alice` with
the password published in the realm file, which Aran does not rotate this
time because the organisation already exists, and it brings back the
[`demo` account](#the-seeded-demo-account) enabled. So start only Postgres
and Keycloak, reset `alice`'s password and disable `demo` while nothing else
runs, and only then start the rest. With
`KC_ADMIN_PASSWORD` (and `KC_ADMIN_USER`, if you changed it) exported in the
shell:

```bash
docker compose -f compose.standalone.yml up -d --wait postgres
docker compose -f compose.standalone.yml exec -T postgres createdb -U aran keycloak
docker compose -f compose.standalone.yml up -d --wait keycloak
COMPOSE_FILE=compose.standalone.yml ./aran admin reset-password alice
```

Disable `demo` as [shown below](#the-seeded-demo-account), then start the
stack with `docker compose -f compose.standalone.yml up -d`. `alice` signs in
with the password the reset printed and must change it.

Other members' rows are still in the `aran` database, so
**Administration › Members** refuses to add them again: it says each one "is
already a member".
The way back is to remove each of them and then add them again, but that
path has not been tested.
:::

The app runs with `SPRING_PROFILES_ACTIVE: standalone` and is built with the
`WITH_UI: "true"` build arg, which bakes the SPA into the image, and the
`standalone` profile serves it from `/app/static/`. Without that build arg
the image ships no UI at all (see
[Production build](./production-build.md#build-the-image)).

Licensing runs in `unlimited` mode: no caps, no `license` row, nothing to
expire. See [Licence configuration](./license-configuration.md#unlimited-mode).

FREYJA profiles every upload right after bootstrap, reading snapshots from
the lake as a caller of its own. Its lake secret, `ARAN_LAKE_FREYJA_SECRET`,
defaults to `ARAN_LAKE_SECRET`; set it separately and the lake's audit
columns tell FREYJA's reads apart from the application's, and either secret
can be rotated alone.

## The first-run administrator password

The first boot creates one organisation and one owner, `alice`. The password
depends on how you started the stack:

- `ARAN_ADMIN_PASSWORD` set: that is the password. No banner is printed; the
  username is on the log line `Bootstrapped tenant '…' with owner '…'`.
- Not set: Aran generates a 20-character password and prints it once, at WARN
  level, to `aran-app`'s log, in a banner that carries the username beside it.

Either way, this finds the line (the sign-in page's first-run card shows the
same command):

```bash
docker compose -f compose.standalone.yml logs aran-app | grep -A3 -E 'first-run administrator|Bootstrapped tenant'
```

Until a member of an organisation has signed in, the sign-in page says so: it
shows a first-run card, **First time on this server?**, that points at this log line and at the recovery command
below, and the card disappears by itself the first time a member signs in. A
sign-in by an account that belongs to no organisation does not count — it lands
on **No organization yet** — so a stranger trying a password does not take the
card away from the operator. (The page learns it from one
yes/no flag, `firstRunPending`, on `GET /api/auth/policy`. The flag names no
account, and a `dev` instance never raises it. The card deliberately does
not name the owner either — the username is configurable, and the log
banner prints it beside the password.)

The password is temporary either way: Keycloak forces a change at first
login. It is not stored anywhere. The generated alphabet contains no
ambiguous characters (no `I`/`l`/`1`, no `O`/`0`), because it is meant to be read
off a terminal and typed once.

If a seeded `alice` already exists (the dev realm import ships one with a
published password), Aran rotates her credential to the generated or
configured one instead of keeping it. A fresh install never carries a password anyone
can read out of the repository.

## Container logs

Each container writes its log to Docker's `json-file` driver, on the Docker
host. Read one with `docker compose -f compose.standalone.yml logs <service>`,
for example `logs aran-app`.

Each container keeps at most 5 files of 20 MB, so at most 100 MB. When the
last file is full, Docker deletes the oldest one. The cap stops a service that
fails and restarts in a loop from filling the host's disk.

The first-run password banner is in `aran-app`'s log. Once that log has
rotated past it, the banner is gone and cannot be read again. Recreating the
container, for example on an upgrade, also discards its log. Copy the
password when you first start the stack. If it is lost, reset it with the
command in the next section:

```bash
COMPOSE_FILE=compose.standalone.yml ./aran admin reset-password alice
```

## Locked out: reset a password

Recovery does not go through Aran's API: the person locked out is the
administrator, and an unauthenticated admin endpoint would be a backdoor.
The CLI drives Keycloak's `kcadm.sh` inside the container instead, using the
bootstrap admin credential:

```bash
./aran admin reset-password <username>
```

It prints a new 20-character temporary password once; the user must change
it at next login.

The script runs plain `docker compose` commands, so from the repository root
they address `docker-compose.yml` unless told otherwise. For the standalone
stack, point Compose at its file:

```bash
COMPOSE_FILE=compose.standalone.yml ./aran admin reset-password alice
```

It reads these variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `COMPOSE_FILE` | unset, so `docker-compose.yml` | Read by `docker compose` itself. Set `compose.standalone.yml` for this topology |
| `KC_ADMIN_USER` | `admin` | Keycloak bootstrap admin |
| `KC_ADMIN_PASSWORD` | `admin` | Its password |
| `ARAN_KEYCLOAK_REALM` | `aran` | Realm name |
| `ARAN_KEYCLOAK_SERVICE` | `keycloak` | Compose service running Keycloak |

If the Keycloak service is not running, it fails with
`error: the 'keycloak' service is not running.` and tells you to run
`./aran start`. Called without a username, it prints its usage and exits 2.

There is no self-service reset: the stack has no SMTP, and the realm sets
`resetPasswordAllowed: false` so the login page shows no dead link.

## The `/auth` same-origin proxy

The browser only ever sees `http://localhost:8080/auth/…`, with no Keycloak
port and no hostname change. Two variables enable it:

```yaml
ARAN_AUTH_PROXY_ENABLED: "true"
ARAN_AUTH_PROXY_TARGET: http://keycloak:8080
```

`aran-app` then forwards to the fixed upstream only what sign-in needs;
the request contributes only path and query. Two kinds of path cross:

- the realm's own endpoints, `/auth/realms/aran/…` (the realm named by
  `ARAN_KEYCLOAK_REALM`): the sign-in page, tokens, sign-out, the
  password-change page and the account page;
- the static files those pages load, `/auth/resources/…`.

Every other path under `/auth` answers 404 and never reaches Keycloak. That
includes Keycloak's admin console and Admin REST API (`/auth/admin/…`), the
`master` realm and any other realm. A path that could mean something else
once decoded, such as one with an encoded slash, a dot segment, a double
slash or a `;`, is refused with 400 or 404 before it is forwarded. Keycloak is served under
`/auth` (`KC_HTTP_RELATIVE_PATH`) with its hostname pinned to
`${ARAN_PUBLIC_URL}/auth`, so every issued token's `iss` claim carries the
proxied URL while the JWK set is fetched over the container network. The
login page uses Aran's own theme; users are created from Aran's admin UI,
so Keycloak stays invisible.

To administer Keycloak itself, use its admin CLI inside the `keycloak`
container. Aran's port does not serve the admin console, and this topology
publishes no other port for Keycloak. Sign in as the bootstrap admin
(`KC_ADMIN_USER`, `KC_ADMIN_PASSWORD`), then run any `kcadm.sh` command:

```bash
docker compose -f compose.standalone.yml exec -T keycloak /opt/keycloak/bin/kcadm.sh \
  config credentials --server http://localhost:8080/auth --realm master \
  --user admin --password "$KC_ADMIN_PASSWORD"
docker compose -f compose.standalone.yml exec -T keycloak /opt/keycloak/bin/kcadm.sh \
  get realms --fields realm
```

`./aran admin reset-password` and the steps in
[The seeded `demo` account](#the-seeded-demo-account) work the same way.

The realm also ships a second, public client, `aran-cli`, for scripted
password-grant logins. The SPA client (`aran-web`) has direct access grants
off on purpose, so any script that needs a token, the smoke test included,
authenticates as `aran-cli`:

```bash
curl -s -X POST http://localhost:8080/auth/realms/aran/protocol/openid-connect/token \
  -d client_id=aran-cli -d grant_type=password \
  -d username=alice -d "password=$ARAN_ADMIN_PASSWORD"
```

Until the first-run password has been changed, Keycloak answers this request
with an error saying the account is not fully set up. Sign in once in the
browser and change it, then use the new password here.

## The seeded `demo` account

The realm file also creates an account called `demo`, with a published,
permanent password. It exists for the web client's demo mode: a build made
with `VITE_DEMO=true` (for example `npm run dev:demo`) shows a signed-in
`demo` user a simulated workspace that lives entirely in the browser and
answers from built-in sample data. The standalone image is not built that way,
so here the account has no use.

It holds no membership in any organisation, so it reaches no data: signing
in as `demo` ends on the **No organization yet** page, and every
organisation-scoped request fails. Aran refuses to add it to an
organisation, whether by email from **Administration › Members**, by account ID
through the API, or as a new organisation's first owner: the answer says it is
the built-in demonstration account.

On an install other people can reach, disable it in Keycloak once the stack is
up. Export `KC_ADMIN_PASSWORD` (and `KC_ADMIN_USER`, if you changed it) in the
shell first. The password reaches `kcadm.sh` through `KC_CLI_PASSWORD`, not
the command line, which other users on the host can read:

```bash
KC_CLI_PASSWORD="$KC_ADMIN_PASSWORD" docker compose -f compose.standalone.yml \
  exec -T -e KC_CLI_PASSWORD keycloak /opt/keycloak/bin/kcadm.sh \
  config credentials --server http://localhost:8080/auth --realm master \
  --user "${KC_ADMIN_USER:-admin}"
DEMO_ID=$(docker compose -f compose.standalone.yml exec -T keycloak /opt/keycloak/bin/kcadm.sh \
  get users -r aran -q username=demo -q exact=true --fields id --format csv --noquotes)
docker compose -f compose.standalone.yml exec -T keycloak /opt/keycloak/bin/kcadm.sh \
  update "users/$DEMO_ID" -r aran -s enabled=false
```

A password sign-in as `demo` is then refused. Keycloak keeps the change in
its database, so it survives restarts; `down -v` re-imports the realm and
brings the account back.

## Verify the install

Run the smoke test from the repository root:

```bash
./scripts/standalone-smoke.sh
```

It reads the deployment's auth policy and signs in as the seeded owner. With
`ARAN_ADMIN_PASSWORD` unset it reads the first-run password from `aran-app`'s
log. Set the variable when you started the stack with a password of your own
or have changed the owner's password since. If
the password is still the temporary first-run one, it completes the forced
change with Keycloak's admin CLI inside the `keycloak` container, signed in
as the `aran-backend` service account, which is why it reads
`ARAN_KEYCLOAK_ADMIN_CLIENT_SECRET`, and keeps the same
password as the permanent one. It then mints an API token, confirms the owner
is a real member of a real organisation, creates a project and a repository, uploads
the demo dataset, waits for bootstrap, waits for FREYJA to profile the
upload, and runs a query that must fail with a 4xx saying no schema is
active yet. The profiling check reads the `column_profile` table through
`docker compose exec`, so run the script on the host running the stack.
Each step prints a `▸` line; the final line on success is exactly:

```
STANDALONE SMOKE: OK
```

A failure prints `FAILED: <reason>` to stderr and exits non-zero. With
`ARAN_ADMIN_PASSWORD` unset and no first-run password in the log, it exits 2
and says so.

Its inputs, all overridable:

| Variable | Default |
| --- | --- |
| `ARAN_BASE_URL` | `http://localhost:${ARAN_HTTP_PORT}`, so `http://localhost:8080` |
| `ARAN_KEYCLOAK_BASE` | `${ARAN_BASE_URL}/auth` |
| `ARAN_ADMIN_USERNAME` | `alice` |
| `ARAN_ADMIN_PASSWORD` | the first-run password in `aran-app`'s log |
| `ARAN_DEMO_CSV` | `demo/seminar/acm_papers.csv` |
| `ARAN_KEYCLOAK_ADMIN_CLIENT_SECRET` | `dev-backend-secret-change-in-prod` |
| `ARAN_COMPOSE_FILE` | `compose.standalone.yml` |

## Override the development defaults

The topology ships development defaults so that one command boots on a
laptop. The `standalone` profile sets
`aran.security.allow-insecure-defaults: true`, so the
[startup guard](../reference/configuration-reference.md#guarded-settings--the-startup-refusal)
warns instead of refusing, and the log names each setting Aran itself reads
that still holds its default: `POSTGRES_PASSWORD` (as `ARAN_DB_PASSWORD`),
`ARAN_LAKE_SECRET`, `ARAN_FREYJA_SECRET`, `ARAN_KEYCLOAK_ADMIN_CLIENT_SECRET`,
`ARAN_ENCRYPTION_KEY` and `ARAN_FUSEKI_PASSWORD`. It does not name
`KC_ADMIN_PASSWORD`, the password of the bundled Keycloak's administrator, nor
`ARAN_LAKE_FREYJA_SECRET`, `ARAN_LAKE_S3_ACCESS_KEY` or
`ARAN_LAKE_S3_SECRET_KEY`, which other services read. Check those by hand
against the table below.
Override all of these on any host other people can log in to, before the
first start (see [What applies at first start only](#what-applies-at-first-start-only)).
`deploy/standalone/.env.example` lists every variable the compose file reads,
with how to generate each value:

| Variable | Shipped default |
| --- | --- |
| `POSTGRES_PASSWORD` | `aran` |
| `KC_ADMIN_PASSWORD` | `admin` |
| `ARAN_LAKE_SECRET` | `standalone-secret-change-me` |
| `ARAN_LAKE_FREYJA_SECRET` | the value of `ARAN_LAKE_SECRET` |
| `ARAN_FREYJA_SECRET` | `dev-freyja-secret-change-in-prod` |
| `ARAN_KEYCLOAK_ADMIN_CLIENT_SECRET` | `dev-backend-secret-change-in-prod` |
| `ARAN_ENCRYPTION_KEY` | `standalone-encryption-key-change-me` |
| `ARAN_FUSEKI_PASSWORD` | `admin` |
| `ARAN_LAKE_S3_ACCESS_KEY` | `GK` and 24 zeros |
| `ARAN_LAKE_S3_SECRET_KEY` | 64 zeros |

A member cannot register the stack's own `postgres`, `fuseki`, `aran-lake`,
`freyja`, `keycloak` or `garage` service as a data repository with these
credentials: Aran refuses its own services as targets (see
[Security](../reference/configuration-reference.md#security)).

The two lake secrets are spliced into a JSON map for the lake, so use hex
or base64url values (`openssl rand -hex 32`), with no quotes or backslashes.
`ARAN_KEYCLOAK_ADMIN_CLIENT_SECRET` reaches both sides: `aran-app` presents
it, and Keycloak's realm import reads the `aran-backend` client's secret from
the same variable.
Set `ARAN_ENCRYPTION_KEY` before registering any repository, see
[The encryption key](#the-encryption-key).

With every variable in the table set, the startup log names no defaulted
setting. A quiet log says nothing about the four variables Aran does not
read, so check them against the table. Two more settings the startup guard checks need no value here. The stack
allows one browser origin, `ARAN_PUBLIC_URL`, where the web app is served; a
web application on another origin that calls the API needs its origin added
to `ARAN_ALLOWED_ORIGINS`, a comma-separated list. `ARAN_OIDC_CLIENT_SECRET`
is not used: the realm's `aran-web` client is public, and Keycloak checks no
secret for it.

## The encryption key

`ARAN_ENCRYPTION_KEY` encrypts every source credential Aran stores: the
passwords and keys of registered repositories. Set it before any repository
with a credential is registered, and keep it:

- **The default is published.** Without the variable, the compose file uses a
  fixed value that is written in this repository. Anyone who gets a copy of
  the `aran` database, a dump or a backup can decrypt the stored credentials
  with it. The startup log names it among the defaulted settings.
- **There is no re-encryption tool.** Aran cannot move stored credentials
  from one key to another. After a key change it cannot decrypt the
  credentials stored under the old key, and reading those repositories fails
  with an error instead of using the value; the repository cannot be edited
  either, because loading it fails the same way. The way back is to restore
  the old key: the stored values are intact.

Generate the key once, for example with `openssl rand -hex 32`, keep it with
your other secrets, and put it in the `.env` file before the first start.

## What applies at first start only

Set every credential and the public URL **before the first `up`**. Several of
them are written into a database, a volume or the Keycloak realm when the
stack is created, and the compose file cannot change them afterwards:

| Variable | Written into | What breaks when you change it later |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | the `aran` role in `standalone-pg` | `aran-app`, `aran-lake` and Keycloak present the new password and Postgres refuses it, so none of them starts |
| `ARAN_FUSEKI_PASSWORD` | Fuseki's configuration in `standalone-fuseki` | Fuseki keeps the old password and refuses `aran-app`'s schema-graph reads and writes |
| `KC_ADMIN_PASSWORD` (and `KC_ADMIN_USER`) | Keycloak's master realm, in `standalone-pg` | The old account keeps working and the new value does not, so `./aran admin reset-password` cannot sign in |
| `ARAN_KEYCLOAK_ADMIN_CLIENT_SECRET` | the `aran-backend` client of the realm | `aran-app` presents a secret Keycloak does not know: adding or resetting users from **Administration › Members** fails |
| `ARAN_PUBLIC_URL`, and `ARAN_HTTP_PORT` through its default | the `aran-web` client's redirect URI and web origin | Keycloak refuses the sign-in redirect for the new address (`Invalid parameter: redirect_uri`) |
| `ARAN_ENCRYPTION_KEY` | every stored repository credential, encrypted with it | Stored credentials can no longer be decrypted, see [the encryption key](#the-encryption-key) |
| `ARAN_ADMIN_PASSWORD` | the owner's first password | Nothing: it is read once, when the owner is created, and ignored afterwards |

The realm values come from `keycloak/import/aran-realm.json`, which Keycloak
imports only while the `aran` realm does not exist; on every later start its
log says `Realm 'aran' already exists. Import skipped`.

There are two ways to get a different value in:

- **Set it before the first start.** Copy `deploy/standalone/.env.example`
  to `.env` in the repository root and fill it in. Compose reads that file for
  every command run there, so `up`, `logs` and later `up`s all see the same
  values. Only Compose reads it: `./scripts/standalone-smoke.sh`,
  `./aran admin reset-password` and the `kcadm.sh` commands on this page read
  the shell's environment, so export the file there before running them
  (`set -a; . ./.env; set +a`). The dev `docker-compose.yml` reads the
  same `.env`; on a checkout you also use for development, keep the file
  elsewhere and pass `--env-file <path>` to every `docker compose` command
  instead.
- **Start over.** `docker compose -f compose.standalone.yml down -v` deletes
  the four volumes, and with them every user, project, dataset and stored
  credential. The next `up` creates everything again from the current values.

This page gives no procedure for rotating these values in place: none has
been tested.

The other secrets (`ARAN_LAKE_SECRET`, `ARAN_LAKE_FREYJA_SECRET`,
`ARAN_FREYJA_SECRET`) are read by both sides at every start, so changing one
and running `up -d` again is enough. So is a new `ARAN_LAKE_S3_ACCESS_KEY`
with its own `ARAN_LAKE_S3_SECRET_KEY`: `garage-init` imports a key id it has
not seen and grants it the bucket. The old key keeps its access to the bucket
(on an install first started with the defaults, that is the published
all-zero key), so delete it once the lake works with the new one:

```bash
docker compose -f compose.standalone.yml exec garage /garage key delete --yes <old key id>
```

A new secret for a key id that already exists is not imported, so the lake's
uploads then fail.

## Reaching it from another machine

v0.1.0 supports loopback only. Sign-in works from `http://localhost:8080`
(or the port `ARAN_HTTP_PORT` sets) and from nowhere else, so to use a stack running on a server, tunnel to it
and browse to localhost on your own machine:

```bash
ssh -L 8080:localhost:8080 <server>
```

With `ARAN_HTTP_PORT` set, tunnel that port on both sides instead.

Publishing it beyond loopback (`ARAN_BIND=0.0.0.0`, a public
`ARAN_PUBLIC_URL`) is unsupported until the hardening phase and does
not work today: the login library needs a browser secure context (HTTPS, or
`localhost`) for its Web Crypto calls, and nothing in this topology
terminates TLS. The realm's redirect URI follows `ARAN_PUBLIC_URL`, but over
plain `http` to a host other than `localhost` the browser refuses the sign-in
anyway. TLS termination, `ARAN_AUTH_REQUIRE_TLS` and the public hostname
arrive together in that phase.

## Outbound network access

The stack runs without the internet once its images are pulled, as long as you
query uploaded files only. Three things are fetched later, at first use:

| Who fetches | What | From | When |
|---|---|---|---|
| `aran-app` | JDBC drivers for MySQL, MariaDB, Oracle and SQL Server. The PostgreSQL driver ships in the image. | `repo1.maven.org`, HTTPS | The first time a repository of that engine is tested or scanned |
| `aran-app` | The DuckDB extensions `postgres`, `mysql`, `httpfs` and `iceberg` | `extensions.duckdb.org`, plain HTTP | The first live read of a relational database, an object store or an Iceberg table |
| `freyja` | The same DuckDB extensions | `extensions.duckdb.org`, plain HTTP | The first profiling of a source that is read live |

The lake fetches nothing at run time: its image carries the two extensions it
uses.

Aran checks each driver against a pinned SHA-256, and DuckDB checks the
signature of each extension before it loads it.

Without access, the step that needed the download fails and names it: a
connection test fails on the driver, a query over a live source fails on the
extension. Queries over uploaded files and over imported copies still run.

Drivers are kept in `ARAN_DRIVER_CACHE_DIR` (`/var/aran/drivers`) and
extensions under `.duckdb` in the container user's home directory
(`/home/aran` in `aran-app`, `/app` in `freyja`). `compose.standalone.yml`
mounts no volume for either, so they survive a restart and are fetched again
after the container is recreated, for example by an upgrade.

For a host with no outbound access, fill the driver cache by hand as
[Troubleshooting](./troubleshooting.md#a-connection-test-fails-on-driver-download)
describes. This release has no tested way to pre-fill the DuckDB extensions,
so live reads need the access above.

## Cloud credentials stay out of the environment

Do not start `aran-app` with `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` or
`AWS_SESSION_TOKEN` in its environment. The query engine copies those
variables into session settings, and a query can read a session setting. Aran
does not need them: the credentials of a bucket or an Iceberg catalog are
entered per repository and kept encrypted. The Compose file sets none of the
three.

## Limits

- One organisation and one user to start. Add colleagues from **Administration ›
  Members**. **Administration** is in the user menu (your avatar, bottom of the
  left rail) and only an owner sees it. A user belongs to exactly one organisation.
- Single instance only: the JDBC endpoint keeps per-statement cursors in
  memory.
- No email, so no self-service password reset. Use
  `./aran admin reset-password`. The sign-in page's **Can't sign in?** says so:
  an owner issues a new password from the admin UI, and the server's operator
  runs that command when it is the owner who is locked out.
- Loopback only in v0.1.0. See
  [Reaching it from another machine](#reaching-it-from-another-machine).
- Queries work in `/tmp` inside `aran-app`, which is in the container's
  writable layer: `compose.standalone.yml` mounts no volume there. A large
  query's files use the host's Docker disk, and are lost when the container
  is recreated. Nothing limits the size of one query's result; one query's
  spill to disk stops at `ARAN_QUERY_MAX_TEMP_DIRECTORY_SIZE` (10 GiB by
  default). See
  [The temporary directory](../reference/configuration-reference.md#the-temporary-directory).

## Related

- [Configuration reference](../reference/configuration-reference.md)
- [Licence configuration](./license-configuration.md)
- [Production build](./production-build.md)
- [Troubleshooting](./troubleshooting.md)
