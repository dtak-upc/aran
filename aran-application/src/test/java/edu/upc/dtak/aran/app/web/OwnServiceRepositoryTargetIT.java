package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectMember;
import edu.upc.dtak.aran.core.domain.ProjectRole;
import edu.upc.dtak.aran.core.domain.ProjectRepository;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.domain.Tenant;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard.BlockedHostException;
import edu.upc.dtak.aran.core.service.DataRepositoryService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.net.URI;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The attack, against the wired application: a member points a PostgreSQL repository at Aran's
 * own metadata database. The private-network block is off, as it is by default, so only the own
 * service list stands between the member and every organization's rows. The list is built from
 * the configuration the application already has ({@code spring.datasource.url} here), so this
 * also proves the wiring: one guard bean, shared by the repository service.
 */
@DisplayName("Aran's own metadata database is never a data source")
class OwnServiceRepositoryTargetIT extends BaseIntegrationTest {

    @Autowired DataRepositoryService repositories;
    @Autowired DataRepositoryRepository repositoryStore;
    @Autowired ProjectRepository projects;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;

    @Value("${spring.datasource.url}") String datasourceUrl;

    private AuthenticatedUser caller;
    private TenantContext ctx;
    private UUID projectId;

    @BeforeEach
    void setUp() {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        UUID userId = UUID.randomUUID();
        UUID tenantId = UUID.randomUUID();
        users.save(new User(userId, "sub-" + suffix, suffix + "@test.com", "Test User", Instant.now()));
        tenants.save(new Tenant(tenantId, "tenant-" + suffix, "Tenant", Instant.now()));
        caller = new AuthenticatedUser(userId, "sub-" + suffix, tenantId, TenantRole.OWNER);
        ctx = new TenantContext(tenantId.toString());
        projectId = projects.save(ctx, new Project(
                UUID.randomUUID(), tenantId, "Own-" + suffix, "", userId, Instant.now())).id();
        projects.addMember(ctx, new ProjectMember(UUID.randomUUID(), projectId, userId, Instant.now(), ProjectRole.ADMIN));
    }

    private RelationalDatabaseRepository pointedAtTheMetadataDatabase() {
        URI db = URI.create(datasourceUrl.substring("jdbc:".length()));
        return new RelationalDatabaseRepository(UUID.randomUUID(), projectId, caller.tenantId(),
                "metadata", "", "POSTGRESQL", db.getHost(), db.getPort(), db.getPath().substring(1),
                "someone", "a-guess", "public", true);
    }

    @Test
    @DisplayName("registering it is refused, and nothing is stored")
    void registrationRefused() {
        RelationalDatabaseRepository repository = pointedAtTheMetadataDatabase();

        assertThatThrownBy(() -> repositories.createRepository(caller, projectId, repository))
                .isInstanceOf(BlockedHostException.class)
                .hasMessageEndingWith("is one of Aran's own services and cannot be used as a data source.");
        assertThat(repositoryStore.findById(ctx, repository.id())).isEmpty();
    }

    @Test
    @DisplayName("testing a connection to it is refused before anything is dialled")
    void connectionTestRefused() {
        var result = repositories.testConnection(caller, projectId, pointedAtTheMetadataDatabase());

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("one of Aran's own services");
        assertThat(result.cause()).isEqualTo(edu.upc.dtak.aran.core.domain.ConnectionCause.TARGET_REFUSED);
    }
}
