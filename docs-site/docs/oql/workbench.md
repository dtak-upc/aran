---
title: 'The query workbench and the engine'
sidebar_label: 'Workbench'
description: 'The worksheet — tabs, the editor, Run and its variants, the check while you type, the error card, the result pane with its Plan and Sources read, the schema list and map, saved worksheets, the visual builder, history and share links — and the query-engine answers behind it: the catalog, a check that never runs the query, typed result columns, the sources a query read, and a refused query that says where.'
# Diátaxis mode: reference
---

The workbench is at the `/oql` route. It sends its queries, checks and
catalog reads to the `query-engine` operator:
`POST /api/operators/query-engine/invoke`. Three things go elsewhere. The
**⤓ export** menu's **Every row (CSV)** and **Every row (Parquet)** post to
`/api/query/export`, which streams the file. **◈ save as data product**
posts to the project's products API, and its **save and build** then starts the
product's first build; in a project you cannot change it stays
under the result, disabled, with the reason beside it (see
[what the web client shows you](../use/manage-members.md#what-the-web-client-shows-you)),
while queries, exports and your own worksheets keep working. Saved worksheets have REST routes of
their own, under the project. The operations on this page serve any client
with an API token, and a `READ` token is enough for all of them. This page
lists what each answer carries.

## The worksheet

The workbench is a worksheet: tabs of queries, one editor, the result below
and the schema beside it.

| Part | What it does |
| --- | --- |
| Tabs | Each tab holds its own text, one buffer per language (OQL and SQL), and its own last result. A run started in one tab answers in that tab. The tabs are kept in this browser, up to 50 tabs and 64 KB of text each: a longer tab still runs, but the browser keeps its last version under 64 KB, and the tab says so. [Save them as a worksheet](#saved-worksheets) to keep them in a project. Closing a tab (its ×, Delete on the focused tab, or **Close tab** in the ⋯ menu) offers **Undo** for ten seconds. |
| **Schema**, **Worksheets**, **History** | The left panel. See [The schema panel](#the-schema-panel) and [History and share links](#history-and-share-links). A history entry or a shared link opens in a new tab: nothing replaces text you typed. Ctrl+B (⌘B on a Mac) hides or shows the panel, except while a dialog is open or you are typing in another field. Below 1024 px wide the panel opens over the worksheet; Escape closes it. |
| **run** | Runs the whole tab. The arrow beside it offers **Run statement at cursor** (statements are split on `;`) and **Run selection**. |
| **explain** | Plans an OQL query without running it. In SQL it lists the view definitions a statement reads. |
| **format** | Lays an OQL query out one clause per line. It changes whitespace only. |
| Status bar | What the check below found, the typed output columns, the datasets the query reads, and the caret's line and column. |

| Keys | Action |
| --- | --- |
| Ctrl+Enter (⌘↵) | Run |
| Ctrl+Alt+Enter (⌥⌘↵) | Run the statement at the cursor, or the selection |
| Ctrl+Shift+Enter (⇧⌘↵) | Explain |
| Ctrl+Space | Suggest names. Suggestions also open by themselves after `Class.` and after `-[`. |
| Tab | Accept the suggestion. Enter accepts only after you move through the list, so Enter at the end of a line is a new line. |
| Ctrl+Z, Ctrl+Y | Undo, redo — a name written from the **Schema** panel is one undo step |
| Ctrl+S (⌘S) | Save the worksheet |

The workbench reads the active project's schema. Someone in one project
works in it without choosing. With no project yet, the result area lists the
steps to a schema, the first of which is to create a project, and **run** answers
**No schema promoted** with a sentence that begins **You have no project yet.** With several projects and
none chosen, the page says **Choose a project: each project has a schema of its
own.** with a list to choose from, and **run** answers with the same sentence.
**Schema versions**, **Alignments**, **Integrated classes** and a class's page
say the same.

In an OQL tab, once a schema is promoted, the workbench sends the query to
`check-oql` half a second after you stop typing. A newer edit cancels the
request for the older text, and an answer is shown only for the text the
editor still holds. A SQL tab is not checked. A problem is underlined where
it is, listed in the status bar with its line and column, and offered with
the names that would work. The check is advice: **run** always sends the text,
and the server decides.

While a query runs, **run** becomes **stop waiting**, with the seconds waited, and the run and explain
shortcuts do nothing until it answers or you stop waiting. It stops the page
waiting for the answer. It does not cancel the query: Aran may still finish it on the
server, and no result is shown for it. A query that fails shows one card in
place of the result: the kind of failure, where it is (click it to move the
caret there), the engine's message as the engine wrote it, the names that
would have resolved, and, for a failure you cannot explain yourself, a
reference to quote. When the query was refused for a habit from SQL, such as
a `JOIN`, a table alias, `LIKE` or a column without its class, the card names
it on a line of its own and says what OQL writes instead. Where OQL has no
form for it at all, the card offers **Open a SQL tab**, which opens a new,
empty tab in [SQL mode](./sql-fallback.md). It does not copy the query,
because SQL mode reads other tables under other names. In a worksheet that
already holds 50 tabs, the button is disabled and says why. The page waits 150 seconds for a run or an OQL explain,
and 30 seconds for the catalog and for the SQL tier's explain (its list of
views).

Paging, export and saving as a data product always use the query that
produced the result on screen. If you edit the text after a run, the result
says so.

### The result pane

The result has four tabs. A run opens **Results**; **explain** opens **Plan**.

| Tab | What it shows |
| --- | --- |
| **Results** | The grid: up to 1,000 rows per page, `∅` for NULL. Each header of an OQL result shows the column's type. A column named by a full property IRI, as in a SQL query over an `int_` view, shows its local name, with the IRI on hover and a button that copies it. Click a header, or press Enter on it, to sort. On a result with more than one page, sorting reorders **this page only**, and the table says so. |
| **Chart** | A chart of the rows on this page. When the result has more pages, or your `LIMIT` cut it, the chart says which rows it shows. |
| **Plan** | How the optimiser planned the query: a planning line ("planned in 412 ms · 12,340 of 50,000 rule productions"), a notice when planning was cut short, the plan tree, the generated SQL with **Open in a SQL tab**, and the raw optimiser text under **Raw optimizer text**. Each scan in the tree names its dataset and how it is read: through its wrapper or from a raw snapshot, **Live** or **Snapshot**. |
| **Sources read** | One row per dataset the plan reads: its name, its class, **Live** (the source, in place) or **Snapshot** (Aran's lake copy), the placement decision's reason in plain words, with the planner's own wording on hover, the rows the decision priced ("~1,200 of 84,000 rows est."), and the copy's age. The placement costs in the tooltip are **uncalibrated**: the cost model has not been measured against real sources. A class the query named but the plan does not read shows as **not read**, with **Join eliminated** beside it (the planner removes a join only where [join elimination](../how-it-works/referential-evidence.md#removing-a-redundant-join) is turned on). |

Above the grid, the meta line reads "1,000 rows · more available · planned
412 ms · ran 35 ms · 0.9 s round trip". *Planned* and *ran* are the server's
own timings. The round trip is what you waited, measured by the page.

These notices stack above the grid when they apply:

- **Editor changed since this run**. Paging, export and save use the query
  that produced the result. **Show it** reveals that query; **Run current**
  runs the editor.
- **Schema changed since this run**. The result ran on an earlier version.
- **Showing rows … of a larger result.** The page is capped; export every row for the rest.
- **Your query's LIMIT … applied**. The query may match more rows.
- **planning cut short**: the plan is correct but may not be the cheapest.

**⧉ copy TSV** copies the rows on the page as tab-separated text, which a
spreadsheet pastes as a grid. Ctrl+C (⌘C) on the focused grid with nothing
selected does the same, and a selection across cells copies those cells.
A NULL copies as an empty field. **⤓ export** downloads this page as CSV, or
every row as CSV or Parquet; see
[Export query results](../use/export-query-results.md).

**next →** and **← prev** move between pages. Each page runs the query
again and keeps the rows from that page's offset, so it is not a view of the
first run's result. Without an `ORDER BY` on a unique key, the second run
can order rows differently, and a page can then repeat rows you have seen or
skip rows. A refresh or a promote between two pages has the same effect.
`ORDER BY` a unique key before you page, or export every row. A line under
the pager says the same.

### The schema panel

**List** is the default view. One filter searches classes, properties and
relations.

- A class row opens to its properties with their types. A property with no
  recorded type says **type unknown**: compare it only with `=`, `!=`,
  `IS NULL` and `IS NOT NULL`. The row also shows an estimated row count
  (**~84 est.**, from column profiles, not a count), the sources by dataset
  name and how each is read, the enforced constraints, and the class and
  property IRIs with copy buttons. **Mappings — global and source IRIs** under a class lists each
  global property beside the source property it reads.
- Relations are join properties, each with its trust tier. A
  **hypothesis** join is not known to be to-one, so a join on it can
  multiply rows. A **declared** or **verified** join names the class that
  holds the foreign key: it is to-one from that class, and the other
  direction can multiply rows. A self-join is listed, and OQL refuses it.
- Object properties are listed as **not joinable in OQL**.
- In SQL mode the source tables come first. A class then writes its `int_`
  view, and a property its quoted IRI column.

Click a property, a join property or, in SQL mode, a source table to write
it at the caret. A class row is different: a click opens it. Write the class
with the **⤓** button at the end of its row, or double-click the row. Each is
one edit, and Ctrl+Z undoes it.

**Map** draws the classes and the join properties between them. Past 30
classes, the list reads better. To find a path, click two classes, or pick
them under **Path between two classes**. The panel previews the shortest
chain of join properties, for example
`FROM Int_acm -[hasAuthor]-> Int_researchers -[hasAffiliation]-> Int_affiliations`.
**Insert at caret** writes the path; **Open in a new tab** opens
`SELECT … FROM` that path in a new tab. Double-click a class, or press
Shift+Enter on it, to write its name at the caret.

### Saved worksheets

A worksheet is the set of tabs on screen. Saving it (**save** in the header,
**Save…** in the **Worksheets** panel, or Ctrl+S) keeps it in a project on the server, so it
outlives this browser and the project's other members can open it. The
first save asks for a name and the project, which defaults to the one you
are working in. The worksheet keeps each tab's text and when it last ran,
how many rows came back and how long it took. It never keeps result rows.

The header says which worksheet is on screen and whether it is saved:
**not saved**, **saved**, **unsaved changes**, or **read-only**. Running a query is
not a change.

The **Worksheets** panel lists the project's saved worksheets. Click one to
open it. When the tabs on screen have unsaved changes, the workbench asks
before it replaces them. **New worksheet** starts an empty one the same
way. **Rename…** and **Delete…** are for the worksheet's owner. Deleting
asks first, and data products created from the worksheet keep their query.

| Situation | What happens |
| --- | --- |
| Another member's worksheet | It opens read-only: you can read and run its queries, not edit them. A name clicked in the **Schema** panel, or a did-you-mean fix, is not written into it, and the read-only notice says so. **Duplicate to edit** saves a copy that is yours. Opening a history entry, a link or the builder from it starts a worksheet of your own. |
| It was saved elsewhere since you opened it | Saving asks what to keep. **Load theirs** replaces your tabs with the saved version; your edits since are discarded. **Save mine as a copy** saves your tabs as a new worksheet named **… (my copy)** and leaves theirs as it is. **Keep editing** saves nothing. |
| It was deleted elsewhere | On your next visit, or your next save, the workbench says so. Your tabs stay, unsaved; save them again to keep them. |

The store keeps at most 50 tabs per worksheet and 64 KB of text per tab,
the same limits the browser applies. See
[`/api/projects/{id}/worksheets`](#the-requests) for the routes.

### The visual builder

**build visually** in the toolbar, or **⋯ → Open the visual builder**, opens a sheet that writes OQL for you,
step by step:

1. **From**: the class each row starts at. Changing it once you have built
   something starts a new query, so the builder asks first and names what
   it clears.
2. **Joins**: pick a join, then **+ add join**; each adds a class through a
   join property, in either direction. A *hypothesis* join is marked: it
   can multiply rows. A class no join property leaves says why, naming its
   object properties and self-joins, which OQL cannot join through.
3. **Columns**: tick the columns to return, each with its type, or none
   for every column. A ticked column can be aggregated. **Count rows** adds
   `COUNT(*) AS n`.
4. **Where**: conditions in groups. A row is kept when every condition of
   any one group holds. Each value is checked against the column's type
   (a whole number, a date as `yyyy-MM-dd`, …) before it is written.
5. **Having**, once the query has an aggregate that is a number (a
   `COUNT`, `SUM` or `AVG`, or a `MIN`/`MAX` of a numeric column), and
   **Order by** (pick an output, then **+ add sort**), over the query's
   outputs only. A HAVING value is written in plain digits (`0.5`, `1000`):
   OQL does not read `.5` or `1e3`, so the builder holds them back and says
   why.

The sheet shows the OQL it will write. It writes no `LIMIT`: the result
pages by 1,000 rows. **Insert as new tab** opens the query in a tab of its
own. While nobody has typed in that tab, **Update tab N** rewrites it, and
**Undo** takes the update back for ten seconds. Once you type there, the
tab is yours and the builder opens a new tab next time. The builder never
reads or changes text you typed.

### History and share links

History keeps your last 20 queries in this browser, for your account in
your organisation only. Each entry shows its language, whether it ran or
failed, the rows it returned, its timings and the schema version it ran on.
It never keeps result rows. Click an entry to open it in a new tab.

**⎘ share** copies a link that carries the query, its language and the schema
version it ran on. On a tab of a saved worksheet whose text is the saved one,
it copies a link to the worksheet instead, open on that tab; its tooltip says
which link it copies. It says **✓ copied** only when the clipboard accepted the
link; without a clipboard (an `http://` address) it shows the link selected
for you to copy. Opening a link adds a **Shared query** tab and removes the
query from the address, so a reload does not open it again. When the link
was shared from another schema version, the page says so: a name the query
uses may have changed.

## The requests

The workbench saves worksheets with typed REST routes. Anyone who can see the
project, a viewer included, can list its worksheets and save their own:

| Route | Does |
| --- | --- |
| `GET /api/projects/{id}/worksheets` | The project's worksheets, newest save first, without their tabs |
| `POST /api/projects/{id}/worksheets` | Save a new worksheet, owned by the caller: `{title, tabs}` |
| `GET /api/projects/{id}/worksheets/{wid}` | One worksheet with its tabs. `ETag` carries its version. |
| `PUT /api/projects/{id}/worksheets/{wid}` | Save over a worksheet you own. `If-Match` must name the version you edited: without it, `428`; when it was saved since, `409` with `errorCode` `VERSION_CONFLICT`. |
| `DELETE /api/projects/{id}/worksheets/{wid}` | Delete a worksheet you own. An `If-Match`, when sent, must still match. |

Another member's save or delete is a `403`. Over 50 tabs, or over 64 KB
(65,536 bytes of UTF-8) in a tab's OQL or SQL, is a `400`. Each create, save and delete
is recorded in the audit log by title, never by query text.

The queries themselves go to the query engine:

The request body is always the same shape:

```http
POST /api/operators/query-engine/invoke
Content-Type: application/json
Authorization: Bearer <token>

{ "operation": "run-oql",
  "parameters": { "projectId": "<project id>", "oql": "SELECT IPaper.title FROM IPaper" } }
```

`projectId` names the project whose schema the statement reads; each project
has a schema of its own, and the workbench sends the active project's.

The operator's data map holds strings only. So a nested value arrives as a
JSON-encoded string, and you parse it a second time. The exception is
`run-oql` and `run`: their whole `result` is one JSON string, and the values
inside it are already nested.

## The operations

| Operation | The workbench uses it to | Runs the query | Optimises |
| --- | --- | --- | --- |
| `catalog` | List classes, sources, columns and relations | No | No |
| `check-oql` | Check names and shape, half a second after you stop typing in an OQL tab | No | **No** |
| `rewrite-oql` | Explain: the plan and the generated SQL | No | Yes |
| `run-oql` | Run an OQL query, one 1,000-row page at a time | Yes | Yes |
| `run` | Run a SQL statement in [SQL mode](./sql-fallback.md) | Yes | No |
| `explain` | Show the view DDL the engine creates | No | No |

Only `run` and `run-oql` count as queries in the tenant's usage figures.
A catalog read, a check or an explain does not.

## The catalog

`catalog` answers `data.catalog`, a JSON string. It describes the ACTIVE
schema version: `empty`, `schemaVersionId`, `versionNumber`, `classes`,
`joinProperties` and `objectProperties`.

Each class carries its `sources`. Each source carries these fields:

| Field | Meaning |
| --- | --- |
| `datasetId` | The dataset the source reads |
| `datasetName` | The dataset's name. Null when Aran cannot read the dataset's row |
| `access` | How queries read the source before any per-query decision: `MATERIALIZED` (the lake copy), `FEDERATED` (live), or `UNKNOWN` |
| `dualAccess` | True when a live path and a maintained lake copy both exist. The planner then picks one per query — see [Sources read](#sources-read) |
| `copyRefreshedAt` | When the lake copy was last refreshed, as an ISO instant. Null when the source has no lake copy or no refresh record (an uploaded file has none). It is also null for a copy that has not been refreshed since it was imported: a table imported on the Manual policy has a refresh record with no refresh time, and nothing records the import time |
| `rowCount` | An estimate from the source's profile. `0` means the source was not profiled, or was profiled and found empty. The catalog cannot tell the two apart |
| `columns` | The source's columns, below |
| `sourceTable`, `sourceColumns` | The names [SQL mode](./sql-fallback.md) types for this source |

`datasetName`, `access`, `dualAccess` and `copyRefreshedAt` cost database
reads on every call. A caller that needs only names, columns and joins can
pass `enrich` as `"false"`: the four fields are then left out entirely, not
reported as unknown. The JDBC metadata calls do this. The default is
enriched.

Each column carries these fields:

| Field | Meaning |
| --- | --- |
| `global` | The full global property IRI — the column's name in the `int_` view |
| `globalName` | The local name that OQL types |
| `source` | The source property it reads |
| `xsd` | This source's recorded XSD range, for example `…XMLSchema#integer`. Null means Aran recorded no range. It does not mean "text" |
| `sqlType` | The type the `int_` view returns: `VARCHAR`, `BIGINT`, `DECIMAL`, `DOUBLE`, `BOOLEAN`, `DATE` or `TIMESTAMP` |

`sqlType` is one type for the whole class. When two sources disagree, or
one source does not supply the column, the type widens. It falls back to
`VARCHAR` when no wider type holds both. See
[Typed columns](../how-it-works/typed-columns-and-costing.md).

Each join property carries a `tier`:

| Tier | Meaning |
| --- | --- |
| `HYPOTHESIS` | An accepted join. Nothing shows that each row matches at most one row on the other side, so a join on it can multiply rows |
| `DECLARED` | The source database declares a foreign key on the same columns |
| `VERIFIED` | Reserved for a relationship checked against the data. Nothing produces it yet |

The tier is the same one the cube wizard reads. See
[Referential evidence](../how-it-works/referential-evidence.md).

The tier does not depend on which way round the join property is written. A
declared key always runs from the foreign-key side to the referenced key, and
the catalog looks for the join's columns in both orientations and reports the
strongest tier it finds. A join written with the referenced class first is
`DECLARED` all the same.

When the tier is `DECLARED` or `VERIFIED`, the join property also carries
`fkClass`, the name of the class that holds the foreign key. That is the
to-one side: a hop from `fkClass` to the other class reaches at most one row.
A hop from the referenced class to `fkClass` can still multiply rows. The
field is absent for a `HYPOTHESIS`, because nothing says which side is to-one.

Object properties are listed too. OQL cannot join on them: a path step
names a join property.

## Checking a query without running it

`check-oql` parses the query and resolves it against the ACTIVE schema. It
stops there. It never optimises the plan, never opens DuckDB, and never
reads a source or the lake. So it stays fast however deep the joins are, and
it costs nothing on a live source.

```http
POST /api/operators/query-engine/invoke

{ "operation": "check-oql",
  "parameters": { "projectId": "<project id>", "oql": "SELECT IPaper.title, IPaper.year AS y FROM IPaper" } }
```

A query that resolves answers `status: "ok"` and three JSON strings:

| Field | Meaning |
| --- | --- |
| `columns` | The output columns, in order, each `{name, typeName, jdbcType}` |
| `classes` | The classes the query reads, in path order, each `{iri, name}` |
| `datasetIds` | The datasets behind those classes |

A query that does not resolve fails exactly as `run-oql` would fail: the same
`INVALID_OQL` or `NO_SCHEMA`, the same message, the same
[detail](#when-a-query-is-refused).

A passed check says that the names and the shape are right. It does not say
that the query will run. A source can be offline, and a cell can fail to
convert. Only `run-oql` finds that out.

## Typed result columns

`run-oql`'s `result` carries `columns`. It has one entry per column, in the
order of `headers`:

```json
"columns": [
  { "name": "title", "typeName": "VARCHAR", "jdbcType": 12 },
  { "name": "y",     "typeName": "BIGINT",  "jdbcType": -5 }
]
```

The types come from the planner, not from the values. They use the same
names as the catalog's `sqlType` and a data product's recorded columns.
`rewrite-oql` carries the same list as a JSON string. `run` (SQL mode) has no
planner to ask, so it carries no `columns`.

## Sources read

`run-oql` and `rewrite-oql` carry `scans`: the relations the **optimised**
plan reads. `rewrite-oql` sends it as a JSON string.

| Field | Meaning |
| --- | --- |
| `view` | The relation, as the SQL names it |
| `classIri` | The class the relation belongs to |
| `datasetId` | The dataset behind it |
| `access` | `MATERIALIZED`, `FEDERATED` or `UNKNOWN` |

The view name tells you what kind of relation it is:

| Prefix | What the query read |
| --- | --- |
| `u_` | One source of a class, through its wrapper |
| `src_` | One source's raw snapshot, because its wrapper is [optimizable](../how-it-works/wrapper-optimisation.md) |

Two rules make the list useful:

- **`access` is the decision that ran.** For a `dualAccess` source, the
  planner picks the live source or the copy per query, and `access` says
  which. The plan tree's `access=` labels and the `placement` field say the
  same thing, because all three come from one decision.
- **A class the optimiser removed is absent.** When a declared foreign key
  lets the planner drop a join, that class is not read. It does not appear in
  `scans`. Compare `scans` with `check-oql`'s `classes` to see which classes
  the query named but did not read.

## When a query is refused

A refused query answers HTTP 422. The body is the operator's result:

```json
{
  "success": false,
  "errorCode": "INVALID_OQL",
  "errorMessage": "Expected a class name at position 23, got the end of the query",
  "data": { "stage": "parse", "position": "25", "line": "4", "column": "5" }
}
```

`errorMessage` is the text to show. The
[error tables](./syntax-reference.md#errors) quote it exactly. A parse error
that is a habit from SQL ends with one more sentence, the hint: the
parser's message stays unchanged at the start, so a check that a message
starts with, or contains, the parser's words still holds. `data` says where
the error is and what would work instead. Every value is a string:

| Key | Present when | Meaning |
| --- | --- | --- |
| `stage` | Always, for `INVALID_OQL` | `parse` (the text is not OQL), `lower` (a class outside `FROM`, a path step with the same class at both ends, a cycle) or `plan` (a name does not resolve, or a join property cannot be used where the path puts it: it joins a class to itself, it connects two other classes, or its other side is not yet in the path) |
| `position` | A parse error that points somewhere | The character offset in the `oql` parameter, as you sent it |
| `line`, `column` | With `position` | The same place, both counted from 1 |
| `token` | A `lower` or `plan` error about a name or a literal | The name or the literal. A name written as a quoted identifier arrives without its quotes (`"My Class"` is `My Class`). A string literal keeps its single quotes |
| `alternatives` | When the model has an answer | A JSON array of names that would resolve: the classes, properties, join properties or `SELECT` outputs that exist |
| `hint` | A parse error that is a known habit from SQL | One sentence naming the habit and what OQL writes instead. It is also the end of `errorMessage` |
| `sqlMode` | With `hint` | `"true"` when OQL has no form for what was written and the hint points at SQL mode, `"false"` when the hint shows the OQL form |

The message counts its "at position n" from the first non-blank character,
because the parser reads the trimmed text. `position`, `line` and `column`
count in the text as you sent it. When your text starts with a blank line,
the two differ. Point at `line` and `column`.

`column` counts UTF-16 code units, the same unit a JavaScript string index
uses.

A refused `LIKE`, for example, answers:

```json
{
  "success": false,
  "errorCode": "INVALID_OQL",
  "errorMessage": "Expected a comparison operator at position 48, got 'LIKE'. OQL has no LIKE: it compares with =, <>, <, <=, > and >=. To match a pattern, use SQL mode.",
  "data": {
    "stage": "parse", "position": "48", "line": "1", "column": "49",
    "hint": "OQL has no LIKE: it compares with =, <>, <, <=, > and >=. To match a pattern, use SQL mode.",
    "sqlMode": "true"
  }
}
```

The hint travels with `errorMessage`, so the Python client's `AranQueryError`,
a JDBC error and a data product's refusal carry it too.

A query that fails in a way Aran did not anticipate is not refused: it
answers HTTP 500 with the same body shape, `errorCode`
`OPERATOR_EXECUTION_FAILURE`, and an `errorMessage` that says trying again may
work and gives the reference to pass to your administrator.

## Related

- [OQL syntax reference](./syntax-reference.md) — the language, and every error message.
- [SQL mode](./sql-fallback.md) — the `run` operation and the source tables.
- [Export query results](../use/export-query-results.md) — every row, as a file.
- [The query pipeline](../how-it-works/query-pipeline.mdx) — what happens between the text and the rows.
