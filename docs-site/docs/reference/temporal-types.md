---
title: 'Dates and timestamps over JDBC'
sidebar_label: 'Dates and timestamps over JDBC'
description: 'What a JDBC client gets back for a date, a timestamp, a time zone and a time of day, on each of the three schemas.'
# Diátaxis mode: reference
---

A JDBC client can read a date or a timestamp from Aran on all three schemas.
This page lists what comes back and which temporal types Aran does not
support.

Everything below is for the Avatica remote driver, version 1.27.0. See
[Connect a JDBC client](../tools/jdbc.md) for the connection itself.

## Dates and timestamps

| Column type | `getObject` returns | `getString` returns | Typed getter |
| --- | --- | --- | --- |
| A date | `java.sql.Date` | `2024-03-15` | `getDate` |
| A date and time | `java.sql.Timestamp` | `2024-03-15 10:30:00` | `getTimestamp` |

All three accessors work, on `graph`, on `products`, and on `sources`.

The value you read is the value that was stored. It does not move with your
client's time zone, or with the server's.

:::note[Timestamp text has no fractional seconds]
`getString` on a timestamp always renders whole seconds. A stored value of
`10:30:00.512` reads back as `10:30:00`. Use `getTimestamp` when you need
the value itself; the text form cannot carry sub-second precision today.
:::

## Read the type off the result set, not off `getColumns`

`DatabaseMetaData.getColumns` reports every column of the `graph` and
`sources` schemas as `VARCHAR`. That is not what a query returns. Those two
schemas do not record column types, so Aran learns a column's real type when
the query runs.

`ResultSetMetaData` on an actual result is correct on every schema. A date
column reports `DATE` there, and gives you a date.

`products` is the exception: its `getColumns` types are real. Aran records a
materialised product's columns when it writes the snapshot, and a virtual
product's columns when somebody creates it.

A tool that plans its work from `getColumns`, as a BI tool typically does,
therefore treats a `graph` date as text. Run the query and read its metadata
instead.

## Time zones

A source column that carries a time zone, such as PostgreSQL's
`timestamptz`, behaves differently on each schema.

- On **`sources`**, it comes back as **text**: a date and time with an
  offset, naming the same instant as the source value. The source's own
  offset is not kept, so a stored `2024-03-15 10:30:00+02` can come back
  with a different offset. Parse the text and compare instants, not the
  text itself.
- On **`graph`** and **`products`**, it is a plain timestamp with no zone,
  and the value is in UTC. Aran converts the instant to UTC and then drops
  the zone. Every query session runs in UTC, whatever the time zone of the
  server or of your client, so a stored `2024-03-15 10:30:00+02` reads back
  as `2024-03-15 08:30:00`.

Store a time zone in its own column if it matters to you.

## Time of day is not supported

A column holding a time with no date is the one temporal type Aran does not
carry end to end.

- On **`graph`** and **`products`**, such a column is never a time. Aran
  reads it as text.
- On **`sources`**, a time column from an imported table can appear as a
  time. No real client has ever read one back, so treat it as unverified
  rather than as working.

Store a time of day as text, or as a full date and time, if a client has to
read it.

## `products._products.last_refreshed`

The product registry's `last_refreshed` column is a timestamp, and a client
reads it like any other.

It is `NULL` for a [virtual
product](../how-it-works/virtual-data-products.md), as is `row_count`. Nothing
is missing: a virtual product recomputes on every read, so there is no
refresh to report.

Its text form is whole seconds, as above. Do not use it to compare two
refreshes within the same second.

## Known limitations

- A timestamp's text form loses sub-second precision. The stored value keeps
  it, but `getString` does not show it.
- `getColumns` types are text on `graph` and `sources`. Only the result set
  knows the real type.
- A time-of-day column is unverified, and is text on two of the three schemas.
- A time zone does not survive into `graph` or `products`. The value there is
  the UTC wall-clock time.

## Related

- [Connect a JDBC client](../tools/jdbc.md): connecting, and the three schemas.
- [Typed columns and cost-based plans](../how-it-works/typed-columns-and-costing.md): where an integrated column's type comes from.
- [Materialised and virtual data products](../how-it-works/virtual-data-products.md): why `last_refreshed` is empty for some products.
