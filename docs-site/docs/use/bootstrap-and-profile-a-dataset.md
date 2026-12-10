---
title: 'Bootstrap and profile a dataset'
sidebar_label: 'Bootstrap and profile a dataset'
description: 'Derive a source schema graph from a dataset and collect the column profiles the planner and join discovery depend on.'
# Diátaxis mode: how-to
---

Bootstrapping turns a snapshot into a schema. Profiling measures its columns.
Registering a dataset normally does both for you. This page is for when it
did not, or when you need to redo one.

Every API call on this page needs a **`FULL`** token: `bootstrapping` and
`profiling` are not the query engine, so a READ token is refused with
*a READ-scope API token cannot invoke '…' on \<operator\>*. See
[Connect your tools](../tools/index.md#token-scopes-the-split-is-by-route-not-by-meaning).

## What happens automatically

Registering a dataset runs a pipeline: snapshot → bootstrap → **best-effort**
profile. The status badge goes from **Bootstrapping…** to **Ready**. (The
API-level enum behind the badge is `PENDING`, `RUNNING`, `READY`, `FAILED`,
`CANCELLED`, `DRIFTED`.)

Profiling is best-effort. If FREYJA is unreachable, the
profile step fails but the job still succeeds, because the bootstrap
did succeed. A dataset can therefore be **Ready** with no profiles at all.
The failure is not silent: the job's result carries `profiling: failed`
with the error code and the reason, the server logs a warning, and both the
jobs drawer and the dataset's **Profile** tab say "Profiling did not run:
&lt;reason&gt;. Run it again from the Profile tab." A refresh that cannot
profile says the same.

## Re-bootstrap a dataset

From the UI, open the dataset's local source graph with the graph icon on its
row in **Datasets** (its tooltip reads **Local Graph — view bootstrapped
source schema**), and click **Re-read source schema**. The UI runs a drift check first: additions and warnings apply
straight away, and a breaking change opens a review instead of applying. To
see the difference without applying anything, click **Check for schema
changes** at the top of the dataset's page. An uploaded dataset has no source
to change, so the button is not offered there.

Over the API:

```http
POST /api/operators/bootstrapping/submit
{
  "operation": "bootstrap",
  "parameters": { "datasetId": "<uuid>" }
}
```

| Parameter | Required | Notes |
| --- | --- | --- |
| `datasetId` | Yes | |
| `format` | No | Force `JSON`, `CSV`, or `PARQUET`. Otherwise Aran resolves it from the snapshot's MIME type, falling back to the dataset name's extension. Ignored for a snapshot-less federated source, which has no bytes to detect. |
| `filenameHint` | No | Helps format detection when the name is unhelpful. |
| `force` | No | Apply the new schema even when it breaks mappings already compiled into the active schema. Defaults to false. |

Re-bootstrapping is idempotent. Aran clears existing wrapper triples first.

:::warning[Re-bootstrapping can refuse to apply]
If the new schema would break something compiled into the active schema,
Aran writes nothing. The dataset's badge becomes **SCHEMA DRIFT**. Nothing
failed, and there is nothing to retry. See [Handle drift](#handle-drift).
:::

## Check what re-bootstrapping would change

```http
GET /api/projects/{projectId}/repositories/{repositoryId}/datasets/{datasetId}/drift
```

This is the check behind **Check for schema changes**. It reports the
difference and applies nothing, though a breaking difference marks the
dataset **SCHEMA DRIFT**. It accepts an optional `filenameHint` query
parameter. Run it before a `bootstrap` on a dataset already wired into a live
schema.

A **federated** dataset has no snapshot to re-read. Use this instead:

```http
POST /api/operators/bootstrapping/invoke
{ "operation": "drift-probe", "parameters": { "datasetId": "<uuid>" } }
```

This operation asks the live database for the table's current shape and
compares that shape against the recorded baseline. A breaking difference
marks the dataset **SCHEMA DRIFT**. The dataset must be in a project you can
see, and you need the editor or admin role in it, or the call answers 403
`PROJECT_ROLE_REQUIRED`.

## Handle drift

A **SCHEMA DRIFT** badge means the source changed shape. Aran did **not**
apply the change. The previous graph is still in place, and queries still
work. Choose one:

1. **Repair the mappings** to match the new shape, then re-bootstrap.
2. **Accept the new shape.** Re-bootstrap with `force=true`. The affected
   mappings will break.
3. **Leave it.** Nothing degrades. You keep querying the old shape.

Option 2 works for a dataset that is read live, where a re-bootstrap asks the
source for its current shape. It does not work after a refresh that was
*blocked by schema drift*: the refresh put the previous copy back, so a
re-bootstrap reads that copy again and finds nothing to adopt. For a refreshed
dataset, repair the alignments or reject the ones that use what changed, then
refresh again. The new copy is then accepted.

## Refresh an imported dataset

A table imported from a database, a Singer stream and a copied Iceberg table
keep their upstream, so Aran can copy them again. An uploaded file has no
upstream: upload a new version instead (see
[File uploads](../reference/source-kinds/file-uploads.md#upload-a-new-version)). A
dataset read live has no copy to refresh.

1. Open the dataset. Its **Overview** tab has a **Freshness** block that names
   the source table and says how old the copy is, or *never refreshed*.
2. Click **Refresh now** to copy it again. While the job runs, the button reads
   **Refreshing…** and cannot start a second refresh. Aran refuses one started
   any other way, from another tab or the API, with `409 DATASET_BUSY`, and
   the same while the first import is still running. A scheduled refresh that
   falls due meanwhile is skipped, without being recorded as failed, until its
   next run.
3. To refresh on a schedule, pick an interval in the select beside it:
   **every 15 minutes**, **every hour**, **every 6 hours**, **daily** or
   **weekly**. **on request only**, the default, refreshes nothing by itself.
   The block then shows the next run.

A refresh re-reads the source, writes a new copy to the lake and bootstraps
it, as the first import did. It also profiles the new copy. If the last
refresh failed, the block says *last refresh failed:* with the reason. When
the source could not be read, the dataset keeps its previous copy. When the
new copy was written but its bootstrap failed, Aran puts the previous copy
back with the status it had, so the dataset is as it was before the refresh.
Only a dataset that never had a copy keeps the new one, and its status turns
failed. Either way, what queries read follows the rule in [Queries read the
new copy after the next
promote](#queries-read-the-new-copy-after-the-next-promote).

If the source changed shape in a way that breaks an alignment compiled into the
active schema, the refresh puts the previous copy back, the job fails with
*blocked by schema drift*, and the dataset reads **SCHEMA DRIFT**. See
[Handle drift](#handle-drift).

### Queries read the new copy after the next promote

The active schema version records which copy of each dataset it reads. A
refresh, or a new version of an uploaded file, adds a new copy and changes
nothing in the active version. Queries, data product refreshes and virtual
product reads keep reading the copy the active version recorded until you:

1. rebuild the draft schema on **Alignments** (**Rebuild draft schema (N sources)**, in
   **Compile · Promote**), then
2. promote it.

The dataset says so. Its **Overview** opens with whether queries read it
and in which version, and while the active version reads an older copy the
line reads *Queries read an earlier copy of this* with a link to the step
that changes it: **Rebuild the schema**, or **Promote** with the draft's
version number when a draft already holds the newest copy. The **Datasets**
list carries the same answer in short under each status, and the finished job
in the jobs panel says
*Queries read the new copy once the schema is rebuilt and promoted.* The
promote confirmation does not list a change of copy. A data product's page
says when it reads a copy older than the dataset's newest one. See
[Manage schema versions](./manage-schema-versions.md#when-a-version-reads-new-data).

Two kinds of dataset do not wait for a promote:

- A dataset read live reads the source on every query.
- A table that is both read live and imported, with an interval refresh, can
  be served from its newest copy when the planner chooses the copy over the
  live read. See
  [Federated execution and placement](../how-it-works/federated-execution-and-placement.md).

Over the API, `POST …/datasets/{id}/refresh` starts a refresh and
`PUT …/datasets/{id}/refresh-policy` sets the schedule. The shortest interval
the server accepts is five minutes.

## Run profiling

Bootstrap already profiles every dataset that has a snapshot, right after
it reads the schema, so you rarely need to run profiling yourself. Join
discovery reads those stored profiles.

From the UI:

1. Open the dataset.
2. Go to the **Profile** tab. It shows the profile already stored for the
   dataset; nothing runs when you open it.
3. Click **Refresh profile** to profile the snapshot again. A dataset with no
   stored profile offers **Run profiling** instead.

Both buttons need a stored copy, so a dataset that is read live has
neither. If such a dataset has no stored profile at all, the tab says *This
dataset is read live from its source. There is no stored copy to profile.*
This is the normal state for it, not an error. One that does have a stored
profile (one Aran took over the live source, or the source database's own
statistics) shows it, without a button. A dataset that should have a copy and
has none says *This dataset has no stored copy yet, so there is nothing to
profile.*

### Reading the Profile tab

The tab opens on an **overview grid**: one line per column, with the type detected in
the data, how many distinct values it has, how unique it is, how much of it is
empty, its most common value (lowercased) and its average length. Sort by any heading, or type in the
box above the grid to narrow a wide table by column name. A column whose
values are all different, none missing, and measured exactly (a column worth
trying as a join key) carries a **key candidate** mark. Press a column's name
to see all its metrics below the grid, including *Cardinality count*.

A dataset can hold more than one stored profile, each of something different:
its **Snapshot**, a wrapper's output for a class, the **Live source** (measured
over a live read when the schema was compiled) and **Catalog statistics** (the
source database's own estimates, marked as estimates). Buttons above the grid
pick which one the grid shows. A chip says whether the profile is *key
evidence*: the planner reads a unique column as a key only from an exact
measurement of a snapshot or a wrapper's output, never from a live measurement
or a catalog estimate, and the **key candidate** mark only appears on a profile
that counts. **Refresh profile** replaces the Snapshot profile and leaves the
others as they are.

Above the grid, a line says what the numbers are numbers *of*: how many rows
the profile covers, when it was taken (UTC) and how long it took. Columns that
have no profile are listed instead of silently missing, in two kinds:

- Nothing to measure: a column whose every value is NULL has no
  distribution, so it gets no profile. It is listed with that reason.
- Could not be profiled: the measurement of that column failed. Nothing is
  stored for it, so join discovery and the planner do not see it; the list
  gives the reason, and **Refresh profile** retries.

A snapshot with no rows is not "unprofiled": the tab says it has 0 rows. A
profile stored before runs were recorded shows no summary line, which means
*not recorded*, not *empty*.

Over the API:

```http
POST /api/operators/profiling/submit
{
  "operation": "profile",
  "parameters": {
    "snapshotId": "<snapshot id>",
    "datasetId": "<dataset uuid>"
  }
}
```

| Parameter | Required | Default | Notes |
| --- | --- | --- | --- |
| `datasetId` | Yes | | The dataset to profile. It must be in a project you can see, or the call answers 404. You need the editor or admin role in it, or the call answers 403 `PROJECT_ROLE_REQUIRED` |
| `snapshotId` | Yes | | The dataset's current **snapshot**, not the dataset. Any other snapshot answers 404 |
| `projectId` | No | the dataset's | The project the job is filed under. Only that project's readers can see the job. A project other than the dataset's answers 400 |
| `varcharOnly` | No | `true` | Profile only varchar columns. Any value other than `false` (in any case) counts as true, garbage included |
| `maxConcurrentColumnQueries` | No | `4` | Parallelism against the lake |

Three things to know. A `snapshotId` without its `datasetId` is refused
with 400, so every run is stored on its dataset. `varcharOnly` defaults
to **true**, so by default Aran does not profile numeric columns. The
**Profile** tab sends `false`. And Aran records what a run measured:
this call measures the snapshot itself (`SNAPSHOT`). Aran also profiles a
wrapper's output (`WRAPPER_OUTPUT`) and a live read (`FEDERATED_LIVE`) on
its own when it builds a schema version. Those runs are internal to Aran,
so the parameters behind them are refused with 400. The subject decides
who can use the result: **join discovery reads only `SNAPSHOT`-subject
profiles.** A `WRAPPER_OUTPUT` profile feeds the query planner's costing
and contributes nothing to discovery.

## Why profiles matter

Two things read profiles:

- **Join discovery** compares value domains across datasets to propose
  joins. With no `SNAPSHOT` profiles, there are no candidates.
- **The query optimiser** takes its row counts and keys from them. An
  unprofiled dataset reports a row count of zero. Calcite treats this as
  `Statistics.UNKNOWN`. Queries still return correct results, but the
  planner has no basis for choosing between plans.

So if join discovery finds nothing, or a query is unexpectedly slow, check
whether the datasets are profiled first.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| **Ready** but the **Profile** tab is empty | FREYJA was unreachable during the automatic run. The tab says why. Run it manually. |
| Profiling never finishes | FREYJA down. No operator call checks it. Check `GET /actuator/health` on the management port, `8082` by default (its `freyja` indicator probes the sidecar), or, as an owner, `GET /api/tenant/admin/system`. |
| Badge stuck on **Bootstrapping…** | The job event stream, not the job. Reload; the work is usually done in seconds. |
| **Failed** | The file did not parse. JSON whose root is neither object nor array is the usual cause. |
| Profiles ran but numeric columns have none | `varcharOnly` defaults to true. |

## Related

- [Bootstrapping and the schema graph](../how-it-works/bootstrapping-and-the-schema-graph.mdx): what gets written.
- [Run join discovery](./run-join-discovery.md): the main consumer of profiles.
