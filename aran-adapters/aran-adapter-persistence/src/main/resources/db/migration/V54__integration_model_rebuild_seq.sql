-- A counter of the model edits that can mark it as needing a full rebuild, and the value a run saw.
--
-- rebuild_required was cleared by every promote of a full rebuild. A rebuild reads the model when it
-- starts, so an edit made while it ran (a wrapper saved, an applied alignment rejected) was in
-- neither the promoted draft nor the flag, and the next incremental add was accepted over a model
-- the active schema no longer matched. Each such edit now adds one to rebuild_seq in the same
-- statement that may set the flag; a run records the value before it reads the model, and its
-- promote clears the flag only when the two are still equal.
--
-- model_rebuild_seq is NULL for a run created before this column existed. Its promote clears the
-- flag as it always did: there is nothing to compare against.
ALTER TABLE integration_model ADD COLUMN rebuild_seq BIGINT NOT NULL DEFAULT 0;
ALTER TABLE integration_run ADD COLUMN model_rebuild_seq BIGINT;
