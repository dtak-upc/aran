---
title: 'Connect a JDBC client'
sidebar_label: 'JDBC'
description: 'Connect DBeaver or any JDBC tool to Aran, and query a project''s live schema (OQL) and its data products (SQL) over one connection.'
# Diátaxis mode: how-to
---

Aran speaks [Avatica](https://calcite.apache.org/avatica/)'s wire protocol.
There is no Aran-specific driver to install: the client is Avatica's own
remote driver, which Calcite ships, tests and versions.

## Get the driver

Use Avatica **1.27.0**. Which artifact you need depends on how your client
loads a driver:

- **A tool that takes one jar file**, such as a desktop SQL client or a
  driver folder: download `avatica-1.27.0.jar`, the artifact
  `org.apache.calcite.avatica:avatica:1.27.0` on Maven Central. It contains the
  driver and everything the driver needs.
- **A build that resolves dependencies**, such as Maven or Gradle: depend on
  `org.apache.calcite.avatica:avatica-core:1.27.0`.

The `avatica-core` jar does not load on its own. Without its dependencies
beside it, the driver class fails with `NoClassDefFoundError`.

```
Driver class: org.apache.calcite.avatica.remote.Driver
```

## Create a token

1. Open your avatar at the bottom of the left rail and choose **API Tokens**.
2. Create a token. The **Read only** scope (`READ`) is enough, because the JDBC endpoint has no
   write path.

## Connect

```
jdbc:avatica:remote:url=http://<host>:8081/api/jdbc;serialization=json;authentication=BASIC;avatica_user=aran;avatica_password=<your-token>
```

| Part | Meaning |
| --- | --- |
| `url=…/api/jdbc` | The endpoint, on the app's normal port, **8081** by default. The standalone compose publishes it on host port **8080**. |
| `serialization=json` | Required. The server does not enable protobuf. |
| `authentication=BASIC` | Tells the driver to send the token as a credential. |
| `avatica_password` | Your API token (`aran_pat_…`). |
| `avatica_user` | Ignored. The token identifies you; any value works here. |

If a tool makes it easier, you can put the token in the user field instead.
Aran recognises it either way by its `aran_pat_` prefix.

:::warning[Use `https://` for anything but localhost]
HTTP Basic sends the token on every request, base64-encoded. That is
encoding, not encryption. Use TLS for any connection that leaves your own
machine.
:::

A deployment can refuse this credential presentation entirely. If the
connection fails with 401, check `GET /api/auth/policy` before assuming the
token is wrong (see [Connect your tools](./index.md#which-credentials-a-deployment-accepts)).

## No prepared statements

Use a plain `Statement`. `prepareStatement` fails with SQLState `0A000`, and
its message ends with:

> \[UNSUPPORTED_STATEMENT\] Aran's JDBC endpoint does not support prepared
> statements: OQL has no parameter markers. Use a plain Statement.

A tool that always prepares, such as some ORMs and BI connectors, cannot run
queries here. This is the most common first-contact failure.

## One catalog per project

Each project you can read is a catalog, named by the project's **handle**. The
handle is the project's name made safe for SQL: lower case, with every
character outside `a-z`, `0-9` and `_` replaced by `_`, a `p_` in front of a
name that starts with a digit or is `graph`, `products` or `sources`, and at
most 63 characters. A name with nothing from `a-z` or `0-9` in it becomes
`project`. A project called `Clinical Trials` is the catalog
`clinical_trials`. A project's name is a label, and two projects may have
the same one. When two projects would
get the same handle, the one created later takes `_2`, the next `_3`, and so
on, so a handle is unique in the organisation and never changes once the
project exists. `getCatalogs` lists
the handles you can read, and `GET /api/projects` returns each project's
`handle`.

Each project has a schema of its own, so a catalog holds that project's
classes, products and sources and nothing of any other project. You see only
the catalogs of projects you can read. A catalog of a project you cannot read
is refused in the same words as one that does not exist.

### Which project a statement reads

A statement reads one project. Aran takes the first of these that applies:

1. **The catalog the statement names.** Write it in front of the schema:
   `SELECT Paper.title FROM clinical_trials.graph.Paper`, or
   `SELECT * FROM clinical_trials.products.sales`. Every catalog the statement
   names must be the same one. A statement that names two is refused, because
   one statement reads one project.
2. **The connection's catalog.** Set it with `Connection.setCatalog`, or with
   the `catalog` connection property (see below).
3. **Your only project.** If you can read exactly one project, a statement that
   names no catalog reads that one.

Otherwise the statement is refused with a message that lists the catalogs you
can read:

> Name a catalog: you can read several projects. Catalogs you can read:
> clinical_trials, research.

The catalog part is removed before the statement runs, so OQL and SQL see the
statement as if it had been written without it.

### Set the connection's catalog

- **In code**, call `conn.setCatalog("clinical_trials")` after connecting. The
  driver sends the change with its next call, so a catalog you cannot read is
  refused by the next statement, not by `setCatalog`.
- **As a connection property**, pass `catalog` in the `Properties` you hand
  to `DriverManager.getConnection(url, properties)`. In DBeaver, add `catalog`
  on the connection's **Driver properties** tab.
- **Not in the URL.** `;catalog=…` written into the connection string does not
  reach Aran: the Avatica driver sends the properties it was handed, not the
  ones it read out of the URL.

In DBeaver's navigator each project is a catalog node with the three schemas
under it, and picking a catalog as the active one calls `setCatalog`.

There is no catalog called `aran`. A statement written for the single catalog
of earlier versions, such as `aran.products.sales`, is refused unless a project
is called `aran`; drop the prefix or replace it with the project's handle.

## Three schemas: `graph`, `products` and `sources`

Each catalog has three schemas. They are three different query paths, not
three views of the same thing.

| | `graph` | `products` | `sources` |
| --- | --- | --- | --- |
| A table is | An integrated class of the active schema version. | A data product. | One source, under its own name. |
| You write | OQL. | Plain SQL. | Plain SQL, with your own joins. |
| Aran | Rewrites the query and plans it fresh. | Reads the product's parquet snapshot directly, or recomputes it. | Runs your SQL over the source's view, unchanged. |
| Freshness | Computed at query time, from each source as Aran reads it then. | As of the product's last refresh, or computed at read time. | Computed at query time, from each source as Aran reads it then. |

Computed at query time is not the same as current. A source that Aran reads
from a lake copy, such as an uploaded file, is as old as that copy's last
upload or refresh. A federated source is read live. On `graph` only, the
planner may serve a query from a fresh enough lake copy of it; see [Federated execution
and placement](../how-it-works/federated-execution-and-placement.md).

Whoever created a product chose how it is served. A **materialised** product
answers from its stored snapshot, and your SQL runs over that. A **virtual**
product has no snapshot, so Aran runs the product's own query first and then
your SQL over the result. See [Materialised and virtual
data products](../how-it-works/virtual-data-products.md).

```sql
-- graph: OQL, and a path join
SELECT Paper.title, Researcher.name FROM Paper -[author]-> Researcher

-- products: plain SQL, joins and all
SELECT r.label, s.total FROM sales s JOIN regions r ON s.region = r.code ORDER BY s.total DESC

-- sources: plain SQL over per-source tables; you write the join
SELECT a.title, r.name FROM sources.acm a JOIN sources.researchers r ON a.author_id = r.id
```

Most work belongs on `graph` or `products`, where Aran does the join for
you. Use `sources` to check what one source contributed, to debug a wrapper,
or to write a join Aran has not learned yet.

The default schema is `graph`. A statement that names `products.<table>`
or `sources.<table>` always takes that path, whatever schema the
connection is on. A statement that names two schemas is rejected: the paths
are different engines, and one statement cannot join across them.

That match is on the text, so OQL over a graph class that is itself called
`products` or `sources` would be read as the other schema. Qualify every
mention of such a class with `graph.`, as in `SELECT graph.products.price FROM
graph.products`, and the statement takes the `graph` path, with the
qualifier removed before the OQL is parsed. With a catalog in front it is
`clinical_trials.graph.products`.

`sources` shows rows as the wrapper emits them. Denial constraints filter
the `graph` tier, not this one.

### Where the table names come from

Table names are derived, so do not guess one from a product or dataset name.
Read it from `getTables` or from `products._products.product`, or open the
product from **Data products**: the **connect** section of its **Access** tab
shows the table name, this deployment's JDBC URL and the driver, each with a copy button.

- A **product's** table name is its free-text name with every character
  outside `[A-Za-z0-9_]` replaced by `_`. A name starting with a digit, or
  matching the reserved prefixes `int_`, `u_`, `src_`, `w_`, is prefixed
  `p_`. A name of only punctuation becomes `product`. When two products of
  the same project get the same name, the one created later takes an
  8-hex-character suffix from its id. So a product called `Sales: 2024` is
  the table `Sales__2024`.
- A **sources** table name is derived from the source class IRI, so a
  nested JSON class carries its path: `researchers.affiliations` becomes
  `researchers_affiliations`. A name starting with a digit gets `s_`, and a
  collision gets a dataset-id suffix.

## A complete example

```java
import java.sql.*;

public class AranJdbc {
    public static void main(String[] args) throws Exception {
        String url = "jdbc:avatica:remote:url=http://localhost:8081/api/jdbc"
                   + ";serialization=json;authentication=BASIC"
                   + ";avatica_user=aran;avatica_password=" + System.getenv("ARAN_TOKEN");

        Class.forName("org.apache.calcite.avatica.remote.Driver");

        try (Connection conn = DriverManager.getConnection(url)) {

            // One catalog per project you can read, named by the project's handle.
            DatabaseMetaData meta = conn.getMetaData();
            try (ResultSet catalogs = meta.getCatalogs()) {
                while (catalogs.next()) System.out.println(catalogs.getString("TABLE_CAT"));
            }
            // Unqualified statements read this project from now on.
            conn.setCatalog("research");

            // Browse. Schemas are graph / products / sources in every catalog.
            try (ResultSet tables = meta.getTables("research", "graph", null, null)) {
                while (tables.next()) {
                    System.out.println(tables.getString("TABLE_NAME")
                                     + "  " + tables.getString("REMARKS"));
                }
            }

            // graph: OQL over a plain Statement — prepareStatement is unsupported.
            try (Statement st = conn.createStatement();
                 ResultSet rs = st.executeQuery(
                     "SELECT People.name, People.joined_on FROM People")) {
                while (rs.next()) {
                    // Read the type off the ResultSet, not off getColumns():
                    // graph/sources columns are always VARCHAR in metadata.
                    System.out.println(rs.getString(1) + " " + rs.getDate(2).toLocalDate());
                }
            }

            // products: plain SQL. setSchema, NOT ";schema=products" in the URL.
            conn.setSchema("products");
            try (Statement st = conn.createStatement();
                 ResultSet rs = st.executeQuery("SELECT * FROM PeopleExport")) {
                while (rs.next()) System.out.println(rs.getString(2));
            }

            // The product registry, reachable from any schema because it is qualified.
            try (Statement st = conn.createStatement();
                 ResultSet rs = st.executeQuery(
                     "SELECT product, status, access, last_refreshed, row_count, oql "
                   + "FROM products._products")) {
                while (rs.next()) {
                    System.out.printf("%s %s %s %s%n",
                        rs.getString("product"), rs.getString("status"),
                        rs.getString("access"), rs.getTimestamp("last_refreshed"));
                }
            }

            // sources: per-source tables, and the only schema with FK metadata.
            conn.setSchema("sources");
            try (ResultSet fks = meta.getImportedKeys("research", "sources", "acm")) {
                while (fks.next()) {
                    System.out.printf("%s.%s  <-  %s.%s   (%s)%n",
                        fks.getString("PKTABLE_NAME"), fks.getString("PKCOLUMN_NAME"),
                        fks.getString("FKTABLE_NAME"), fks.getString("FKCOLUMN_NAME"),
                        fks.getString("FK_NAME"));   // FK_NAME is the join's name
                }
            }

            // Another project's class of the same name, read by naming its catalog.
            try (Statement st = conn.createStatement();
                 ResultSet rs = st.executeQuery(
                     "SELECT People.name FROM clinical_trials.graph.People")) {
                while (rs.next()) System.out.println(rs.getString(1));
            }
        }
    }
}
```

## Switch schema with `setSchema`, not the connection string

Call `Connection.setSchema("products")` after connecting, the same way you
would switch schema in any JDBC tool.

Do not put `schema=products` in the connection string. It does not reach
Aran with the real Avatica driver, which keeps `schema` to itself and
negotiates it only through `setSchema`. SQL clients such
as DBeaver call `setSchema` when you pick a schema from their browser, so
normal use is unaffected. Only the connection-string shortcut that some tools
document does not work here.

## Browse the schema

In `graph`, tables are integrated classes and their columns are always
`VARCHAR` in the metadata, because a class's real types are only known once
a query runs. In `products`, tables are typed from the product's own recorded
columns. In `sources`, tables carry the source's own column names, with the
source property IRI in each column's remarks, and their columns are also
`VARCHAR` in the metadata, for the same reason as `graph`.

A result set always reports real types, on every schema. See [Dates and
timestamps over JDBC](../reference/temporal-types.md) before you read a temporal column.

`sources` is the only schema that reports foreign keys. Every join a person
accepted appears in `getImportedKeys`/`getExportedKeys`, so a BI tool can see
which columns join before you write the join by hand. `FK_NAME` carries the
join property's name and `PK_NAME` is empty. `getPrimaryKeys` is always empty,
because an accepted join is a hypothesis and not a uniqueness guarantee.

## The product registry: `products._products`

Every product of the project, including ones never materialised:

```sql
SELECT * FROM products._products
```

| Column | Type | Holds |
| --- | --- | --- |
| `product` | `VARCHAR` | The table name, after normalisation |
| `status` | `VARCHAR` | Product status |
| `access` | `VARCHAR` | `MATERIALIZED` or `VIRTUAL` |
| `last_refreshed` | `TIMESTAMP` | Last materialisation; `NULL` for virtual |
| `row_count` | `BIGINT` | Rows at last refresh; `NULL` for virtual |
| `project_id` | `VARCHAR` | Owning project |
| `oql` | `VARCHAR` | The product's defining query |

`last_refreshed` and `row_count` are both `NULL` for a virtual product. It
stores no rows and has no refresh of its own: every read computes it again,
from its sources as Aran reads them then.

## Operational notes

- Statements are stateful per node. An executed statement holds an open
  cursor over a server-side temp file, so a fetch must reach the instance
  that ran the statement. Behind a load balancer, use sticky sessions.
- Aran evicts an abandoned statement after 15 minutes without a fetch, so
  fetch or close within that window.
- A statement that runs longer than 15 minutes is stopped, with the error
  *The query took longer than 15 minutes, the limit for an export or a JDBC
  read, and was stopped.* The administrator sets the limit with
  `ARAN_QUERY_EXPORT_TIMEOUT`.
- One fetch returns at most 10,000 rows, whatever fetch size the client sets.
  The driver fetches again until the result is complete, so a client still
  receives every row.
- The rate limit is 300 requests per minute per token, plus a burst of 50.
  Over it, the endpoint answers 429 with `Retry-After`. A BI tool's metadata
  discovery can hit this.
- Every statement is checked against the tenant's egress ceiling before it
  runs, and can fail with a licence-limit error (`LICENSE_LIMIT_EXCEEDED`,
  SQLState `54000`). See [Licensing modes](../how-it-works/licensing-modes.md).
- The connection is read-only. Batch writes throw `UNSUPPORTED_STATEMENT`:
  *Aran's JDBC endpoint is read-only: it runs OQL queries…*, and
  `commit`/`rollback` do nothing.

## When a statement fails

A statement Aran refuses, or one that fails while it runs, throws a
`SQLException`. Its message holds Aran's code in square brackets, followed by
Aran's sentence, for example why the query does not parse or which table it
does not know. The driver puts its own words in front, so the code is inside
the message, not at its start. The message ends like this:

```text
Remote driver error: [INVALID_OQL] Unknown class 'Paper'. Available: IVenue
```

Branch on the code, not on the sentence: take `getSQLState()`, or the first
match of `\[([A-Z_]+)\]` in the message. The
[error codes](../reference/error-codes.md#jdbc) page lists what each code
means and what to do about it. `getSQLState()` gives the code's kind as a
standard SQLState:

| SQLState | When |
| --- | --- |
| `42000` | The engine refuses the statement or a value in it, or the project has no promoted schema yet (`INVALID_OQL`, `INVALID_SQL`, `INVALID_PARAMETER`, `NO_SCHEMA`). |
| `0A000` | A write or a prepared statement, which this endpoint does not run (`UNSUPPORTED_STATEMENT`). |
| `3D000` | A catalog you cannot read (`NOT_FOUND`). |
| `08006` | A service Aran depends on is down (`DEPENDENCY_UNAVAILABLE`). |
| `42501` | The licence does not cover the read (`LICENSE_REQUIRED`, `LICENSE_EXPIRED`). |
| `54000` | The read would pass a licence limit (`LICENSE_LIMIT_EXCEEDED`). |
| `HY000` | Anything else, such as a statement that failed while it ran (`QUERY_ENGINE_ERROR`). |

The error carries no server stack trace. A failure on the server that nobody
anticipated (`OPERATOR_EXECUTION_FAILURE`) never passes on the server's own
text, which could name a temporary file. Its sentence says that the operation
failed and gives a reference: quote it to your administrator, who finds the
failure under it in Aran's log. Aran writes the trace of such a failure to its
log. A refused statement is logged only at debug level.

An error of the driver's own session, such as a connection or a statement the
server no longer knows after a long pause, keeps the driver's message and
state, with no code in front.

## Related

- [Create and materialise a data product](../use/create-a-data-product.md)
- [Materialised and virtual data products](../how-it-works/virtual-data-products.md): the two ways a product is served.
- [Dates and timestamps over JDBC](../reference/temporal-types.md): reading a temporal column from a client.
- [OQL syntax reference](../oql/syntax-reference.md)
- [Connect your tools](./index.md)
