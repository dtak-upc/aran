---
title: 'Back up, restore and upgrade'
sidebar_label: 'Back up and upgrade'
description: 'Stop, back up, restore, upgrade and wipe the standalone stack, and what each step keeps or destroys.'
# Diátaxis mode: how-to
---

Use this page to stop, back up, restore, upgrade or wipe a standalone install
(`compose.standalone.yml`, see [Run Aran standalone](./standalone.md)). Run
every command from the repository root.

## What holds state

The stack keeps its data in named volumes. In this release they are:

| Volume | Service | Holds |
| --- | --- | --- |
| `standalone-pg` | `postgres` | Three databases: `aran` (projects, datasets, alignments, schema versions, data products, users and their organisation), `aran_lake` (the lake's catalogue of snapshots) and `keycloak` (accounts and passwords) |
| `standalone-fuseki` | `fuseki` | The schema graphs, one Fuseki dataset per organisation |
| `standalone-garage-meta` | `garage` | Garage's metadata: its layout, buckets, keys and the index of stored objects |
| `standalone-garage-data` | `garage` | The snapshot files: every upload and import |

The list can change between releases. Check it in the checkout you run:

```bash
docker compose -f compose.standalone.yml config --volumes
```

Treat the volumes as one set. Rows in `aran_lake` point at objects in
Garage, and the schema versions in `aran` point at graphs in Fuseki, so a
PostgreSQL backup restored alone gives datasets whose files or schemas are
missing. An uploaded file may have no other copy.

Keycloak keeps its accounts and passwords in the `keycloak` database of the
`postgres` service, so the volume backup below covers them, and `down`
followed by `up` keeps every user. An install whose `compose.standalone.yml`
predates that database kept them inside the Keycloak container instead, where
no backup reaches them; move it first, as the caution under
[What is running](./standalone.md#what-is-running) describes.

## Stop and start

```bash
docker compose -f compose.standalone.yml stop    # stop the containers and keep them
docker compose -f compose.standalone.yml start   # start them again
docker compose -f compose.standalone.yml down    # remove the containers and the network
```

`down` keeps the named volumes, so the next `up` finds the data again.

## Wipe

```bash
docker compose -f compose.standalone.yml down -v
```

`-v` also removes the named volumes: every project, dataset, uploaded file,
schema version, data product and account. Nothing asks for confirmation. Take a backup first if you may want
any of it.

## Back up

This is a cold backup: the stack is stopped while its volumes are archived,
so the four archives agree with one another. Each archive is made by a
throwaway container. `--volumes-from` mounts a stopped container's volumes
at the paths its service uses, so the commands do not depend on the Compose
project name. They use `postgres:17-alpine` because the stack already pulled
it and it has `tar`.

1. Stop the stack:

   ```bash
   docker compose -f compose.standalone.yml stop
   ```

2. Archive the volumes into `./backup`:

   ```bash
   mkdir -p backup
   docker run --rm --volumes-from aran-standalone-postgres -v "$PWD/backup:/backup" \
     postgres:17-alpine tar czf /backup/postgres.tar.gz -C /var/lib/postgresql/data .
   docker run --rm --volumes-from aran-standalone-fuseki -v "$PWD/backup:/backup" \
     postgres:17-alpine tar czf /backup/fuseki.tar.gz -C /fuseki .
   docker run --rm --volumes-from aran-standalone-garage -v "$PWD/backup:/backup" \
     postgres:17-alpine tar czf /backup/garage-meta.tar.gz -C /var/lib/garage/meta .
   docker run --rm --volumes-from aran-standalone-garage -v "$PWD/backup:/backup" \
     postgres:17-alpine tar czf /backup/garage-data.tar.gz -C /var/lib/garage/data .
   ```

3. Start the stack again:

   ```bash
   docker compose -f compose.standalone.yml start
   ```

Keep the archives as safe as the data itself. They hold the stored
repository credentials, encrypted with `ARAN_ENCRYPTION_KEY`, and Garage's
access keys. Keep the variables you set at install with them, above all
`ARAN_ENCRYPTION_KEY`: a stack restored under another key cannot decrypt
the stored repository credentials.

## Restore

A restore replaces everything the stack holds with the archives. Restore
with the same release that took the backup.

1. Remove the stack and its volumes. This destroys the current data:

   ```bash
   docker compose -f compose.standalone.yml down -v
   ```

2. Create the containers and empty volumes without starting anything:

   ```bash
   docker compose -f compose.standalone.yml up --no-start
   ```

3. Extract the archives into the volumes:

   ```bash
   docker run --rm --volumes-from aran-standalone-postgres -v "$PWD/backup:/backup" \
     postgres:17-alpine tar xzf /backup/postgres.tar.gz -C /var/lib/postgresql/data
   docker run --rm --volumes-from aran-standalone-fuseki -v "$PWD/backup:/backup" \
     postgres:17-alpine tar xzf /backup/fuseki.tar.gz -C /fuseki
   docker run --rm --volumes-from aran-standalone-garage -v "$PWD/backup:/backup" \
     postgres:17-alpine tar xzf /backup/garage-meta.tar.gz -C /var/lib/garage/meta
   docker run --rm --volumes-from aran-standalone-garage -v "$PWD/backup:/backup" \
     postgres:17-alpine tar xzf /backup/garage-data.tar.gz -C /var/lib/garage/data
   ```

4. Start the stack:

   ```bash
   docker compose -f compose.standalone.yml up -d
   ```

Start it with the same `POSTGRES_PASSWORD` and `ARAN_FUSEKI_PASSWORD` the
backed-up stack had. PostgreSQL and Fuseki write their passwords into their
volumes when they first start, and a restored volume keeps the old ones.

## Upgrade

An upgrade today is a new set of images started over the existing volumes:

1. Take a [backup](#back-up).
2. Check out the new release and start the stack, building its images:

   ```bash
   git checkout <new release tag>
   docker compose -f compose.standalone.yml up -d --build
   ```

   Without `--build`, Compose uses an image it already has under the tag the
   checkout declares (or `ARAN_VERSION`), and pulls it only when it is
   missing. Those tags move, so building from the
   tagged checkout is the way to get the release you checked out. See
   [Published images](./production-build.md#published-images).

Compose stops the old backend container before it starts the new one. Do the
same if you deploy another way: a new backend that starts while the old one
still runs against the same database refuses to start, before it migrates
anything.

Migrations run forward on start: Flyway migrates the `aran` database when the
backend starts, and the lake container runs `alembic upgrade head` on
`aran_lake` before it serves. There is no downgrade. To go back, restore the
backup you took before the upgrade, with the release that took it.

Keep the variables you set at install, with the same values, across the
upgrade.

## What has not been tested

The backup and restore commands on this page were run against volumes of the
same images the stack uses (`postgres:17-alpine`, `stain/jena-fuseki:5.1.0`,
`dxflrs/garage:v1.0.1`), and the restored data was read back. A full
standalone stack has not been backed up and restored end to end. This is the
first release, so an upgrade between two released versions has never been
run.

## Related

- [Run Aran standalone](./standalone.md)
- [Production build and packaging](./production-build.md)
- [Configuration reference](../reference/configuration-reference.md)
- [Troubleshooting](./troubleshooting.md)
