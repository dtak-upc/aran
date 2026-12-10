---
title: 'Operational troubleshooting'
sidebar_label: 'Troubleshooting'
description: 'Symptoms an operator is likely to hit, what causes them, and how to confirm the fix.'
# Diátaxis mode: how-to
---

Each entry starts from a symptom an operator sees, names the cause, and says
how to confirm the fix. Find your symptom under the area where it shows up:
startup, authentication, ingestion, queries, drivers or observability.

## Startup

### "Refusing to start: N security-critical setting(s) still hold their development default"

`InsecureDefaultsGuard` throws this before the port opens:

```
Refusing to start: 3 security-critical setting(s) still hold their development default.
  - spring.datasource.password — set ARAN_DB_PASSWORD
  ...
Set each variable, or set aran.security.allow-insecure-defaults=true to accept them (dev, e2e and tests do).
```

The message lists each offending setting and the variable that overrides it.
Set every listed variable to a real value. `aran.security.allow-insecure-defaults=true`
is for development stacks only, and it turns the refusal into a WARN. The nine
guarded settings are listed in the
[configuration reference](../reference/configuration-reference.md#guarded-settings--the-startup-refusal).

### The application will not start, complaining about the schema

Hibernate runs with `ddl-auto: validate`, so if a database's schema does not
match the entities, the context fails instead of migrating it. Either
Flyway did not run, or it ran against a different database.

Compare the highest `version` in the `flyway_schema_history` table with the
highest `V<n>__…sql` file in
`aran-adapters/aran-adapter-persistence/src/main/resources/db/migration/` for
the release you run. If the table is behind, Flyway did not run against this
database:

```sql
SELECT version, description, success FROM flyway_schema_history
ORDER BY installed_rank DESC LIMIT 1;
```

### An error names `aran.licensing.plans.<something>`

A plan in the `LicensePlan` enum has no configured limits. Startup does not
check this: the error appears the first time Aran resolves an organisation on that
plan, as `no limits configured for plan <PLAN>`. Add the block, as described
in [Licence configuration](./license-configuration.md).

### It will not start after adding a Singer tap

A malformed `aran.singer.taps` entry fails startup. The message names the
problem: `a tap needs an id`, `tap '<id>' has no command configured`, or
`tap '<id>' has a blank argument`. Fix or remove the entry; an empty list
turns the feature off. See the
[configuration reference](../reference/configuration-reference.md#singer-taps).

### The standalone stack fails with "port is already allocated" on 8080

Another program on the host holds port 8080 (often a development Keycloak or
another web server), so Compose cannot publish `aran-app`. Docker says
`port is already allocated` when another container holds it, and
`address already in use` when a host process does.

By then Keycloak has already imported the realm with a sign-in redirect for
port 8080, and a retry on another port alone ends on Keycloak's
"Invalid parameter: redirect_uri" page. The stack never finished its first
start, so remove what it created (nothing you need is lost), then start it
again on a free port:

```bash
docker compose -f compose.standalone.yml down -v
ARAN_HTTP_PORT=9090 docker compose -f compose.standalone.yml up --build
```

The public URL and the realm's sign-in redirect follow the port, so open
http://localhost:9090. On an install that has been in use, `down -v` deletes
its data; see
[What applies at first start only](./standalone.md#what-applies-at-first-start-only).

### "Another Aran backend is already running against this database"

A second backend started against a database another backend already serves,
and this release supports one. It refused before it changed anything: it has
not migrated the database. The usual cause is an update that starts the new
container before it stops the old one. Stop the other backend, then start
this one.

A backend that crashed usually does not cause this. Its lock lives on its own
database connection, and PostgreSQL frees it as soon as it sees that
connection close. If the backend's host died or the network between them was
cut, PostgreSQL sees no close. It keeps the lock until its TCP keepalive gives
up on the connection. The backend asks for a short keepalive on that
connection, so this takes about a minute. Wait a minute and start again. If
the refusal stays and you are sure no other backend runs, end the stale
session in PostgreSQL:

```sql
SELECT pg_terminate_backend(pid)
  FROM pg_locks
 WHERE locktype = 'advisory'
   AND classid = 1095909710 AND objid = 1246708307 AND objsubid = 1;
```

Or start once with `ARAN_SINGLE_INSTANCE_ENFORCE=false`, then set it back.

### Startup hangs before the port opens

Almost always the database. The Hikari connection timeout is 10 seconds
(`ARAN_DB_CONNECTION_TIMEOUT_MS`), and it bounds the wait for a *pooled*
connection, not database reachability. Startup reachability fails fast
through Hikari's `initialization-fail-timeout`, so a real hang points at DNS
or a dropped connection, not a refused one.

## Authentication

### Every request returns 401

Aran is not accepting the token. In order of likelihood: the issuer or JWK
set URI points somewhere else; the token is signed with something other than
RS256 (Aran accepts only RS256 and rejects `alg:none` and
`HS*`); or the provider is unreachable.

### Authenticated, but every tenant-scoped request fails loudly

The caller holds no `membership` row, so there is no organisation to resolve. Code
that reaches tenant-scoped logic without a bound tenant throws, rather than
defaulting.

Give the identity a membership. Signing in as an identity with none produces
exactly this. The Keycloak admin account is the usual example, since it was
never added to an organisation.

The browser does not show the workspace in that state: it shows a page headed
**No organization yet**, which names the signed-in account, offers its account
ID and email address to copy, and has a **Check again** button. A user's
organisation is the `membership` row, not a claim on the token, so once the
account has been added — however it was — the button finds out on its own, with
no sign-out and no new sign-in. It says what it found, including "still not a
member of any organization" and, when the server could not be asked, that it
could not check.

**Administration › Members cannot add this account.** The account has signed in
and was never added to an organisation, and the **Members** section refuses exactly
that case ("already exists and was not removed from this organization"): it
creates accounts, and re-adds only someone this organisation removed or who
left it. An owner adds the account with the route that takes its ID, from a
signed-in session (the route refuses API tokens):

```http
POST /api/tenants/{organization id}/members
{"subject": "<the account ID from the page>", "role": "MEMBER"}
```

The organisation id is on **Account › Organization** — it shows the id with a
copy button — and is also `tenants[].tenantId` in the owner's own `GET /api/me`.
The signed-in bearer is a token minted the way
[the standalone guide's `aran-cli` recipe](./standalone.md#the-auth-same-origin-proxy)
does it, with the owner's own username and password. On the development
stack, Keycloak is served at the root rather than under `/auth`, so the token
URL there is
`http://localhost:8080/realms/aran/protocol/openid-connect/token`. There is no screen for
this yet; the page says so rather than sending the person to one that refuses.

### A new member is asked to fill in their profile at first sign-in

Keycloak's user profile requires a last name by default, and an account
without one is sent to a profile form when it first signs in. Aran splits a
member's name at its last space into a first and a last name, and the realm
Aran ships does not require a last name, so a one-word name signs in
straight away.

An install whose realm was imported before this change keeps Keycloak's
default, because Keycloak imports the realm file only while the realm does
not exist. Make the last name optional once, with Keycloak's admin CLI inside
the `keycloak` container (see
[the standalone page](./standalone.md) for signing in as its bootstrap
admin):

```bash
docker compose -f compose.standalone.yml exec -T keycloak /opt/keycloak/bin/kcadm.sh \
  get users/profile -r aran > profile.json
# In profile.json, delete the "required" entry of the attribute named "lastName".
docker compose -f compose.standalone.yml exec -T keycloak /opt/keycloak/bin/kcadm.sh \
  update users/profile -r aran -f - < profile.json
```

A member created before the upgrade holds their whole name as a first name.
They still sign in; only the split is new.

### The browser is blocked by CORS

`ARAN_ALLOWED_ORIGINS` still holds its dev-only `*`, or does not list the
SPA's real origin. Serving the SPA and API from one origin behind a shared
gateway avoids it.

## Ingestion and the pipeline

### A dataset stays **Bootstrapping…** (`PENDING`)

The dataset list shows the badge **Bootstrapping…** while the API reports
`PENDING`. Usually the job event stream is stuck, not the job itself, and the work
typically finishes in seconds. Reload the page. If the row is still
stuck, check the job through `GET /api/jobs/{id}`.

### A dataset shows **Failed** (`FAILED`)

The bootstrap or import failed. The badge's tooltip carries the
reason, and the dataset's page shows the last job's details. A refresh that
fails does not leave this status on a dataset that had a copy before: the
dataset keeps that copy and its status, and the reason is on the
**Freshness** block. A dataset whose
bootstrap or import was still waiting when Aran restarted is marked failed at
startup, with the reason `ORPHANED_ON_RESTART`; retry it with the **Retry bootstrap** or **Retry import** button on its
job card. For an
upload, the usual cause is a file that did not parse, most often JSON whose
root is neither an object nor an array. Open the dataset's **Preview** tab to see what arrived.
An import whose copy from the source failed carries `IMPORT_FAILED` and the
source's own reason, such as a Singer tap's exit status or the database's
refusal to read the table; addresses in it are replaced with `<address>`.

### A job failed with `JOB_TIMEOUT`

The job ran longer than `ARAN_JOBS_DEADLINE` (2 hours unless you changed it),
so Aran failed it and interrupted its thread. Its message names the limit.
A product it was building shows **Failed** and can be refreshed again. A
dataset waiting for its first bootstrap or import shows **Failed**. A refresh
records the timeout as its last error, and the dataset keeps its previous copy.

1. Run the job again from its card or the **Jobs** list. A source that was slow
   for a while may answer in time now.
2. If it times out again, make it read less: a product whose query filters
   earlier, or a table imported in parts.
3. If the work is legitimately longer, raise `ARAN_JOBS_DEADLINE` (for example
   `6h`) and restart the backend.

The interrupt does not stop a call that is inside the query engine's native
code. Such a call can finish after the job has failed. The job stays failed,
and a build, import, refresh, new version or compile that comes back late does
not publish its result: no snapshot, no attached copy, no draft to promote. Two
kinds of work can still land. A bootstrap that writes its schema after the
limit leaves the dataset **Ready** with that schema, and profiling or discovery
stores what it found. A compile that is stuck keeps its integration run
**Running** until it returns or Aran restarts, and a new version of a dataset
is refused as busy for that long.

### A dataset shows **SCHEMA DRIFT** (`DRIFTED`)

This is not a failure. The source changed shape in a way that would break something
already compiled into the active schema, so Aran did not apply the
change. The previous graph is intact, and queries still work. See
[Handle drift](../use/bootstrap-and-profile-a-dataset.md#handle-drift).

### FREYJA refuses to start

Two configuration errors are fatal by design, and both name themselves in
the log:

- `Neither FREYJA_SHARED_SECRETS nor FREYJA_SHARED_SECRET is set.` One of
  them is mandatory. Set `FREYJA_SHARED_SECRET` to the same value as Aran's
  `ARAN_FREYJA_SECRET`.
- `… is still the development default while FREYJA_PROFILE=prod`. That
  value is committed to the repository, so it is public. Set a real secret.

A blank secret, or a blank caller id in `FREYJA_SHARED_SECRETS`, is refused
the same way.

The sidecar fails closed rather than serving unauthenticated. It reads
`tenant_id` from the request body and asserts it to the lake with a
privileged secret. See the
[Python sidecar security contract](../contributing/python-sidecar-security.md).

### FREYJA dies at startup with a `KeyError`

It is missing `ARAN_LAKE_URL` or `ARAN_LAKE_FREYJA_SECRET`, the two variables
it needs to reach the lake. `LakeConfig.from_env()` reads both without
defaults, so the sidecar dies during startup, not at the first request.
Check `freyja-sidecar.log`.

If you launch it by hand, verify that the variables reach the process, because
a shell-continuation trap can silently swallow them. See
[the sidecar security contract](../contributing/python-sidecar-security.md)
for the check.

### Profiling never produces anything

FREYJA is unreachable. Bootstrapping's automatic profile is best-effort: the
job still succeeds, so a dataset can show **Ready** with no profiles. The job
says so, though: its result carries `profiling: failed` with the reason, the
jobs drawer and the dataset's **Profile** tab show "Profiling did not run:
&lt;reason&gt;. Run it again from the Profile tab.", and the server logs a warning that starts "Profiling did not
run for dataset".

Ask the sidecar directly. Its health endpoint needs no credential, and it
answers 503 with `"model": "missing"` when the join-discovery model did not
load:

```bash
curl http://localhost:8086/healthz
```

If that works, check that Aran's `ARAN_FREYJA_URL` points at the same
address. The `freyja` component of `/actuator/health` on the management port
probes the same `/healthz` from Aran's side: it is DOWN when Aran cannot reach
FREYJA or when FREYJA answers 503 because its model is missing.

### Join discovery returns nothing

Both datasets must be profiled, because discovery compares profiles, not rows. See
above.

### Uploads over ~200 MB fail

That is the configured multipart ceiling, per file and per request, and the
application buffers the whole file on its way to the lake. Split the file, or
import the table from PostgreSQL instead.

A PostgreSQL import is copied into the lake by the lake service itself, up to
10 GiB. Aran then streams the copy to a temporary file on disk to read its
schema. Profiling, previews and queries read the copy with DuckDB and never load
it whole into Aran's memory, so its size is limited by disk space, not by memory.

The other imports still pass through Aran's memory. A table imported from any
other database (MySQL, MariaDB, Oracle, SQL Server), a copy of an Iceberg table or an object-storage object, and a Singer
tap's records are each read whole into memory before they are sent to the lake.
For these, the server's free memory is a lower limit than their 2 GiB ceiling.

## Queries

### `NO_SCHEMA`

No integrated schema version has been promoted. Integrate and promote first.

### Queries are correct but slow

Check the datasets are profiled. Without profiles, the optimiser gets a row
count of zero, which becomes Calcite's `Statistics.UNKNOWN`, and it then
has no basis for choosing between plans.

Then check the snapshot cache. If `ARAN_SNAPSHOT_CACHE_MAX_BYTES` is less
than **four times** your largest snapshot, nothing is ever admitted (the
per-entry ceiling is a quarter of the budget) and every query re-fetches.

### Queries got slow after a restart, then recovered

The snapshot cache was cold. If its directory is a container tmpdir, it does
not survive a restart. Mount a volume and set `ARAN_SNAPSHOT_CACHE_DIR`.

### A federated query fails but the connection test passes

The test and the query take different paths. The test opens JDBC from the
application. The query attaches the source database (PostgreSQL, MySQL or
MariaDB) from DuckDB inside the application, which needs its own
extension and its own reachability. A failure names the step that failed,
such as `federated setup statement N (ATTACH) failed:`, followed by the
server's own reason, such as *Access denied* or *Unknown server host*. Also
confirm the engine can be federated at all: only PostgreSQL, MySQL, and
MariaDB can.

A PostgreSQL source that does not answer within 10 seconds fails with
*timeout expired*. A MySQL or MariaDB source has no such limit, and the
query's own time limit cannot end a connection attempt. If the host does
not answer at all, the query waits until the operating system gives up on
the connection. If the host accepts the connection and then sends nothing,
the query waits until the source closes the connection, however long that
takes.

### An error says an Iceberg table's manifests could not be read

Aran reads a table's manifests before it scans the table. The error names the
table and gives the store's reason, for example a file that is not found, an
access refusal, or a manifest outside the table's location. Check that the
catalog's current metadata names files that exist, and that the credentials
stored on the repository can read them. If the backend stops while it reads
an Iceberg table, the store most likely failed between that check and the
read. Retry, and report it if it repeats. See
[Iceberg REST catalogs](../reference/source-kinds/iceberg-rest-catalogs.md#known-issues).

### "The query took longer than … and was stopped"

Every query has a time limit, and Aran stops it there. A query that returns
one page of rows, as **run** in the workbench does, may run for 2 minutes.
An export or a JDBC read returns the whole result and may run for
`ARAN_QUERY_EXPORT_TIMEOUT`, 15 minutes unless you set it. The sentence says
which limit was reached. Narrow the query with a filter, or export it when
you need every row of a slow query. A data product build is a job, limited
by `ARAN_JOBS_DEADLINE`.

### "Preparing the sources took longer than … and was stopped"

Before a query runs, Aran connects to each live source it reads and binds
each source's data. A slow source, or a large wrapper that Aran caches on
first use, can take a long time. This step has a limit of its own, as long
as the query's: 2 minutes for a query that returns one page of rows, and
`ARAN_QUERY_EXPORT_TIMEOUT` for an export or a JDBC read. The query's own
limit starts once the sources are ready, so a workbench query can take up
to about four minutes in all. The limit does not cover connecting to a
source: see the section above. Check that the sources answer quickly, then
retry.

A wrapper whose output takes longer than the limit to cache is not cached
again until Aran restarts. The query that hit the limit fails; the next
one reads the wrapper's output directly.

## Drivers

### *Engine 'X' is not registered*

Only `POSTGRESQL`, `MYSQL`, `MARIADB`, `ORACLE`, and `SQLSERVER`
can be registered. Adding one means adding a registry entry, including the
driver's SHA-256.

### A connection test fails on driver download

The test fails with cause `DRIVER_UNAVAILABLE` and names the engine whose
driver could not be loaded. Its detail says which kind of failure it was (a
refused download with its HTTP status, a checksum that does not match, a
download that did not finish in time, Maven Central out of reach, or a driver
cache the backend cannot write); the backend's log holds the full reason. The backend needs egress to Maven Central once per engine. The HTTP client
honours the system proxy selector, so a proxied environment works if the JVM
is configured for it.

Air-gapped: pre-populate `ARAN_DRIVER_CACHE_DIR` with the JARs. Aran verifies
them against pinned SHA-256s, so they must be the exact versions the
registry names.

### Driver downloads repeat after every restart

The cache directory is not persisted. Mount a volume.

## Observability

### No metrics or traces

Both are off by default. Set `ARAN_OTLP_ENABLED=true` and
`ARAN_TRACING_ENABLED=true`, and point `ARAN_OTLP_ENDPOINT` at your collector.
Tracing samples at 10% unless `ARAN_TRACING_SAMPLE_RATE` says otherwise.

### `/actuator/health` returns 404

You are asking the wrong port. Actuator is on 8082
(`ARAN_MANAGEMENT_PORT`). The API port serves no actuator paths. In Compose,
that port is not published to the host, by design. The API port's own answer
is `GET /api/health`: anonymous, and only two statuses, the process's
readiness and the database's. It is what the UI's status indicator and
offline screen read.

### A component shows DOWN on the **System** page

**Administration › System** and `/actuator/health` probe four services with
one unauthenticated GET each:

| Component | Route probed |
|---|---|
| `fuseki` | `ARAN_FUSEKI_URL` + `/$/ping` |
| `lake` | `ARAN_LAKE_URL` + `/health` |
| `freyja` | `ARAN_FREYJA_URL` + `/healthz` |
| `keycloak` | `ARAN_OIDC_JWK_SET_URI`, the address Aran fetches its signing keys from. Without one, the issuer's `/.well-known/openid-configuration` |

A component is UP only when its route answers with a 2xx status. Every
other answer is DOWN, and the details show the status code. Each route needs
no credential, so a 401 or a 404 means Aran is asking the wrong address:
check the URL in the details. A 503 is the service reporting itself unfit.
The lake answers 503 when its own database does not answer, and FREYJA when
its join-discovery model did not load. No status code at all, with an
`error` such as `ConnectException`, means nothing answered at that address.

### Requests fail with 503 `DEPENDENCY_UNAVAILABLE`

A service Aran depends on did not answer: Aran could not connect, or the
service did not reply in time. The web app shows a sentence such as "The
graph store is not reachable right now". The body's `component` names the
service:

| `component` | Service | Setting with its address |
|---|---|---|
| `DATABASE` | PostgreSQL | `SPRING_DATASOURCE_URL` |
| `GRAPH_STORE` | Fuseki | `ARAN_FUSEKI_URL` |
| `LAKE` | aran-lake and its object store | `ARAN_LAKE_URL` |
| `IDENTITY_PROVIDER` | Keycloak | `ARAN_KEYCLOAK_URL` |

A query that cannot read the lake or the graph store is reported the same
way, in the workbench and to a JDBC client, rather than as a mistake in the
query.

Check that the service is running and that Aran reaches it at that address:
**Administration › System** shows each one as UP or DOWN. Aran logs one
`WARN` line for each refused request, with the component and the cause; the
cause names the address it tried. Retry once the service is back: nothing
needs to be restarted on Aran's side.

## Getting more detail

- Structured logs: `ARAN_LOG_FORMAT=ecs` emits ECS JSON.
- Correlation ids: a filter attaches one per request, and the background
  jobs the request starts keep it. A caller may send its own in the
  `X-Correlation-ID` header; Aran cuts it to 128 characters and replaces
  anything other than letters, digits, `.`, `_`, `:` and `-` with `_`. Aran sends it to aran-lake and FREYJA,
  which log it as `correlation_id`, so one id finds the request in all three
  services' logs. Aran's own lines carry it as `correlationId` with
  `ARAN_LOG_FORMAT=ecs`, and in square brackets before the logger name in the
  default plain format. With `ARAN_LOG_FORMAT=ecs` Aran's lines also carry the
  acting user's id as `actorId`. Include the correlation id when you report a
  problem. An operation that fails in a way Aran did not anticipate
  (`OPERATOR_EXECUTION_FAILURE`) shows the user only a sentence ending with
  this id; the ERROR line logged under it holds the exception and its stack
  trace.
- Job failures carry the operator's `errorCode` on the job row, not only
  in a log. [Error codes](../reference/error-codes.md#jobs) says what each
  code means and what to do about it. A failure that is about a dataset, a
  class or an alignment, such as a refused rebuild, also carries their ids in
  `errorDetail`, which the interface turns into names and links. A job that failed in a way Aran did not anticipate carries
  `OPERATOR_EXECUTION_FAILURE` and a sentence ending with a reference; the
  ERROR line logged under that reference holds the exception. A job that no
  request started, such as a scheduled refresh, uses its own job id as the
  reference. The **Jobs** button in the top bar lists running, failed and
  recent jobs with that code and message, and offers a retry button, such as **Retry bootstrap**, where the same
  operation can run again; `GET /api/jobs` (and `GET /api/jobs/{id}`) is the
  same list over the API. Read it before reading logs. A job that was running
  when Aran restarted is failed with `ORPHANED_ON_RESTART`, and so are a data
  product it was materialising, a dataset still waiting for its bootstrap or
  import, and an integration run it left running.
- Local startup logs are written beside the repository root by
  `scripts/startup.sh`, ten of them: `backend-build.log`, `backend.log`,
  `frontend.log`, `aran-lake.log`, `freyja-sidecar.log`, `docker-infra.log`,
  `docker-lake.log`, `migrations.log`, `venv-bootstrap.log`, and
  `aran-web/npm-install.log`. Start with `backend.log` for the Spring Boot
  backend (`backend-build.log` when it did not compile) and `frontend.log`
  for the Vite dev server.

## Related

- [Configuration reference](../reference/configuration-reference.md)
- [Production build](./production-build.md)
