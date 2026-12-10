package edu.upc.dtak.aran.app.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.ObjectStorageRepository;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectRepository;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.domain.Tenant;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * A repository's password and secret key are stored encrypted, and the ciphertext is longer than
 * the value. Against V6's VARCHAR(255) a value of a few hundred characters (a long-lived cloud
 * token, a generated key) failed the save with a database error; V53 makes both columns TEXT.
 * Committing, so each test mints its own tenant and project.
 */
@DisplayName("a long repository secret is saved and read back (V53)")
class LongRepositorySecretIT extends BaseIntegrationTest {

    /** A generated 400-character value, not a credential. */
    private static final String LONG_VALUE = "x".repeat(400);

    @Autowired DataRepositoryRepository repositories;
    @Autowired ProjectRepository projects;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;

    private TenantContext ctx;
    private UUID tenantId;
    private Project project;

    @BeforeEach
    void setUp() {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        UUID userId = UUID.randomUUID();
        tenantId = UUID.randomUUID();
        users.save(new User(userId, "sub-" + suffix, suffix + "@test.com", "Test User", Instant.now()));
        tenants.save(new Tenant(tenantId, "tenant-" + suffix, "Tenant", Instant.now()));
        ctx = new TenantContext(tenantId.toString());
        project = projects.save(ctx, new Project(
                UUID.randomUUID(), tenantId, "Secrets-" + suffix, "", userId, Instant.now()));
    }

    @Test
    @DisplayName("a relational repository with a 400-character password")
    void longPassword() {
        UUID id = UUID.randomUUID();
        repositories.save(ctx, new RelationalDatabaseRepository(id, project.id(), tenantId,
                "warehouse", "", "POSTGRESQL", "127.0.0.1", 5432, "db", "user", LONG_VALUE,
                "public", true));

        RelationalDatabaseRepository back =
                (RelationalDatabaseRepository) repositories.findById(ctx, id).orElseThrow();
        assertThat(back.password().equals(LONG_VALUE)).as("password read back unchanged").isTrue();
    }

    @Test
    @DisplayName("an object-storage repository with a 400-character secret key")
    void longSecretKey() {
        UUID id = UUID.randomUUID();
        repositories.save(ctx, new ObjectStorageRepository(id, project.id(), tenantId, "bucket", "",
                "S3", "http://127.0.0.1:9000", "data", "access", LONG_VALUE, "us-east-1"));

        ObjectStorageRepository back =
                (ObjectStorageRepository) repositories.findById(ctx, id).orElseThrow();
        assertThat(back.secretKey().equals(LONG_VALUE)).as("secret key read back unchanged").isTrue();
    }
}
