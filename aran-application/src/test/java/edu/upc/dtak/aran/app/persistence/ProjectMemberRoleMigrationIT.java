package edu.upc.dtak.aran.app.persistence;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * V55 against a real PostgreSQL: the role column's CHECK is enforced, and the backfill leaves every
 * project that has members with exactly one admin — the creator when still a member, else the
 * earliest member — and everyone else an editor.
 *
 * <p>A test database is already migrated, so the backfill test drops the column inside its own
 * transaction, seeds members the way they stood before V55, and runs the migration's statements
 * again. The transaction rolls back, so the schema other tests see is untouched.
 */
@DisplayName("Project member roles (V55)")
class ProjectMemberRoleMigrationIT extends BaseIntegrationTest {

    private static final String MIGRATION = "db/migration/V55__project_member_role.sql";

    @Autowired JdbcTemplate jdbc;

    /** The migration's statements, comments stripped. V55 holds no string literal with a semicolon. */
    private static List<String> migrationStatements() {
        String sql;
        try {
            sql = new ClassPathResource(MIGRATION).getContentAsString(StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException("V55 is not on the test classpath: " + MIGRATION, e);
        }
        String withoutComments = sql.lines()
                .map(line -> line.replaceAll("--.*$", ""))
                .collect(Collectors.joining("\n"));
        return Arrays.stream(withoutComments.split(";"))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toList();
    }

    private UUID tenant() {
        UUID tenantId = UUID.randomUUID();
        jdbc.update("INSERT INTO tenant (id, slug, name, created_at) VALUES (?, ?, ?, ?)",
                tenantId, "v55-" + tenantId.toString().substring(0, 8), "V55", Timestamp.from(Instant.now()));
        return tenantId;
    }

    private UUID user(String name) {
        UUID userId = UUID.randomUUID();
        jdbc.update("INSERT INTO app_user (id, subject, email, display_name) VALUES (?, ?, ?, ?)",
                userId, "v55-" + userId, name + "@example.org", name);
        return userId;
    }

    private UUID project(UUID tenantId, UUID createdBy) {
        UUID projectId = UUID.randomUUID();
        jdbc.update("INSERT INTO project (id, tenant_id, name, created_by) VALUES (?, ?, ?, ?)",
                projectId, tenantId, "V55 " + projectId, createdBy);
        return projectId;
    }

    /** A member row as it stood before V55: no role column. */
    private void memberBeforeV55(UUID projectId, UUID userId, Instant addedAt) {
        jdbc.update("INSERT INTO project_member (id, project_id, user_id, added_at) VALUES (?, ?, ?, ?)",
                UUID.randomUUID(), projectId, userId, Timestamp.from(addedAt));
    }

    private String roleOf(UUID projectId, UUID userId) {
        return jdbc.queryForObject("SELECT role FROM project_member WHERE project_id = ? AND user_id = ?",
                String.class, projectId, userId);
    }

    @Test
    @Transactional
    @DisplayName("the creator who is still a member becomes the admin; a project whose creator left gets its earliest member; the rest are editors")
    void backfill() {
        jdbc.execute("ALTER TABLE project_member DROP COLUMN role");
        UUID tenantId = tenant();
        Instant t0 = Instant.parse("2026-01-01T00:00:00Z");

        UUID creator = user("creator");
        UUID early = user("early");
        UUID late = user("late");
        UUID left = user("left");

        // The creator joined after another member: creatorship, not seniority, decides.
        UUID withCreator = project(tenantId, creator);
        memberBeforeV55(withCreator, early, t0);
        memberBeforeV55(withCreator, creator, t0.plusSeconds(60));
        memberBeforeV55(withCreator, late, t0.plusSeconds(120));

        // The creator is no longer a member: the earliest member is the admin.
        UUID creatorGone = project(tenantId, left);
        memberBeforeV55(creatorGone, late, t0.plusSeconds(120));
        memberBeforeV55(creatorGone, early, t0);

        UUID empty = project(tenantId, creator);

        migrationStatements().forEach(jdbc::execute);

        assertThat(roleOf(withCreator, creator)).isEqualTo("ADMIN");
        assertThat(roleOf(withCreator, early)).isEqualTo("EDITOR");
        assertThat(roleOf(withCreator, late)).isEqualTo("EDITOR");
        assertThat(roleOf(creatorGone, early)).isEqualTo("ADMIN");
        assertThat(roleOf(creatorGone, late)).isEqualTo("EDITOR");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM project_member WHERE project_id = ?",
                Integer.class, empty)).isZero();
        // Across the whole table, not only the rows seeded here: no project with members lacks an admin.
        assertThat(jdbc.queryForObject("""
                SELECT count(DISTINCT m.project_id) FROM project_member m
                 WHERE NOT EXISTS (SELECT 1 FROM project_member a
                                    WHERE a.project_id = m.project_id AND a.role = 'ADMIN')""",
                Integer.class)).isZero();
    }

    @Test
    @Transactional
    @DisplayName("the database refuses a role outside VIEWER, EDITOR and ADMIN, and a member without one")
    void checkIsEnforced() {
        UUID tenantId = tenant();
        UUID user = user("someone");
        UUID projectId = project(tenantId, user);

        // A savepoint keeps the transaction usable after each refused statement.
        jdbc.execute("SAVEPOINT before_owner");
        assertThatThrownBy(() -> jdbc.update(
                "INSERT INTO project_member (id, project_id, user_id, role) VALUES (?, ?, ?, 'OWNER')",
                UUID.randomUUID(), projectId, user))
                .isInstanceOf(DataIntegrityViolationException.class)
                .hasMessageContaining("ck_project_member_role");
        jdbc.execute("ROLLBACK TO SAVEPOINT before_owner");

        assertThatThrownBy(() -> jdbc.update(
                "INSERT INTO project_member (id, project_id, user_id) VALUES (?, ?, ?)",
                UUID.randomUUID(), projectId, user))
                .isInstanceOf(DataIntegrityViolationException.class);
        jdbc.execute("ROLLBACK TO SAVEPOINT before_owner");

        jdbc.update("INSERT INTO project_member (id, project_id, user_id, role) VALUES (?, ?, ?, 'VIEWER')",
                UUID.randomUUID(), projectId, user);
        assertThat(roleOf(projectId, user)).isEqualTo("VIEWER");
    }
}
