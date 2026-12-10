---
title: 'Iceberg catalog'
sidebar_label: 'Iceberg catalog'
description: 'Reading materialised data products from Iceberg-speaking engines — DuckDB, or iceberg-core''s REST client — through Aran''s read-only REST catalog.'
# Diátaxis mode: reference
---

Aran serves its **materialised data products** as Apache Iceberg tables
through a read-only Iceberg REST catalog. The catalog URI, the base a client
appends `/v1/…` to, is:

```
https://<your-aran-host>/api/iceberg
```

An engine that speaks the Iceberg REST protocol, and can send a bearer
token on its **file** reads as well as its catalog calls, can list and read
products without an Aran driver. Each project is a **warehouse**, named by the
project's handle, the same name as its [JDBC catalog](./jdbc.md#one-catalog-per-project).
A warehouse has one namespace, `products`, holding one table per materialised
product of that project, under the same table names the
[JDBC `products` schema](./jdbc.md) uses. The **connect** section of a
product's **Access** tab (open the product from **Data products**) shows its table name and this deployment's
catalog URI, or why the product is not served.

Two clients read this catalog end to end over HTTP against a running Aran in
its integration tests: **DuckDB 1.5.5** (both recipes below) and
**iceberg-core 1.7.1's `RESTCatalog`** (Java). Nobody has yet watched a real
deployment over HTTPS behind a proxy, reads at scale, or any other engine,
Spark and Trino included. See the [status page](../reference/status.md) for
what else is untested.

## Choose the warehouse

A client names the project as its warehouse, the project's handle. Aran's
answer to `GET /v1/config?warehouse=<handle>` gives the handle back as the
`prefix`, and the client puts it in every later path. `GET /api/projects`
returns each project's `handle`.

- A client that names no warehouse is given the only project its account can
  read.
- An account that can read several projects must name one. The refusal lists
  the warehouses it can read:

  > Name a warehouse: you can read several projects. Warehouses you can read:
  > clinical_trials, research.

- A warehouse of a project the account cannot read is refused in the same
  words as one that does not exist.

## What is served

| Product | Served? |
| --- | --- |
| Materialised, refreshed at least once, schema recorded | **Yes**, as an Iceberg v2 table pinned to its latest snapshot. |
| Virtual | **No.** A virtual product has no files: its rows exist only when Aran expands its query at read time, and static Iceberg metadata would freeze them. Read virtual products over [JDBC](./jdbc.md) or [MCP](./mcp.md). |
| Draft, failed, or never materialised | No. There is no data to point at. |

A product refresh moves the table to the new snapshot. Clients holding old
metadata get a clean 404 and recover by re-loading the table through the
catalog.

Each table's metadata carries a `schema.name-mapping.default` property. The
parquet Aran writes has no Iceberg field ids, so a reader matches columns by
name through that mapping.

## Routes

| Method | Path | Answers |
| --- | --- | --- |
| `GET` | `/api/iceberg/v1/config?warehouse=<handle>` | The protocol's configuration, with the handle as the `prefix` override |
| `GET` | `/api/iceberg/v1/<handle>/namespaces` | The one namespace, `products` |
| `GET` | `/api/iceberg/v1/<handle>/namespaces/products` | That namespace |
| `GET` | `/api/iceberg/v1/<handle>/namespaces/products/tables` | One entry per served product of the project |
| `GET`, `HEAD` | `/api/iceberg/v1/<handle>/namespaces/products/tables/<name>` | The table, including its `metadata-location` |
| `GET` | `/api/iceberg/files/<product-id>/<snapshot-id>/metadata/<file>` | The metadata file and manifests |
| `GET` | `/api/iceberg/files/<product-id>/<snapshot-id>/data/data.parquet` | The product's rows |

Any other namespace or table answers 404. A file route answers 404 unless the
product belongs to a project the caller can read and the snapshot in the path
is the product's current one, whichever warehouse the client used to find it. Reads of the data file count against the tenant's
egress ceiling, as JDBC statements and exports do. See [Licensing
modes](../how-it-works/licensing-modes.md).

## Every byte comes from Aran

Iceberg engines normally read data files straight from object storage. Aran's
catalog does not. Every location in the served metadata (the metadata file,
the manifests and the parquet) points back at Aran's own authenticated
`/api/iceberg/files/…` endpoint. No storage URL or credential reaches a
client, and revoking the API token revokes access to the data. The cost is
that reads flow through Aran, so you get protocol compatibility rather than
direct-to-storage throughput.

This also limits which engines can use the catalog. An engine must fetch
`https://` file locations with the token attached, which means an HTTP file
reader with a bearer header. Not every Iceberg engine has one.

## Authentication

The same [API token](./index.md) as every other surface, sent as a bearer
token on **both** the catalog calls and the file reads. `READ` scope is
enough. The catalog only implements GET and HEAD, so there is nothing to send
a write to.

## Errors

An error from a catalog route or a file route has the error body the
Iceberg REST specification defines, not the problem-detail body the rest of
the API uses:

```json
{
  "error": {
    "message": "Table does not exist: products.papers",
    "type": "NoSuchTableException",
    "code": 404
  }
}
```

`code` is the HTTP status. `message` is the sentence written for the caller,
the same one the rest of the API would give. `type` is the name the
specification uses where one fits: `NoSuchNamespaceException`,
`NoSuchTableException`, `BadRequestException`, `NotAuthorizedException`,
`ForbiddenException`, `NotFoundException` (for a file route) or
`ServiceUnavailableException`. Any other error takes the name of its HTTP
status, such as `PaymentRequired` for a licence limit or
`InternalServerError`. A client built on iceberg-core turns this body into
the matching exception, for example `NoSuchTableException` for a table that
does not exist. The body never carries a server stack trace.

Where the rest of the API adds fields to an error, such as `errorCode` and a
licence limit's `limit`, `currentUsage` and `maxAllowed`, they sit inside
`error` beside the three above. An Iceberg client ignores them. See
[Licensing modes](../how-it-works/licensing-modes.md).

A refusal before the request reaches the catalog keeps its own body: a
missing or invalid token, a token whose scope does not cover the request, and
the rate limit. Rely on its status code.

## DuckDB

Load the extensions and give httpfs the token for the file reads:

```sql
INSTALL httpfs;  LOAD httpfs;
INSTALL iceberg; LOAD iceberg;
CREATE SECRET aran_files (
    TYPE HTTP,
    BEARER_TOKEN 'aran_pat_...',
    SCOPE 'https://aran.example/'
);
```

`SCOPE` keeps the token to Aran's address. Without it, DuckDB sends the token
on every HTTP read in the session, whatever the host. DuckDB matches the scope
as a plain prefix of the URL, so end it with `/`: `https://aran.example`
alone also matches `https://aran.example.attacker.net/`.

Then attach the project's warehouse, its handle, and query products by name:

```sql
ATTACH 'research' AS research (
    TYPE ICEBERG,
    ENDPOINT 'https://aran.example/api/iceberg',
    TOKEN 'aran_pat_...'
);
SELECT * FROM research.products.papers_per_year;
```

The first argument of `ATTACH` is the warehouse. To read two projects in one
session, attach each under its own name.

You need both the secret and the `ATTACH`. `TOKEN` authenticates only the
catalog calls, and the manifests and parquet are plain httpfs reads that
answer 401 without the HTTP secret. `ENDPOINT` stops before `/v1` because
DuckDB appends it: `…/api/iceberg/v1` asks for `/v1/v1/config` and fails with
404.

Without the `ATTACH`, a single table reads with `iceberg_scan` on the
`metadata-location` the catalog returns for it
(`GET /api/iceberg/v1/<handle>/namespaces/products/tables/<name>`), with the same
HTTP secret:

```sql
SELECT * FROM iceberg_scan(
    'https://aran.example/api/iceberg/files/<product-id>/<snapshot-id>/metadata/v1.metadata.json');
```

Verified with DuckDB 1.5.5; the `ATTACH (TYPE ICEBERG)` options have shifted
across DuckDB's 1.x releases, so check them against your version.

## Java: iceberg-core's `RESTCatalog`

```java
RESTCatalog catalog = new RESTCatalog();
catalog.initialize("aran", Map.of(
        "uri", "https://aran.example/api/iceberg",
        "warehouse", "research",
        "token", "aran_pat_...",
        "io-impl", "com.example.BearerHttpFileIO"));
Table table = catalog.loadTable(TableIdentifier.of("products", "papers_per_year"));
```

`warehouse` is the project's handle. The `token` covers the catalog calls.
iceberg-core ships no `FileIO` for
`http(s)://` locations, so reading the manifests and the parquet needs one
that performs an HTTP GET with the same bearer header, named in `io-impl`.
Aran does not ship one. The one its integration test uses is short.

## PyIceberg: not supported

PyIceberg (0.12) ships no FileIO for `https://`, so opening such a location
fails with *Unrecognized filesystem type in URI: https*. Every file location
Aran serves is under its own `https://` origin, so PyIceberg cannot read a
product without a custom `py-io-impl` that sends the bearer token on each GET.
Aran does not ship one, and no PyIceberg client has been run against this
catalog. Its catalog calls would name the project the same way as the clients
above, with the `warehouse` catalog property set to the project's handle. From Python, use the [Python SDK](./python-sdk.md) or DuckDB's
Python package with the recipe above.

## Choosing a surface

| You want | Use |
| --- | --- |
| A product in DuckDB, or in a Java program built on iceberg-core | **This catalog** |
| Live OQL over the integrated schema, or virtual products | [JDBC](./jdbc.md) or the [Python SDK](./python-sdk.md) |
| An AI agent reading curated products | [MCP](./mcp.md) |

## Behind a proxy

The file locations in the served metadata are minted from the request's
origin. If Aran sits behind a proxy that rewrites `Host`, set the external
origin explicitly or clients will be handed URLs they cannot reach:

```yaml
aran:
  iceberg:
    public-base-url: https://aran.example
```
