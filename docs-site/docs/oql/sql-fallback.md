---
title: 'SQL mode'
sidebar_label: 'SQL mode'
description: 'Querying the source tables and integrated views directly with DuckDB SQL, in the workbench or over the API.'
# Diátaxis mode: reference
---

OQL is deliberately narrow. When a query needs something the language does not
have, you can run raw DuckDB SQL instead, either over the per-source tables (the
same tables the JDBC `sources` schema lists) or over the `int_` views.

Three ways to run it:

1. **The workbench.** Switch the editor's language toggle from **OQL** to **SQL**.
   Each tab keeps its SQL text apart from its OQL text, so switching never
   runs one as the other. The **Schema** panel then lists the source tables and
   the column names your statement types, and the editor suggests them.
2. **JDBC.** Use the `sources` schema; see
   [Aran over JDBC](../tools/jdbc.md).
3. **The API.** Invoke the query-engine operator directly, as below.

Prefer OQL for anything the integrated graph can answer, because it writes those
joins for you. Use SQL mode to check what one source contributed, to debug a
wrapper, and for expressions OQL does not have. When the workbench refuses an
OQL query for something only SQL has, the error card says so and offers
**Open a SQL tab**.

## How it differs from OQL

- **It reads other tables.** A source table holds one source's rows as its
  wrapper gives them, under the source's own name (`acm`). An `int_` view
  holds an integrated class's rows. An integrated class's own name (`IPaper`)
  is not a table here, so an OQL query pasted into a SQL tab fails.
- **Enforced constraints do not apply to a source table.** It shows the rows
  before denial constraints, including the rows they exclude from the class.
  An `int_` view applies them.
- **Column names differ.** A source table's columns have plain names. An
  `int_` view's columns are full property IRIs; see
  [the column-naming rule](#the-column-naming-rule).
- **You write every join yourself.** Nothing follows join properties for you.
- **A SQL result cannot be saved as a data product**, and the export menu
  offers only **This page (CSV)**. Write the query in OQL to save it or to
  export every row.

## When to reach for it

| Need | Why OQL cannot |
| --- | --- |
| `COUNT(DISTINCT x)` | Statement-level `DISTINCT` exists; distinct inside an aggregate does not |
| `CASE WHEN …` | No conditional expressions |
| `LIKE` | Not in the grammar. `IN` and `BETWEEN` are not either, but OQL writes them as comparisons: see [Not in the language](./syntax-reference.md#not-in-the-language) |
| Subqueries or CTEs | Not in the grammar |
| `ROUND(x, 1)`, arithmetic | No expressions in projections |
| `OR` in a `HAVING` | `HAVING` is AND-only |
| A self-join | Rejected at lowering |

## How to run it

```http
POST /api/operators/query-engine/invoke
Content-Type: application/json
Authorization: Bearer <token>

{
  "operation": "run",
  "parameters": {
    "projectId": "<project id>",
    "sql": "SELECT COUNT(*) FROM int_IPaper",
    "offset": "0"
  }
}
```

The result comes back in the operator response's `data.result` field, as a JSON
string holding headers and rows.

Related operations on the same operator:

| Operation | Use |
| --- | --- |
| `explain` | The `CREATE VIEW` DDL the engine would materialise. The fastest way to see the real view names and column names |
| `catalog` | The mapping catalog: classes, sources, column maps, each column's IRI and type |
| `rewrite-oql` | The SQL that a given OQL query compiles to, a good starting point to edit by hand |

## The views you are querying

Six layers exist. You normally query a source table or `int_`.

| View | One per | Contents |
| --- | --- | --- |
| `src_<dataset>` | dataset | The raw snapshot |
| `w_<dataset>_<class>` | dataset × source class | The wrapper applied to it |
| `<source name>` (e.g. `acm`) | dataset × source class | The wrapper's columns under their own names. This is the table SQL mode and the JDBC `sources` schema show |
| `u_<dataset>_<class>` | dataset × source class | Projected onto the class's columns, denial constraints applied |
| `int_<class>` | integrated class | `UNION ALL` over the members |
| `q_<class>` | integrated class | The rows enforced denial constraints excluded. Exists only while the class has an enforced constraint |

The source table is backed on `w_`, before constraints apply: it shows rows
that denial constraints quarantine from `int_`. That is what a per-source
debugging surface is for. `q_<class>` holds exactly the excluded rows,
including rows whose compared value is NULL, so every row of the class is in
exactly one of `int_` and `q_`.

Aran derives the other names from IRIs by stripping the namespace and replacing
every character outside `[A-Za-z0-9_]` with `_`. A class IRI ending in `IPaper`
becomes `int_IPaper`.

## The column-naming rule

Source tables use plain column names: `SELECT title FROM acm` works as
written. The rule below applies only when you query `int_` views directly.

**Columns in `int_` views use the full global property IRI as their name**, not
the local name. This is the point that most often trips people up.

```sql
-- Not this
SELECT title FROM int_IPaper

-- This
SELECT "http://www.essi.upc.edu/DTIM/NextiaDI/integration/title" FROM int_IPaper
```

Use double quotes: an IRI is not a bare identifier.

Four ways to find the real names:

1. Call `catalog`. Each column's `global` field is the IRI, and `sqlType`
   is the type the view returns. See
   [The catalog](./workbench.md#the-catalog).
2. Run `SELECT * FROM int_IPaper LIMIT 1` over the API and read the
   result's `headers` field. The `headerNames` field beside it holds local
   names, and so does the workbench's result grid.
3. Call `explain` and read the generated DDL. In the workbench, **explain** in
   SQL mode shows it.
4. In the workbench, hover a result column's header: its title is the IRI,
   and the **⧉** button beside its name copies it. The **Schema** panel's
   **Mappings — global and source IRIs** under a class lists every one.

The planner resolves the local names you write in OQL to these IRIs. In raw
SQL, nothing does that for you.

## What raw SQL is allowed to be

Every statement passes a read-only guard before it runs. The guard is a security
boundary with its own tests.

A statement that fails the guard is refused with the error code `INVALID_SQL`
and one of these messages:

| Rule | Rejection |
| --- | --- |
| Not blank | *SQL is empty.* |
| One statement — a single trailing `;` is tolerated, an internal one is not | *Only a single statement is allowed.* |
| Starts with `SELECT` or `WITH` | *Only read-only SELECT/WITH queries are allowed.* |
| No forbidden construct | *Forbidden construct — `<reason>`. Queries may only read the integrated views.* |

The forbidden-construct screen matters most. Queries run on an ephemeral,
in-memory DuckDB connection, so a *write* could not persist anyway. **Reads are
the threat**, because their results come back in the response body:

```sql
SELECT * FROM read_csv_auto('/etc/passwd')      -- reads a server file
SELECT * FROM postgres_scan('dbname=aran …', …) -- reads every tenant's rows from Aran's own database
SELECT * FROM '/etc/passwd.csv'                 -- no function call at all
```

All three are read-only, and all three exfiltrate data the caller must not see.
A function blocklist alone would miss the third: DuckDB's replacement scan turns
a string literal in `FROM` into a file read with no function call anywhere. The
screen is therefore structural as well as name-based. This endpoint applies [the same screen the wrapper validator
uses](../use/write-wrapper-sql.md#what-is-allowed), which rejects:

- the function-name families `READ_*`, `*_SCAN`, `SCAN_*`, `DUCKDB_*`,
  `MYSQL_*` and `POSTGRES_*`, so `postgres_scan` is refused by name;
- a list of named functions (`http_get`, `glob`, `attach`, `install`,
  `load`, `pragma`, `query`, `getenv`, and the rest of the list on the
  wrapper page);
- a table reference that is not a plain name (letters, digits and `_`): a
  string literal (the replacement-scan case above), a quoted path, or a dotted
  name qualified by anything other than the schemas `products`, `sources`,
  `graph` and `main` (a project's handle in front of the schema names the
  catalog, and is taken off before the statement is screened);
- any function call in table-reference position, except `UNNEST`,
  `GENERATE_SERIES`, and `RANGE`;
- DuckDB's catalogue, as an identifier anywhere: names starting `duckdb_` or
  `pragma_`, `information_schema`, `pg_catalog` and the `sqlite_master` family;
- the reserved `aran_attach_` prefix, which names a live source's attached
  catalog;
- text the screen could read differently from DuckDB: a `$` (dollar-quoted
  strings, `$1` parameters, a `$` in a name), a character outside ASCII outside
  quotes or a comment, a number written straight against a name (`1FROM`), a
  quote or comment that is never closed, brackets that do not balance, two
  string literals in a row, a control character, and a numbered parameter
  such as `?1`. Quote a name that needs `$` or a non-ASCII letter.

Everything else DuckDB supports is available: CTEs, window functions, `CASE`,
`DISTINCT` inside aggregates, `LIKE`, joins you write yourself. This holds
**here and not for wrapper SQL**: SQL mode runs your text through
DuckDB after the token screen, while a wrapper is parsed by Calcite, which
rejects DuckDB-only syntax. See
[Write wrapper SQL](../use/write-wrapper-sql.md#what-is-allowed).

## Worked example

The OQL version runs, but it answers the wrong question, because the right one
needs `COUNT(DISTINCT …)`:

```
SELECT IPaper.year, COUNT(*) AS papers
FROM IPaper
GROUP BY IPaper.year
```

This counts one row per paper–author pair, so a three-author paper counts
three times. A correct count needs distinctness, which means SQL:

```sql
SELECT p."<year-iri>"                    AS publication_year,
       COUNT(DISTINCT p."<pid-iri>")     AS papers
FROM   int_IPaper AS p
GROUP  BY p."<year-iri>"
ORDER  BY publication_year
```

Replace `<year-iri>` and `<pid-iri>` with the real IRIs from
`SELECT * FROM int_IPaper LIMIT 1`.

More patterns in the [cookbook](./cookbook.md).

## Limits and caveats

- **Results are capped at 1000 rows** per page, the same as OQL. The full,
  uncapped export (`POST /api/query/export`, which runs `materialize-oql`)
  takes OQL, not SQL. See [Export query results](../use/export-query-results.md).
- **Paging is the `offset` parameter**, not a SQL `OFFSET`. Each page runs
  the statement again, so `ORDER BY` a unique key, or pages can repeat or
  skip rows.
- **Denial constraints are already applied** in the `u_` layer, so `int_` is
  filtered. Query `q_<class>` to see the rows a constraint excluded, or `w_`
  for the pre-constraint rows of one source.
- **No active schema, no views.** The operator returns `NO_SCHEMA` until you
  promote an integrated schema version.
