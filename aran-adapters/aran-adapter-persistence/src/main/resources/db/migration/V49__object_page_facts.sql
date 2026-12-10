-- UI Tier C1 (object pages): two facts the object pages show that nothing recorded.

-- ---------------------------------------------------------------------------
--  dataset.snapshot_at — when the row's current lake copy was attached.
--
--  A data product's page lists the datasets it reads, each with how fresh it is (audit J6-F2: a
--  VIRTUAL product read as "always fresh" over a CSV uploaded a month ago). A refreshed copy has
--  dataset_refresh.last_refresh_at; an upload or a one-off import had no time anywhere. Stamped by
--  the persistence adapter whenever snapshot_id changes, so every path that attaches a copy
--  (upload, import, refresh, re-bootstrap) records it without each remembering to.
--
--  Nullable, no backfill: a copy attached before this column existed has no recorded time, and
--  inferring one from job timestamps would be a guess presented as a record. The page says
--  "taken before Aran recorded when" for it.
-- ---------------------------------------------------------------------------
ALTER TABLE dataset ADD COLUMN snapshot_at TIMESTAMPTZ;

COMMENT ON COLUMN dataset.snapshot_at IS
    'When snapshot_id last changed — the age of the lake copy queries read (UI Tier C1).';

-- ---------------------------------------------------------------------------
--  usage_event.product_id — the data product a read served.
--
--  "Who reads this product, and how" (audit J6-F9) had no answer: a JDBC statement, an Iceberg
--  file and a preview were each metered with no product on the row. Set for a JDBC statement
--  that read exactly one product, an Iceberg file served for one, a product preview (the products
--  page and an agent's read_product share that route) and a materialization.
--
--  No FK, on usage_event's own precedent (a removed person keeps their recorded consumption): a
--  deleted product's reads happened, and its id stays on the rows that metered them.
-- ---------------------------------------------------------------------------
ALTER TABLE usage_event ADD COLUMN product_id UUID;

-- The product page's one query: this product's reads, recently.
CREATE INDEX idx_usage_event_product_time
    ON usage_event (tenant_id, product_id, occurred_at DESC)
    WHERE product_id IS NOT NULL;
