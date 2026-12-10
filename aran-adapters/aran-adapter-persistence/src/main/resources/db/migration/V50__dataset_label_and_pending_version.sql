-- UI Tier C3 (source enrolment): a dataset's display label over its immutable identifier, and a
-- new version of an upload held while its schema change is reviewed.

-- ---------------------------------------------------------------------------
--  dataset.display_label — what people call the dataset (UI-OD8, audit J2-F6).
--
--  dataset.name is the dataset's IDENTIFIER: BootstrapEngine mints every class and property IRI
--  from it, and a dataset read live names its source table with it. Renaming it re-minted the
--  source graph (an upload's next re-bootstrap was held as BREAKING drift) or pointed every
--  query at a table that does not exist (a live dataset). So the identifier no longer changes
--  after registration, and the name a person reads and edits is this column instead.
--
--  NULL means "no label: show the identifier", which is every dataset registered before this
--  migration — no backfill, since copying the name in would make a later identifier-only
--  display look like a label someone chose. Not unique: two datasets may share a label, the
--  identifier is what tells them apart (uq_dataset_repository_name stays the key).
-- ---------------------------------------------------------------------------
ALTER TABLE dataset ADD COLUMN display_label VARCHAR(200);

COMMENT ON COLUMN dataset.display_label IS
    'Editable display name over the immutable identifier dataset.name (UI-OD8). NULL shows the identifier.';

-- ---------------------------------------------------------------------------
--  dataset_pending_version — a new version of an upload, held for review (audit J2-F23).
--
--  Uploading a new file over an uploaded dataset re-bootstraps it. When the new file's schema
--  would break a mapping already compiled into the active schema (a renamed or dropped column),
--  the version is NOT attached: queries keep reading the current copy, and the new copy waits
--  here until a person applies it (optionally repairing the mappings first) or discards it.
--  Attaching first and rolling back on drift, as a refresh does, leaves a window in which
--  queries read the new bytes through wrappers compiled for the old ones (REFRESH_DRIFT-1).
--
--  One row per dataset at most, since the review is of "what the source looks like now", never
--  of a queue of versions: a newer upload that is also held replaces this row at once, and one
--  that applies cleanly releases it once that newer version is live.
-- ---------------------------------------------------------------------------
CREATE TABLE dataset_pending_version (
    dataset_id UUID PRIMARY KEY REFERENCES dataset(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL,
    -- The lake snapshot of the held file. The lake keeps its bytes whatever becomes of this row:
    -- nothing deletes a snapshot (there is no lake GC), so a discarded or superseded held file
    -- stays in the lake, unreferenced.
    snapshot_id VARCHAR(255) NOT NULL,
    -- The uploaded file's own name: bootstrap's format detection reads its extension (F14), and
    -- the review says which file it is about.
    filename VARCHAR(512),
    uploaded_at TIMESTAMPTZ NOT NULL,
    -- Who uploaded it. SET NULL rather than CASCADE: the file does not stop needing a decision
    -- because its uploader's account went away.
    uploaded_by UUID REFERENCES app_user(id) ON DELETE SET NULL
);
