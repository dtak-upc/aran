-- V56: each project has its own live schema. A schema version belongs to one project, one version
-- per project is ACTIVE, and version numbers count per project. Before this an organization had one
-- live graph that held one project's compile at a time.
--
-- A version is attributed to the project whose integration model's run drafted or promoted it. A
-- version no run produced (a rollback or restore copy, or a promote of a hand-made draft) names no
-- project and is deleted: there is no way to tell whose it was, and a version without a project
-- would be readable by nobody. Only these rows go. A data product or cube pinned to a deleted
-- version keeps a pin to a version that no longer exists (schema_version_id has no foreign key);
-- a materialized product then goes stale at its project's next promote, as it would for any other
-- earlier pin. The deleted versions' graphs and the old organization-wide live graph stay in
-- Fuseki, unread, because SQL cannot reach Fuseki.
ALTER TABLE tenant_graph_version ADD COLUMN project_id UUID;

UPDATE tenant_graph_version v
   SET project_id = m.project_id
  FROM integration_run r
  JOIN integration_model m ON m.id = r.model_id
 WHERE (r.draft_version_id = v.id OR r.promoted_version_id = v.id)
   AND m.tenant_id = v.tenant_id;

DELETE FROM tenant_graph_version WHERE project_id IS NULL;

-- No version stays ACTIVE. The live graph's name changes from one per organization to one per
-- project, and a migration cannot move a graph in Fuseki, so after the upgrade no project's live
-- graph holds anything. Leaving a row ACTIVE would say a project publishes a schema its queries
-- cannot see. A project publishes again by restoring or promoting one of its versions.
UPDATE tenant_graph_version SET status = 'HISTORICAL' WHERE status = 'ACTIVE';

ALTER TABLE tenant_graph_version ALTER COLUMN project_id SET NOT NULL;
ALTER TABLE tenant_graph_version
    ADD CONSTRAINT fk_tenant_graph_version_project
    FOREIGN KEY (project_id) REFERENCES project (id) ON DELETE CASCADE;

-- Version numbers were unique per organization; they are now unique per project, so each project's
-- first version is v1. The backfilled rows keep their numbers, which were unique per organization
-- and so are unique per project too.
ALTER TABLE tenant_graph_version DROP CONSTRAINT uq_tenant_graph_version_tenant_num;
ALTER TABLE tenant_graph_version
    ADD CONSTRAINT uq_tenant_graph_version_project_num UNIQUE (tenant_id, project_id, version_number);

-- V43's one ACTIVE per organization becomes one ACTIVE per project. A partial index has no JPA
-- form and ddl-auto=validate checks no index, so OneActiveGraphVersionPerProjectIT is the proof.
DROP INDEX uq_tenant_graph_version_one_active;
CREATE UNIQUE INDEX uq_tenant_graph_version_one_active
    ON tenant_graph_version (tenant_id, project_id)
 WHERE status = 'ACTIVE';
