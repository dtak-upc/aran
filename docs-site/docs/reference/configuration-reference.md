---
title: 'Configuration reference'
sidebar_label: 'Configuration reference'
description: 'Every configuration property and environment variable the platform reads, with defaults.'
# Diátaxis mode: reference
---

Use this page when you deploy or tune Aran and need the name and default of a
setting. It lists the environment variables `aran-application` reads, with
defaults from `application.yml`, then the variables the sidecars, the Compose
files and the `Dockerfile` read. ⚠ marks a security-critical development
default: change it before the deployment is reachable from another machine.

An owner sees the settings that decide which optional surfaces exist —
**Licensing**, **Shape as cube**, **Singer taps**, **Physical placement** and
**Wrapper-output cache** — under **Administration › System › Deployment**,
each beside the property and variable that set it. That view is read-only:
these are fixed when Aran starts.

## Guarded settings — the startup refusal

Eight settings are security-critical. `InsecureDefaultsGuard` checks each one
at startup, and refuses to start while any still holds its published
development default:

```
Refusing to start: N security-critical setting(s) still hold their development default.
  - <property> — set <VARIABLE>
  ...
Set each variable, or set aran.security.allow-insecure-defaults=true to accept them (dev, e2e and tests do).
```

The eight guarded settings and the values that trigger the refusal:

| Variable | Guarded default |
| --- | --- |
| `ARAN_DB_PASSWORD` | `aran` |
| `ARAN_OIDC_CLIENT_SECRET` | `change-me` |
| `ARAN_KEYCLOAK_ADMIN_CLIENT_SECRET` | `dev-backend-secret-change-in-prod` |
| `ARAN_LAKE_SECRET` | `dev-shared-secret-change-in-prod`, `standalone-secret-change-me` |
| `ARAN_FREYJA_SECRET` | `dev-freyja-secret-change-in-prod` |
| `ARAN_FUSEKI_PASSWORD` | `admin` |
| `ARAN_ALLOWED_ORIGINS` | `*` |
| `ARAN_ENCRYPTION_KEY` | `standalone-encryption-key-change-me`, `aran-development-default-key-32c` |

`aran.security.allow-insecure-defaults` defaults to `false`. The `dev`,
`e2e`, and `standalone` profiles set it `true`; the guard then logs a WARN
naming each guarded setting that holds its default instead of refusing. Values are matched
exactly, so a real password that resembles a default passes.

## Database

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_DB_USER` | `aran` | |
| `ARAN_DB_PASSWORD` | ⚠ `aran` | |
| `ARAN_DB_PORT` | `5432` | The port of the database on `localhost`. The development Compose file publishes Aran's Postgres on this port. `./aran start` selects a free port when you do not set it and port 5432 is in use |
| `ARAN_DB_POOL_SIZE` | `20` | Hikari `maximum-pool-size` |
| `ARAN_DB_CONNECTION_TIMEOUT_MS` | `10000` | Hikari `connection-timeout`, milliseconds |
| `ARAN_SINGLE_INSTANCE_ENFORCE` | `true` | `aran.single-instance.enforce`. Refuse to start while another backend runs against the same database. Leave it on |

The JDBC URL itself is not an environment variable in `application.yml`. It
defaults to `jdbc:postgresql://localhost:${ARAN_DB_PORT}/aran`. Override it with the
standard Spring property `SPRING_DATASOURCE_URL`.

This release runs one backend per database. At startup, before it migrates
the database, the backend takes a PostgreSQL advisory lock on a connection of
its own and holds it until it stops. When another backend holds it, startup
fails with a message saying that another Aran backend is already running
against this database. The lock goes when PostgreSQL sees its connection
close, so a backend that crashed does not usually block its own restart. If
its host died or the network was cut, PostgreSQL keeps the lock until its TCP
keepalive ends the connection, about a minute later; see
[Troubleshooting](../run/troubleshooting.md#another-aran-backend-is-already-running-against-this-database).
If that connection drops while the backend runs, the lock is lost and nothing
notices; the check protects startup, which is when unfinished jobs are
failed. The test suite turns it off, because it starts several
application contexts against one database.

Two settings are fixed rather than configurable, and deliberately:

- `ddl-auto: validate`: Flyway owns the schema. Hibernate checks that the
  schema matches and never changes it.
- `open-in-view: false`: no lazy loading in the web layer.

The Hikari connection timeout bounds how long a caller waits to be handed a
pooled connection. Under load that is mostly queueing time, not database
reachability. The pool is the only backpressure in front of the 256-way
virtual-thread front end, so the timeout tolerates a queue rather than
treating one as an outage. Startup-time reachability is
`initialization-fail-timeout`'s job, and Hikari fails fast there by default.

## Identity (OIDC)

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_OIDC_ISSUER` | `http://localhost:8080/realms/aran` | |
| `ARAN_OIDC_JWK_SET_URI` | `…/protocol/openid-connect/certs` | |
| `ARAN_OIDC_AUTH_URI` | `…/protocol/openid-connect/auth` | |
| `ARAN_OIDC_TOKEN_URI` | `…/protocol/openid-connect/token` | |
| `ARAN_OIDC_USER_INFO_URI` | `…/protocol/openid-connect/userinfo` | |
| `ARAN_OIDC_CLIENT_ID` | `aran-web` | |
| `ARAN_OIDC_CLIENT_SECRET` | ⚠ `change-me` | |

Two points about these settings:

- No Keycloak library is on the classpath. These are plain Spring Security
  OAuth2 properties, and the word "keycloak" only appears inside a URL. Any
  compliant OIDC provider works.
- Configure each endpoint explicitly and do not rely on discovery, which would
  block the context at startup with an extra request. Point all five at your
  provider, not only the issuer.

Aran accepts only `RS256` for JWT signatures. It rejects `alg:none` and the
`HS*` family outright.

**Organisations need no identity-provider configuration.** Aran resolves a
user's organisation (a tenant, in the code) from its own `membership` row, not
from a claim on the token. Add a user to an organisation from Aran's own admin
screens (an organisation owner manages membership directly) and nothing needs
to change on the Keycloak side. See
[Multi-tenancy](../how-it-works/multi-tenancy.md).

## Identity (Keycloak Admin API)

Aran creates and manages users through its own admin UI; this client is how
it reaches the system that stores the credential.

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_IDENTITY_PROVIDER` | `keycloak` | |
| `ARAN_KEYCLOAK_URL` | `http://localhost:8080` | Admin API base URL |
| `ARAN_KEYCLOAK_REALM` | `aran` | |
| `ARAN_KEYCLOAK_ADMIN_CLIENT_ID` | `aran-backend` | Confidential client, service account |
| `ARAN_KEYCLOAK_ADMIN_CLIENT_SECRET` | ⚠ `dev-backend-secret-change-in-prod` | Guarded |

## First-run owner and organisation

On a fresh install Aran creates one organisation and its first owner, so
somebody can sign in and administer it. These settings name both. Aran reads
them at every start outside the `dev` profile, and acts only when no
organisation with the slug `aran.bootstrap.tenant-slug` exists, which on a
fresh install is the first start. Set them before that start. In
`compose.standalone.yml`, add a variable to the `aran-app` service's
`environment:` block: the container receives only the variables that block
names.

| Property | Variable | Default | Notes |
| --- | --- | --- | --- |
| `aran.bootstrap.tenant-slug` | `ARAN_BOOTSTRAP_TENANT_SLUG` | `default` | The organisation's slug |
| `aran.bootstrap.tenant-name` | `ARAN_BOOTSTRAP_TENANT_NAME` | `Default` | The organisation's display name |
| `aran.bootstrap.admin-username` | `ARAN_BOOTSTRAP_ADMIN_USERNAME` | `alice` | The owner's sign-in name. `scripts/standalone-smoke.sh` signs in as `ARAN_ADMIN_USERNAME` (default `alice`), so set that too when you change this one |
| `aran.bootstrap.admin-email` | `ARAN_BOOTSTRAP_ADMIN_EMAIL` | `alice@aran.local` | |
| `aran.bootstrap.admin-display-name` | `ARAN_BOOTSTRAP_ADMIN_DISPLAY_NAME` | `Aran Administrator` | |
| `aran.bootstrap.admin-password` | `ARAN_BOOTSTRAP_ADMIN_PASSWORD` | empty → generated | The `standalone` profile also reads it from `ARAN_ADMIN_PASSWORD` |

With no password set, Aran generates one and prints it once to its log.
Either way the password is temporary: the owner must change it at the first
sign-in. In the `dev` profile Aran creates nothing, because the development
realm import already seeds the owner.

## Security

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_ALLOWED_ORIGINS` | ⚠ `*` | Comma-separated SPA origins. The wildcard is dev-only. The standalone stack sets it to `ARAN_PUBLIC_URL` |
| `ARAN_TRUSTED_PROXIES` | `127\.0\.0\.1\|::1\|0:0:0:0:0:0:0:1` | A **regex**, not a list. Which peers' forwarded headers Aran trusts |
| `ARAN_AUTH_METHODS` | empty = all three | Comma-separated: `oidc`, `api-token-bearer`, `api-token-basic`. Unknown name fails startup |
| `ARAN_AUTH_REQUIRE_TLS` | ⚠ `false` | Refuse credentialled requests not over TLS. Loopback always exempt |
| `ARAN_BLOCK_PRIVATE_NETWORKS` | `false` | Refuse connection tests against RFC1918/loopback targets. Set `true` for hosted multi-tenant |
| `ARAN_OWN_SERVICES` | empty | `aran.security.own-services`. Comma-separated `host:port` pairs that are never a repository target, beside the services Aran already knows. The standalone Compose file sets `garage:3900,garage:3903`. An entry that is not `host:port` fails startup |
| `ARAN_ENCRYPTION_KEY` | ⚠ none | Encrypts repository credentials at rest. See below |
| `aran.security.rate-limit.pre-auth-token-per-minute` | `3000` | Property only, no `ARAN_*` variable |
| `aran.security.rate-limit.anon-per-minute` | `60` | Property only. Requests per minute from one address before sign-in. Over it, Aran answers 429 |
| `aran.security.rate-limit.authed-per-minute` | `300` | Property only. Requests per minute per signed-in user or token, with a burst of 50 on top. Over it, Aran answers 429 |
| `aran.security.allow-insecure-defaults` | `false` | Property only. `true` in dev/e2e/standalone |

Notes:

- `ARAN_AUTH_METHODS`: the accepted policy is published unauthenticated
  at `GET /api/auth/policy`. Disabling `api-token-basic` disables JDBC access
  by design: a JDBC driver can only present a token as a Basic password.
- `ARAN_AUTH_REQUIRE_TLS`: honours `X-Forwarded-Proto` only from peers
  matching `ARAN_TRUSTED_PROXIES`, so a TLS-terminating load balancer works
  and a client claiming TLS does not. Set `true` in any deployed environment.
- `ARAN_BLOCK_PRIVATE_NETWORKS`: link-local, wildcard, and multicast
  addresses are always refused regardless of this setting. Leave `false`
  on-prem, where the databases Aran federates live on private subnets.
  A repository may be saved with a host that does not resolve yet, so Aran
  checks the host again each time it connects: a connection test, scan,
  import, live query, live profiling, schema check or Iceberg copy to a
  refused address fails with the same message. A numeric host must be
  written as four numbers from 0 to 255 with no leading zeros (`10.0.0.5`):
  spellings such as `0177.0.0.1` or `2130706433` are refused, because Java
  and the database drivers read them as different addresses.
  An Iceberg catalog's `http(s)://` metadata location is checked the same
  way before it is read, and a location that is not `s3://`, `s3a://`,
  `http://` or `https://` is refused (see
  [Iceberg catalog](#iceberg-catalog)). The same check covers the table's
  location, its write paths and each snapshot's manifest list. The manifests
  and data files are read by the query engine, which Aran confines to the
  table's own directories, so a data file on another host or on the local
  disk is refused there rather than here. Two reads still escape that
  confinement: an HTTP redirect from a server under the table's location,
  which the engine follows to any host, and a manifest that names a path
  with a `..` segment.
- Aran's own services are always refused as a repository target, whatever
  `ARAN_BLOCK_PRIVATE_NETWORKS` says: the metadata database
  (`SPRING_DATASOURCE_URL`), Fuseki (`ARAN_FUSEKI_URL`), the lake
  (`ARAN_LAKE_URL`), freyja (`ARAN_FREYJA_URL`), Keycloak
  (`ARAN_KEYCLOAK_URL`, `ARAN_OIDC_JWK_SET_URI` and the `/auth` proxy target)
  and every pair in `ARAN_OWN_SERVICES`. A target is refused when its host
  resolves to the same address as one of these and its port is the same. A
  URL without a port uses its scheme's default. The message is *"'host:port'
  is one of Aran's own services and cannot be used as a data source."* The
  token issuer (`ARAN_OIDC_ISSUER`) is not on the list: behind the `/auth`
  proxy it is Aran's public address, and other services can share that
  address. The limits:
  - Another name or address for the same machine that does not resolve to
    the same address is not recognised. For example, when the metadata
    database is configured as `127.0.0.1`, `::1` and `127.0.0.2` are not
    refused, and nor is a port published on the Docker host.
  - A DNS record that changes between the check and the connection is not
    caught.
  - Aran reaches the lake's object store only through the lake service and
    has no address for it. It is on the list only when `ARAN_OWN_SERVICES`
    names it. The standalone Compose file does; another install must.
  - Aran's own HTTP clients do not follow redirects, but DuckDB's reads of
    table files do, and Aran cannot change that.
  - The backend resolves every host it checks, including one that only the
    lake or freyja will dial, so such a host must resolve from the backend
    too.
- `ARAN_ENCRYPTION_KEY`: read as a raw environment variable, not a
  Spring property: the JPA converter that uses it runs outside the Spring
  container. Rotating the key makes already-stored repository credentials
  undecryptable. The standalone Compose file defaults it to a guarded
  sentinel; set a real value before the deployment is reachable.

## Network and ports

| Variable | Default | Notes |
| --- | --- | --- |
| None | `8081` | API port, `server.port` |
| `ARAN_MANAGEMENT_PORT` | `8082` | Actuator endpoints |

The management port is separate on purpose. **The API port serves no
`/actuator/**` paths at all.** Compose does not publish the management port to
the host. You can reach it only from inside the container or the Docker
network. The endpoints served there are `health`, `info` and `metrics`, and
only `health` answers without signing in. The build ships no Prometheus
registry, so there is no `/actuator/prometheus` to scrape. Metrics leave Aran
over OTLP (see [Observability](#observability)).

## Lake, FREYJA, and Fuseki

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_LAKE_URL` | `http://localhost:8085` | |
| `ARAN_LAKE_SECRET` | ⚠ `dev-shared-secret-change-in-prod` | Must match the lake's `ARAN_LAKE_SHARED_SECRET` |
| `ARAN_LAKE_IMPORT_TIMEOUT` | `30m` | Ceiling on one lake-native import. Timing out fails the Aran job but does not cancel the lake's own job, which may still register a snapshot. |
| `ARAN_LAKE_IMPORT_POLL_INTERVAL` | `2s` | How often Aran asks the lake whether an import is done. Up to 5 consecutive failed polls are tolerated before the import fails. |
| `ARAN_FREYJA_URL` | `http://localhost:8086` | |
| `ARAN_FREYJA_SECRET` | ⚠ `dev-freyja-secret-change-in-prod` | Must match the sidecar's `FREYJA_SHARED_SECRET` |
| `ARAN_FUSEKI_URL` | `http://localhost:3030` | Give Fuseki's final address: Aran does not follow redirects from Fuseki. |
| `ARAN_FUSEKI_USERNAME` | `admin` | Not guarded: `admin` is the only user the Fuseki image creates. The password is the secret |
| `ARAN_FUSEKI_PASSWORD` | ⚠ `admin` | Guarded |
| `ARAN_FUSEKI_CONNECT_TIMEOUT` | `5s` | How long Aran waits to connect to Fuseki. |
| `ARAN_FUSEKI_REQUEST_TIMEOUT` | `60s` | How long Aran waits for Fuseki to start answering any request: a schema graph query, an update, a graph write or a dataset creation. An answer that stalls after it has started is not bounded. |

:::info[The FREYJA secret is mandatory]
`FREYJA_SHARED_SECRET` must be set on the sidecar and equal Aran's
`ARAN_FREYJA_SECRET`. **The sidecar refuses to start without it**, and
refuses the committed development default when `FREYJA_PROFILE=prod`. It
fails closed rather than serving unauthenticated. See the
[Python sidecar security contract](../contributing/python-sidecar-security.md)
for why.
:::

Set on the **sidecars'** environment, not Aran's:

| Variable | Default | Notes |
| --- | --- | --- |
| `FREYJA_SHARED_SECRETS` | none | Canonical. JSON `{caller_id: secret}`, e.g. `{"aran":"…"}` |
| `FREYJA_SHARED_SECRET` | none | Legacy single-secret form, promoted to `{"default": …}` |
| `FREYJA_PROFILE` | `dev` | Set `prod` to reject the committed development secret |
| `ARAN_LAKE_SHARED_SECRETS` | none | Lake counterpart of `FREYJA_SHARED_SECRETS`, same shape |
| `ARAN_LAKE_SHARED_SECRET` | none | Lake counterpart of `FREYJA_SHARED_SECRET` |
| `ARAN_LAKE_PROFILE` | `dev` | Lake counterpart of `FREYJA_PROFILE` |
| `ARAN_LAKE_BIND` | `127.0.0.1` | Lake Compose bind address. Set `0.0.0.0` if Aran runs on another host |
| `ARAN_LAKE_S3_ACCESS_KEY` | ⚠ `GK0000…` | Required: the lake refuses to start without it. With Garage it must be `GK` followed by 24 hex digits (`echo GK$(openssl rand -hex 12)`) |
| `ARAN_LAKE_S3_SECRET_KEY` | ⚠ `0000…` | Required, same as the access key. With Garage it must be 64 hex digits (`openssl rand -hex 32`) |
| `ARAN_LAKE_URL` (freyja) | none | Required. The lake's base URL as freyja reaches it. Without it freyja stops at startup with a `KeyError` |
| `ARAN_LAKE_FREYJA_SECRET` (freyja) | none | Required. The secret freyja presents to the lake. Without it freyja stops at startup with a `KeyError` |
| `ARAN_LAKE_TIMEOUT` (freyja) | `60` | Seconds freyja waits for one lake request |

`tests/sidecar_contract/` enforces that the lake and FREYJA variable families
stay aligned.

The `garage-init` job imports the access key into Garage and grants it the
bucket. Only `compose.standalone.yml` passes it the same two variables as the
lake, so only there does an override reach both sides; the lake's own
`aran-lake/docker-compose.yml` passes `garage-init` nothing, so it always
imports the fixed development pair and the lake must keep that pair. Garage
refuses a key of any other shape, and `garage-init` then exits with
`Invalid key format`. The job imports a key only when that key id does not
exist yet, so change the id together with the secret, never the secret alone,
and delete the old key afterwards: it keeps its access to the bucket
(see [What applies at first start only](../run/standalone.md#what-applies-at-first-start-only)).

The lake also reads these. The first three are required: the lake refuses
to start without them.

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_LAKE_DATABASE_URL` | none | The lake's catalogue database, as an SQLAlchemy URL with the `postgresql+asyncpg` dialect |
| `ARAN_LAKE_S3_ENDPOINT_URL` | none | The S3-compatible endpoint, Garage in the shipped Compose files |
| `ARAN_LAKE_S3_BUCKET` | none | The one bucket that holds every organisation's data |
| `ARAN_LAKE_S3_REGION` | `garage` | Region the lake signs object-storage requests for |
| `ARAN_LAKE_LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING`, `ERROR` or `CRITICAL` |
| `ARAN_LAKE_QUERY_TIMEOUT_SECONDS` | `30` | A lake query that runs longer fails. Between 1 and 600 |
| `ARAN_LAKE_MAX_QUERY_ROWS` | `1000000` | Most rows one query returns. A capped answer carries the header `X-Aran-Lake-Row-Limit-Hit: true` |
| `ARAN_LAKE_MATERIALIZE_TEMP_DIR` | `/tmp` | Scratch directory where an import from PostgreSQL writes its Parquet before upload. In a container this is the container's own filesystem, so mount a volume here for large imports |
| `ARAN_LAKE_MATERIALIZE_MAX_BYTES` | `10737418240` (10 GiB) | Largest output one import may produce. The size is checked after the file is written, so a bigger import fails then, and the scratch directory must have room for it |
| `ARAN_LAKE_MULTIPART_THRESHOLD_BYTES` | `67108864` (64 MiB) | When an import uploads its output, above this size the lake uploads it to object storage in parts of this size |
| `ARAN_LAKE_HASH_VERIFY_MAX_BYTES` | `1073741824` (1 GiB) | Largest upload whose SHA-256 the lake re-checks. Above it, the lake checks the size only and logs a warning |
| `ARAN_LAKE_PRESIGN_TTL_SECONDS` | `900` | Lifetime of the presigned upload URLs the lake issues |
| `ARAN_LAKE_DOWNLOAD_PRESIGN_TTL_SECONDS` | `300` | Lifetime of the presigned download URLs the lake issues |
| `ARAN_LAKE_JOB_POLL_INTERVAL_SECONDS` | `0.5` | How often an idle job worker asks the lake's database for work |

## Storage and caching

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_DRIVER_CACHE_DIR` | `/var/aran/drivers` | Verified JDBC driver JARs |
| `ARAN_SNAPSHOT_CACHE_DIR` | empty → `<java.io.tmpdir>/aran-snapshot-cache` | |
| `ARAN_SNAPSHOT_CACHE_MAX_BYTES` | `2147483648` (2 GiB) | LRU budget. `0` disables caching |
| `ARAN_WRAPPER_CACHE_DIR` | empty → `<java.io.tmpdir>/aran-wrapper-cache` | |
| `ARAN_WRAPPER_CACHE_MAX_BYTES` | `1073741824` (1 GiB) | LRU budget. `0` disables caching |
| `ARAN_PLACEMENT_ENABLED` | `true` | Per-query snapshot-vs-live placement for dual-access datasets |
| `ARAN_PLACEMENT_LIVE_LAMBDA` | `25.0` | Per-row cost weight of a live read vs a local scan |
| `ARAN_PLACEMENT_LOCAL_LAMBDA` | `1.0` | Per-row cost weight of a local snapshot scan |
| `ARAN_PLACEMENT_STALE_GRACE_FACTOR` | `2.0` | An interval-refreshed copy may serve until this × its interval has passed since the last refresh |
| `ARAN_QUERY_EXPORT_TIMEOUT` | `15m` | Longest a whole-result export or JDBC read may run before Aran stops it and returns an error. A workbench query has two fixed limits of 2 minutes each: one to prepare its sources and one to run. An export's preparing step has this setting's limit too, counted apart from the export itself. A data product build is a job, limited by `ARAN_JOBS_DEADLINE`. |
| `ARAN_JOBS_DEADLINE` | `2h` | Longest a background job (a product build, an import, a refresh, a compile, profiling) may stay pending or running. Aran checks once a minute; a job past the limit fails with `JOB_TIMEOUT` and its thread is interrupted. Work stuck inside a native query-engine call does not stop on the interrupt and may finish later, but the job stays failed. See [Troubleshooting](../run/troubleshooting.md#a-job-failed-with-job_timeout). |
| `ARAN_PLANNER_PRODUCTION_BUDGET` | `50000` | Rule productions the query planner may make before it answers with its best plan so far (the workbench's **Plan** tab then shows a **planning cut short** notice that names the budget). A count, not a time, so plans are identical across machines. `0` disables the count. |
| `ARAN_PLANNER_WALL_CLOCK_GUARD` | `20s` | Second guard on planning time. When this one trips the plan can differ between machines; the **Plan** tab's **planning cut short** notice names the wall-clock guard. |
| `ARAN_PLANNER_JOIN_ELIMINATION` | `false` | Experimental. `true` lets the planner remove a join that a declared foreign key makes redundant. The key is not checked on the lake copies, so read [the caution](../how-it-works/referential-evidence.md#removing-a-redundant-join) first. |

All of these need real volumes in production. A container's tmpdir does not
survive a restart. For the two query caches, that costs you a cold cache, not
correctness. Both are keyed on content-addressed inputs (snapshots are
immutable, and the wrapper cache's key binds the snapshot id, the wrapper
text and the sort spec), so entries never go stale and the only policy is
eviction. A file a running query reads is not evicted until the query ends,
so while large queries run a cache can hold more than its budget for a
while.

The wrapper cache holds each class's wrapper output as Parquet, physically
sorted by the class's join keys, so repeated join-heavy queries scan a
pre-transformed, pruning-friendly file instead of re-running the wrapper.
Live (federated) sources are never cached. Neither is a wrapper whose rows
depend on the clock or on chance: one that calls `current_date`, `now()`,
`today()`, `age()`, `random()`, `uuid()`, `nextval()` or another such
function of DuckDB's. A cached copy of "the last 30 days" would keep the
rows of the day it was filled, so such a wrapper runs on every query. The
bare words `current_date`, `current_time`, `current_timestamp`, `localtime`
and `localtimestamp` count even in double quotes, since DuckDB reads them as
the clock when no column has that name. A string does not count, and neither
does a column named like a function that is called with brackets, such as
`now`.

**Size the snapshot cache against your data.** The per-entry ceiling is
`max-bytes / 4`. A budget under four times your largest snapshot admits
nothing, and every query falls back to fetching.

Losing the driver cache costs a re-download per engine. Each re-download
needs egress to Maven Central. See
[Driver resolution](../how-it-works/driver-resolution.md).

### The temporary directory

Aran works in the JVM's temporary directory (`java.io.tmpdir`, `/tmp` in
the image). Each query has a working directory under `aran-query-work`,
which holds the source files it downloads and the result it writes, and is
removed when the query ends. A query that sorts, joins or groups more rows
than fit in memory also writes temporary files, to a directory of its own
named `aran-duckdb-spill-<id>`, removed when the query ends. An import from
a database writes the table to an `aran-extract-*` file before it uploads
it. A tap, a bootstrap, a preview and constraint discovery each keep a
file or a directory of their own there while they run (`aran-tap-*`,
`aran-singer-*`, `aran-bootstrap-*`, `aran-wrapper-preview-*`,
`aran-raw-preview-*`, `aran-lima-*`); `aran-tap-*` is the settings file a
tap reads, credentials included. One setting limits the spill:

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_QUERY_MAX_TEMP_DIRECTORY_SIZE` | `10GiB` | Most one query may write to its spill directory. A query that needs more fails with an error naming `max_temp_directory_size`. The limit is per query, so several large queries at once can use several times this. Accepts DuckDB sizes such as `500MB` or `20GiB`. |

The temporary directory needs free space for the largest queries you expect
to run at the same time. Nothing limits the size of a query's result file:
an export or a JDBC read of a large result writes all of it before it is
sent.

If Aran is stopped by force, these files stay behind. Aran removes them at
its next start, and logs how much it removed. It removes everything there
older than its own start, so run one Aran backend per temporary directory.
You can also delete them by hand while Aran is stopped.

In a container, the temporary directory is in the container's writable
layer unless you mount a volume at `/tmp`. The writable layer shares the
host's Docker disk, so a large query can fill it. Mount a volume at `/tmp`
when the host's Docker disk is small. The lake keeps its own temporary
files the same way, under its container's temporary directory.

## Licensing

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_LICENSING_MODE` | `database` | `database`, `signed-token`, or `unlimited`. The standalone install and `make all` set `unlimited` |
| `ARAN_LICENSE_PUBLIC_KEY_PATH` | `/etc/aran/license-public.pem` | `signed-token` only |
| `ARAN_LICENSE_TOKEN` | empty | `signed-token` only |

`unlimited` is the OSS single-node mode: every organisation gets uncapped
entitlements and no `license` row is consulted. It is what
`compose.standalone.yml` runs. Plan limits are configuration under
`aran.licensing.plans.*`, not environment variables, and are read in
`database` mode only. See
[Licence configuration](../run/license-configuration.md).

## Refresh scheduler

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_REFRESH_SCHEDULER_ENABLED` | `true` | `false` takes an instance out of the refresh rotation |
| `ARAN_REFRESH_POLL_INTERVAL` | `60s` | How often Aran looks for due refreshes. `dev` profile only, see below |
| `ARAN_REFRESH_INITIAL_DELAY` | `60s` | Keeps extracts out of startup. `dev` profile only, see below |

`application.yml` maps these three names in the `dev` profile only. In every
other profile the defaults are the same, and Spring reads the settings under
their property-derived names: `ARAN_REFRESH_SCHEDULER_ENABLED`,
`ARAN_REFRESH_SCHEDULER_POLL_INTERVAL` and
`ARAN_REFRESH_SCHEDULER_INITIAL_DELAY`.

The poll interval is how often Aran looks, not how often anything refreshes.
Each dataset's own policy decides that, with a five-minute floor. Claims go
through the database (`FOR UPDATE SKIP LOCKED`), so each due refresh starts
exactly once however many instances poll.

## Singer taps

| Property | Default | Notes |
| --- | --- | --- |
| `aran.singer.taps` | `[]` = feature **off** | Property only. Deployment configuration, never user input |

With no tap listed, the `SINGER_TAP` repository kind cannot be registered.
A complete entry:

```yaml
aran:
  singer:
    taps:
      - id: exchangeratesapi                           # what a user selects
        label: Exchange Rates API                      # what the form shows
        command: [/opt/taps/bin/tap-exchangeratesapi]  # absolute path on THIS host
        config-keys: [base, start_date, api_key]       # what a user may set
        secret-keys: [api_key]                         # which of those are credentials
```

The command is deployment configuration: a user picks an id and supplies
values, and Aran builds the argv. `config-keys` is a whitelist, and an
undeclared setting is refused, not dropped. Values go into a JSON file the
tap reads, never onto the command line. `secret-keys` decides which values
the API masks; an unlisted key is visible to anyone who can read the
repository. A malformed entry fails startup. Aran ships no tap binary, so
installing and licensing one is the operator's job.

## Shape as cube

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_CUBES_ENABLED` | `false` = feature **off** | The OLAP cube layer: the wizard, the cube list, and `/api/projects/{id}/cubes/**` |

The default is off because the cube layer is not ready for every deployment.
Its API has run against a live stack, and that run found defects that wait on
a decision before the default changes: a CSV fact admits only `COUNT`
measures, and a star table can carry full-IRI column names. The wizard has not
yet run live.

With it off, `CubeController` is not registered at all. Every cube route
answers **404**, not 403, because the feature does not exist on this
deployment. The SPA hides the **▦ shape as cube** button and the **Cubes** list on the
**Data products** page because `GET /api/me` reports `features.cubes: false`. One frontend bundle serves
every deployment, so the server is what decides this, not a build.

Nothing else changes. A cube's star tables are ordinary MATERIALIZED data
products, so a cube built while this was on keeps serving through the
products tier and the JDBC `products` schema with it off. What is withheld
is the cube *definition* surface: listing, creating, inspecting and deleting
cubes.

Set it `true` to try the feature. That live run is also what is meant to
retire this flag.

## Standalone topology

Read by `compose.standalone.yml` and the `standalone` Spring profile. See
[Run Aran standalone](../run/standalone.md).

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_VERSION` | the version `build.gradle` declares | Tag of the three `ghcr.io/dtak-upc/aran*` images the compose file pulls. The tag moves, so it does not pin a build; see [Published images](../run/production-build.md#published-images) |
| `ARAN_HTTP_PORT` | `8080` | Host port `aran-app` publishes on, and the port in `ARAN_PUBLIC_URL`'s default |
| `ARAN_PUBLIC_URL` | `http://localhost:${ARAN_HTTP_PORT}` | Pins Keycloak's `KC_HOSTNAME` and the OIDC issuer, and builds the realm's sign-in redirect URI and web origin (first start only). **Loopback only in v0.1.0**, see [Reaching it from another machine](../run/standalone.md#reaching-it-from-another-machine) |
| `ARAN_BIND` | `127.0.0.1` | Host address `aran-app` publishes on. **Loopback only in v0.1.0**, as above |
| `ARAN_ALLOWED_ORIGINS` | the value of `ARAN_PUBLIC_URL` | Origins a browser may call the API from, comma-separated. The web app is served from the public URL, so add an origin only for another web application that calls the API |
| `ARAN_OIDC_CLIENT_SECRET` | a placeholder | Not used: the realm's `aran-web` client is public. Set it only after making that client confidential in Keycloak |
| `ARAN_ADMIN_PASSWORD` | empty → generated | First-run owner password. Only the `standalone` profile reads this name; every profile but `dev` reads `ARAN_BOOTSTRAP_ADMIN_PASSWORD`. See [First-run owner and organisation](#first-run-owner-and-organisation) |
| `ARAN_LAKE_FREYJA_SECRET` | the value of `ARAN_LAKE_SECRET` | What freyja presents to the lake. Set it to give freyja its own identity there |
| `ARAN_FREYJA_SECRET` | ⚠ `dev-freyja-secret-change-in-prod` | One variable feeds both sides: aran-app's `ARAN_FREYJA_SECRET` and the sidecar's `FREYJA_SHARED_SECRET` |
| `ARAN_FREYJA_URL` | `http://freyja:8086` | Fixed in the compose file: aran-app reaches the sidecar over the compose network |
| `ARAN_COMPOSE_FILE` | `compose.standalone.yml` | Read by `scripts/standalone-smoke.sh` |
| `ARAN_AUTH_PROXY_ENABLED` | unset = off | `true` enables the same-origin `/auth` Keycloak proxy. It forwards only the `ARAN_KEYCLOAK_REALM` realm's endpoints and Keycloak's static files, see [The `/auth` same-origin proxy](../run/standalone.md#the-auth-same-origin-proxy) |
| `ARAN_AUTH_PROXY_TARGET` | none | Upstream Keycloak URL, e.g. `http://keycloak:8080` |
| `POSTGRES_PASSWORD` | ⚠ `aran` | Both compose files |
| `KC_ADMIN_USER` | `admin` | Keycloak bootstrap admin |
| `KC_ADMIN_PASSWORD` | ⚠ `admin` | Also read by `./aran admin reset-password` |
| `DEMO_SOURCES_PASSWORD` | ⚠ `demo` | Dev compose `demo` profile only |
| `ARAN_DEV_BIND` | `127.0.0.1` | Dev `docker-compose.yml` only: the host address every one of its ports publishes on. Its services carry published default passwords, so keep it on loopback |
| `GIT_COMMIT` | `unknown` | Build arg; the builder stage has no git |
| `WITH_UI` | `false` | Build arg. `true` bakes the SPA into the image |

One name mismatch to know: the dev `docker-compose.yml` passes Fuseki's
password as bare `ADMIN_PASSWORD` (default ⚠ `admin`), while
`compose.standalone.yml` reads `ARAN_FUSEKI_PASSWORD` for the same setting.

## Observability

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_OTLP_ENABLED` | `false` | Metrics export |
| `ARAN_OTLP_ENDPOINT` | `http://localhost:4318/v1/metrics` | Also used for `/v1/traces` |
| `ARAN_TRACING_ENABLED` | `false` | |
| `ARAN_TRACING_SAMPLE_RATE` | `0.1` | 10%. Set `1.0` in dev |
| `ARAN_LOG_FORMAT` | empty | Set `ecs` for structured JSON logs |

`ARAN_OTLP_ENDPOINT` is one variable for two settings: the metrics export URL
and the traces endpoint. Only the unset defaults differ (`/v1/metrics` and
`/v1/traces`). A value you set is used as written for both, and nothing appends
a path to it.

## Iceberg catalog

| Variable | Default | Notes |
| --- | --- | --- |
| `ARAN_ICEBERG_PUBLIC_BASE_URL` | empty = derived from each request | External origin for the file URLs the Iceberg REST catalog at `/api/iceberg/v1` serves |
| `ARAN_ICEBERG_ALLOW_LOCAL_LOCATIONS` | ⚠ `false` | `aran.iceberg.allow-local-locations`. Accept a local path or `file:` location from a registered Iceberg catalog. For development only |

Every file location in the served table metadata is minted under this origin
plus `/api/iceberg/files`. Leave it empty when clients reach Aran directly. Set
it to the external origin (for example `https://aran.example`) behind a proxy
that rewrites `Host`, or clients receive file URLs they cannot reach.

A registered Iceberg catalog tells Aran where each table's files are, and Aran
reads only `s3://`, `s3a://`, `http://` and `https://` locations. A catalog
that names a local path or a `file:` URL is refused, because the read would
take a file from the machine the backend runs on.
`ARAN_ICEBERG_ALLOW_LOCAL_LOCATIONS=true` accepts those locations, which is how
development reads a catalog over a local warehouse. With it on, a catalog can
have Aran read any file the backend process can read, so keep it `false`
wherever someone other than the operator can register a catalog. The backend
logs a warning at startup when it is on.

## Frontend build

The SPA reads these when it is built (`npm run build` in `aran-web`), not when
it runs: a value is fixed into the built files. Vite takes them from the
environment of the build or from an `aran-web/.env` file;
`aran-web/.env.example` describes each one.

| Variable | Default | Notes |
| --- | --- | --- |
| `VITE_KEYCLOAK_URL` | `<the page's origin>/auth` in a production build | Base URL of the identity provider the SPA signs in against |
| `VITE_KEYCLOAK_REALM` | `aran` | |
| `VITE_KEYCLOAK_CLIENT_ID` | `aran-web` | The public client the SPA signs in as |
| `VITE_DOCS_URL` | `https://dtak-upc.github.io/aran` | Where the app's links into the documentation point |
| `VITE_DEMO` | unset = off | `true` builds the demo: the `demo` user's requests are answered from canned data |

The `Dockerfile` takes no build argument for them. Its frontend stage copies
`aran-web/` from your checkout, so an `aran-web/.env` file there is read;
without one, as in the published images, the build uses the defaults. Those
suit the standalone topology, where
Keycloak is served under `/auth` on Aran's own origin. A deployment that
signs in against another realm, client or provider builds the SPA itself
with its own values and serves it as described in
[Build the frontend](../run/production-build.md#build-the-frontend). The backend's
[OIDC settings](#identity-oidc) must name the same provider.

Three more variables steer only the development server (`npm run dev`) and
never reach a build: `VITE_API_TARGET` (where `/api` is proxied, default
`http://localhost:8081`), `VITE_AUTH_TARGET` (where `/auth` is proxied,
default `http://localhost:8080`) and `VITE_DEV_PORT` (default `5173`).

## Uploads

Multipart limits are fixed at **200 MB** per file and per request.
`aran-application` buffers the whole file on its way to the lake. Chunked
browser-to-S3 upload does not exist yet, so the ceiling applies to every upload.

## Runtime

Aran enables virtual threads (`spring.threads.virtual.enabled: true`).
Request handling, the operator orchestrator, and JDBC calls all run on them.
This is one reason for the Java 25 baseline. It is also why tenant context
uses `ScopedValue`, not `ThreadLocal`.

## Other services

`aran-lake` and `freyja` have their own configuration, passed as environment
variables at launch, and listed under
[Lake, FREYJA, and Fuseki](#lake-freyja-and-fuseki). The `ARAN_LAKE_*` lines
of `aran-lake/.env.example` hold
the development values, which `make aran-lake` and `scripts/startup.sh` both
launch the lake with: database URL, S3 endpoint, region, bucket, access and
secret keys, shared secret, profile, and log level. Every one of those is a
development credential.

## Related

- [Run Aran standalone](../run/standalone.md)
- [Docker Compose services](../contributing/docker-compose.md)
- [Licence configuration](../run/license-configuration.md)
- [Troubleshooting](../run/troubleshooting.md)
