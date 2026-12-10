---
title: 'Iceberg REST catalogs'
sidebar_label: 'Iceberg REST catalogs'
description: 'Connecting an Apache Iceberg REST catalog, browsing its tables, and reading them live or as lake copies.'
# Diátaxis mode: reference
---

An Iceberg REST catalog repository records how to reach a lakehouse catalog
(Polaris, Lakekeeper or any other server that speaks the Iceberg REST protocol)
and the object store its tables live in. Aran can browse the catalog's tables,
import a table into the lake as a snapshot, or read a table live at query time.

This type is a preview. The live-read and copy paths have run against Iceberg's
reference REST server (`apache/iceberg-rest-fixture`) with a local `file://`
warehouse: tables enrol, bootstrap and answer queries, and the next query reads
a commit made afterwards. No production catalog (Polaris, Lakekeeper, Glue) and
no `s3://` object store has been tried, so treat the import and live-query rows
below as proven against the reference server only. See the
[status page](../status.md) and the [known issues](#known-issues).

## Two credentials

Reaching an Iceberg table takes two separate systems, and the form keeps their
credentials apart:

- The catalog (control plane): a base URI, an optional warehouse name and an
  optional bearer token. Aran's own backend calls it.
- The object store (data plane): provider, endpoint, access key, secret key and
  region, the same fields an object-storage repository uses. The query engine's
  file reads authenticate with these.

Each credential is stored encrypted, comes back masked as `********`, and is
guarded independently: a masked token cannot be pointed at a new catalog URI,
and a masked storage secret cannot be pointed at a new endpoint. Re-enter a
credential to change its target.

## Prerequisites

- The catalog URI must be reachable from the Aran backend.
- The files the catalog's metadata points at must be readable from the Aran
  backend. Aran reads two kinds of location: `s3://` (or `s3a://`) on an
  S3-compatible store, with the object-store credentials on this form; and
  `http(s)://`, with the catalog bearer token sent only to the host that
  serves the table's metadata file (this is how another Aran's
  [product catalog](../../tools/iceberg.md) serves its files). An
  `http(s)://` metadata location gets the same address check as the catalog
  URI before it is read, so a catalog cannot send the read to a link-local
  address or to one of Aran's own services. A table whose metadata location
  is a local path, a `file:` URL or any other scheme is refused with
  `OUTBOUND_TARGET_REFUSED`, naming the table and the scheme. The same rule
  applies to the other locations the catalog's answer names: the table's
  location, its `write.data.path` and `write.metadata.path` properties, and
  each snapshot's manifest list. The manifests and the data files they name
  are read by the query engine itself, so Aran confines it instead: a read
  of the table may reach only the directory of its metadata file, the
  table's location and its write paths, and the engine refuses a file it is
  asked to open anywhere else, local or remote. A location with a `.` or
  `..` path segment is refused too. The confinement has two gaps, listed
  under [Known issues](#known-issues): a redirect, and a dot segment inside a
  manifest. Integration tests have run `http://` (with the bearer token)
  behind Aran's own product catalog on the same host. The `s3://` kind has
  not been run. Azure and GCS native file locations are not supported yet.
- A catalog over a local `file://` warehouse, such as Iceberg's reference
  REST server in development, is read only when the operator sets
  [`ARAN_ICEBERG_ALLOW_LOCAL_LOCATIONS`](../configuration-reference.md#iceberg-catalog)
  to `true`. Integration tests run the reference server that way. Keep the
  setting off wherever someone other than the operator can register a
  catalog: with it on, a catalog can have Aran read any file the backend can
  read.

## Setup

1. **Repositories → Register repository**, pick a project, click **continue** (with only one project you can change, the form opens on it).
2. Choose the **Apache Iceberg REST Catalog** connector, then fill in:
   - **Repository Name** and **Description**
   - **Catalog URI**: up to, but not including, `/v1` (for example
     `https://polaris.example/api/catalog`)
   - **Warehouse (optional)**: only if the catalog serves more than one
   - **Catalog Bearer Token (optional)**: only if the catalog requires one
   - The data-plane storage fields: **Storage Provider**, **Storage Endpoint
     (optional)**, **Access Key / ID**, **Secret Key**, **Region**
3. Click **Test Connection**, then **Save & Register**.

### What the connection test proves

Aran performs the protocol's own hello, `GET /v1/config`, with your token. A
green result proves the catalog is reachable, TLS works and the token is
accepted. It proves nothing about the data plane, on purpose: you can register
a catalog while storage credentials are still being provisioned, and the first
table read reports a wrong credential.

A failed test names its cause from the catalog's answer: HTTP 401 is
`AUTHENTICATION`, 403 is `PERMISSION_DENIED`, 404 is `NOT_FOUND` (the
warehouse or the catalog URI's path), and an answer that is not an Iceberg
catalog is `WRONG_PROTOCOL`. The [connection test's
causes](../../use/register-a-data-repository.md#when-it-fails) say what to
check for each.

## Supported capabilities

| Capability | Status |
| --- | --- |
| Connection test | Yes, a real protocol hello (`GET /v1/config`, token included). |
| Browse contents | Yes. The scan lists every `namespace.table`, nested namespaces included. |
| Register a dataset from a table (import) | Yes. Copies the table's current snapshot into the lake as parquet, then bootstraps it like any upload. Proven against the reference server, and against another Aran's product catalog in a test (see [known issues](#known-issues)). |
| Live query over a table in place | Yes, see below. Proven against the reference server only. |
| Refresh an imported table | Yes. Re-runs the same copy; manual by default. Queries read the new copy after the schema is rebuilt and promoted. |
| Preview before import | No. |
| File upload into this repository | Yes, like any repository. |

## Live reads resolve at query time

An Iceberg commit replaces the table's metadata file, so Aran never stores a
metadata location. At every query it asks the catalog where the table is now
and reads that, which means a federated Iceberg dataset always answers from the
table's latest committed snapshot.

To enrol a table for live reads, open **Add datasets** on the repository,
choose **Read live** and tick the table: Aran registers a dataset named by its
`namespace.table` identifier and bootstraps it. The schema comes from the
catalog, and no data is moved at enrolment. To take a durable copy instead,
choose **Import iceberg tables** there; the copy then behaves like any lake snapshot, profiling
included.

One catalog can serve both: import the tables you want isolated and profiled,
and enrol the ones you want always fresh. The choice is per dataset, and the
workbench's **Plan** and **Sources read** tabs label each source **Live** or
**Snapshot** accordingly.

### Planner behaviour for live tables

At compile time Aran profiles a live Iceberg dataset in place. The profiling
queries run over the same live scan ordinary queries use, so the source does
the scanning and only aggregate statistics travel back. No copy of the table is
staged to the lake, whatever its size, and the numbers the planner sees are
exact for the whole table as of that compile.

A live table's statistics never claim a unique key. Distinctness measured at
profile time can be stale by query time, because the table keeps committing, and
Aran does not eliminate joins on stale evidence. An imported copy is what earns
key-capable profiling. Each compile of a live class costs one profiling pass at
the source. This flow is implemented and tested but has not run in the field.

## Naming limits

A table is addressed as `namespace.table`, with nested namespaces joined by dots
(`db.nested.table`). A namespace or table whose own name contains a literal dot
cannot be addressed.

## Known issues

- Aligning two tables by a join alone creates each side's integrated class for
  you, named from the table identifier with `_` in place of `.`, in the
  alphabet a query writes bare: `db.venue` becomes `Int_db_venue`, and
  `db.nested.table` becomes `Int_db_nested_table`. Two tables whose identifiers
  differ only by `.` versus `_` would get the same name, and Aran refuses the
  second alignment rather than merge two tables into one class. To choose the
  name yourself, align the tables' classes with a label (a class alignment).
- If Aran cannot read a table's manifests, because a file is missing or
  damaged, the store fails, the connection is refused, or a manifest is
  outside the table's own location (which Aran does not read), the query,
  product read, wrapper check or import fails with an error that names the
  table and gives the reason. Only that request fails. One case can still
  stop the backend: a store that answers Aran's check of the manifests and
  then fails the read that follows. That can be a store that fails now and
  then or cannot be trusted, a manifest dropped from the engine's cache in
  between, or a metadata file overwritten in place. This is a defect of the
  bundled query engine, and it goes away when the engine is upgraded.
- The query engine checks the address it is asked to open, not where the
  read ends up. A server under the table's location that answers with an HTTP
  redirect sends the read to whatever host the redirect names, and a manifest
  that names a path with `..` in it is read from wherever the server resolves
  that path. Register catalogs, and the servers their tables live on, that
  you trust not to redirect elsewhere.
- A table whose data files are outside its own location, in another bucket
  or on another host, cannot be read live or imported. The error names the
  file and says it is outside the table's location. Move the files under the
  table's location, or set `write.data.path` to the directory that holds
  them.
- Importing a table served by another Aran is proven in a test, not across
  deployments. Another Aran's [product catalog](../../tools/iceberg.md)
  serves its files over authenticated `https://`, and the import sends the
  catalog's bearer token with every file read, as live reads do. That has been
  watched against Aran's own catalog in one process, not between two
  deployments.
