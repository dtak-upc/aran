---
title: 'Register a data repository'
sidebar_label: 'Register a data repository'
description: 'Add a repository connection, test it, and make its contents available as datasets.'
# Diátaxis mode: how-to
---

A repository is a connection to a place data lives: a database, an object
store, an Iceberg catalog, a Singer tap, or a folder of uploaded files. Use
this page to register one, test it, and bring its data in as datasets.

## Before you start

Decide which type you need. Check what that type can do in the
[capability table](../reference/source-kinds/index.md). If you only want to get a file
into Aran, any type accepts an upload except a database registered with
federation on (its datasets are read live, so an uploaded file would be looked
up as a table); a file-system repository is the usual choice.

## Register it

1. **Repositories → Register repository**.
2. Pick the project and click **continue**. When there is only one project
   you can change, this step is skipped: the form opens on it and names it.
3. Choose a connector. Each card says what the kind can do here (test a
   connection, browse tables, import, read live, upload files, refresh) and
   whether it is a preview or connect only. A kind this instance cannot serve,
   such as Singer with no taps configured, is shown disabled with the reason.
4. Fill in **Repository Name**, **Description** and the connector's fields. They change with the
   kind, and each [repository page](../reference/source-kinds/index.md) lists them.
5. Click **Save & Register**.

:::tip[Register repository is disabled while the page loads]
The button stays disabled until your projects have loaded, and the reason
shows beside it (*Loading your projects…*). With no project yet, clicking it
offers to create one.
:::

## Test the connection

Press **Test Connection** in the register or edit dialog, or run the test from
the repository's row or detail panel.

How much a passing test proves depends on the type:

| Type | A pass means |
| --- | --- |
| Relational | Credentials accepted, database exists, server version read, and the schema in **Schema** exists. The answer counts the tables and views Aran can list there, for example *Schema 'public' has 12 tables and views Aran can list.* For MySQL and MariaDB the database is the schema: the count is of the database, and **Schema** is not checked |
| File system | No test is offered: the kind holds uploaded files, so there is nothing to reach |
| Singer tap | The tap ran and offered its streams |
| Iceberg REST catalog | The catalog answered `GET /v1/config`: reachable, and the token accepted. The object store its tables live in is not contacted |
| Object storage | The endpoint returned *any* HTTP status, 403 included. The answer says so: *The endpoint answered (HTTP 403). Aran did not check the keys, the bucket or the region.* |

For object storage, a pass does not validate the keys, the bucket or the region.
The bare AWS default answers with a redirect, which Aran reports and does not
follow. If your provider serves the bucket at another address, enter that one.

### When it fails

A failed test gives one sentence: what happened and what to check. When the
cause concerns a field, the dialog writes the sentence under that field and
marks it, and the foot of the dialog keeps the source's own message (a
driver's text with its `SQLState`, or an HTTP status). The repositories list
and the repository page show the same sentence. The answer of the test routes
also carries the cause as a code (`cause`) and the request fields it concerns
(`fields`), for a client of the REST API.

| Cause | Field marked | Do this |
| --- | --- | --- |
| `HOST_NOT_FOUND` | **Host**, **Custom Endpoint (optional)**, **Catalog URI** or **Storage Endpoint (optional)** | The name does not resolve **from the backend**. Check the spelling. `localhost` means the backend's own machine. |
| `TARGET_REFUSED` | The same | Aran refused the address before dialling it, and the sentence names the rule: a link-local address, a number that is not in dotted-decimal form, a private or loopback address in a deployment that sets `aran.security.block-private-networks=true`, or one of Aran's own services (the metadata database, Fuseki, the lake, freyja, Keycloak, or a service the administrator listed in `ARAN_OWN_SERVICES`). Point the repository at the server that holds your data. |
| `CONNECTION_REFUSED` | **Port** and **Host**, or the endpoint | Nothing accepted the connection. Check the port, and that the server accepts network connections. |
| `TIMED_OUT` | **Host** and **Port**, or the endpoint | No answer in time. A firewall may be dropping the connection. |
| `TLS` | **Host** or the endpoint | The encrypted connection failed. Check that the server accepts TLS there and that its certificate is valid. |
| `AUTHENTICATION` | **Username** and **Password**, or **Catalog Bearer Token (optional)** | The credentials were not accepted. An Iceberg catalog answered HTTP 401. |
| `DATABASE_NOT_FOUND` | **Database Name** | The server has no database of that name. |
| `SCHEMA_NOT_FOUND` | **Schema** | The database has no schema of that name. Checked for PostgreSQL, Oracle and SQL Server. |
| `PERMISSION_DENIED` | **Username**, or **Database Name** and **Username** on MySQL and MariaDB, or **Catalog Bearer Token (optional)** and **Warehouse (optional)** | The server refuses this user here: a PostgreSQL `pg_hba.conf` rule, a role without `LOGIN` or `CONNECT`, a MySQL or MariaDB grant. To a user who may not see every database, MySQL and MariaDB report a database that does not exist the same way. An Iceberg catalog answered HTTP 403. |
| `NOT_FOUND` | **Catalog URI** and **Warehouse (optional)** | The catalog answered HTTP 404. The catalog URI is the catalog's root, the address before `/v1`. |
| `WRONG_PROTOCOL` | **Catalog URI** | Something answered, but not an Iceberg REST catalog, or it answered with a redirect, which Aran does not follow. |
| `DRIVER_UNAVAILABLE` | None | Aran could not load the engine's JDBC driver, or this build cannot run taps or reach Iceberg catalogs. See [A connection test fails on driver download](../run/troubleshooting.md#a-connection-test-fails-on-driver-download). |
| `SETTINGS_REFUSED` | The field named | Refused before anything was dialled: a masked credential sent to the test of an unsaved repository (*Password not provided*), an engine Aran has no driver for, a self-hosted object store with no endpoint, a URL with no host, or a tap or setting the deployment's `aran.singer.taps` catalogue does not hold (*Tap settings are not accepted*; the detail names the accepted keys). |
| `SOURCE_ERROR` | None | The source answered with an error of its own: a database starting, stopping or out of connections, a catalog's HTTP 5xx, a tap that ran and failed (*The tap did not complete discovery*, with the tap's own diagnostics, such as *exited with status 1*), or a database that accepted the connection and then failed to list its tables (*Connected to …, but listing its tables failed*). |
| `UNKNOWN` | None | Aran cannot tell the cause. Read the source's own message at the foot of the dialog. |

Object storage with **Custom Endpoint (optional)** left blank dials the
provider's default endpoint, which is no field of the form: a failure there
marks no field and names the default endpoint instead, since only whoever runs
Aran can change what the backend may reach. When a cause names a field the
form does not show, such as a tap setting the catalogue no longer declares, the
sentence stays at the foot of the dialog.

A relational test also downloads the JDBC driver on first use, so an engine
other than PostgreSQL needs the backend to reach Maven Central once. See
[Driver resolution](../how-it-works/driver-resolution.md).

## Edit it later

Editing a repository while leaving a credential field masked (`********`)
keeps the stored value and pins the connection target. Changing the host,
port, database, endpoint, access key or catalog URI in the same update fails with the
message below. So does changing the tap of a Singer tap repository, or any of
its other settings while a secret one stays masked:

> Re-enter the credential to change the connection target — a kept (masked)
> credential may not be redirected to a new host or endpoint

Renaming and editing the description always work. To repoint the
repository, re-enter the credential in the same request.

## Get data in

Registering proves reachability. Four paths put data into the pipeline:
upload a file, or import a table, a stream or an Iceberg table. Datasets are
added from one sheet: open it from **Datasets → Add datasets**, or from the
repository's detail panel (**Add datasets**) or the **+** on its row, which
open it with that repository already chosen. The sheet offers only the ways this repository
takes data.

### Upload a file

Works for every repository type except a database registered with federation
on. The kind schema (`GET /api/repository-types`) lists the upload as available
only with federation off.

1. **Datasets → Add datasets**.
2. Pick the project and this repository, then **Upload a file**.
3. Choose the file. Its name, without the extension, is suggested as the
   dataset's **identifier**.
4. Optionally give it a **display label** and a **description**.
5. Click **register**.

Aran understands CSV, JSON, and parquet.

The identifier cannot change once the dataset is registered: the dataset's
classes and properties are named from it. The display label can — edit it
from the dataset's row at any time. To replace an uploaded file with a newer
export, see [File uploads](../reference/source-kinds/file-uploads.md#upload-a-new-version).

### Import a table

For every relational engine. The add sheet offers **Import
tables** for every engine whose extract this release builds. That is the
`bulkExtractReady` flag that `GET /api/relational-engines` publishes, the same one
the server checks. The API call is the same for every engine:

```
POST /api/projects/{projectId}/repositories/{repositoryId}/datasets/import
```

With body `{"tableName": "<table>"}`.

1. In the add sheet, choose **Import tables**.
2. Tick the tables to import. The repository is listed once; filter it, or
   tick the box above the list to select every table shown. Tables already
   registered are marked and cannot be picked again.
3. Click the import button, which counts what you ticked (for example
   **import 3 tables**). Each table is imported in turn, and the sheet reports each one: a
   table that fails stays listed with its reason beside the ones that worked.

Aran snapshots the table to the lake as parquet and bootstraps it.

### Import a stream

Only for **SaaS API via Singer tap** repositories. In the add sheet, choose **Import
streams** and tick streams from the tap's discovery listing, or call:

```
POST /api/projects/{projectId}/repositories/{repositoryId}/datasets/import-stream
{"stream": "exchange_rate"}
```

Aran runs the tap, snapshots the stream's records to the lake as parquet,
and bootstraps them. See [Singer taps](../reference/source-kinds/singer-taps.md).

### Import an Iceberg table

Only for **Apache Iceberg REST Catalog** repositories. In the add sheet, choose
**Import iceberg tables** and tick the tables the catalog offers, or call:

```
POST /api/projects/{projectId}/repositories/{repositoryId}/datasets/import-iceberg
{"tableIdentifier": "<namespace>.<table>"}
```

Aran copies the table's current contents into the lake as parquet and
bootstraps it. See [Iceberg REST catalogs](../reference/source-kinds/iceberg-rest-catalogs.md).

## Make a relational repository federated

Tick **Federated Execution** on the repository, and its queries read the live database
instead of a snapshot. This is available for PostgreSQL, MySQL, and MariaDB
only. Before you turn it on, note that:

- Every query hits the source database. Its load becomes your query load.
- The credentials become query-path credentials as well as test credentials.
- There is no snapshot. Aran detects drift by probing the live table
  (`drift-probe`), not by re-reading a snapshot.

[Query a database live](./query-a-database-live.md) walks through the steps.

## The repository's page

Click a repository in **Repositories** to open its panel, then the link **Open
its page — what its datasets feed, and their history →**. The page has four tabs:

- **Overview**: where the repository connects, and its last connection test.
- **Datasets**: every dataset registered from it, with its status and how it
  is read. Each name opens the dataset.
- **Used by**: what its datasets feed.
- **History**: the jobs of its datasets.

## Related

- [Repository reference](../reference/source-kinds/index.md): per-type fields and limits.
- [Bootstrap and profile a dataset](./bootstrap-and-profile-a-dataset.md): the next step.
