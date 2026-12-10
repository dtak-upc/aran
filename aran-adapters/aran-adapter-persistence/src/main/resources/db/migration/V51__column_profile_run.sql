-- UI Tier D4 (profile overview grid, audit J3-F10): what a profiling run observed about the thing
-- it profiled, beyond the column_profile rows it stored.
--
-- A generation's rows say what each profiled column looks like. They cannot say how many rows the
-- run read, how long it took, or which columns it did NOT profile — and the last is what the Profile
-- tab was silently wrong about: freyja emits no profile for an entirely NULL column (nothing to
-- measure), and none for a column whose distribution query failed, so both read as "the column is
-- not there". The run's summary names them.
--
-- One row per generation, the key column_profile rows are replaced under (V36): a re-profile
-- replaces its own summary and never another generation's. NULLS NOT DISTINCT because class_iri is
-- NULL for the SNAPSHOT generation — two summaries of one snapshot must still collide.
--
-- excluded_json / errors_json are opaque JSON arrays of {column, reason}, read whole and only ever
-- written by the profiling operator; there is no query that filters on them, so no shredding.
--
-- Nullable-free on purpose and no backfill: a generation profiled before this table existed simply
-- has no summary row, and the tab then says nothing about its row count rather than guessing one.
-- ON DELETE CASCADE: a deleted dataset takes its summaries with it, as it does its profiles (V10).
CREATE TABLE column_profile_run (
    id             UUID PRIMARY KEY,
    tenant_id      UUID         NOT NULL,
    dataset_id     UUID         NOT NULL REFERENCES dataset(id) ON DELETE CASCADE,
    subject        VARCHAR(24)  NOT NULL,
    class_iri      VARCHAR(512),
    row_count      BIGINT       NOT NULL,
    elapsed_ms     BIGINT       NOT NULL,
    profiled_at    TIMESTAMPTZ  NOT NULL,
    excluded_json  TEXT         NOT NULL DEFAULT '[]',
    errors_json    TEXT         NOT NULL DEFAULT '[]',
    CONSTRAINT uq_column_profile_run_generation
        UNIQUE NULLS NOT DISTINCT (dataset_id, subject, class_iri)
);

CREATE INDEX idx_column_profile_run_dataset ON column_profile_run (dataset_id);
