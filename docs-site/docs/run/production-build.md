---
title: 'Production build and packaging'
sidebar_label: 'Production build'
description: 'Build the bootable JAR, the frontend assets, and the container image.'
# Diátaxis mode: how-to
---

Use this page when you assemble a deployment yourself: build the JAR, the
frontend and the container image, then check what a first start needs. For a
single-node install, [Run Aran standalone](./standalone.md) does all of this
with one compose file.

## Build the backend

```bash
./gradlew :aran-application:bootJar --no-daemon
```

This produces a fully executable Spring Boot JAR under
`aran-application/build/libs/`. `make build` runs the same thing.

Adapters and operators are `runtimeOnly` dependencies, so they go inside the
JAR even though the application never compiles against them. Nothing extra is
needed on the classpath at deploy time. Two consequences of that packaging
affect a deployment:

- The signed-token licence adapter ships in every build. It stays inert
  unless `ARAN_LICENSING_MODE=signed-token`. Drop the `runtimeOnly` line from
  `aran-application/build.gradle` if you want it physically absent.
- JDBC drivers do not ship, except PostgreSQL. Aran fetches everything
  else at runtime, so a deployment needs either egress to Maven Central or a
  pre-populated driver cache. See
  [Driver resolution](../how-it-works/driver-resolution.md).

## Build the frontend

```bash
make lint                    # npx tsc -b && npm run lint
cd aran-web && npm run build
```

Static assets land in `aran-web/dist/`. Serve them from any static host, or
from behind the same gateway as the API, in which case the SPA and API share
an origin. Either way, set `ARAN_ALLOWED_ORIGINS` to the SPA's real origin:
its `*` default is for development only, and the startup guard refuses it.

Whatever serves the SPA must let the page `/silent-check-sso.html` be shown in
a frame by its own origin. The sign-in library checks for an existing session
in a hidden frame that ends on that page. A server that sends
`X-Frame-Options: DENY` for every file blocks it: a signed-in user who reloads
a page then waits 15 seconds and lands on the sign-in page. Send
`X-Frame-Options: SAMEORIGIN` for that one file. The standalone image does
this itself.

## Build the image

```bash
make docker            # tags aran:dev
make docker-push       # pushes to the configured registry
```

Or directly:

```bash
docker build -t aran:dev .
```

This is a four-stage build:

- `gradle-scripts`: `eclipse-temurin:25-jdk`. Collects every module's
  build scripts and nothing else, so the dependency-cache layer is rebuilt
  when a build script changes rather than on every source edit.
- `builder`: `eclipse-temurin:25-jdk`. Builds the bootable JAR.
- `frontend`: `node:22-slim`. Builds the SPA only when the build arg
  `WITH_UI=true` is set. The default is `WITH_UI=false`, and then this stage
  produces an empty `dist/`.
- `runtime`: `eclipse-temurin:25-jre`. Non-root `aran` user, exposes 8081,
  defines a `HEALTHCHECK`.

A local `make docker` ships no UI. It passes no build arg, so
`aran:dev` is API-only, and the cloud deployment serves the SPA
separately. The published `ghcr.io/dtak-upc/aran` image is different: CI
builds it with `WITH_UI=true`, so it carries the SPA, and it is the image
`compose.standalone.yml` pulls (a local build of that compose file passes
`WITH_UI: "true"` too). The `standalone` Spring profile then serves the
baked-in SPA from `/app/static/`. To build a UI-carrying image yourself:

```bash
docker build --build-arg WITH_UI=true -t aran:dev .
```

## Published images

CI publishes three images to `ghcr.io/dtak-upc`: `aran`, `aran-lake` and
`aran-freyja`. They are what `compose.standalone.yml` uses when you start it
without `--build`. Two properties of these images matter for a deployment:

- **The tags move.** CI publishes on every push to `main`, with three tags:
  `latest`, the platform version `build.gradle` declares (the tag
  `ARAN_VERSION` selects) and `sha-<short commit>`. The version tag is
  overwritten by every push for as long as `build.gradle` declares that
  version, so two installs of the same `ARAN_VERSION` can run different
  builds, and a tag cannot bring back the build you ran before.
- **They are `linux/amd64` only.** CI builds no image for another
  architecture, so on one, build the images from your checkout with
  `--build`.

For an install you can reproduce, build from a tagged checkout:

```bash
git checkout <release tag>
docker compose -f compose.standalone.yml up --build
```

## Third-party notices

Each image carries, in `/licenses`, Aran's `LICENSE` and `NOTICE` and the
notices of the third-party software it contains. Pass that directory on with
the image if you redistribute it.

| Image | Files in `/licenses` |
|---|---|
| `aran` | `LICENSE`, `NOTICE`, `THIRD-PARTY-NOTICES.txt` (every jar in the application), and `THIRD-PARTY-NOTICES-web.txt` (every npm package in the web bundle) when the image is built with `WITH_UI=true` |
| `aran-lake` | `LICENSE`, `NOTICE`, `THIRD-PARTY-NOTICES.txt` (every Python package the build installed) |
| `aran-freyja` | `LICENSE`, `NOTICE`, `THIRD-PARTY-NOTICES.txt` (every Python package the build installed) |

Each file lists a component's name, version and licence, followed by the
licence and `NOTICE` texts the component ships. A Python package whose
metadata does not point at its texts has them read from its installed
files, and one that ships none says so with a link to its licence. A jar
that carries no licence text of its own gets its upstream text from
`third-party-licenses/java/` in the repository, appended to the end of the
file; the exception is a jar under Apache-2.0 alone, whose licence text is
the `LICENSE` file beside it. To read one:

```bash
docker run --rm --entrypoint cat ghcr.io/dtak-upc/aran-lake:latest /licenses/THIRD-PARTY-NOTICES.txt
```

The image builds generate the files. Only the texts in
`third-party-licenses/java/` are checked in: the Gradle task fails on a jar
under any other licence that has no text of its own and none there, and
names the jar. Add its upstream licence file at the released version, with an
`Applies to: group:name` line at the top. To generate the files from a
checkout:

```bash
./gradlew :aran-application:generateLicenseReport   # aran-application/build/reports/dependency-license/THIRD-PARTY-NOTICES.txt
cd aran-web && npm run build                        # aran-web/dist/THIRD-PARTY-NOTICES.txt
```

The two Python lists are written inside the image builds by `pip-licenses`
and `scripts/python-notices.py`, which run in the build stage and are not
part of the image. The lake and sidecar images take `LICENSE`, `NOTICE` and
that script from the repository root through a
second build context, so build them from the root:

```bash
docker build --build-context project=. -t aran-lake:dev aran-lake/
docker build --build-context project=. -t aran-freyja:dev freyja/
```

`compose.standalone.yml` passes that context for you.

The lists cover the packages each build installed. Two things are not
listed. The lake image also holds DuckDB's `httpfs` and `excel` extensions,
which its build installs and which the DuckDB project publishes. The other
DuckDB extensions and the JDBC drivers that Aran downloads while it runs are
not in any image.

## JVM settings

Pass JVM settings through `JAVA_OPTS`. The entrypoint is
`sh -c "exec java $JAVA_OPTS -jar /app/app.jar"`. Setting `JAVA_OPTS`
**replaces** the image's defaults, so carry forward what you still want:

```
-XX:+UseG1GC -XX:MaxRAMPercentage=75.0 -XX:InitialRAMPercentage=50.0
-Djava.security.egd=file:/dev/./urandom
```

## Deploy

For a single-node install, use the standalone topology instead of assembling
the pieces yourself: one compose file, one command. See
[Run Aran standalone](./standalone.md). The checklist below is for a
hand-assembled deployment.

Before first start, have:

1. **A PostgreSQL** the application can reach. Flyway applies migrations at
   startup. Migrations own the schema. Hibernate only validates it.
2. **A Fuseki** for the schema graphs. Its user can stay `admin`, the only
   user the Fuseki image creates. Set that user's password on Fuseki
   (`ADMIN_PASSWORD` for the `stain/jena-fuseki` image) and give Aran the
   same value in `ARAN_FUSEKI_PASSWORD`.
3. **An OIDC provider** issuing access tokens Aran can validate (`RS256`).
   Tenancy needs no provider-side configuration, because Aran resolves it
   from its own `membership` row.
4. **`aran-lake` and FREYJA** running, if you want ingestion, profiling, or
   join discovery. The backend starts without them, and the UI loads, but
   those capabilities do not work.
5. **Volumes** for the driver cache and the snapshot cache, and for `/tmp`
   if the host's Docker disk is small: queries work there, and without a
   volume it is the container's writable layer. See
   [The temporary directory](../reference/configuration-reference.md#the-temporary-directory).
   In signed-token
   licensing mode, also mount the public key into `/etc/aran`, which the image
   declares as a volume.
6. **Every ⚠ variable** in the
   [configuration reference](../reference/configuration-reference.md) set to a real
   value (the guard refuses to start otherwise), including
   `ARAN_ENCRYPTION_KEY`, which encrypts repository credentials at rest.
7. **`ARAN_AUTH_REQUIRE_TLS=true`**, with TLS terminated in front of the
   application.

Migrations run automatically on startup, so a rolling deploy of two versions
with incompatible migrations is not safe. Deploy one version at a time.

A rolling update that starts the new backend before it stops the old one
does not work either: a backend that finds another one running against the
same database refuses to start, with a message that says so, before it
migrates anything. Stop the old backend first, then start the new one.

## Verify

```bash
curl http://<host>:8082/actuator/health
```

Use port 8082, not 8081: the API port serves no actuator paths at all. In
Compose, that port is not published to the host, so this check runs
in-network or in-container by design. The image's own `HEALTHCHECK` polls
the readiness sub-path, `/actuator/health/readiness`, and greps for
`"status":"UP"`.

Then sign in through the UI and create a project. That one action exercises
the token, tenant resolution, the database, and tenant scoping, which a health
check does not.

## Sizing

Aran's memory needs have not been measured, so this section gives the
settings that decide them and a starting point, not a minimum.

- **The backend's Java heap** may grow to 75% of the memory its container
  may use (`-XX:MaxRAMPercentage=75.0` in the image's `JAVA_OPTS`; it starts
  at 50%). DuckDB's memory, in the same process, comes on top of that. The
  standalone Compose file sets no memory limit on any service, so there the
  75% is of all the memory Docker has.
- **The query engine** is DuckDB, inside the backend process. It chooses its
  own memory limit from the memory it can see, and Aran sets no limit on it
  today. The lake and FREYJA run DuckDB too, in their own containers.
- **Uploads** are capped at 200 MB per file and per request, and the backend
  buffers the whole file on its way to the lake. See
  [Uploads](../reference/configuration-reference.md#uploads).
- **Run one backend instance.** Background jobs assume no other instance is
  running: at startup Aran fails every pending or running job as
  `ORPHANED_ON_RESTART`. A second backend against the same database refuses
  to start.

As a starting point for an evaluation, give Docker 8 GB of memory. Then
watch `docker stats` while you load and query your own data, and size from
what it shows. To stop the backend's heap from growing into the memory
DuckDB and the other containers need, set a memory limit on the `aran-app`
container, or set `-Xmx` in `JAVA_OPTS`.

## Known limitations

- **No limit on the size of one result.** An export or a JDBC read writes
  its whole result to the temporary directory before Aran sends it, however
  large it is. Its time is limited (`ARAN_QUERY_EXPORT_TIMEOUT`), and its
  spill to disk is limited (`ARAN_QUERY_MAX_TEMP_DIRECTORY_SIZE`), but the
  result file is not. Leave free space in the temporary directory for the
  largest results you expect.
- **A data product's file must reach the lake within 10 minutes.** A build
  streams its result file to the lake, so its size is not limited by the
  server's memory, but an upload that takes longer fails the build.
- **A MySQL or MariaDB source that hangs holds the query.** A host that
  accepts the connection and then sends nothing holds every query that reads
  it until the source closes the connection. A PostgreSQL source fails after
  10 seconds.

## What is not covered here

- Backups. Two datastores hold state you cannot rebuild: the platform
  PostgreSQL and Fuseki. The lake holds snapshots. You can re-derive these
  only if their sources still exist, with the same content. For the
  standalone topology, see [Back up, restore and upgrade](./backup-and-upgrade.md).
- TLS. Terminate it in front of the application.
- Horizontal scaling. Run one backend instance. Jobs run in-process, the
  snapshot cache is node-local, and at startup Aran fails every pending or
  running job as `ORPHANED_ON_RESTART`, which would also fail a second
  instance's live jobs. So a second backend refuses to start while another
  one holds the database's lock; see
  [`ARAN_SINGLE_INSTANCE_ENFORCE`](../reference/configuration-reference.md#database).

## Related

- [Run Aran standalone](./standalone.md): the supported single-node topology
- [Docker Compose services](../contributing/docker-compose.md)
- [Configuration reference](../reference/configuration-reference.md)
- [Troubleshooting](./troubleshooting.md)
