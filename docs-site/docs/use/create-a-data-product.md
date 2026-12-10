---
title: 'Create and materialise a data product'
sidebar_label: 'Create a data product'
description: 'Turn an OQL query into a named, pre-computed result that JDBC, the Python SDK, and MCP clients can all read.'
# Diátaxis mode: how-to
---

A data product is a named query result. Aran computes it once and serves it
many times, or recomputes it on every read. You choose which when you create
it. Use this page to save an OQL query as a product, build its first snapshot,
and keep it current.

A product is the surface [MCP](../tools/mcp.md) exposes to an
AI agent. JDBC's `products` schema serves it too, as a real table queried with
plain SQL, and the read-only [Iceberg catalog](../tools/iceberg.md)
serves a materialised one to external engines.

## Before you start

- The tenant needs an **ACTIVE** schema version. A draft is not enough:
  [promote](./align-and-integrate-schemas.md#compile-and-promote) it first.
- The product belongs to a project. Its name must be unique in that project.
- Over the API, creating and refreshing a product needs a **`FULL`** token.

## Save a query as a product

1. Open the **Query workbench**.
2. Write and run the OQL query that defines the product. Confirm the
   result is what you want, because this OQL becomes the product's definition.
3. Click **◈ save as data product** under the result. The dialog shows the OQL
   it will save: the query that produced the result on screen. If you edited
   the text since, it says so, and **Run the current text first** runs your
   edit instead.
4. Type a name, and add a description if you want one. The product goes into
   the project you are working in.
5. Choose an **ACCESS MODE**: **Materialized** or **Virtual**.
6. For a materialised product, click **save and build**. Aran saves the product
   and starts its first build, and the dialog shows the build's progress.
   **save only** saves it without building it. A virtual product has nothing
   to build, so its dialog offers one **save**.

A `LIMIT` in the saved query stays part of the definition, so the product
holds at most that many rows; the dialog warns you when there is one. Remove it
to keep every row. The workbench's own display cap does not apply:
materialising writes the full result.

If the query is in a [saved worksheet](../oql/workbench.md#saved-worksheets),
the product records the worksheet and the tab it came from, and the dialog
says so. The product's **Overview** tab then reads *From worksheet
"Monthly papers", tab "Papers"*, and the name opens that tab in the
workbench. The record is written once, when you save the product. If the
worksheet is deleted later, the product keeps its query and reads *From a
worksheet since deleted*. A query from an unsaved worksheet records nothing:
save the worksheet first to link them. A query from a tab you have not saved
yet, in a saved worksheet, records the worksheet but not the tab, and so does
a tab saved with a different query than the one you are publishing (you edited
and ran it since the last save): opening that tab would show other text. If
that worksheet is deleted, the product no longer says where it came from, so
save the worksheet (with the tab as it ran) first when the record matters. If
the worksheet was deleted, or saved without the tab, somewhere else after you
opened it, the product is still created, without the record, and the dialog
says so.
**Open in workbench**, on every product, opens its query in a new tab of the
workbench.

Over the API:

```http
POST /api/projects/{projectId}/products
{
  "name": "papers_by_author",
  "description": "Papers joined to their authors",
  "oql": "SELECT …",
  "accessMode": "MATERIALIZED"
}
```

`accessMode` is `MATERIALIZED` or `VIRTUAL`, and a request without it
creates a `MATERIALIZED` product. Aran plans the OQL to check it and does not
run it. Creation fails in these cases:

| Response | Message | Cause |
| --- | --- | --- |
| `400` | *Invalid OQL: `<message>`* | The OQL does not parse or plan against the active schema. |
| `400` | *The current schema version is `<status>`; a data product pins an ACTIVE version — promote it first.* | The current version is a draft. |
| `400` | *No schema version to pin — promote an integrated schema first.* | The tenant has no schema version at all. |
| `409` | *A data product named '`<name>`' already exists in this project. …* | The name is taken. If an earlier save timed out, the product may be that one: check the list first. |

## Choose the access mode

You make this choice once. No action converts one mode into the other
afterwards.

| | **Materialized** | **Virtual** |
| --- | --- | --- |
| Aran computes the rows | Once per build: the first when you save it with **save and build**, then at each refresh | On every read |
| A reader gets | The rows as of the last refresh | The rows the query yields now, from sources as fresh as each one is |
| A read costs | One scan of a stored file | One full run of the query |
| Refresh | You run it | There is none |
| Status after saving | `MATERIALIZING` during its first build, then `READY`, or `FAILED` if the build fails; `DRAFT` if you chose **save only** or the build could not start | `READY` straight away |
| Served over Iceberg | Yes, once built | No: there are no files to read |

**Materialized** is the default, and the rest of this guide describes it.
The steps below do not apply to a **Virtual** product, because it needs no
snapshot and offers no refresh. For that mode, read [Materialised and virtual
data products](../how-it-works/virtual-data-products.md).

Saving records the schema version that was active when you saved it (the
**defined on** column in **Data products**). Aran uses that record for one thing:
to mark the product `STALE` once a different version is promoted. It is not
the version a query runs against. Both modes compute against whatever schema
is active when they compute.

## Build the first snapshot

**save and build** saves the product and starts its first build in one step.
The dialog says the product is saved and shows the build's stages. You can
close it: the build keeps running, and **Products** shows it. When the build
ends, the dialog gives the number of rows built and says that JDBC, Iceberg and
agents can read the product now. The product stays saved whatever happens to
its build, and the dialog gives the reason when there is no build:

- A build that cannot start (for example because the organisation is over its
  storage limit) leaves the product `DRAFT`.
- A build that starts and then fails leaves the product `FAILED`, with the
  reason on its page and in the list. **⟳ build** runs it again.

Nothing stops a build once it has started.

A product saved with **save only** starts `DRAFT`, with no rows and nothing for
a client to read. To build it, or to build again after a failure:

1. Open **Data products**.
2. Find your product in the list.
3. Click **⟳ build**. On the product's own page, the button reads **Build**.

Until the first snapshot exists, the product's **Preview** tab says *"Not built yet —
build it to create the first snapshot."* Once it exists, the same button reads
**⟳ refresh** (**Refresh** on the product's page) and builds every later
snapshot.

Over the API, saving and building are two calls. Create the product as above,
then start its build, which is a job:

```http
POST /api/projects/{projectId}/products/{productId}/materialize
```

The response is `202` with a `jobId`. A tenant already over its storage limit
is refused at this call with `402`, before any job starts. Calling it on a
virtual product fails with `400`: *A VIRTUAL product has no materialize step —
it is already servable.*

Aran runs the product's OQL and writes the result to a parquet snapshot in
the lake. The product goes through `MATERIALIZING` and becomes `READY`, with
a row count and a `materializedAt` timestamp (**data as of** in the list). For
a **materialised** product, JDBC's `products` schema and MCP's `read_product`
tool both read this snapshot, not a fresh run of the query. A virtual product
has no snapshot, and both surfaces recompute it on every read.

This holds for federated sources too. If the product's OQL reads
a repository flagged `federated`, the refresh reads that source through the
same planner as any query: live, unless the dataset also has a lake copy
with an interval refresh that is fresh enough for the planner to serve. In
that case the refresh may read the copy instead. Aran then stores the result,
like any other refresh, and later reads come from that stored copy. Choose
**Virtual** for a product that recomputes on every read.

### See what a build actually read

You do not have to work out which of those a refresh did. The product's
**Overview** has a section, **How its last build read its sources**, that the
build wrote itself:

- Each dataset the query reads, with **Read live from the source.** or
  **A lake copy taken …**. A copy comes with its age *at the time of the build* ("taken 30 Sep 06:30 UTC, 2 h
  before the build"), and, when the planner chose between live and a copy, its
  reason. A copy that a later upload or refresh has since replaced has no
  recorded age; the section says so instead of borrowing the newer copy's.
  What is recorded is what the build *did*, not what the planner chose: if the
  planner chose a lake copy and Aran could not read it, so the build read the
  source live instead, the dataset says **Read live from the source.** and the reason says the
  copy could not be read.
- A one-line summary, such as *Built from 1 live source and 1 lake copy.*
- A note when the planner ran out of its budget while planning the build.
  The build used the best plan found so far, or, if none was ready, a
  structural plan with no join reordering. It returns the same rows a full
  search would; it may have run slower than it needed to. (The setting is the
  operator's; see the [configuration reference](../reference/configuration-reference.md).)

This is what *this* build read. The section below it, **A refresh would read
from**, is what the next one would read under today's schema and today's
copies. A product built before Aran recorded this says it was *not recorded*;
a refresh records it. A build that ran but could not look up what it read says
that its account *could not be recorded*. That replaces the previous build's
account, which describes rows the product no longer serves.
A virtual product has no build, so it has no such section: every read of it
recomputes, and the section below is titled **Reads from** and says what a read
does now.

Over the API the same record is the `build` field of the product: `leaves`
(`datasetId`, `datasetName`, `repositoryName`, `read` (one of `LIVE`, `COPY`
or `UNKNOWN`), `snapshotId`, `copyAt`, `reason`) and `planning` (`degraded`,
`degradation`, `tripped`). `build` is null when there is nothing to show; the
product's `buildProvenanceUnavailable` field is `true` when that is because the
last build could not record it, and `false` for a product never built or built
before Aran recorded this. The refresh job's result carries the stored record as
`buildProvenance` too.

## Read the product

Click the product in **Data products** to open its page. The **Overview** tab
shows the OQL and the snapshot, and the **Access** tab has a **connect** section
with the table name JDBC serves it under. That name is the product name with every character other than a
letter, digit or `_` written as `_`, prefixed when it would start with a
digit, and suffixed when a product in another project already claims it. The
section's **Project** line gives the project's handle, the name a client
outside the browser calls the project by: the JDBC catalog, the Iceberg
warehouse and the Python SDK's `project_id`. The JDBC statement the section
offers names that catalog in front of `products`, and the Iceberg block gives
the handle as the **warehouse**. When the server has not sent a handle, the
**Project** line and the warehouse say so rather than guessing one from the
project's name, and the JDBC statement names no catalog. From the product's
page you can:

- Open the **Preview** tab to see the first rows of the snapshot.
- Click **⤓ all rows · parquet** on that tab to download the whole snapshot
  through Aran.
- Click **⌁ Use with agents** at the top of the page to connect an MCP client.

From a JDBC client, the product is a table in the `products` schema, and
`products._products` lists every product with its status, access mode and
`last_refreshed` time:

```sql
SELECT * FROM products.papers_by_author;
SELECT product, status, access, last_refreshed FROM products._products;
```

See [JDBC](../tools/jdbc.md), the
[Python SDK](../tools/python-sdk.md) and
[MCP](../tools/mcp.md) for each client.

## Refresh it later

A schema change can leave a `READY` product `STALE`, meaning the version
recorded at creation is no longer the active one. A client still reads the old
snapshot and can see that it is `STALE`.

Click **⟳ refresh** again to rebuild it. The rebuild runs the product's OQL
against the schema that is **active now**, not against the recorded version.
A refresh therefore does not restore the product's old meaning. It re-answers
the same question under today's schema.

The rebuild also reads the dataset copies the active schema version recorded.
A dataset refreshed or re-uploaded since the last promote is read as it was at
that promote, and the product page says that a newer copy exists. To build from
the newer copy, rebuild and promote the schema first, then refresh the product.
See [Refresh an imported dataset](./bootstrap-and-profile-a-dataset.md#queries-read-the-new-copy-after-the-next-promote).

Refreshing does not change the recorded version either. The product returns
to `READY`, and the next promotion marks it `STALE` again. Aran does record
the version each successful build ran under (`builtAgainstVersionId` in the
API), which is the version the rows actually mean.

If the OQL no longer plans against the active schema, the refresh fails. The
product reads `FAILED` and shows *Last materialization failed:* with the
error under its row. Its previous snapshot goes on serving over JDBC and to
agents over MCP, which report the `FAILED` status beside it.

To change the query itself, create a new product. There is no edit.

## Delete a product

Open the product and delete it. The confirmation names what stops working.
Over the API, `DELETE /api/projects/{projectId}/products/{productId}`. A
product that belongs to a cube is refused with `400`: delete the cube instead,
which removes its whole star.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| **save and build**, **save only** or **save** stays disabled | No project is selected, or the name is blank. |
| The dialog says there is no ACTIVE schema version | Only a draft exists. Promote it. |
| The product has fewer rows than expected | The saved OQL carries a `LIMIT`. Create a new product without it. |
| JDBC does not list the product as a table | It has no snapshot yet (`DRAFT`). Click **⟳ build**. It still appears in `products._products` with its status. |
| An agent cannot find the product | It has no rows to read yet: it is `DRAFT`, its first build is still running, or that build failed and left it `FAILED`. Click **⟳ build**. A product that has been built once stays listed while a later refresh runs or fails. A virtual product is listed only while it is `READY`: one whose query no longer resolves is `FAILED` and hidden. |
| **⟳ build** or **⟳ refresh** is disabled | A materialisation of this product is already running, perhaps the one **save and build** started. Its job card shows the progress. |

## Related

- [Materialised and virtual data products](../how-it-works/virtual-data-products.md):
  the two access modes in detail.
- [Connect your tools](../tools/index.md): the ways
  to read a product from code.
- [MCP](../tools/mcp.md): which products an AI agent can read.
