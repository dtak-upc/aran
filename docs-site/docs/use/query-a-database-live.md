---
title: 'Query a database live'
sidebar_label: 'Query a database live'
description: 'Serve a PostgreSQL, MySQL or MariaDB table from the live database instead of a snapshot, so every query reads the current rows.'
# Diátaxis mode: how-to
---

Aran normally copies a source into its own lake and queries the copy. A
**federated** repository is served the other way: every query reads the live
database. There is no snapshot, and no refresh to run.

Use this when the rows change often and staleness costs you more than query
latency does. A [Singer tap](../reference/source-kinds/singer-taps.md) is the opposite
trade: it snapshots by construction and cannot be read live.

:::note[PostgreSQL, MySQL and MariaDB]
The steps use PostgreSQL. MySQL and MariaDB follow the same path: bootstrapping
loads the vendor's JDBC driver, downloaded on first use. Each query attaches
the database read-only, for all three engines. See
[Federated repositories](../reference/source-kinds/relational-databases.md#federated-repositories).
:::

## Actions to avoid

Two nearby actions do something else, and the repository flag affects more
than the dataset you are creating.

- The dataset list's bootstrap action refuses a dataset with no snapshot, and
  a federated dataset never has one. Use the **Alignments** view instead.
- The add sheet's **Import tables** **copies** the table into the lake, which
  is the opposite of what this guide does.
- **Federated Execution** applies to every dataset in the repository. A
  table you imported earlier is then read live as well. Its lake copy serves
  a query only when the dataset has an interval refresh and the copy is fresh
  enough for the planner to choose it. Set the flag before you register
  datasets under the repository.

## Steps

1. **Mark the repository federated.**
   Open **Repositories**, register or edit a PostgreSQL, MySQL or MariaDB
   repository, and tick **Federated Execution**. The checkbox appears only for
   those three engines. For PostgreSQL, fill in **Schema** if the table is
   not in `public`; a blank schema reads `public`.

2. **Register the tables to read live.**
   Click **Datasets → Add datasets**, or the **+** on the repository's row
   in **Repositories** (its tooltip reads **Add datasets from** and the
   repository's name), and pick the project and this repository. Choose
   **Read live**. The sheet says what it costs before you commit: nothing is
   copied, and every query runs against the database as it happens. Tick the
   tables, then submit.

   Each dataset's identifier is the table's name: Aran reads the table of that
   name, and queries scan it, so the identifier never changes. Give it a
   display label if you want it to read differently in lists.

3. **Let it bootstrap.**
   Saving starts the bootstrap as a job, the way an upload does: the row shows
   **Bootstrapping…** and turns **Ready** on its own. Aran connects to the
   database, reads the table's columns from the catalog, and writes a source
   schema. It reads no rows.

   If the schema was not read (the bootstrap failed), open **Alignments**,
   select the project, choose the dataset on either side, and click **Read
   schema from source**. To see whether the live table's shape has changed
   since, click **Check for schema changes** at the top of the dataset's page.

4. **Align, compile, and promote as usual.**
   Follow [Align and integrate
   schemas](./align-and-integrate-schemas.md). Nothing about alignment,
   compiling, or promotion differs for a federated source.

## Confirm it is live

Query the class, insert a row straight into the source database, and
run the same query again, with no refresh and no re-bootstrap:

```
SELECT Int_venue.name, Int_venue.capacity
FROM Int_venue
```

The new row appears. Nothing in the lake could have served it, because this
dataset has no snapshot.

Open the **Plan** tab to see the same fact in the plan. Each scan carries
an access chip. A federated source reads `FEDERATED`. A class whose sources
disagree shows each source's own chip.

## What still works, and what does not

| Feature | On a federated dataset |
| --- | --- |
| OQL queries, joins, aggregates | Yes. |
| Enforced denial constraints | Yes. Aran applies them over the live scan, exactly as over a snapshot. |
| [Virtual data products](../how-it-works/virtual-data-products.md) | Yes. A virtual product over a federated class serves live rows. |
| Schema-drift checks | Yes. Aran asks the live database for the table's current shape. |
| Column profiles from FREYJA | Yes, at compile time, while the class's wrapper is Opaque. FREYJA runs its profiling queries over the same live read that queries use. Only the aggregates come back, and nothing is copied into the lake. |
| **Run profiling** on the dataset's **Profile** tab | **No.** It profiles a snapshot, and there is none: the tab says there is no stored copy to profile. |
| The **Wrapper** tab's **Validate & Preview** | **No.** Preview downloads a snapshot. For a dataset with no snapshot the button reads **Validate**: it runs the save's checks against the source and shows no rows. |
| Constraint discovery | **No.** It reads a snapshot too. |

While a federated class's wrapper is
[Opaque](../how-it-works/wrapper-optimisation.md), the planner costs it off
those profiles. They are exact for the whole table as of the last compile,
and they age as the table changes. For that reason Aran never treats them
as proof that a column is unique, which is the proof join removal needs.

Once a full rebuild verifies the wrapper as Optimizable, profiling stops.
That is the usual outcome for a plain table. From then on the class costs
off the database's own catalog statistics, which are approximations. Aran
harvests those from PostgreSQL only, so a MySQL or MariaDB class then has no
statistics at all. When a profiling pass fails or FREYJA is not running, an
Opaque class keeps the profiles of the last pass that succeeded; only a class
that has never been profiled falls back to catalog statistics. See
[Referential evidence and join removal](../how-it-works/referential-evidence.md).

:::note[What profiling costs the database]
While the wrapper is Opaque, every compile runs one full profiling pass
against the source table. FREYJA connects to the database itself, with the
repository's credentials, which Aran passes to it for that pass. FREYJA's
host therefore needs network access to the database, as the backend's does.
:::

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| *Dataset has no snapshot — upload data before bootstrapping* | The repository is not marked federated, or its engine has no live scanner. |
| *could not load the `<ENGINE>` JDBC driver: …* | The backend could not download or verify the vendor driver. The detail gives the reason. See [Driver resolution](../how-it-works/driver-resolution.md). |
| *the `<ENGINE>` driver did not accept the connection URL* | The host, port or database in the repository do not form a URL that engine's driver accepts. Check the repository fields. |
| *Cannot bootstrap: dataset has no bound snapshot* | You used the dataset list's action. Use **Read schema from source** on the **Alignments** page. |
| The **Plan** tab marks the scan **Snapshot** (`MATERIALIZED`) | The repository is not marked federated, or its engine has no live scanner, or the repository is object storage and this dataset has a lake copy. Aran then serves the dataset from its lake copy. |
| *Federated wrapper-output profiling failed for class …* in the backend log | FREYJA could not run its profiling pass against the database. Check that FREYJA's host can reach the database. Queries are unaffected: the class keeps the profiles of its last successful pass, or, if it has none, falls back to catalog statistics or to none. |
| The **Plan** tab shows a snapshot read expression | A display defect of the **Plan** tab only. The executed query uses the live scan. |

## Related

- [Relational databases](../reference/source-kinds/relational-databases.md): every field, and which engines federate.
- [Referential evidence and join removal](../how-it-works/referential-evidence.md): what Aran harvests from the same database.
- [The query pipeline](../how-it-works/query-pipeline.mdx): where the live scan replaces the snapshot read.
