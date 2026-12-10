---
title: 'Bootstrapping methods and the common model'
sidebar_label: 'Bootstrapping methods'
description: 'Each source kind is bootstrapped by its own method, but every method writes the same target model into the schema graph, so integration and the query engine never see the source kind.'
# Diátaxis mode: explanation
---

A CSV file, a JSON document, a Postgres table and an Iceberg table have
nothing in common at the byte level. Aran learns the schema of each one in a
different way. What it writes down afterwards is the same thing every time: an
RDFS class per record type, a property per field, and a small set of `nx:`
triples that say how to read the data back.

This page lists the methods, describes the common target model, and states
the rules that hold whichever method ran. For what happens to the graph after
bootstrapping (versions, integration, drift), see
[Bootstrapping and the schema graph](./bootstrapping-and-the-schema-graph.mdx).
For the steps to run it, see
[Bootstrap and profile a dataset](../use/bootstrap-and-profile-a-dataset.md).

## One method per source kind

Each source kind has a `SourceConnector`, a Spring component that claims a
source descriptor and learns its schema. The interface has three methods:
`sourceKind` names the kind, `supports` says whether the connector claims a
descriptor, and `introspect` returns the RDFS graph. Startup refuses two
connectors with the same kind. For a snapshot, a caller can force a kind with the
bootstrap operation's `format` parameter (`CSV`, `JSON` or `PARQUET`). Otherwise
exactly one connector must claim the descriptor, and a descriptor that two connectors claim is refused as ambiguous
when it is resolved.

`introspect` learns the schema and nothing else. A file connector may read the
snapshot bytes it is handed. For a database, a catalogue or an object store, it
may use only the catalogue or a `DESCRIBE`, and it must not pull rows into
memory. Reading the data later is not the connector's job.

| Source kind | How it reaches bootstrapping | Method | `nx:shape` | What is derived |
| --- | --- | --- | --- | --- |
| CSV | A snapshot in the lake. Claimed by content type or a `.csv`/`.tsv` name. | Runs DuckDB `DESCRIBE` over the same reader a query uses. The file is always read with a header: the reader takes it from the first line that fits the file's columns, skipping lines before it that do not fit, and decides the delimiter and the quoting. Each column keeps the name the reader gives it. The reader trims the spaces around a name, and a repeated name gets the reader's suffix (`id`, `id_1`). Names that give the same IRI get `_2`, `_3` in column order, so a new version that moves one is held for review (see below). A file the reader cannot read fails with the reader's message, and an empty file is refused. | `FLAT` | One class per file, one property per column, every column typed `xsd:string`. |
| Parquet | A snapshot in the lake. Claimed by content type or a `.parquet` name. | Runs DuckDB `DESCRIBE` over the file. Each column keeps its name as the file holds it, spaces included. | `FLAT` | One class per file, one property per column, typed from the DuckDB column type. |
| JSON | A snapshot in the lake. Claimed by content type or a `.json` name. | Reads every record and merges their shapes. A root array's elements are the records; otherwise each root value is one, so newline-delimited JSON works. An array of objects is read over all its elements in all records. | `DOCUMENT` | One class per object, including nested objects and arrays of objects. One property per key that any record holds. Primitives typed from every value the key holds. |
| Relational table (JDBC) | The live catalogue of a federated repository. No snapshot exists. | Reads the table's columns through JDBC metadata. | `FLAT` | One class per table, one property per column, typed from the JDBC type. |
| Iceberg table | The live REST catalogue. No snapshot. | Reads the table schema from the catalogue's own table response. | `FLAT` | One class per table, one property per field, typed from the Iceberg type. |
| Object storage | A live object in a bucket. No snapshot. | Runs `DESCRIBE` over the reader for the object's format, on top of a server-side S3 credential. | `FLAT` | One class per object, one property per top-level field. |
| Singer stream | A snapshot in the lake, as Parquet. | None of its own. The tap runs, its records land as a Parquet file through the same upload tail as a file upload, and bootstrapping is handed the name `<stream>.parquet`. The Parquet method then runs. | `FLAT` | As for Parquet. |

Relational and Iceberg tables can also be copied into the lake. A copy is a
Parquet snapshot, uploaded under the name `<table>.parquet`, so it is
bootstrapped by the Parquet method. Which of the
two the query engine reads for a given dataset is a separate decision, made
per dataset. See the [repository pages](../reference/source-kinds/index.md) for each
kind.

A Singer tap has no connector because there is nothing new to learn: by the
time bootstrapping sees the stream it is a Parquet snapshot. See
[Singer taps](../reference/source-kinds/singer-taps.md).

The object-storage method is built and tested, but the
[status page](../reference/status.md) says which registration paths reach it.

## The common target model

Every method calls the same helper, `WrapperVocab.attachClassWrapper`, for
each class it creates. The graph therefore carries the same triples on a
source class whatever produced it:

| Triple on a source class | Holds |
| --- | --- |
| `nx:datasetId` | The dataset the class came from. |
| `nx:snapshotId` | The snapshot it was derived from, or an empty string for a live source. |
| `nx:format` | The reader name: `CSV`, `PARQUET`, `JSON`, `JDBC`, `ICEBERG`, or the object's own format. |
| `nx:iterator` | What yields one record. `row` for CSV and Parquet, a JSONPath for JSON, the table name or identifier for a relational or Iceberg table, the object key for object storage. |
| `nx:shape` | `FLAT` or `DOCUMENT`. |
| `nx:provenance` | The originating dataset id, as a literal. |
| `nx:wrapperSql` | The SQL that produces the class's tuples from `${SNAPSHOT}`. Attached afterwards by `WrapperGenerator`. |

Each source property carries `rdfs:domain` (its class), `rdfs:range` (an
`xsd:` type, or another class for a nested object), and `nx:sourceRef`, which
is the column name or, for JSON, the key relative to the class's iterator.

A property's IRI ends in its name with every character outside `A-Z`, `a-z`,
`0-9`, `.`, `_` and `-` replaced by `_`. Two names of one class can therefore
give the same IRI: `Город` and `Улица` both give `_____`, and `a b` gives
`a_b`, like `a_b` itself. DuckDB compares names without case, so `A_b` and
`a_b` count as the same IRI too. The first such column keeps the plain IRI.
Each later one, in column order, gets `_2`, `_3` and so on, the first suffix no
other column of the class holds. Its label and `nx:sourceRef` stay the real
name. For JSON the same rule holds for the keys of one object, and a nested
object under such a key names its class with the same suffix. A class with two
columns of exactly the same name is refused with `BOOTSTRAP_FAILED`, and the
message names the column and the dataset.

Because the suffix follows column order, swapping two such columns, or adding
or removing a column in front of them, gives an IRI to a different column.
Alignments, data products and saved queries that name that IRI would then read
the other column, with no error. The drift check reports each such column as
`COLUMN_IRI_CHANGED`, shown as "identifier changed", and the change is always
breaking, whether or not an alignment uses the column. A new version or a
re-read that moves an IRI is therefore held for review. Renaming the colliding
columns in the source, so that each gives an IRI of its own, avoids it.

Two keys of one JSON object that
differ only in case, such as `email` and `Email`, are refused the same way,
because a query could not tell them apart.

For a non-file source the iterator is the relation to read and not a record
shape. That is why a table name sits in the same slot as a JSONPath.

### From model to wrapper SQL

`WrapperGenerator.attachPerClassWrappers` asks `WrapperSqlBuilder` for one
`SELECT` per class. The builder collects the class's leaf properties, meaning
those whose range is an `xsd:` type. Object properties that point at another
class become joins and not columns.

Then it branches on `nx:shape`:

- A `FLAT` class projects one column per property: `SELECT "col" AS "<property IRI>", … FROM ${SNAPSHOT}`.
- A `DOCUMENT` class parses its iterator into struct-field accesses and `UNNEST` laterals, then projects each property off the resulting row expression.

Either way the columns are aliased to full property IRIs, which do not collide
across sources the way labels do. The SQL ends in the `${SNAPSHOT}`
placeholder, which the consumer binds later. [The two wrapper
fields](./wrapper-fields.md) explains which copy of the SQL runs.

### Types

Bootstrapping records a type as an `rdfs:range` and does not cast anything.
The methods differ in how much they know.

- CSV types every column `xsd:string`, and nothing later rewrites that range: profiling measures the values but leaves the graph alone. The query engine therefore reads every CSV column as text. Upload Parquet when column types matter.
- Parquet and object storage map the DuckDB column type to `xsd:string`, `xsd:integer`, `xsd:double`, `xsd:decimal`, `xsd:boolean`, `xsd:date` or `xsd:dateTime`. Anything else, including `INTERVAL`, becomes `xsd:string`.
- JDBC maps the JDBC type in the same way, with `BIGINT` as `xsd:long` and time-of-day columns as `xsd:time`.
- Iceberg maps its own type system.
- JSON reads the type off every value of a key, in every record: `xsd:boolean`, `xsd:integer`, or `xsd:double` for any non-integral number. The values widen as they are read. An integer and a non-integral number give `xsd:double`, and any other two different types give `xsd:string`. A null says nothing about the type, so a key that is only ever null, or an array that is only ever empty, is `xsd:string`. When one key holds an object or an array in some records and something of another kind in others, it becomes one `xsd:string` property that holds each value's JSON text. It gets no nested class and is not unnested, because the reader reads such a key as one JSON value.

Widening happens later, in the query engine. When several sources contribute
to one integrated class, the engine folds their ranges pairwise. Equal types
stay as they are. `BIGINT` with `DECIMAL` gives `DECIMAL`, and `BIGINT` or
`DECIMAL` with `DOUBLE` gives `DOUBLE`. Every other disagreement, including
`DATE` against `TIMESTAMP`, falls back to `VARCHAR` and never fails the
compile. A range the engine has no SQL type for, `xsd:time` included, is read as
`VARCHAR` too.

## Rules that hold across methods

Shape is explicit. A connector states `FLAT` or `DOCUMENT` when it writes the
class, and `WrapperSqlBuilder` reads that triple. It does not infer the shape
from `nx:format`. A format names a reader and does not say whether the rows are
flat: an Iceberg table inferred as a document would get a wrapper that reads
`"db"."researchers"` as a struct path and binds to nothing. Only the JSON
method writes `DOCUMENT`. Even a JSON object read from a bucket is `FLAT`,
because there the columns come from `DESCRIBE`, one per top-level field. A graph written before `nx:shape` existed still gets a
format-based inference, narrowed to "JSON means document".

Arrays follow three rules, all in the JSON method:

- An array of objects becomes its own class, with an iterator ending in `[*]`.
- An array of primitives stays a property of the owning class and is unnested to rows, one row per element.
- A JSON object with two array-of-primitive fields is refused. The rule applies to the merged shape, so two such fields in two different records of one class are refused too. Two `UNNEST` laterals over one row are a cross join, so a record with three tags and two colours would become six rows and multiply every count. Bootstrapping fails with `BOOTSTRAP_FAILED`, the job fails and the dataset is marked `FAILED`. The message names the object's path and both fields and says that unnesting both would multiply every row. `WrapperSqlBuilder` repeats the refusal for a graph that reached it another way: that class then gets no wrapper, and a warning is logged.

Arrays are never flattened to `LIST` columns. Restructure or remove one of the
two fields, or split the array into objects.

One JSON class may hold at most 1000 different keys across all its records.
A document with more is usually a map keyed by data, such as one key per id or
per date, rather than records with named fields. It is refused with
`BOOTSTRAP_FAILED`, and the message names the class path and the limit. Turn
such a map into an array of objects.

A JSON file must hold records that are objects. An empty file, a file whose
records are numbers, strings or arrays, and a file that has object records
beside others are refused with `BOOTSTRAP_FAILED`.

Four kinds of key are refused the same way, because the class they would give
could not be read by any query: an empty key, a key that ends in `[*]`, a key
with a dot that holds an object or an array (a scalar under such a key is
fine), and a key that appears twice in one object. The message names the key;
rename it in the file. An integer too large for a 64-bit integer makes its
column a double.

Two more rules complete the picture. A class with no leaf properties gets no
wrapper. And re-running a method is idempotent, since `WrapperGenerator`
clears the old wrapper triples first.

The connector contract kit enforces the model. The CSV, Parquet, JSON, JDBC and
Iceberg connector tests extend `SourceConnectorContract` (in `aran-core`'s test
fixtures), which fails a connector whose classes omit `nx:shape` or declare a
shape other than the one the kind is expected to have. A new kind whose test
extends the kit cannot ship a class that downstream stages would have to guess
about. The object-storage connector does not run the kit yet.

## What the common model buys

```mermaid
flowchart LR
  accTitle: Many connectors, one schema graph
  accDescr: Six groups of source kinds are each learned by their own method. All of them write the same class, property and wrapper triples into the tenant schema graph. Integration, profiling, join discovery and the query engine read only that graph.
  CSV["CSV"]
  PQ["Parquet<br/>and Singer streams"]
  JS["JSON"]
  DB["Relational table"]
  IC["Iceberg table"]
  OS["Object storage"]
  G[("Schema graph<br/><i>classes, properties,<br/>nx:wrapperSql, nx:shape</i>")]
  INT["Integration"]
  PRO["Profiling and<br/>join discovery"]
  QE["Query engine"]

  CSV --> G
  PQ --> G
  JS --> G
  DB --> G
  IC --> G
  OS --> G
  G --> INT
  G --> PRO
  G --> QE

  classDef box fill:#7c3aed,stroke:#5b21b6,color:#ffffff
  classDef store fill:#4b4b57,stroke:#33333d,color:#ffffff
  class CSV,PQ,JS,DB,IC,OS,INT,PRO,QE box
  class G store
```

The consumers on the right never branch on the kind of source. Integration
aligns classes and properties, profiling measures columns of a class, and
the query engine builds its mapping catalog with SPARQL over the graph and
unfolds each source view through its wrapper SQL. The only per-kind decision
downstream is how the `${SNAPSHOT}` placeholder is bound: a view over a lake
snapshot, or a live scan of the source. That decision lives in the query
engine's resolver and not in the graph.

The same property makes a new kind cheap. A connector that emits the target
model, and declares its shape, gets integration, profiling, join discovery and
querying without a change to any of them.

## Related

- [Bootstrapping and the schema graph](./bootstrapping-and-the-schema-graph.mdx): versions, integration and drift.
- [The two wrapper fields](./wrapper-fields.md): which wrapper SQL runs.
- [Write wrapper SQL](../use/write-wrapper-sql.md): editing the SQL a class runs.
- [Repositories](../reference/source-kinds/index.md): the source kinds from the user's side.
