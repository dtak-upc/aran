---
title: 'Use Aran'
sidebar_label: 'Use Aran'
description: 'The six sections of Use Aran, in the order work happens: connect a source, derive and profile, align and version, query, publish data products, and people and projects.'
# Diátaxis mode: explanation
---

Use Aran has six sections. The first five follow your data through Aran, each
feeding the next. The sixth is about who may see and change it.

| | Section | What you get |
| --- | --- | --- |
| 1 | [Connect a source](./connect.md) | Files, relational databases, object storage, Iceberg catalogs and Singer taps registered as sources. |
| 2 | [Derive and profile](./derive-and-profile.md) | A schema, an editable SQL wrapper and column statistics for every source, generated from the data. |
| 3 | [Align and version](./align-and-version.md) | Join proposals backed by evidence, one integrated vocabulary stored as a graph, and a version history you can diff and roll back. |
| 4 | [Query](./query.md) | How a query over the integrated vocabulary is planned by Calcite and executed by DuckDB on snapshots or on the live source, and how to export the results. |
| 5 | [Publish data products](./serve.md) | Data products readable over JDBC, Iceberg REST and MCP, and query results over REST export and the Python SDK. |
| 6 | [People and projects](./manage-members.md) | Accounts, organisation roles, and who sees each project with which project role. |

The query language, OQL, has its own group, [Query language](../oql/index.md),
with a tutorial, the full syntax and the workbench.

Reading a source live instead of copying it is set up in the Connect a source section ([Query a database live](./query-a-database-live.md)) and explained in How it works ([Reading sources live](../how-it-works/federated-access.md)). [Connect your tools](../tools/index.md) covers reaching Aran from SQL clients, notebooks, agents and Iceberg engines.

Two features cut across the first five sections. [Denial constraints](./configure-denial-constraints.md)
attach a rule to an integrated class, and the query engine enforces it for every
source mapped into that class when you query the integrated schema. [Virtual data products](../how-it-works/virtual-data-products.md)
recompute on every read, so they always reflect the current constraints and sources.

Not every combination of source and stage is supported. The [status page](../reference/status.md)
lists what is verified, what is preview, and what is not supported.
