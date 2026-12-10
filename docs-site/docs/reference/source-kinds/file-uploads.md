---
title: 'File uploads'
sidebar_label: 'File uploads'
description: 'The FILE_SYSTEM repository type: a named home for CSV, JSON and Parquet files you upload.'
# Diátaxis mode: reference
---

A `FILE_SYSTEM` repository holds the files you upload to it. It has nothing to
connect to: Aran reads no directory on the server for it, and the only way
data gets in is an upload through **Add datasets** or the API.

## Setup

1. **Repositories → Register repository**, pick a project, click **continue** (with only one project you can change, the form opens on it).
2. Choose the **Upload files (no connection needed)** connector.
3. Fill in **Repository Name** and **Description**.
4. Click **Save & Register**. There is nothing else to configure.

Then register datasets under it by uploading files, as described in
[Register a data repository](../../use/register-a-data-repository.md#upload-a-file).

## Supported capabilities

| Capability | Status |
| --- | --- |
| Connection test | Nothing to test. It passes and says the type holds uploads. |
| Browse contents | No. A scan returns an empty list. |
| Preview by name | No. Refused as unavailable for this type. |
| Import contents | No. There is no upstream to import from. |
| Live federated query | No. |
| File upload into this repository | Yes (CSV, JSON and Parquet). |

An uploaded file has no upstream, so a dataset under this type cannot be
refreshed. To replace its data, upload a new version.

## Watching an upload, and giving up on it

An upload — a first file or a new version — shows a bar with the bytes sent
and the file's size. **Cancel upload** stops it while the file is still going
out: Aran never received the whole file, so nothing is registered or changed,
and the file and identifier you filled in are still there to send again. Once
the last byte is out the bar says the server is storing the file, and the
button reads **Stop waiting**: Aran already has the file and will finish
registering it whether or not you watch, so check the dataset list before
sending it again.

## Upload a new version

A file exported every quarter does not need a new dataset every quarter. Open
the dataset and, under **Freshness**, choose **Upload new version**. Aran
reads the new file's schema **before** it replaces anything:

- **Nothing an alignment uses changed** — added columns, or none at all. The
  new version becomes the dataset's copy and is bootstrapped as an upload is.
- **A column an alignment uses was renamed or removed.** The new version is
  **held for review**: queries keep reading the current version, and the
  dataset reads **SCHEMA DRIFT**. Its **Review changes** shows what the new
  version would break. Then:
  - **Repair N & apply new version** (N counts the renames you ticked)
    repoints the alignments at the renamed columns and applies it;
  - **Apply new version anyway** applies it and leaves those alignments to
    repair later;
  - **Decide later** leaves it held;
  - **Discard new version** keeps the version the dataset serves, after asking
    you to confirm: a discarded version is gone, so applying that file later
    means uploading it again.
- **Columns whose names give the same identifier moved.** Aran tells such
  columns apart by a suffix in column order, so swapping two of them, or adding
  or removing a column in front of them, gives an identifier to another column.
  The new version is held for review whether or not an alignment uses them, and
  **Review changes** lists each such column as **identifier changed**. There is
  no repair for it: after applying, check the alignments, data products and
  saved queries that use those columns, or rename the columns in the source so
  each gives an identifier of its own. See
  [Bootstrapping methods](../../how-it-works/bootstrapping-methods.md).

The upload's job ends **held for review**, not failed — nothing went wrong, a
decision is waiting. One new version is checked, applied or discarded at a
time: a second upload, an apply or a discard on the same dataset is refused
until the running one finishes. Only one version is ever held: a newer upload
that is also held replaces the held one at once, and a newer upload that
applies cleanly replaces it once that newer version is live — if its bootstrap
fails, the held version is still waiting. While a version is held the dataset
keeps reading **SCHEMA DRIFT**, whatever re-reads its current copy meanwhile,
so its review stays one click away.

A discarded or replaced version is forgotten by Aran, but its file's bytes are
not deleted from the lake: nothing deletes a snapshot yet.

Queries do not read a new version, applied or clean, until you rebuild the
draft schema on **Alignments** and promote it: the active schema version
records which copy it reads, and a new version changes nothing in it. Until
then the dataset's **Overview** says *Queries read an earlier copy of this*,
and a version held for review is noted there as *A new version waits for your
review; queries read the current copy.* See
[Refresh an imported dataset](../../use/bootstrap-and-profile-a-dataset.md#queries-read-the-new-copy-after-the-next-promote).

A dataset read live has no copy to replace, and one imported from a table or
a stream is refreshed from it instead — the new-version upload refuses both
before a byte is sent.

## Configuration reference

| Field | Required | Notes |
| --- | --- | --- |
| `name` | Yes | Rejected if blank. |
| `description` | No | |

There are no credentials and no path. A request that still sends the
`rootPath` field that older versions required is accepted, and the field
is ignored.

## Why there is no directory

Earlier versions bound this type to a directory on the backend host: Aran
listed the files in it, previewed them and probed the path from the
connection test. Nothing could be imported from a listed file, so that
surface only read the server's own filesystem on behalf of any project
member. An operator allowlist, `aran.fs.allowed-roots`, fenced it, and the
whole surface was then removed before the first release. That setting and its
environment variable, `ARAN_FS_ALLOWED_ROOTS`, no longer exist and are ignored
if set. To bring in files that live on a server, upload them.
