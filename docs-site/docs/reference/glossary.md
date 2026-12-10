---
title: 'Glossary'
sidebar_label: 'Glossary'
description: 'Alphabetical definitions of the terms and identifiers used across Aran''s code, UI, and documentation.'
# Diátaxis mode: reference
---

Terms as this documentation and the codebase use them. Where a term has a
longer treatment, the definition links to it.

## Alignment

A declaration that a source class or property means the same thing as an
integrated class or global property. The API and the Python SDK call the
recorded form a mapping. The accepted alignments of an integration model are
what compiling writes into the schema graph. The interface lists alignments on the
**Alignments** page.

## Bootstrapping

The operator that reads a dataset snapshot and emits an RDF description of
it: one class per record type, one property per field, plus wrapper SQL. See
[Bootstrapping and the schema graph](../how-it-works/bootstrapping-and-the-schema-graph.mdx).

## Column profile

Per-column statistics that FREYJA computes: distinct values, uniqueness,
value domains. Feeds both join discovery and the query optimiser's cost
model. The interface shows profiles on a dataset page's **Profile** tab.

## Data product

A named query saved in a project, recorded against the schema version that was
active when it was created. A product has one of two access modes, chosen at
creation. A read of a materialised product returns the result Aran stored in
the lake at its last refresh. A read of a virtual product plans the query
against the active schema version and runs it over the sources. The interface
lists products on the **Data products** page and names the two modes
**Materialized** and **Virtual**. See
[Data products](../start-here/core-concepts.md#data-products).

## Data repository

A registered connection to a system where data lives. Has one of five
`RepositoryType` values: `RELATIONAL_DB`, `FILE_SYSTEM`, `OBJECT_STORAGE`,
`SINGER_TAP` or `ICEBERG_REST`. The interface lists repositories on the
**Repositories** page.

## Dataset

One concrete body of records drawn from a repository: a table, an uploaded
file or an import result. Moves through `PENDING` → `RUNNING` → `READY`, or
`FAILED`, `CANCELLED` or `DRIFTED`. The interface lists datasets on the
**Datasets** page.

## Denial constraint

A predicate rows must satisfy, such as `year >= 1990`. Aran applies it per
union member in the `u_` views, so it survives the union. The interface
shows a dataset's constraints on its **Constraints** tab.

## Draft

A schema version with status `DRAFT`. Compiling an integration model writes
the whole integrated graph as a new draft. Queries do not read a draft until it
is promoted.

## Drift / `DRIFTED`

A source has changed shape in a way that would break something already
compiled into the active schema, and Aran did not apply the change.
Distinct from `FAILED`: nothing went wrong and nothing is retryable. A person
must decide whether to repair the alignments or accept the new shape. The
**Datasets** list marks such a dataset **SCHEMA DRIFT**.

## Enrol

To add a dataset to a project's integration model, so that every later
compile includes its source classes. Registering a dataset does not enrol it.
The interface spells the word with two Ls: the first stage of the
**Alignments** page is **Enroll**, and the button is **Enroll in model**.

## Export

Downloading a whole query result, with no row cap, as CSV or Parquet, through
`POST /api/query/export`. The workbench's **⤓ export** menu offers the same, plus
**This page (CSV)**, the rows of the current page.

## FREYJA

The Python profiling and join-discovery sidecar, on port 8086. The
`profiling` and `join-discovery` operators call it, and it shares the lake's
virtual environment.

## Federated repository

A relational repository flagged `federated`. Aran reads its data live at
query time, from the source database DuckDB attaches read-only (through its
postgres or mysql extension), rather than from a lake snapshot. PostgreSQL,
MySQL and MariaDB can be federated. Object-storage datasets have their own
live path, a federated read from `s3://` over DuckDB's httpfs, which is built
but not yet reachable. An Iceberg table needs no flag: it is read live with
`iceberg_scan` unless the dataset has been copied into the lake.

## GAV

Global-as-view, the integration style Aran uses. Aran defines each integrated
class as a view over the sources and answers a query against that class by
unfolding the view.

## Global property

A property of an integrated class, meaning a field in the shared vocabulary.
Column names in `int_` views are full global property IRIs.

## `int_<class>`

The DuckDB view for an integrated class: `UNION ALL` over every source
feeding it. Aran names its columns with full global property IRIs.

## Integrated class

A class in the shared vocabulary, such as `IPaper`. Aran unions two source
classes aligned to the same integrated class. The interface lists the active
schema's classes on the **Integrated classes** page.

## Integration model

The user-owned declaration of how sources map onto integrated classes: its
sources, alignments, per-class wrappers and constraints. Compiling one
writes it into the schema graph.

## Join property

The hop between two integrated classes, carrying both class IRIs and the two
global property IRIs that are the join keys. You traverse it in OQL with
`-[name]->`.

## Lake / `aran-lake`

The FastAPI service on port 8085 that owns snapshots, imports and
materialisation. It has its own PostgreSQL database and an S3-compatible
store.

## Lake copy

Another name for a dataset's [snapshot](#snapshot), used where the dataset can
also be read live from its source.

## Mapping catalog

The derived view of the active schema graph that the query planner works
from: integrated classes, their source views, wrapper SQL, column maps, join
properties and profile statistics. A SPARQL query builds it on demand, and
Aran does not store it.

## Materialisation

Writing a full, uncapped query result to a file rather than returning it in a
response. The `materialize-oql` operation.

## `nx:`

Prefix for the NextiaDI vocabulary, `http://www.essi.upc.edu/DTIM/NextiaDI/`.
Aran uses it for all of its own RDF terms.

## Operator

A platform capability with an id, named operations and a parameter schema.
Spring component scanning registers it, and it receives its tenant explicitly
on the request. See the [Operator contract](../contributing/write-a-new-operator.md).

## OQL

The Aran Query Language. It looks like SQL. You write path joins as
`-[property]->`. See the [syntax reference](../oql/syntax-reference.md).

## Organisation

The isolation boundary: one organisation's data, schema graph and integration
models are invisible to another. The code and the API call it a tenant. Aran
resolves it from the caller's `membership` row, and not from a token claim. The
interface spells it **Organization**, the name of its page in the account menu.
See [Multi-tenancy](../how-it-works/multi-tenancy.md).

## Project

A grouping inside an organisation. Partitions work, not the schema graph.
Its members and the organisation's owners see its repositories, datasets and
integration model; only its editors and admins change them. Each project has
a schema of its own, so querying a project's schema and reading its data
products also needs a place in the project, or the organisation's owner role.
The interface lists projects on the **Projects** page.

## Promote

To make a draft its project's active schema version. The version that was
active in that project becomes `HISTORICAL`. Promoting applies to that project
only: other projects keep their own schemas, and only the project's
materialised data products that have a snapshot turn stale. The button on the
**Schema versions** page reads **Promote**.

## `q_<class>`

The DuckDB view of the rows an integrated class's enforced denial constraints
exclude from `int_`, including a row they cannot decide because of a NULL. It
exists only while the class has an enforced constraint. Every row of the class
is in exactly one of `int_` and `q_<class>`.

## Roll back

To make a `HISTORICAL` schema version active again. Aran copies that version
into a new draft and promotes it, so the result is a new version number with
the old content, including which lake copy of each dataset the version read.
The button on the **Schema versions** page reads **Rollback**, and its
confirmation **Roll back**. On a version newer than the active one, which a
rollback left behind, they read **Restore**.

## Schema version

<a id="graph-version"></a>

A numbered snapshot of a project's schema graph, with status `DRAFT`,
`ACTIVE` or `HISTORICAL`. Each project has a schema of its own: a query and a
new data product plan against their project's one `ACTIVE` version. Aran keeps
every version, so you can compare two versions of the same project. The
interface lists versions on the **Schema versions** page.

## `${SNAPSHOT}`

The literal placeholder every wrapper's `FROM` clause uses. Aran substitutes
it at execution time with the `src_` view name.

## Singer tap

A repository type (`SINGER_TAP`) that pulls a SaaS API by running a Singer
tap binary the operator installed and allowlisted in deployment
configuration. With no tap configured, the type cannot be registered.

## Snapshot

A dataset's contents copied into the lake as parquet, CSV or JSON, so later
stages read a stable local copy. Pages also call it the lake copy, especially
where a dataset can be read live as well. A materialised data product's stored
result is a parquet snapshot too.

## Source class / source property

A class or property that bootstrapping derives from one dataset, described
in that source's own vocabulary. Contrast with integrated.

## `src_<dataset>`

The DuckDB view over a dataset's raw snapshot, read with whatever function
the format requires or, for a federated repository, a table of the source
database DuckDB attaches read-only.

## Tenant

The technical name for an [organisation](#organisation), used in the code,
the API and settings.

## `u_<dataset>_<class>`

A named union member: one source's rows projected onto the integrated
class's column list, with denial constraints applied. Exists so the planner
can see the union and cost each branch separately.

## `w_<dataset>_<class>`

The DuckDB view Aran produces by applying a wrapper's SQL to a `src_` view.

## Workbench and worksheet

The workbench is the **Query workbench** page, where you write and run OQL
or SQL in tabs and read the result. A worksheet is a set of those tabs saved
on the server in a project. Every member who can see the project can open
it, and only its owner can change it.

## Wrapper

The SQL that turns a raw snapshot into the flat relation an integrated class
expects. It reads from `${SNAPSHOT}`. Aran validates it to a single `SELECT`.
Two fields are called "wrapper", and only one executes; see
[The two wrapper fields](../how-it-works/wrapper-fields.md). The interface edits
it on a dataset page's **Wrapper** tab.
