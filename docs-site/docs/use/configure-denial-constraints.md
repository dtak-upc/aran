---
title: 'Configure denial constraints'
sidebar_label: 'Configure denial constraints'
description: 'Declare the predicates a dataset''s rows must satisfy and see what the constraint-discovery operator infers.'
# Diátaxis mode: how-to
---

A denial constraint is a predicate that rows must satisfy. Once you enforce
it, Aran excludes rows that fail it from the integrated view. Use this page to
write a constraint, enforce it, check what it excluded, and see what the
constraint search can and cannot find.

## Write one by hand

1. Open the dataset.
2. Go to the **Constraints** tab.
3. Pick the class in the class selector. It lists the integrated classes this
   dataset feeds, so it is empty until the dataset is enrolled and a schema
   is promoted.
4. Type the predicate and click **Add**. Refer to the class's own columns by
   their **local names**; the tab lists them under the input.
5. Tick **enforced** on the new row. A constraint starts unenforced and
   filters nothing until you do.

For the classes of the
[walkthrough](../start-here/walkthrough.md), on **IPaper**:

```
year >= 1990
year <= 2030
authorId IS NOT NULL
```

and on **Int_researchers**:

```
h_index >= 0
authorId IS NOT NULL
```

A column takes the integrated property's name, not the source column's:
`authorId` is the label the walkthrough gives ACM's `author_id`, so
`author_id` is not a column of either class.

Each constraint is a boolean SQL expression over that class's columns. Aran
combines the enforced ones with `AND`.

Over the API, with a `FULL` token:

```http
POST /api/projects/{projectId}/model/constraints
{ "classIri": "<integrated class IRI>", "expression": "year >= 1990" }

PATCH /api/projects/{projectId}/model/constraints/{constraintId}
{ "enforced": true }
```

The `POST` runs the validation below and refuses an expression that fails it.
`DELETE` on the same path removes a constraint.

A new constraint is not enforced. Ticking its **enforced** box asks first:
the confirmation counts, over the class as the active schema serves it now,
the rows that break the rule and the rows it cannot decide because of a NULL.
Both kinds are set aside in the quarantine view. When no row would remain, the confirmation turns
red and says that every query over the class would answer nothing. The
count runs `constraint-impact` with the other enforced rules of the class
applied and this one left out — over the API, pass the stored rule's
`constraintId` beside `classIri` and `expression`.

## How saving validates

Saving a constraint validates it first, and a failure answers `400` with the
reason. The check is internal to Aran; there is no separate call for it.

The check does not read your data. It builds a throwaway in-memory
view with the class's columns as NULL literals, and plans the predicate over
it in exactly the form and place the views use: in brackets, inside a view
body, with its column names rewritten as enforcement rewrites them. That
catches malformed syntax, unknown column names, text that is only valid
outside brackets, such as a trailing `ORDER BY`, `LIMIT` or `OFFSET`, and SQL
that DuckDB accepts in a query but not in a view. It catches nothing about types:
`year > 'abc'` on a numeric column validates cleanly at this point.

If the class is not in the active catalog, only the security screen below
runs, so an expression with an unknown column can still be saved. It cannot
be enforced until its class is promoted.

## How enforcing checks again

Ticking **enforced** checks the rule again before anything changes, and a
failure answers `400` with a sentence that names the rule and gives the
engine's reason. The rule stays unenforced.

1. The class must be in the active schema version. If it is not, the answer
   says to promote a schema version that includes the class first: a rule
   cannot be checked against a class that is not being served.
2. The save-time validation runs again, against the class as it is served
   now. A rule saved before its class was promoted is checked here for the
   first time.
3. The rule runs once over every row the class's sources give, including
   rows its other enforced rules set aside: the quarantine view `q_<class>`
   reads those rows with every rule. A rule that fails on a real row, such as
   a cast that one value cannot take, is refused here instead of breaking
   every query on the class.

On a class read live from its source, step 3 is one query on the source.

Un-ticking **enforced** is never checked and always succeeds.

## What an expression may contain

Aran screens constraints before it accepts them. The screen is a security
boundary:

| Rejected | Message |
| --- | --- |
| An empty expression | *Constraint expression is empty.* |
| `;`, `--`, or `/*` | *Constraint may not contain ';', '--' or '/\*'.* |
| Any forbidden construct | *Forbidden construct — `<reason>`. A constraint may only reference the class's own columns.* |
| A subquery: `SELECT` outside quotes, or a bracket that opens with `FROM`, `VALUES`, `TABLE`, `WITH`, `PIVOT`, `PIVOT_WIDER`, `PIVOT_LONGER`, `UNPIVOT`, `SUMMARIZE`, `DESCRIBE`, `DESC` or `SHOW` (`VALUES` only before its row list's bracket, so a column called `values` is allowed) | *Forbidden construct — a subquery. A constraint may only reference the class's own columns.* |
| `//` outside quotes | *Constraint may not use '//': the planner reads it as a comment, the engine as integer division.* |

The forbidden-construct screen is [the same one wrapper SQL
gets](./write-wrapper-sql.md#what-is-allowed): the function families
`READ_*`, `*_SCAN`, `SCAN_*`, `DUCKDB_*`, `MYSQL_*` and `POSTGRES_*`, the
named functions listed there, the reserved and catalogue names, a string
literal used as a table reference, and a function call used as a table
reference. It also refuses text it could read differently from DuckDB, such
as a `$` outside quotes, two string literals in a row, or brackets that do
not balance; the wrapper page lists each case.

A constraint becomes part of a view body, so a well-formed predicate can read
things it must not:

```sql
name <> (SELECT col FROM read_csv_auto('/etc/passwd') LIMIT 1)
```

That SQL is valid and EXPLAINs cleanly. With a `postgres_scan` pointed at
Aran's own database, it leaks other tenants' rows one predicate at a time.
Only the function screen rejects it, not the punctuation check.

A constraint may therefore reference **its own class's columns and nothing else**.
A subquery is refused even when it reads nothing outside the class: it
passes a check over an empty view and can then fail on real rows. One side
effect: `trim(FROM x)` is refused as well; write `trim(x)`.

## Ask Aran to look for constraints

Aran can search a class's rows for a rule that already holds.

1. Open the dataset's **Constraints** tab.
2. Pick the class.
3. Click **Discover constraints**.

Aran runs the search as a job over the rows the class's **wrapper**
produces and samples at most 10 000 rows. It reports what it found and keeps
that sentence on screen.

:::warning[The search adds no constraints today]
The search states its findings over a **pair** of rows, and a constraint here is a
rule about **one** row, so Aran reports the finding in a sentence and stores
nothing. A candidate that the search did store would be listed with a
**discovered** mark and its **enforced** box disabled: a discovered candidate
cannot be enforced. To use what the search found, write the single-row rule by
hand. Read
[Denial constraints in
practice](../how-it-works/denial-constraints.md#why-the-result-can-be-zero)
before you run it, so the result does not read as a failure.
:::

Over the API, start the same search as the tab, for one enrolled class:

```http
POST /api/projects/{projectId}/model/constraints/discover
{ "datasetId": "<uuid>", "classIri": "<integrated class IRI>" }
```

It answers `202` with a job id, and runs over the class's wrapper output in
the active schema with the tab's 10 000-row limit. The finished job's result
carries the counts and the sentence the tab shows.

Discovery materialises every sampled row in memory and its sampler is
quadratic in the row count, which is why the limit is fixed. A class with
fewer than two rows returns a clean zero: the search needs a distinct pair of
rows to state anything.

What comes back is a statement about a **pair** of rows, in the search
engine's own notation. Aran never enforces one, so read it as evidence and
write the single-row rule yourself.

## Where they are enforced

A constraint belongs to an integrated **class**. Every source feeding that
class is filtered by it. You cannot give two sources of one class different
constraints.

Aran applies the same predicate twice: once inside each union member, the
`u_` views, and once above the union, in `int_`.

The second application looks redundant, since selection distributes over
union and both give the same rows. But the planner may read the named members
directly, without touching `int_`. If the predicate lived only above the union, such a plan
would silently stop enforcing it and start returning quarantined rows.

For the same reason, an enforced constraint stops the planner expanding the
class's wrapper, whatever its badge says: an expanded plan would read past
the `u_` view that carries the filter. Enforcing a constraint therefore costs
performance on an
[Optimizable wrapper](../how-it-works/wrapper-optimisation.md#optimizable-is-a-verdict-not-a-promise).

:::warning[Constrain a column that every source of the class has]
A source that does not map a column contributes NULL in it. A predicate over
that column is then UNKNOWN for every one of that source's rows, so all of
them leave the class for the quarantine view. See [Denial
constraints in
practice](../how-it-works/denial-constraints.md#null-fails-the-test).
:::

## See what a constraint excluded

The quarantine view `q_<class>` holds exactly the excluded rows:

```sql
SELECT * FROM q_IPaper LIMIT 100;
```

Run it through [SQL mode](../oql/sql-fallback.md). Use `explain` on the
`query-engine` operator to get the exact view names. Two caveats:

- `q_<class>` exists only while the class has at least one enforced
  constraint.
- A row whose compared value is NULL is in `q_<class>` too. Every row of the
  class is in exactly one of `int_` and `q_<class>`.

## When a change takes effect

On the next query. Aran reads a class's enforced constraints each time it
answers one, so enforcing or un-enforcing takes effect immediately, with no
recompile.

The class must already be in the active schema. The engine forwards only
constraints whose class is in the active catalog, and silently skips a
constraint on a class that is not there (never promoted, or since retired).

The planner's use of a constraint as evidence is best effort: a constraint
it cannot parse is dropped from its reasoning
with a WARN while the views still enforce it. So `explain` output may not
reflect a constraint that is nonetheless filtering rows.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| *Forbidden construct — … A constraint may only reference the class's own columns.* | The expression uses a screened function or table reference. Reference only your own columns. |
| *Constraint may not contain ';', '--' or '/\*'* | The expression contains one of those character sequences. |
| *Constraint may not use '//'* | Write integer division as `floor(a / b)` or with a cast. |
| Validation passes, rows still appear | The constraint is not ticked **enforced**. Or the literal does not match the column's type; validation checks no types. |
| *The rule '…' cannot be enforced yet: its class is not in the active schema version* | Promote a schema version that includes the class, then tick **enforced** again. |
| *The rule '…' cannot be enforced: Conversion Error: …* | The rule fails on at least one real row of the class. Fix the rule, for example with `TRY_CAST`, and enforce it again. |
| The search never finishes | A direct API call without `limit` reads all rows. Set one. |
| The search reports nothing | Either the data holds no rule, or `aprox` is too strict. Loosen it. |
| More rows left the class than expected | A constraint is stricter than intended, or it removed rows holding NULL. Read `q_<class>`, and see [Denial constraints in practice](../how-it-works/denial-constraints.md#null-fails-the-test). |
| The **enforced** box is disabled | The constraint came from the search, or its class is no longer in the active schema. Both are explained beside the row. |

## Related

- [Denial constraints in practice](../how-it-works/denial-constraints.md): what the search finds, and what an enforced constraint does to rows.
- [Core concepts](../start-here/core-concepts.md#views-src_-w_-u_-int_): the view layers.
- [Write wrapper SQL](./write-wrapper-sql.md): the same forbidden-construct screen.
