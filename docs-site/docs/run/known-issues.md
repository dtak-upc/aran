---
title: 'Known issues'
sidebar_label: 'Known issues'
description: 'What goes wrong in this release that we know about and have not fixed, and what to do instead.'
# Diátaxis mode: reference
---

This page lists the defects and limits we know about in this release and have
not fixed. [Status and limitations](../reference/status.md) says how far each part has been
tested. This page says what goes wrong, and what to do about it.

## Data and schemas

- **Column names keep only Latin letters, digits and the underscore.** A
  column's identifier is built from its name, and every other character
  becomes an underscore. Two names that give the same identifier get `_2`,
  `_3` in column order. A new copy that moves one of these identifiers is
  always held for review. See
  [File uploads](../reference/source-kinds/file-uploads.md).
- **A value the reader types as a number or a date is shown in that type.**
  The type of a column in a CSV or JSON file is decided over the whole file.
  A column of codes such as `007` that all read as numbers is stored as
  numbers, and the leading zeros are lost. Quote the values in the file, or
  cast in the wrapper.
- **A JSON record whose list of plain values is empty or missing has no
  row.** When a JSON class has a field that holds a list of plain values,
  such as a list of tags, its wrapper gives one row per value. A record whose
  list is empty or null gives none, so it is absent from its class, with no
  error. To keep such records, edit the wrapper: replace
  `UNNEST(s."tags")` with
  `UNNEST(CASE WHEN len(s."tags") > 0 THEN s."tags" ELSE ARRAY[NULL] END)`,
  which keeps the record with a NULL value. A `LEFT JOIN` is refused, because
  a wrapper may not join.
- **A refreshed dataset is not what queries read until you rebuild and
  promote.** A refresh stores a new copy. The active schema version still
  names the copy it was built on. The dataset's page, the **Datasets** list
  and the **Compile · Promote** stage say when queries read an earlier
  copy. See
  [Manage schema versions](../use/manage-schema-versions.md).
- **Deleting a dataset or a repository does not remove its rows at once.**
  The active schema version keeps serving them until the next promote, and
  the copies in the lake are never deleted. The confirmation says what stays.
- **One dataset gives one class to an integrated class.** Aligning two
  classes of the same dataset under one integrated class, or two columns of
  one source class under one integrated property, is refused at compile. So
  is a join of an integrated class with itself. Keep them apart, or merge
  them in the wrapper.
- **Two datasets with a class of the same name cannot both be reached by
  joins alone.** A class that only a join reaches is named
  `Int_<source class name>`. The second dataset's class asks for a name that
  is taken, and the compile refuses it. The refusal advises a different
  label; that does not help, because this name does not come from the
  label. If the two classes describe the same thing, align them with each
  other as a `class`, and the label you give names the integrated class. If
  they are different things, this release cannot reach both through joins
  alone.
- **After a rollback, accepted alignments read "not live".** A rollback
  stores the earlier schema as a new version, and each alignment remembers
  the version that compiled it. So the **Align** stage marks every accepted
  alignment **not live** and the **Compile · Promote** tab reads
  **changes to compile**, although the restored version serves them.
  Queries are not affected. The next rebuild and promote clears the marks.
- **The version comparison shows schema changes only.** It does not show
  that a version reads newer copies of the data, or that its enforced rules
  differ.
- **Join discovery and the live drift check rebuild a column's identifier
  from its name.** For a column whose identifier got a `_2` suffix they can
  name the wrong column. Check such a column's suggestions by hand.

## Rules (denial constraints)

- **Discovery stores no candidates today.** See
  [Status and limitations](../reference/status.md#engine).
- **A rule can be enforced only on a class of the active schema version.**
  Enforcing runs the rule once over the class's rows first. If that check
  fails or runs out of time, the rule stays off.
- **A row whose rule evaluates to NULL goes to the quarantine view.** A rule
  over a column that can be empty takes the rows where it is empty out of the
  class. Write the rule so that it is true or false for an empty value, for
  example with `IS NULL`. See
  [Denial constraints](../how-it-works/denial-constraints.md).
- **A rule holds no subquery.** A rule that needs another class is refused
  when it is saved or enforced.

## Queries

- **Each page of a result runs the query again.** Without an `ORDER BY` on a
  unique key, two pages can overlap or skip rows. See
  [the syntax reference](../oql/syntax-reference.md).
- **A quoted value can fail or round against a column that holds numbers
  underneath.** Every
  column of a CSV file is declared text, but the file is read with type
  detection, so a column of numbers is read as numbers. The same happens to
  a property whose sources disagree on its type: it is declared text, and a
  source that holds numbers still reads them as numbers. A filter that
  compares such a property with a quoted value that is not a number, such as
  `C.code = 'A1'`, can fail the whole query with a conversion error once the
  filter reaches the source that holds numbers. A quoted fraction against
  such a column of whole numbers is rounded first, so `C.n = '9.5'` matches
  `10`.
  Compare with an unquoted number where the values are numbers, or cast the
  column to text in the wrapper.
- **One result has no size limit.** An export or a JDBC read is stopped by
  its time ceiling (15 minutes by default) and by the cap on temporary disk
  space (10 GiB by default), not by the size of what it returns.
- **The ceilings do not cover every path.** Checking a wrapper when it is
  saved, reading a virtual product, and previewing a product run without
  the preparation ceiling and the temporary-space cap.
- **A source that does not answer.** A PostgreSQL source fails after 10
  seconds. DuckDB offers no connect timeout for MySQL and MariaDB, so a
  query on a live MySQL or MariaDB table whose host drops packets waits for
  the operating system to give up.
- **Join elimination is off by default.** See
  [Status and limitations](../reference/status.md#engine).

## Operations

- **One backend.** A second backend against the same database refuses to
  start. A rolling update must stop the old container first.
- **No upgrade to the next design.** The release line after 0.1 changes how
  the catalogue is stored. A 0.1 installation will not be migrated: it starts
  again from a fresh install.
- **The first owner's password is printed once.** It is in the log of the
  first backend container only. Recreating that container before you have
  read it loses it; start again from empty volumes.
- **A stop in the middle of a promote is not repaired at the next start.** If
  the server stops between replacing the active schema and recording the new
  version, queries read the new schema while the history still shows the old
  one as active. The next promote or rollback ends the mismatch. See
  [Manage schema versions](../use/manage-schema-versions.md#known-limitations).
- **Jobs cannot be cancelled.** A job ends when it finishes, when it
  passes the job time limit (`ARAN_JOBS_DEADLINE`, 2 hours by default, which
  fails it with `JOB_TIMEOUT`), or when the backend restarts, which fails
  every job that was running. A job stuck in native query-engine code may
  still finish its work after its time limit; the job stays failed.
- **A product upload must finish within 10 minutes.** A very large
  materialised product on a slow link to the object store can fail at the
  upload.
- **Storage only grows.** Every compile and every rollback writes a whole
  schema graph to the graph store, and no graph of a version is ever
  removed. A draft that a later compile replaced keeps its row on the
  **Versions** page. A refresh, a new version of a dataset and a product
  rebuild each write a new copy to the lake's bucket when the content
  changed, and the earlier copy is never deleted. Deleting a dataset or a
  product leaves its copies in the bucket. This release has no clean-up.
  Size the disks of the graph store and the object store for this growth
  ([What holds state](./backup-and-upgrade.md#what-holds-state) names their
  volumes), and do not
  delete anything from the bucket by hand while a version or a product
  still names it.
- **An Iceberg store that fails between two reads can stop the backend.**
  An Iceberg table whose manifests cannot be read fails only the request
  that reads it, with an error that names the table. A store that answers
  Aran's check of the manifests and then fails the read that follows can
  still stop the backend. See
  [Iceberg REST catalogs](../reference/source-kinds/iceberg-rest-catalogs.md#known-issues).
- **There is no tool to re-encrypt stored credentials.** Set
  `ARAN_ENCRYPTION_KEY` before the first source is registered. See
  [Run Aran standalone](./standalone.md).
- **One OTLP endpoint.** `ARAN_OTLP_ENDPOINT` receives both metrics and
  traces.
- **The standalone stack ships Keycloak's published defaults.** They are
  reachable only from inside the stack's network. Change them before you
  attach anything else to that network.
- **Image tags move.** `ARAN_VERSION` names a tag, not a digest, and the
  images are built for amd64 only.

## Access

- **Nothing is shared between two projects.** A project is a read boundary:
  a member reads it only as one of its viewers, editors or admins, and an
  organisation owner reads every project. A dataset belongs to one project,
  and a query, a product, a JDBC catalog and an Iceberg warehouse reach one
  project. To use the same data in two projects, register it in both.
- **A project cannot be renamed, archived or deleted.**
- **An API token reads what its user reads.** There is no token for one
  project only.
- **A handle can show that an older project of a like name exists.** Two
  projects may have the same name, and a handle is unique in the
  organisation. The handle of the later one ends in `_2`, also when you
  cannot read the earlier one. The suffix shows nothing of that project.
- **The guard on source addresses knows Aran's own services by their
  configured names.** Another name or address for the same machine is not
  recognised. List extra services in `ARAN_OWN_SERVICES`. See the
  [configuration reference](../reference/configuration-reference.md). The
  `http(s)://` locations an Iceberg catalog names are checked the same way,
  but an HTTP redirect from the server that holds a table's files is followed
  to any host; see
  [Iceberg REST catalogs](../reference/source-kinds/iceberg-rest-catalogs.md#known-issues).

## Profiling

- **Profiling a table read live cannot use temporary files.** A very wide
  or very large live table can fail to profile. Import a copy to profile
  it.
