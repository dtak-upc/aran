-- The worksheet store (UI audit W-B9, owner ruling UI-OD5): the workbench's tabs, saved to a
-- project so they outlive one browser and can be read by the project's other members.
--
-- One table, the cube_definition precedent (V41): what a listing screen shows and filters on —
-- project, owner, title, when — are columns; the tabs are ONE opaque JSON document the domain
-- writes and reads whole (`WorksheetTabs`), so the wire shape has exactly one author and a new
-- tab field costs no migration. The document is text and run metadata only (when a tab last ran,
-- how many rows, how long it took, on which schema version) — never a result row: a worksheet is
-- a record of questions, and rows at rest here would be a second, ungoverned copy of the data.
--
-- `version` is the optimistic-concurrency counter behind `If-Match`: every save is a
-- compare-and-set on it, so a save from a second browser that read an older version is refused
-- (409) instead of silently overwriting the first ("Load theirs / Save mine as a copy").
--
-- project_id cascades: a worksheet is the project's working text and means nothing without it.
-- owner_id cascades too — members leave by being disabled, not deleted (UI-OD9), and a worksheet
-- whose owner row is gone could never be saved again by anyone.
CREATE TABLE worksheet (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL,
    project_id UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    owner_id UUID NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    tabs_json TEXT NOT NULL,
    version BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    updated_by UUID
);

-- The listing read is always (tenant, project), most recently saved first.
CREATE INDEX idx_worksheet_tenant_project ON worksheet (tenant_id, project_id, updated_at DESC);

-- Product lineage (W-B10): the worksheet and tab a data product was created from, so the products
-- screen can say "From worksheet X" and open it. Written once, at creation — there is no update
-- path (D12), and the entity maps both columns insert-only.
--
-- ON DELETE SET NULL: deleting a worksheet must not delete, or block, the products built from it;
-- the product keeps its OQL and loses only the link. origin_tab_id is deliberately left in place:
-- a tab id without a worksheet reads "from a worksheet since deleted", which is still true. No
-- foreign key can name a tab (tabs live inside worksheet.tabs_json), so the service checks the tab
-- exists when the product is created, and nothing afterwards.
ALTER TABLE data_product
    ADD COLUMN origin_worksheet_id UUID REFERENCES worksheet(id) ON DELETE SET NULL,
    ADD COLUMN origin_tab_id TEXT;
