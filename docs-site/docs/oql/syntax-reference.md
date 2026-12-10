---
title: 'OQL syntax reference'
sidebar_label: 'Syntax reference'
description: 'The full accepted grammar: SELECT, FROM with path joins, WHERE, GROUP BY, HAVING, ORDER BY, LIMIT, and the supported aggregates.'
# Diátaxis mode: reference
---

This page lists everything the OQL parser and lowering stage accept. It is
written from their code, not from example queries, so anything not listed here
is not accepted. Use it when a query fails to parse or when you need an exact
rule. For a first query, start with the [tutorial](./tutorial.md).

## Grammar

```
query      := SELECT [DISTINCT] projList
              [FROM pathExpr]
              [WHERE conj]
              [GROUP BY groupList]
              [HAVING havingConj]
              [ORDER BY orderList]
              [LIMIT integer]

projList   := projItem (',' projItem)*
projItem   := '*'
            | ClassName '.' '*'
            | ClassName '.' ident [AS alias]
            | COUNT '(' '*' ')' [AS alias]
            | aggFn '(' ClassName '.' ident ')' [AS alias]
aggFn      := COUNT | SUM | AVG | MIN | MAX

pathExpr   := ClassName ('-[' ident ']->' ClassName)*

conj       := andGroup (OR andGroup)*
andGroup   := filter (AND filter)*
filter     := ClassName '.' ident op literal
            | ClassName '.' ident IS [NOT] NULL
op         := '=' | '<>' | '!=' | '<' | '<=' | '>' | '>='

groupList  := ClassName '.' ident (',' ClassName '.' ident)*

havingConj := havingPred (AND havingPred)*
havingPred := COUNT '(' '*' ')' op literal
            | aggFn '(' ClassName '.' ident ')' op literal
            | ClassName '.' ident op literal

orderList  := orderKey (',' orderKey)*
orderKey   := (ClassName '.' ident | alias) [ASC | DESC]

literal    := string | number | TRUE | FALSE
ident      := word | '"' chars '"'        -- also ClassName and alias
```

## Clauses

### SELECT

Required. `DISTINCT` may follow it, applying to the whole result.

| Form | Meaning |
| --- | --- |
| `*` | Every column of every class in the `FROM` path |
| `Class.*` | Every column of that class |
| `Class.prop` | One property |
| `Class.prop AS alias` | One property, renamed |
| `COUNT(*)` | Row count |
| `COUNT(Class.prop)`, `SUM(…)`, `AVG(…)`, `MIN(…)`, `MAX(…)` | Aggregate over a property |

The parser rejects `SUM(*)`, `AVG(*)`, `MIN(*)` and `MAX(*)` with an
explicit error. Only `COUNT` takes `*`.

Two projected columns that would carry the same name keep both: the second
gets a digit (`SELECT IPaper.name, IResearcher.name` returns `name` and
`name0`). Give them `AS` aliases to choose the names.

An aggregate without `GROUP BY` is a grand total: `SELECT AVG(IPaper.year)
FROM IPaper` answers one row over the whole result. Once any column is
aggregated, every other `SELECT` column must be a `GROUP BY` key. A column
that is neither aggregated nor grouped is refused, with or without
`GROUP BY`, rather than dropped from the result.

An alias, like a class or property name, may be spelled like a keyword:
`AS count` parses. See [Lexical rules](#lexical-rules).

`SELECT *` requires a `FROM`. Without one there is no class reference to
infer the class from, and the query fails with *SELECT list has no class
reference — cannot infer primary class*.

Across a join, `SELECT *` (and `Class.*`) names each output column after the
class it came from: `IPaper_title`, `IResearcher_name` — the class as the query
wrote it, an underscore, the property's local name. Over a single class, `SELECT *`
and `Class.*` name each column by its property's local name (`title`): the
same name `SELECT IPaper.title` gives that column. A data product built from
the query records these names as its columns.

A star beside a named projection keeps every column apart, and the name you
wrote wins. A star column whose name a named projection or an `AS` alias
already uses, or an earlier star column already has, gets `_2`, `_3`, …,
wherever the star sits. `SELECT IPaper.title, IPaper.*` and `SELECT IPaper.*,
IPaper.title` both return a column `title` for the named projection and
`title_2` for the star's copy. A star beside an aggregate is refused.

Two columns of one star can spell the same name: class `A` with a property
`b_c`, beside class `A_b` with a property `c`, would both come out `A_b_c`.
The first keeps the name and each later one gets `_2`, `_3`, … — the first
free suffix, in the order the columns are projected — so `SELECT * FROM A
-[j]-> A_b` returns `A_b_c`, `A_k`, `A_b_c_2`. `ORDER BY A_b.c` sorts the column
that property belongs to, whatever it was named.

### FROM

Optional. Without it, OQL infers the class from the projections, which keeps a
single-class query short:

```
SELECT IPaper.title
LIMIT 10
```

With it, each `-[property]->` step is one join:

```
FROM IPaper -[hasAuthor]-> IResearcher -[worksAt]-> IInstitution
```

The name in brackets is a **join property** from the schema graph. The planner
takes both classes and both key columns from it. You never write the join
condition.

Multi-hop paths are supported. Tests cover them to three hops.

**Each step joins the new class to the class on the join property's other
side.** That class must already be in the path. It is usually the class just
before the arrow, but it can be any earlier class. So a path can branch:

```
FROM IPaper -[hasAuthor]-> IResearcher -[publishedIn]-> IVenue
```

Here `publishedIn` joins `IPaper` and `IVenue`. The planner joins `IVenue`
to `IPaper`, not to `IResearcher`, because that is what `publishedIn`
connects. A step can also run a join property backwards:
`FROM IResearcher -[hasAuthor]-> IPaper` is the same join as
`FROM IPaper -[hasAuthor]-> IResearcher`.

When the class on the other side is not earlier in the path, the planner
refuses the step. It does not guess which class you meant.

**The lowering stage rejects two shapes:**

| Rejected | Error |
| --- | --- |
| `A -[p]-> A` | *self-join is not supported* |
| A path that visits the same class twice | *cyclic joins are not supported* |

Both fail because a class is its own alias key, and a repeat would silently
overwrite the earlier hop.

Every class referenced in `SELECT`, `WHERE`, `GROUP BY`, `HAVING`, or
`ORDER BY` must appear in the `FROM` path. If it does not, the error names
the classes that are in scope.

### WHERE

Optional. A conjunction of comparisons, with `OR` between `AND` groups. **`AND`
binds tighter than `OR`**, as in SQL.

```
WHERE IPaper.year > 2020 AND IResearcher.country = 'Spain'
   OR IResearcher.hIndex >= 30
```

reads as `(year > 2020 AND country = 'Spain') OR (hIndex >= 30)`.

There is **no parenthesised grouping**, and none is needed: repeat a shared
condition in each alternative, so `A AND (B OR C)` is `A AND B OR A AND C`.
There is no `NOT` either; write the opposite comparison, so `NOT x = 1` is
`x <> 1`, and `NOT x IS NULL` is `x IS NOT NULL`.

Comparison operators: `=`, `<>`, `!=`, `<`, `<=`, `>`, `>=`. Both `<>` and `!=`
mean not-equal.

Null tests: `Class.prop IS NULL` and `Class.prop IS NOT NULL`. A comparison
with `NULL` (`= NULL`, `<> NULL`, `> NULL`) is never true, so it is refused
at parse time with a pointer to `IS [NOT] NULL` rather than returning an empty
result.

The left side is always `Class.prop`. A comparison between two properties, or a
literal on the left, does not parse.

### GROUP BY

Optional. A list of `Class.prop` keys. Aliases, positions and expressions are
not accepted.

A grouped query returns its `SELECT` list: the columns in the order you wrote
them, each under its `AS` alias. Without one, a key is named by its property's
local name (`affiliation`) and an aggregate by its function (`SUM`, and
`COUNT(*)` for a row count), so give an aggregate an alias. A key you group by
but do not select still forms the groups, and is not a column of the result.

### HAVING

Optional. `HAVING` joins its predicates with `AND` only. **`HAVING` does not
accept `OR`**, even though `WHERE` does.

The predicate forms are:

```
HAVING COUNT(*) > 2                  -- on an aggregate
HAVING AVG(IResearcher.hIndex) >= 10 -- on an aggregate over a property
HAVING IResearcher.country = 'Spain' -- on a group-by key
```

An aggregate in `HAVING` must also appear in the `SELECT` list, and a property
in `HAVING` must be a `GROUP BY` key. The planner refuses anything else, with
the errors listed under [Errors](#errors). The group-key form filters the same
rows as a `WHERE` on that key would.

`HAVING` has no null test: `IS NULL` does not parse there, and a comparison
with `NULL` is refused as in `WHERE`.

### ORDER BY

Optional. Each key is either `Class.prop` or a **bare alias**, with optional `ASC`
(the default) or `DESC`. Every key must name a column of the result: a
property the `SELECT` list projects, or an aggregate. A `GROUP BY` key the
query does not select is not a column of the result, so it cannot be a sort
key.

`Class.prop` names the projected column of that class and property, whatever
the result calls it. `SELECT IPaper.title AS t … ORDER BY IPaper.title` sorts
by the column `t`.

A bare alias names any `SELECT` output by the name the result shows: an `AS`
alias, the local name of a projected property, or the name a star gave a column
(`title` over one class, `IResearcher_name` across a join). It is how you sort
by an aggregate, because an aggregate's output column belongs to no class:

```
SELECT IResearcher.affiliation, COUNT(*) AS papers
FROM IPaper -[hasAuthor]-> IResearcher
GROUP BY IResearcher.affiliation
ORDER BY papers DESC
```

A bare name that two different columns carry is refused. `SELECT IPaper.name,
IResearcher.name … ORDER BY name` could mean either column, so write the key
as `Class.prop` or give the columns different `AS` names.

Over a star, `Class.prop` also works (`ORDER BY IResearcher.name`): it finds
the star's column whatever it was named.

### LIMIT

Optional. A single integer literal. There is **no `OFFSET` keyword**. Paging
is the `offset` parameter on the `run-oql` and `run` operations (default
`"0"`). A page holds at most 1000 rows. `run` always uses that page size, and
`run-oql` takes a `limit` parameter from 1 to 1000 (default 1000) for a smaller
page. The workbench's pager uses the `offset` parameter.

Each page runs the query again. Without an `ORDER BY` on a unique key, two
runs can order rows differently, so a page can repeat or skip rows of
another page. `ORDER BY` a unique key, or export the full result; see
[the row cap and paging](../how-it-works/query-pipeline.mdx#the-row-cap-and-paging).

## Lexical rules

| Element | Rule |
| --- | --- |
| Keywords | Case-insensitive. `select`, `SELECT`, and `Select` are the same. A word is a keyword only where the grammar expects one, so a class called `Order` or a property called `count` is written bare. |
| Identifiers | A letter or `_`, then letters, digits, or `_`. Matched against catalog names, case-sensitively. |
| Quoted identifiers | Double quotes, for a local name outside that alphabet: `IPaper."first-name"`, `IPaper."price.usd"`, `IPaper."2024_total"`. Embed a quote by doubling it. A quoted word is never a keyword. |
| Strings | Single quotes only. Embed a quote by doubling it: `'O''Neill'`. Unterminated strings are a parse error. SQL forms like `E'…'`, `U&'…'`, and `$$…$$` are not OQL. |
| Numbers | Digits with an optional `.`. |
| Negative numbers | Only directly after a comparison operator: `year > -1` works. A leading minus elsewhere lexes as the start of a path arrow. |
| Booleans and null | `TRUE`, `FALSE`, case-insensitive. `NULL` appears only in `IS [NOT] NULL`. |
| Semicolons | The parser skips them wherever they appear. A trailing `;` is harmless. |
| Whitespace | Insignificant, including newlines. |

Keywords: `select`, `from`, `where`, `and`, `or`, `as`, `limit`, `group`,
`order`, `by`, `having`, `asc`, `desc`, `distinct`, `is`, `not`, `null`, `true`,
`false`, `count`, `sum`, `avg`, `min`, `max`. None is reserved as a name. Two
positions decide by looking ahead: `COUNT`, `SUM`, `AVG`, `MIN` and `MAX` are
aggregates only when `(` follows (`count.x` is a class called `count`), and
`DISTINCT` is the keyword unless `.` follows.

## Plan shapes

The planner builds these shapes, applying the stages in the order shown:

| Query kind | Shape |
| --- | --- |
| Non-aggregate | Scan → [Join] → [Filter] → Project → [Distinct] → [Sort] → [Limit] |
| Aggregate | Scan → [Join] → [Filter] → Aggregate → [HavingFilter] → [Sort] → [Limit] |

The cost-based optimiser can reorder this tree afterwards, for example by
pushing a filter below a join.

## Not in the language

Reach for [SQL mode](./sql-fallback.md) for any of these:

- Subqueries, in any position
- `LIKE`, `EXISTS`
- `CASE` expressions
- `COUNT(DISTINCT x)`: statement-level `DISTINCT` exists; distinct *inside* an aggregate does not
- Arithmetic or function calls in a projection (`ROUND(...)`, `a + b`)
- `OR` inside `HAVING`
- Self-joins and cyclic paths
- Comparing two properties to each other
- `UNION`, `INTERSECT`, `EXCEPT` between queries (the union *within* an
  integrated class is automatic and needs no syntax)

These have an OQL form of their own:

| SQL | OQL |
| --- | --- |
| `JOIN … ON …` | A path step through a join property: `FROM IPaper -[hasAuthor]-> IResearcher` |
| A table alias, `FROM IPaper p` | The class name itself: `IPaper.title` |
| `A AND (B OR C)` | The shared condition repeated in each alternative: `A AND B OR A AND C` |
| `NOT x = 1` | The opposite comparison: `x <> 1`, or `x IS NOT NULL` for `NOT x IS NULL` |
| `x IN (1, 2)` | One comparison per value joined by `OR`: `x = 1 OR x = 2`, repeating any other condition in each alternative, because `AND` binds tighter |
| `x BETWEEN 1 AND 2` | Two comparisons: `x >= 1 AND x <= 2` |
| `OFFSET` | `LIMIT` alone, and the `offset` parameter (see [LIMIT](#limit)) |
| `x IS TRUE` | `x = TRUE` |
| `DATE '2020-01-01'` | `'2020-01-01'`, which [converts to the column's type](../how-it-works/typed-columns-and-costing.md#literals-convert-too) |

A query refused for one of these habits, or for a column written without its
class, gets a hint: its message ends with one sentence that names the habit
and says what OQL writes instead, or that only SQL mode has it. The
workbench shows the hint on its own line, and offers **Open a SQL tab** when
it points at SQL mode. See
[When a query is refused](./workbench.md#when-a-query-is-refused).

## Errors

Parse and lowering errors. A parse error that is a habit from SQL ends with a
hint after the message below (see [Not in the language](#not-in-the-language)):

| Message | Cause |
| --- | --- |
| *Expected 'SELECT' at position 0* | The query does not start with `SELECT`. |
| *Unexpected character 'x' at position n* | A character the lexer does not recognise. |
| *Unterminated string at position n* | A `'` with no closing quote. |
| *Unterminated quoted identifier at position n* / *Empty quoted identifier at position n* | A `"` with no closing quote, or `""` with nothing inside. |
| *Expected a class name at position n, got …* | A position that needs a name holds something else, such as a number, an operator or the end of the query. The same form names a property, join property or alias. |
| *'= NULL' at position n is never true …* | A comparison with `NULL`. The message says which of `IS NULL` / `IS NOT NULL` to write. |
| *Unknown operator '=>' at position n* | An operator the lexer tokenised but the grammar does not have. |
| *Only COUNT(\*) is allowed* | `SUM(*)` or similar. |
| *Expected literal at position n* | The right side of a comparison is not a literal. A double-quoted value is an identifier, so the message suggests single quotes. |
| *LIMIT must be an integer* | A non-integer after `LIMIT`. |
| *Expected BY after GROUP* / *Expected BY after ORDER* | `GROUP` or `ORDER` without `BY`. |
| *Expected NULL after IS* | `IS` or `IS NOT` followed by anything but `NULL`. |
| *self-join is not supported* | A path step whose two ends are the same class. |
| *cyclic joins are not supported* | A path visiting a class twice. |
| *class 'X' referenced in SELECT is not in FROM* | With the in-scope classes listed. The same form exists for `WHERE`, `GROUP BY` and `HAVING`; `ORDER BY` says *class 'X' in ORDER BY is not in FROM*. |
| *SELECT list has no class reference — cannot infer primary class* | No `FROM`, and no projection names a class, for example a bare `SELECT *` or `SELECT COUNT(*)`. |

Planner errors mean the query parsed but does not resolve against the model:

| Message | Cause |
| --- | --- |
| *Unknown class 'X'. Available: a, b, c* | The class name is not in the catalog. Read names off the workbench's **Schema** panel. |
| *Class 'C' has no property 'p'. Available: …* | The property name is not on that class. |
| *Class 'C' has two properties sharing local name 'p'.* | Two global properties collapse to one local name; the local name is ambiguous. |
| *Ambiguous class name 'X': …* / *Ambiguous join-property name 'p': …* | Two catalog entries share the local name, and the query names it. A query that never mentions the name is unaffected. |
| *Unknown join property 'p'. Available: …* | The name in `-[p]->` is not a join property. |
| *Join property 'p' connects A → B but 'C' is on neither side.* | The path step uses a join property between two other classes. |
| *Join property 'p' connects A → B, but 'A' is not in the FROM path before 'B'.* | The step brings in `B`, but the class on the property's other side is not earlier in the path. Put `A` in the path first. |
| *Join property 'p' joins 'A' to itself; OQL does not support self-joins.* | The join property connects a class to itself. |
| *Integrated class 'C' has no sources to scan.* | The class exists but no source feeds it. |
| *SELECT projected no columns.* | The projection resolved to nothing. |
| *SELECT C.p is neither aggregated nor in the GROUP BY list.* | A plain column (or `C.*`) beside an aggregate, and not a `GROUP BY` key. Aggregate it or group by it. |
| *HAVING needs an aggregate or GROUP BY — without one there are no groups to filter.* | A `HAVING` on a query with no aggregate and no `GROUP BY`. Filter rows with `WHERE`, or aggregate. |
| *HAVING references aggregate '…' that is not in the SELECT list.* | An aggregate in `HAVING` that the `SELECT` list does not project. Add it to `SELECT`. |
| *HAVING property 'p' is not in the GROUP BY list.* | A property in `HAVING` that is not a `GROUP BY` key. |
| *ORDER BY field 'x' not found in SELECT output — ensure it appears in SELECT* | An `ORDER BY` key that is not projected. |
| *ORDER BY 'n' does not name a SELECT output; available: [...]* | A bare alias in `ORDER BY` that matches no output column. |
| *ORDER BY 'n' names more than one SELECT output — write the key as Class.property, or give the columns different AS names.* | A bare name in `ORDER BY` that two different projected columns carry. |
| *Column 'C.p': literal '…' is not a valid BIGINT value.* | A literal that does not convert to the column's type, such as a quoted one or a number against a date or timestamp. The same form exists for DATE, TIMESTAMP, and BOOLEAN. See [Typed columns](../how-it-works/typed-columns-and-costing.md#literals-convert-too). |
| *Column 'C.p': literal '…' is finer than a microsecond, which a TIMESTAMP cannot hold.* | A timestamp literal with more than six digits after the seconds. |

The refusal of a join property whose other side is not yet in the path
applies to stored OQL too, because Aran plans a product's OQL again each time
it uses it:

- A new product is planned when you create it, so the definition is refused
  then.
- A MATERIALIZED product is planned at every refresh. The refresh fails with
  `INVALID_OQL` and the product is marked failed. A cube's star products are
  MATERIALIZED products and follow the same rule.
- A VIRTUAL product is planned at every read. A SQL statement that selects
  from it fails with `INVALID_SQL`, naming the product and quoting the
  planner's message.

A product has no edit path. Rewrite the OQL so that each join property's other
side comes earlier in the path, then create the product again.

Positions are character offsets into the query string. An API client also
gets the location and the offending name as fields, beside the message. See
[When a query is refused](./workbench.md#when-a-query-is-refused).
