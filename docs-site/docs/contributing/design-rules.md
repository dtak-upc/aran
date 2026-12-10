---
title: 'Design rules'
sidebar_label: 'Design rules'
description: 'The settled rules a change must keep, why each exists, and the test or class that holds it.'
# Diátaxis mode: reference
---

This page lists the design rules a change must keep. Each one is easy to break
without noticing. About half are held by a test that fails the build, and the
rest by one class or by review. The module boundaries, name sanitising and the
join contract are on
[Module layout](./module-layout.md), so they are not repeated here.

## Only Aran talks to the lake

Browsers, the Python SDK, JDBC clients and every other client talk to Aran.
Only the backend addresses the lake service and its object store, and no
presigned URL ever leaves it. FREYJA is the one other caller: it reads
snapshots through the lake's query endpoint with a secret of its own.

**Why.** The lake authenticates each calling service with a shared secret and
knows no users.
A lake URL that reached a client would be access the lake cannot scope to a
person or revoke.

**Where.** Uploads go through one server-side upload tail, `LakeUploads`. The
`LakeClient` port has no method that hands out a download URL, so query results
reach a client as bytes in an Aran response or as JDBC frames. The Iceberg REST
catalog points every file location at Aran's own endpoint. In the standalone
compose file the lake and the object store publish no port.

## Every DuckDB session runs in UTC

Open a DuckDB connection only through `DuckDbSession.open()`. It sets
`TimeZone='UTC'` before it hands the connection out. FREYJA and the lake service
each have the same single helper, `connect()` in their `duckdb_session` module.

**Why.** DuckDB takes its time zone from the operating system. The zone changes
which rows a comparison between `TIMESTAMPTZ` and `TIMESTAMP` values keeps, so
the same query returned different rows on two machines. The pin must happen at
open, because the locked-down sessions refuse any later `SET`.

**Where.** `DuckDbSessionArchitectureTest` fails the build when any other main
source file names the DuckDB JDBC URL. In Python,
`test_no_other_freyja_module_calls_duckdb_connect` and
`test_no_other_lake_module_calls_duckdb_connect` do the same.

## Quote SQL with the shared helpers

Quote a DuckDB identifier with `Names.sqlIdentifier`, and escape a string value
with `Names.sqlLiteral`; the caller writes the surrounding quotes. A source database's identifiers are quoted by its engine's
`quoteIdentifier`. The view names the query engine creates (`src_`, `w_`, `u_`,
`int_` and `q_`) are composed only by `ViewNames`.

**Why.** A private copy of quoting that misses one case is an injection, not a
style problem. A view name spelled differently on two sides produces SQL over a
view that does not exist, or a cache that never hits.

**Where.** `SqlLiteralArchitectureTest` fails the build when a main source file
doubles single quotes outside `Names`. Identifier quoting and view names are
held by review.

## Wrapper SQL is one SELECT over the snapshot

A wrapper is a single `SELECT` over the `${SNAPSHOT}` placeholder. File readers,
`COPY` and network functions are refused. Every source class states its record
shape, `FLAT` or `DOCUMENT`, and only the JSON bootstrap writes `DOCUMENT`.

**Why.** Aran puts the stored wrapper text into a `CREATE VIEW` and runs it, so
the validator is what stops a user from reading local files through DuckDB. The
shape used to be guessed from the file format, and a guess sent an Iceberg
table down the JSON path, where the wrapper bound to nothing.

**Where.** `WrapperSqlValidator` screens every path that persists wrapper SQL.
`WrapperSqlBuilder` builds a wrapper from the declared shape.
`SourceConnectorContract`, the test kit the CSV, Parquet, JSON, JDBC and
Iceberg connector tests extend, fails a connector that leaves a class without a
shape or declares the wrong one. The object-storage connector does not run it
yet. See
[Write wrapper SQL](../use/write-wrapper-sql.md#what-is-allowed).

## Two fields are called wrapper

The `nx:wrapperSql` triple on each source class in the schema graph is the one
that runs. The `wrapperSql` of a model source row is the one a user edits on a
dataset page's **Wrapper** tab.

**Why.** Bootstrap writes the triple. Enrolling a dataset copies it into the
model source row. The user edits the row, and a compile writes the row back
over the triple. The two hold similar SQL, so code that reads or writes the
wrong one looks right: a change made only to the triple is lost at the next
compile, and a change made only to the row runs only after one.

**Where.** `WrapperGenerator` writes the triple at bootstrap,
`IntegrationModelService.addSource` seeds the row, and
`SchemaIntegrationOperator` applies the row as an override at compile. The
query engine reads only the triple. See
[The two wrapper fields](../how-it-works/wrapper-fields.md).

## An integrated name is minted from its label

An integrated class or property gets the IRI of its alignment label. A mint
that lands on an IRI another alignment already owns is refused.

**Why.** A query names a class by its IRI's local name, so the label the user
chose is the name they type. The cost is that a label is a key over the whole
integrated schema. Two different concepts with one label would otherwise merge
silently into one class.

**Where.** `SchemaIntegrator` refuses the colliding mint with a
`MappingValidationException`, and `IntegrationModelService.addMapping` refuses a
mapping of the same kind and label that shares no endpoint with the existing ones.
`IriCollisionRefusalTest` and `IntegrationModelServiceTest` pin both refusals.

## Every query names its organisation

Every adapter query against a tenant-owned table carries the tenant in its own
predicate. There is no Hibernate filter and no aspect behind it.

**Why.** A query that forgets the predicate reads another organisation's rows.
A Hibernate filter does not apply to a load by id or to native SQL, so it would
look like a safety net while leaving holes.

**Where.** `TenantScopedFinderTest` fails the build on a repository query that
does not bind the tenant, on a call to an inherited by-id or whole-table method,
and on a raw query outside its audited list. `TenantMismatchTripwire` refuses a
write under another tenant at run time. See
[Multi-tenancy](../how-it-works/multi-tenancy.md#where-enforcement-actually-happens).

## The JDBC endpoint has three schemas, and they are three query paths

`graph` takes OQL over the integrated classes. `products` takes plain SQL
over data products. `sources` takes plain SQL over each source's wrapper view. A
statement that names two of them is refused, because the two run on different
engines.

**Why.** All three languages start with `SELECT`, so routing cannot look at the
first keyword. A table name offered by the metadata tree that the engine cannot
execute is a dead end for a SQL client.

**Where.** `AranMeta` routes each statement. `ProductCatalog` and
`SourceCatalog` own the table names of their schemas, because both the JDBC
metadata and the query engine read them. See
[JDBC](../tools/jdbc.md#three-schemas-graph-products-and-sources).

## A discovered constraint is shown, and cannot be enforced

Constraint discovery stores its candidates as unenforced rows. Enforcing one is
refused with a 400. A reviewer who agrees with a candidate writes the same rule
by hand.

**Why.** The miner states a constraint over a pair of rows. Enforcement applies
a filter to one row, so what can be stored is the candidate collapsed to one
row. Enforcing that would filter nothing or everything, and would move every
row with a NULL to the quarantine view.

**Where.** `IntegrationModelService.setConstraintEnforced` refuses it, and
`IntegrationModelServiceDiscoverConstraintsTest` pins the refusal. See
[A discovered constraint is evidence, not a filter](../how-it-works/denial-constraints.md#a-discovered-constraint-is-evidence-not-a-filter).

## One backend instance runs at a time

The job runner assumes that exactly one backend process is running.

**Why.** At startup `OrphanedJobSweep` fails every pending or running job,
because the process that ran it is gone. A second instance starting beside a
working one would fail the first one's live jobs. No column tells a peer's job
from a dead one.

**Where.** `SingleInstanceLock` takes a PostgreSQL advisory lock before the
sweep runs, and a second instance against the same database refuses to start.
Flyway's migration waits for it too. The lock lives on a connection of its
own, so it goes when PostgreSQL sees that connection close. The
compose files run one application container.

## Migrations own the storage schema

Flyway migrations in the persistence adapter own the platform database. Alembic
owns the lake's database. Hibernate only validates (`ddl-auto: validate`).

**Why.** A schema that Hibernate changes at startup is a schema no migration
describes, so an upgrade cannot reproduce it. Validation compares tables and
columns only, not unique constraints, so an entity's unique constraints and its
migration are kept in step by hand.

**Where.** `application.yml` sets `ddl-auto: validate`. Integration tests
against a real Postgres prove the constraints a migration adds.

## Web client wire types are written by hand

`aran-web/src/services/types.ts` is the only source of wire shapes in the web
client, and it is written by hand. No generated types file is committed.

**Why.** A generated file that was committed once went stale and contradicted
the backend, and nothing noticed. `npm run generate:api` exists to cross-check
a contract against a running backend, not to produce a file.

**Where.** Review, and `aran-web/.gitignore` ignores the file that
`npm run generate:api` writes. See
[The hand-written frontend types](./index.md#the-hand-written-frontend-types).

## Comments explain why, and a claim that can be asserted is a test

A comment says why the code is there and what breaks without it. A claim that a
test can check is a test with a `@DisplayName`, not a comment.

**Why.** A comment that restates the code adds nothing, and a comment does not
fail when it goes stale.

**Where.** Review. See [Comment philosophy](./comment-philosophy.md).

## Related

- [Module layout and dependency rules](./module-layout.md)
- [Build and test commands](./build-and-test.md)
- [Architecture](../how-it-works/architecture.mdx)
