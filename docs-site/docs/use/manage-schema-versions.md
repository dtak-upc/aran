---
title: 'Compare, promote and roll back schema versions'
sidebar_label: 'Manage schema versions'
description: 'Read the version history, compare two versions, promote a draft with notes, and roll the active schema back to an earlier version.'
# Diátaxis mode: how-to
---

Each project has a schema of its own. Every compile writes a schema version of
its project, and the project's queries read exactly one of them, the active
one. The **Schema versions** page lists the active project's versions, compares
any two, promotes a draft and rolls back to an earlier version.

## What a version is

Rebuilding the draft schema on **Alignments** writes a new version with the
status `DRAFT`. Its schema is never edited afterwards; only
its notes can be set when it is promoted. Promoting a draft makes it `ACTIVE`,
and the version that was active becomes `HISTORICAL`.

Each project has one active schema. Every query, data product and enforced
constraint of the project plans against it, and another project's promote never
changes it. A draft changes nothing until it is promoted.

A version records the integrated classes, their properties, each source's
wrapper SQL and the data copy each source class reads. Two things are not part
of a version:

- **Enforced constraints.** They belong to the integration model and apply to
  whichever version is active.
- **Alignments.** They belong to the project's integration model, which no
  version change touches.

## Read the history

Open **Schema versions** from the navigation rail. It lists the versions of
the active project, which the top bar names; choose another project on
**Projects**. The table shows each version's number, status (`ACTIVE`, `DRAFT` or `HISTORICAL`), when it was
created and by whom, when it was promoted, and its notes. The newest version
is first.

## Compare two versions

1. Tick the boxes of two versions. A third tick replaces the first one you ticked.
   To compare a version with the active one, click **Compare with active** on
   its row instead.
2. A panel opens below the table. Its title names the two versions, for example
   `Changes v2 → v3`, and it always reads from the older version to the newer
   one, whichever you ticked first.

The panel lists the classes removed, the classes added, and the classes
changed. For a changed class it lists the properties added and removed, and
says when its wrapper SQL changed. A class name opens the class's page when the
class is in the active schema.

The comparison is in the page address (`?compare=2..3`), so you can send it as
a link.

The comparison does not show a change of data copy. Two versions compiled
before and after a dataset refresh can read different copies and still show no
change. See [When a version reads new data](#when-a-version-reads-new-data).

## Promote a draft

Promote from **Alignments**, in the **Compile · Promote** stage, after you
rebuild the draft. See
[Compile and promote](./align-and-integrate-schemas.md#compile-and-promote).
**Schema versions** offers the same promote on a `DRAFT` row, with a place for
notes:

1. Click **Promote** on the draft's row.
2. Read the confirmation, **Promote v*N* (this project)**. It compares the draft
   with the active schema it replaces, read when the dialog opens, and lists
   the classes it removes, adds and changes. Queries, virtual products and
   enforced constraints over a removed class stop working. When the draft has
   become the active version since the page was read (promoted from another
   tab, or by another member), the dialog says so and offers no promote.
3. Read **What this takes with it**, also read when the dialog opens. It names
   each data product of the project that reads a class the draft removes: a
   virtual product stops working, and a materialised product keeps serving its
   snapshot but its next refresh fails. It names each product that reads a
   class the draft changes; whether such a product still works is not known
   until it runs, so it is not called broken. It counts the materialised
   products that turn stale, and lists the enforced rules on a removed class,
   which stop applying. Each list shows five and counts the rest. When nothing
   is reached it says so; when this part cannot be read it says so, and you can
   still promote.
4. Optionally type notes. They are stored on the version and shown in the
   history. A rebuild writes no notes of its own, so the field starts empty.
5. Click **Promote v*N* (this project)**.

The page stays on the history and says **v*N* is live now.**, with
**Query it in the workbench**.

A promote affects the draft's project only. Every `READY` materialised product
of that project created under another version turns `STALE`; other projects'
products are untouched. Which classes a product reads is worked out against
the active schema, before the promote. Over the API:
`GET /api/schema/versions/{id}/promote-impact`.

A draft the server would not promote keeps its **Promote** disabled, and a
sentence above the history says why: a newer compile of the same model replaced
it (promote the newest draft, or rebuild), or it was already promoted. Drafts
refused for the same reason share one sentence that names them all. The
version list carries the same answer as `canPromote` and `promoteRefusal`.

Only editors and admins of the draft's project can promote it, here as on
**Alignments**. A viewer of the project cannot, and neither can an
organisation owner who is not an editor or admin of it.

## Roll back

A rollback makes an earlier version's schema active again.

1. Click **Rollback** on a `HISTORICAL` row.
2. The confirmation, **Roll back to v*N* (this project)?**, lists every class
   the rollback removes, adds and changes against the active schema.
3. Type the version number and click **Roll back**.

A version newer than the active one, which an earlier rollback left behind,
is put back the same way, with **Restore** instead of **Rollback**. Its
confirmation reads **Restore v*N* (this project)?**, and its button
**Restore**.

A rollback does not reactivate the old version. Aran copies that version's
schema into a new version and promotes it, so the history gains a new version
number with the old shape, and the version that was active becomes
`HISTORICAL`. Every query of the project reads it at once; other projects are
not affected.
The new version's notes say `Rollback to version N`, naming the version it
copies.

What a rollback does:

- Queries read the data copies the old version recorded. A dataset refreshed
  or re-uploaded since then is read as it was when that version was compiled.
  A dataset read live is still read live.
- Every `READY` materialised product of the project created under another
  version turns `STALE`. Products keep serving the rows they already hold.

What a rollback does not undo:

- **The integration model.** Alignments are unchanged, so the project's next
  rebuild brings back what the rollback removed. Until the project rebuilds and
  promotes, its **Add without re-reading the others** is refused, because its
  baseline is no longer the active schema.
- **Enforced constraints.** They stay as they are; a constraint on a class the
  rollback removed stops applying.
- **Data products.** No product is rebuilt and none is deleted.
- **Data copies.** No copy is deleted, and a dataset keeps its newest copy for
  the next rebuild.

Who can roll back follows who can promote. An owner can roll back to any
`HISTORICAL` version. Anyone else can roll back only within a project where
they are an editor or an admin. The page shows **Rollback** only on the rows
where you may use it.

## When a version reads new data

A version records which copy of each dataset it reads. Refreshing a dataset,
or uploading a new version of a file, makes a new copy, but the active version
keeps reading the copy it recorded. To make queries read the new copy, rebuild
the draft schema on **Alignments** and promote it. Each dataset's
**Overview** says which version queries read it in, and whether that version
reads its newest copy. See
[Bootstrap and profile a dataset](./bootstrap-and-profile-a-dataset.md#refresh-an-imported-dataset).

## If the page stops waiting

A promote or a rollback can take longer than the page waits. The dialog then
closes, and a line above the table says whether the change landed, with
**Check again**. Check before you try again.

If a promote from **Alignments** made its version active but failed before it
recorded the project's baseline, promoting the same draft again finishes the
promote instead of refusing it.

## When the model changed during a rebuild

A rebuild reads the integration model when it starts. Some edits made after
that, while the rebuild runs or before its draft is promoted, are not in the
draft: a saved wrapper, a removed source, a drift repair, or an accepted
alignment that is rejected, relabelled or deleted. Editing a suggestion or a
rejected alignment does not count, because no rebuild reads them. Promoting
such a draft still works, and **Alignments** then says:

> Promoted. The model changed after this draft was built. Those changes are
> not live: rebuild to include them.

The model stays marked for a full rebuild, so **Add without re-reading the
others** is refused with `REBUILD_REQUIRED` until a rebuild that includes the
change is promoted. Over the API, the promote's response carries
`laterModelChanges: true`.

## When two people promote at once

Promotes and rollbacks in one organisation happen one at a time, whichever
project they belong to. A second one
waits until the first has finished, then runs against the schema the first
left. Two promotes of the same draft give one promote; the second is refused
with `409` and the error code `NOT_A_DRAFT`, because the draft is already
active.

If a promote fails while or after it replaces the active schema, Aran puts the
previous active schema back before it reports the error. Queries keep reading
the version the history shows as `ACTIVE`.

## Known limitations

- If the Aran server stops in the middle of a promote or a rollback, between
  replacing the active schema and recording the new status in the history,
  nothing repairs this at the next start. Queries then read the new schema
  while the history still shows the old version as `ACTIVE`. The next promote
  or rollback ends the mismatch.

## Over the API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/schema/versions?projectId=…` | One project's history, newest first |
| `GET` | `/api/schema/versions/{a}/diff/{b}` | What changes from `a` to `b`, two versions of one project; across projects it is a `400` |
| `POST` | `/api/graph/promote/{draftVersionId}` | Promote a draft; the body may carry notes |
| `POST` | `/api/schema/versions/{id}/rollback` | Roll back to a `HISTORICAL` version |

Each history row carries `canRollBack`: whether the server would accept a
rollback to that version from you. A rollback of a version that is not
`HISTORICAL` is refused with `400`, and one the rule above does not allow
with `403`.

## Related

- [Align and integrate schemas](./align-and-integrate-schemas.md): compile and promote from a project.
- [Integrate incrementally](./integrate-incrementally.md): why a rollback forces the next rebuild.
- [Create a data product](./create-a-data-product.md#refresh-it-later): what `STALE` means for a product.
