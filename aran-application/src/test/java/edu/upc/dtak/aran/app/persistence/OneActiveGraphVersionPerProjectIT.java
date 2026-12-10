package edu.upc.dtak.aran.app.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Arrays;
import java.util.Locale;
import java.util.UUID;
import java.util.stream.Collectors;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

/**
 * V56 against a real PostgreSQL: at most one ACTIVE schema version per project, version numbers
 * unique per project, and the backfill that attributes each existing version to the project whose
 * run drafted or promoted it.
 *
 * <p>An integration test because a partial index has no JPA form and {@code ddl-auto: validate}
 * checks no index: only a real server refusing the row proves the rule. The backfill is asserted
 * with the migration's own statements, not a transcription of them.
 */
@DisplayName("One ACTIVE graph version per project, numbered per project (V56)")
class OneActiveGraphVersionPerProjectIT extends BaseIntegrationTest {

    private static final String MIGRATION = "db/migration/V56__graph_version_per_project.sql";

    @Autowired JdbcTemplate jdbc;

    private UUID tenant() {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO tenant (id, slug, name, created_at) VALUES (?, ?, ?, ?)",
                id, "v56-" + id.toString().substring(0, 8), "V56 Tenant", Timestamp.from(Instant.now()));
        return id;
    }

    /** Through JDBC like every other row here: a JPA save would not be flushed before them. */
    private UUID project(UUID tenantId) {
        UUID userId = UUID.randomUUID();
        jdbc.update("INSERT INTO app_user (id, subject, email, display_name) VALUES (?, ?, ?, ?)",
                userId, "v56-" + userId, "v56@example.org", "V56");
        UUID projectId = UUID.randomUUID();
        jdbc.update("INSERT INTO project (id, tenant_id, name, created_by) VALUES (?, ?, ?, ?)",
                projectId, tenantId, "V56 project " + projectId, userId);
        return projectId;
    }

    private UUID insertVersion(UUID tenantId, @Nullable UUID projectId, int versionNumber, String status) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO tenant_graph_version (id, tenant_id, project_id, version_number, status, created_at)
                VALUES (?, ?, ?, ?, ?, ?)""",
                id, tenantId, projectId, versionNumber, status, Timestamp.from(Instant.now()));
        return id;
    }

    private @Nullable String statusOf(UUID versionId) {
        return jdbc.query("SELECT status FROM tenant_graph_version WHERE id = ?",
                rs -> rs.next() ? rs.getString(1) : null, versionId);
    }

    private @Nullable UUID projectOf(UUID versionId) {
        return jdbc.query("SELECT project_id FROM tenant_graph_version WHERE id = ?",
                rs -> rs.next() ? rs.getObject(1, UUID.class) : null, versionId);
    }

    /** A run of {@code projectId}'s model that drafted {@code draft} and promoted {@code promoted}. */
    private void run(UUID tenantId, UUID projectId, @Nullable UUID draft, @Nullable UUID promoted) {
        UUID model = jdbc.query("SELECT id FROM integration_model WHERE tenant_id = ? AND project_id = ?",
                rs -> rs.next() ? rs.getObject(1, UUID.class) : null, tenantId, projectId);
        if (model == null) {
            model = UUID.randomUUID();
            jdbc.update("INSERT INTO integration_model (id, tenant_id, project_id) VALUES (?, ?, ?)",
                    model, tenantId, projectId);
        }
        jdbc.update("""
                INSERT INTO integration_run (id, tenant_id, model_id, mode, status, draft_version_id,
                                             promoted_version_id)
                VALUES (?, ?, ?, 'REBUILD', 'PROMOTED', ?, ?)""",
                UUID.randomUUID(), tenantId, model, draft, promoted);
    }

    /** One statement of the migration, by its leading words; refuses an ambiguous prefix. */
    private static String migrationStatementStartingWith(String prefix) {
        String sql;
        try {
            sql = new ClassPathResource(MIGRATION).getContentAsString(StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException("V56 is not on the test classpath: " + MIGRATION, e);
        }
        String withoutComments = sql.lines()
                .map(line -> line.replaceAll("--.*$", ""))
                .collect(Collectors.joining("\n"));
        var matches = Arrays.stream(withoutComments.split(";"))
                .map(String::trim)
                .filter(s -> s.toUpperCase(Locale.ROOT).replaceAll("\\s+", " ").startsWith(prefix))
                .toList();
        assertThat(matches).as("exactly one statement in V56 starts with '%s'", prefix).hasSize(1);
        return matches.getFirst();
    }

    @Test
    @Transactional
    @DisplayName("a second ACTIVE version in the same project is refused by the database")
    void secondActiveVersionForOneProjectIsRefused() {
        UUID tenantId = tenant();
        UUID projectId = project(tenantId);
        insertVersion(tenantId, projectId, 1, "ACTIVE");

        assertThatThrownBy(() -> insertVersion(tenantId, projectId, 2, "ACTIVE"))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    @Transactional
    @DisplayName("two projects of one organisation each have an ACTIVE v1")
    void twoProjectsEachHaveTheirOwnActiveV1() {
        UUID tenantId = tenant();
        UUID first = insertVersion(tenantId, project(tenantId), 1, "ACTIVE");
        UUID second = insertVersion(tenantId, project(tenantId), 1, "ACTIVE");

        assertThat(statusOf(first)).isEqualTo("ACTIVE");
        assertThat(statusOf(second)).isEqualTo("ACTIVE");
    }

    @Test
    @Transactional
    @DisplayName("a version number is unique within its project")
    void aVersionNumberIsUniqueWithinItsProject() {
        UUID tenantId = tenant();
        UUID projectId = project(tenantId);
        insertVersion(tenantId, projectId, 1, "HISTORICAL");

        assertThatThrownBy(() -> insertVersion(tenantId, projectId, 1, "DRAFT"))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    @Transactional
    @DisplayName("a version must name a project")
    void aVersionMustNameAProject() {
        UUID tenantId = tenant();

        assertThatThrownBy(() -> insertVersion(tenantId, null, 1, "DRAFT"))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    @Transactional
    @DisplayName("the backfill gives each version its run's project, deletes a version no run produced, and leaves none ACTIVE")
    void theBackfillAttributesVersionsToTheirRunsProject() {
        // Reproduce the pre-V56 shape for this test only: Postgres DDL is transactional, so the
        // rollback restores the constraints.
        jdbc.execute("ALTER TABLE tenant_graph_version ALTER COLUMN project_id DROP NOT NULL");
        jdbc.execute("DROP INDEX uq_tenant_graph_version_one_active");
        jdbc.execute("ALTER TABLE tenant_graph_version DROP CONSTRAINT uq_tenant_graph_version_project_num");
        UUID tenantId = tenant();
        UUID papers = project(tenantId);
        UUID finance = project(tenantId);
        UUID promotedByPapers = insertVersion(tenantId, null, 1, "HISTORICAL");
        UUID draftedByFinance = insertVersion(tenantId, null, 2, "ACTIVE");
        UUID noRun = insertVersion(tenantId, null, 3, "HISTORICAL");
        run(tenantId, papers, promotedByPapers, promotedByPapers);
        run(tenantId, finance, draftedByFinance, null);

        jdbc.execute(migrationStatementStartingWith("UPDATE TENANT_GRAPH_VERSION V"));
        jdbc.execute(migrationStatementStartingWith("DELETE FROM TENANT_GRAPH_VERSION"));
        jdbc.execute(migrationStatementStartingWith("UPDATE TENANT_GRAPH_VERSION SET STATUS"));

        assertThat(projectOf(promotedByPapers)).isEqualTo(papers);
        assertThat(projectOf(draftedByFinance)).isEqualTo(finance);
        assertThat(statusOf(noRun)).as("a version no run produced names no project and is deleted").isNull();
        assertThat(statusOf(draftedByFinance))
                .as("no project's live graph holds anything after the upgrade, so none stays ACTIVE")
                .isEqualTo("HISTORICAL");
        assertThatCode(() -> jdbc.execute(migrationStatementStartingWith("CREATE UNIQUE INDEX")))
                .doesNotThrowAnyException();
    }
}
