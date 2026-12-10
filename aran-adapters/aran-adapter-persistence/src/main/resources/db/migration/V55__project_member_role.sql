-- A project member's role: VIEWER reads the project, EDITOR also changes its content, ADMIN also
-- manages its members. Before this a member could do all three, so every existing row becomes an
-- EDITOR (nobody loses a change they could make), and one member per project becomes its ADMIN:
-- the project's creator when still a member, otherwise its earliest member. A project must keep an
-- admin (the service refuses to remove or demote the last one); the backfill gives every project
-- that has members one, and a project with no members is managed by the organization's owners.
--
-- The CHECK is the database's own guard: Hibernate's ddl-auto=validate compares columns, not
-- check constraints, so ProjectMemberRoleMigrationIT is what proves this one is enforced.
ALTER TABLE project_member ADD COLUMN role VARCHAR(16) NOT NULL DEFAULT 'EDITOR';
ALTER TABLE project_member ALTER COLUMN role DROP DEFAULT;
ALTER TABLE project_member ADD CONSTRAINT ck_project_member_role
    CHECK (role IN ('VIEWER', 'EDITOR', 'ADMIN'));

UPDATE project_member pm
   SET role = 'ADMIN'
  FROM project p
 WHERE p.id = pm.project_id
   AND p.created_by = pm.user_id;

UPDATE project_member pm
   SET role = 'ADMIN'
 WHERE pm.id IN (
       SELECT DISTINCT ON (m.project_id) m.id
         FROM project_member m
        WHERE NOT EXISTS (SELECT 1 FROM project_member a
                           WHERE a.project_id = m.project_id AND a.role = 'ADMIN')
        ORDER BY m.project_id, m.added_at, m.id);
