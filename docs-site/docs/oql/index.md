---
title: 'OQL — the Aran Query Language'
sidebar_label: 'Query language'
description: 'What OQL is, how it differs from SQL over the integrated views, and how the three OQL sections fit together.'
# Diátaxis mode: explanation
---

OQL is the language you use to query integrated classes. It looks like a
restricted form of SQL, with one difference: a join traverses a **named
relationship**, not a condition on columns.

```
SELECT IPaper.title, IPaper.year, Int_researchers.full_name
FROM IPaper -[hasAuthor]-> Int_researchers
WHERE Int_researchers.affiliation = 'UPC'
```

## How OQL differs from SQL

Integrated classes are views over sources, and the join keys between them are
already declared in the schema graph as join properties. In SQL you would write
that join by hand and need to know which columns to match. Those columns are
named with full property IRIs, which are hard to remember and can change.

`-[hasAuthor]->` names the relationship instead. The planner looks up the join
property, takes the two class IRIs and the two key columns from it, and builds
the join, so you do not restate what the model already knows. The query keeps
working if the key columns change.

OQL also has a smaller scope. It has no table aliases and no variables: `AS`
renames an output column and does nothing else. You refer to classes and
properties by their local names, which keeps queries short and keeps the
language small enough to check against the model.

## What it does not have

OQL is deliberately narrow. It has no subqueries, no `LIKE`, no `CASE`, no
`DISTINCT` inside an aggregate and no expressions in a projection. When you
need one of these, use [SQL mode](./sql-fallback.md) — plain DuckDB SQL over
the source tables or the `int_` views. `IN`, `BETWEEN`, `NOT` and
parenthesised conditions have no keyword either, but OQL writes each as plain
comparisons; see
[Not in the language](./syntax-reference.md#not-in-the-language).

SQL mode is the intended escape hatch, not a workaround. OQL covers the
queries the model can answer on its own terms, and DuckDB covers the rest.

## Pages in this section

| Page | Read it when |
| --- | --- |
| [Tutorial](./tutorial.md) | You have never written an OQL query. Builds up from a projection to a filtered join. |
| [Syntax reference](./syntax-reference.md) | You want to know exactly what the parser accepts. Written from the parser and the lowering stage, not from examples. |
| [Cookbook](./cookbook.md) | You have a shape of question in mind and want a worked pattern. |
| [Cheat sheet](./cheat-sheet.md) | You know the language and want one page to glance at. |
| [SQL mode](./sql-fallback.md) | OQL cannot express your query, or you need the raw views. |
| [Workbench](./workbench.md) | You call the query engine yourself, or want to know what each answer behind the workbench carries. |

## How a query runs

The parser turns the query string into an AST. A lowering stage
rewrites the AST into alias form. The planner builds a Calcite `RelNode` tree
over a schema, using the mapping catalog. A cost-based planner then optimises
the plan, using profile statistics. The engine converts the plan to DuckDB SQL
and runs it against the `int_` views. Results are capped at 1000 rows per page,
paged with the `offset` operator parameter.

[The query pipeline](../how-it-works/query-pipeline.mdx) gives the full account, including the other
operations the same `query-engine` operator serves, and which of them a client
can call.

## Where queries are written

You write queries in the **Query workbench**, at the `/oql` route. The **Schema** panel
beside the editor lists the integrated classes that exist, with their
estimated row counts. Read class names from there rather than guessing. An integrated class
takes its name from its **alignment label**. A class reached only through a
join is auto-named `Int_<sourceClass>`.

The same editor also runs plain SQL: switch the language toggle from **OQL** to
**SQL**. The **Schema** panel then lists the source tables a SQL statement can name.
See [SQL mode](./sql-fallback.md).

[The query workbench and the engine](./workbench.md) lists what each
query-engine answer behind the workbench carries: the catalog's types and
join tiers, a check that never runs the query, and a refused query's location.
