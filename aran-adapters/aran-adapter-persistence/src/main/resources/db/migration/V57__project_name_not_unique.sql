-- V57: a project's name is a label, and two projects of an organization may share one.
--
-- The name was unique per organization, so creating a project under a name already in use was
-- refused. A project is a read boundary since V55 and V56, and that refusal told a member the
-- name of a project they cannot read. What tells two projects apart is the id and, for a JDBC
-- catalog, an Iceberg warehouse and the SDK, the handle derived from the name, which gives the
-- later of two like names a suffix.
--
-- idx_project_tenant_id (V1) still serves the lookups by organization.

ALTER TABLE project DROP CONSTRAINT uq_project_tenant_name;
