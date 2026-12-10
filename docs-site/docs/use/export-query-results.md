---
title: 'Export query results'
sidebar_label: 'Export query results'
description: 'Download the result of a query in the supported export formats.'
# Diátaxis mode: how-to
---

The workbench caps query results at 1000 rows, which suits a grid on screen
but not a result you want to keep. Export bypasses the cap.

## Export from the workbench

1. Run an OQL query.
2. Click **⤓ export** in the result toolbar.
3. Choose a scope and format:

| Menu item | What you get |
| --- | --- |
| **This page (CSV)** | The rows on screen only |
| **Every row (CSV)** | The whole result, uncapped |
| **Every row (Parquet)** | The whole result, uncapped, with column types kept |

Every choice exports the query that produced the result on screen, even if
you have edited the editor since. After a whole-result export the workbench
shows how many rows the file holds. The **Every row** items appear only for an
OQL result: a result from [SQL mode](../oql/sql-fallback.md) offers the page
export alone.

### Watch it, stop waiting, choose where it lands

A whole-result export first runs the query on the server — nothing moves yet,
and a bar says it is waiting for the server, with a clock. Then the file
arrives, and the bar shows the bytes against the file's size and the row
count the server reported. **Stop waiting** (before the file starts) and
**Stop download** (once it has) end *your* wait: Aran does not cancel a query
that has begun, so the message says it may still be running on the server,
and nothing is saved. The server stops the query itself once it has run for
15 minutes (the administrator sets this with `ARAN_QUERY_EXPORT_TIMEOUT`).

By default the browser's own download takes the file. It is held until the
last byte has arrived, then handed to your downloads. In a browser that can
save straight to a file you choose (Chrome, Edge), the menu also lists
**Every row (CSV) to a file…** and **Every row (Parquet) to a file…** when the
result has more rows than the page shows. Pick the file
first — the browser asks while your click is still fresh — and the bytes are
written as they arrive, so nothing is held in the tab: use these for a large
result. The browser creates the file the moment you pick it, so an export
that is refused, stopped or fails after that leaves an empty or partial file at
the path you chose; delete it yourself — the message after it says so. The
same bar, with the same two buttons, shows a data product's download of all its rows
(**⤓ all rows · parquet**, or **⤓ all rows · CSV (recomputed live)** for a
virtual product).

Export honours the query's own `LIMIT`: a query that ends in `LIMIT 100`
exports at most 100 rows. The export menu says so, and so does the message
after the download. Remove the `LIMIT` to export every row. The visual
builder writes no `LIMIT`; the workbench pages its result instead.

## Export over the API

A `READ`-scoped token is enough, because `/api/query/export` is on the READ
allowlist.

```http
POST /api/query/export
Content-Type: application/json
Authorization: Bearer <token>

{
  "projectId": "<project id>",
  "oql": "SELECT IPaper.title, IPaper.year FROM IPaper",
  "format": "CSV"
}
```

Each project has a schema of its own, so `projectId` names the project whose
schema the query reads. It is required, and the caller must be able to read
that project; a project the caller cannot read answers `404`.

The response streams the file with a deterministic filename,
`aran-export-<YYYY-MM-DD>.csv` or `.parquet`, plus `Content-Length` and
the header **`X-Aran-Row-Count`**. The header holds the true
row count, which the capped workbench result cannot report. Read it when you need the count
without decoding the body; the Python SDK's `QueryResult.row_count` does
exactly that.

| Format | Content type | Use it for |
| --- | --- | --- |
| `CSV` | `text/csv` | Spreadsheets, anything text-based. The default when format is blank |
| `PARQUET` | `application/vnd.apache.parquet` | Large results, and anything going back into a data tool, since types survive |

Aran rejects anything else with `400` and *format must be CSV or PARQUET,
got: `<format>`*.

A query that fails answers a problem-detail body with the query engine's
`errorCode`, as a run in the workbench does:

| Status | Meaning |
| --- | --- |
| `422` | The engine refused the query. `detail` is its sentence. For `INVALID_OQL`, `data` adds where: its `stage`, then `position`, `line` and `column` for a syntax error, or the refused `token` and the `alternatives` that would have resolved |
| `500` | `OPERATOR_EXECUTION_FAILURE`: the export failed in a way Aran did not anticipate. `detail` says that trying again may work and gives the reference for your administrator |
| `503` | `DEPENDENCY_UNAVAILABLE`: the lake or the graph store did not answer; try again shortly |

:::note[Export takes OQL, not SQL]
The body field is `oql`, and Aran parses it as OQL. There is no SQL export
path. If your query needs [SQL mode](../oql/sql-fallback.md), page
through `run` with the `offset` parameter and assemble the result yourself.
:::

## Keep the result in the platform instead

To keep a result inside Aran rather than download it, save the query as a
materialised [data product](./create-a-data-product.md). Its refresh runs the
query uncapped, stores the full result as a parquet snapshot in the lake, and
serves it over JDBC, MCP and the Iceberg catalog. A query over a **federated**
dataset reads the live source when the product is refreshed, so the snapshot
is a point-in-time copy of the source as it was then.

Read the first rows of a materialised product back with
`GET /api/projects/{projectId}/products/{productId}/preview?limit=100`. It
returns 100 rows by default and at most 1000.

:::note[`materialize-oql` is internal]
The `query-engine` operator has a `materialize-oql` operation. It is the
step a product refresh and this page's export use internally. It writes the
result to a temporary file on the Aran server, so the operator API refuses
it. Use export or a data product instead.
:::

## Which one to use

| You want | Use |
| --- | --- |
| A file on your machine | `POST /api/query/export` |
| A result kept in the platform for later | A materialised data product |
| Just to look at more rows | `run-oql` with `offset` |

`run-oql` returns pages of at most 1000 rows; `limit` sets a smaller page
size, and the default is 1000. Its response carries `pageSize` and a
`hasMore` flag; keep advancing `offset` while `hasMore` is true.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| *format must be CSV or PARQUET* | Anything else, including lowercase variants of other names. Case is normalised, but the set of formats is not extended. |
| The export is empty | The query returned nothing. Run it in the workbench first. |
| `NO_SCHEMA` | No integrated schema has been promoted. |
| *The query took longer than 15 minutes, the limit for an export or a JDBC read, and was stopped.* | The query ran past the export time limit. Narrow it with a filter, or save it as a materialised [data product](./create-a-data-product.md), whose build runs as a job with a much longer limit (2 hours by default). |
| A parse error | The body is OQL, not SQL. To find where the query is wrong, send it to `check-oql` first: a refusal there carries the `line` and `column` (see [When a query is refused](../oql/workbench.md#when-a-query-is-refused)). |
| Numbers arrive as text in CSV | CSV has no types. Use parquet. |
| HTTP 402 | The tenant's monthly egress ceiling is reached. Export checks the licence limit before running; the problem-detail body carries `limit`, `currentUsage`, and `maxAllowed`. See [Licensing modes](../how-it-works/licensing-modes.md). |
| HTTP 403 *This API token is read-only.* | A READ token on a POST route outside the READ allowlist, such as an operator's `/submit`. Use a FULL token. |

## Related

- [OQL cookbook](../oql/cookbook.md): getting the query right first.
- [Create a data product](./create-a-data-product.md): keeping a result in the platform.
- [SQL mode](../oql/sql-fallback.md): paging when export cannot help.
