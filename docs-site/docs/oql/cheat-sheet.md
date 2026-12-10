---
title: 'OQL cheat sheet'
sidebar_label: 'Cheat sheet'
description: 'The whole language on one scrollable page.'
# Diátaxis mode: reference
---

The whole language, one page. Detail in the
[syntax reference](./syntax-reference.md).

## Shape

```
SELECT [DISTINCT] projections
[FROM   Class (-[rel]-> Class)*]
[WHERE  filters]
[GROUP BY Class.prop, …]
[HAVING predicates]
[ORDER BY key [ASC|DESC], …]
[LIMIT  n]
```

Clause order is fixed. `FROM` is optional for a single class.

## SELECT

```
SELECT *                              -- every column of every class in FROM (requires FROM)
SELECT IPaper.*                       -- every column of one class
SELECT IPaper.title                   -- one property
SELECT IPaper.title AS t              -- renamed
SELECT DISTINCT IPaper.year           -- de-duplicate the whole result
SELECT COUNT(*) FROM IPaper           -- row count (requires FROM)
SELECT COUNT(*) AS n FROM IPaper
SELECT AVG(IResearcher.hIndex)        -- COUNT | SUM | AVG | MIN | MAX
```

`SUM(*)`, `AVG(*)`, `MIN(*)`, `MAX(*)` → error. Only `COUNT` takes `*`.

`SELECT *` or `SELECT COUNT(*)` without `FROM` → error (no class to infer).

Across a join, the output columns of `SELECT *` are named after their
class: `IPaper_title`, `IResearcher_name` (a later column that would
repeat a name gets `_2`, `_3`, …).

## FROM

```
FROM IPaper                                              -- explicit single class
FROM IPaper -[hasAuthor]-> IResearcher                   -- one hop
FROM IPaper -[hasAuthor]-> IResearcher -[worksAt]-> IOrg -- multi-hop
FROM IPaper -[hasAuthor]-> IResearcher -[publishedIn]-> IVenue
                          -- branches: publishedIn joins IVenue to IPaper
```

Each step joins the new class to the class on the join property's other side,
which must be earlier in the path. A step may run a property backwards.

Rejected: `A -[p]-> A` (self-join), any path visiting a class twice (cyclic),
and a step whose other side is not earlier in the path.

Every class used in `SELECT`, `WHERE`, `GROUP BY`, `HAVING` or `ORDER BY` must be in the path.

## WHERE

```
WHERE IPaper.year > 2020
WHERE IPaper.year > 2020 AND IResearcher.country = 'Spain'
WHERE IPaper.year > 2020 OR IResearcher.hIndex >= 30
WHERE IPaper.venue IS NULL
WHERE IPaper.venue IS NOT NULL
```

- Operators: `=` `<>` `!=` `<` `<=` `>` `>=`
- `AND` binds tighter than `OR`
- **No parentheses.** `A AND B OR C` is `(A AND B) OR C`; write `A AND (B OR C)`
  as `A AND B OR A AND C`
- **No `NOT`.** Write the opposite comparison: `x <> 1`, `x IS NOT NULL`
- Left side is always `Class.prop`. Right side is always a literal

## GROUP BY / HAVING

```
GROUP BY IResearcher.affiliation
GROUP BY IResearcher.country, IResearcher.affiliation

HAVING COUNT(*) > 2
HAVING AVG(IResearcher.hIndex) >= 10
HAVING IResearcher.country = 'Spain'      -- on a group key
HAVING COUNT(*) > 2 AND MIN(IPaper.year) < 2020
```

`HAVING` takes `AND` only, not `OR`. An aggregate in `HAVING` must also be in `SELECT`, and a property in `HAVING` must be a `GROUP BY` key.

## ORDER BY / LIMIT

```
ORDER BY IPaper.year DESC
ORDER BY papers DESC             -- bare alias: any SELECT output, including an aggregate
ORDER BY IPaper.year, IPaper.title ASC
LIMIT 100
```

No `OFFSET`. Paging is the `offset` parameter on `run-oql`/`run`, at most
1000 rows per page. Each page re-runs the query: `ORDER BY` a unique key, or
pages can repeat or skip rows. An `ORDER BY` key must be a column of the result.

## Literals

```
'text'          'O''Neill'          -- single quotes, doubled to escape
42              3.14                -- numbers
TRUE  FALSE                         -- case-insensitive; NULL only in IS [NOT] NULL
year > -1                           -- negatives only right after an operator
```

## Lexical

| | |
| --- | --- |
| Keywords | Case-insensitive, and keywords only where the grammar expects one (`Order.count` is a class and a property) |
| Identifiers | `[A-Za-z_][A-Za-z0-9_]*`, or double-quoted: `"first-name"`, `"price.usd"` (`""` escapes a quote) |
| Semicolons | Ignored anywhere |
| Whitespace | Insignificant, newlines included |

Keywords: `select from where and or as limit group order by having asc desc
distinct is not null true false count sum avg min max`. `x = NULL` is refused —
write `x IS NULL`.

## Not in OQL → use [SQL mode](./sql-fallback.md)

`COUNT(DISTINCT x)` · `CASE` · `LIKE` · subqueries · CTEs ·
arithmetic or functions in a projection · `OR` in
`HAVING` · self-joins · cyclic paths · property-to-property comparison ·
`UNION`/`INTERSECT`/`EXCEPT`

`IN` is one comparison per value joined by `OR`; `BETWEEN` is two comparisons;
`OFFSET` is the `offset` parameter, not a keyword. A refused SQL habit's message
ends with a hint that says what to write instead.

## Gotchas

| | |
| --- | --- |
| Class names | Come from the **alignment label**. Join-only classes are named `Int_<sourceClass>`. Read them from the workbench's **Schema** panel. |
| Row counts | A joined, unioned view has one row per pair — `COUNT(*)` counts pairs, not entities |
| Null columns | Normal in a union: a column only one source has is null for the others |
| Result cap | 1000 rows per page. `POST /api/query/export` returns the full result (it runs `materialize-oql`) |
| SQL columns | In raw SQL, `int_` columns are **full property IRIs** and need double quotes |
| Check without running | `check-oql` resolves names and types but never runs or optimises the query — see [Workbench](./workbench.md#checking-a-query-without-running-it) |
| Where an error is | A refused query's `data` carries `line`/`column`, or the `token` and its `alternatives` — see [Workbench](./workbench.md#when-a-query-is-refused) |
