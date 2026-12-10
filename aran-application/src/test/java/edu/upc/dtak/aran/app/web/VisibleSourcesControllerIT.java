package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.Membership;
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
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;

import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.not;
import static org.hamcrest.Matchers.hasItem;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * UI audit J8-F2, the aggregate half (UI Tier C7): the workspace's repository and dataset lists
 * in one read each, over real HTTP and Postgres. What must hold is what the per-project routes
 * already guaranteed, now for the whole list at once — a project the caller is not a member of
 * contributes nothing, another tenant never does, and the wire shapes are the per-project ones
 * (access mode, project id, repository id), so a client joins them exactly as before.
 */
@DisplayName("GET /api/repositories and GET /api/datasets — every visible project at once")
class VisibleSourcesControllerIT extends BaseIntegrationTest {

    @Autowired MockMvc mockMvc;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired LicenseAdminPort licenseAdmin;
    @Autowired ProjectRepository projects;
    @Autowired DataRepositoryRepository repositories;
    @Autowired DatasetRepository datasets;

    private UUID tenantId;
    private TenantContext tenant;
    private User member;
    private String subject;

    @BeforeEach
    void setUp() {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        TenantSeeder.Seeded seeded = seeder.tenant("visible", "Visible", null);
        tenantId = seeded.tenantId();
        tenant = seeded.context();
        subject = "member-" + seeded.suffix();
        member = seeder.member(tenantId, subject, "Member", TenantRole.MEMBER).user();
    }

    private Project project(TenantContext in, UUID inTenant, String name, User... members) {
        Project project = projects.save(in, new Project(
                UUID.randomUUID(), inTenant, name, "", members.length > 0 ? members[0].id() : member.id(),
                Instant.now()));
        for (User m : members) {
            projects.addMember(in, new ProjectMember(UUID.randomUUID(), project.id(), m.id(), Instant.now(), ProjectRole.ADMIN));
        }
        return project;
    }

    @Test
    @DisplayName("lists the repositories and datasets of every project the caller is a member of, in one read each")
    void everyVisibleProject() throws Exception {
        Project papers = project(tenant, tenantId, "papers", member);
        Project venues = project(tenant, tenantId, "venues", member);
        DataRepository files = repositories.save(tenant, new FileSystemRepository(
                UUID.randomUUID(), papers.id(), tenantId, "files", ""));
        DataRepository pg = repositories.save(tenant, new RelationalDatabaseRepository(
                UUID.randomUUID(), venues.id(), tenantId, "prod", "", "POSTGRESQL", "db.example", 5432,
                "shop", "reader", "secret", "public", true));
        datasets.save(tenant, new Dataset(UUID.randomUUID(), files.id(), "acm.csv", "", "snap-1"));
        datasets.save(tenant, new Dataset(UUID.randomUUID(), pg.id(), "orders", "", null));

        mockMvc.perform(get("/api/repositories").with(JwtTestHelper.subject(subject, tenantId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(2)))
                .andExpect(jsonPath("$[*].name", containsInAnyOrder("files", "prod")))
                .andExpect(jsonPath("$[?(@.name == 'prod')].projectId").value(venues.id().toString()))
                // The per-project route's masking holds here too: a stored password never travels.
                .andExpect(jsonPath("$[?(@.name == 'prod')].password").value("********"));

        mockMvc.perform(get("/api/datasets").with(JwtTestHelper.subject(subject, tenantId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(2)))
                .andExpect(jsonPath("$[?(@.name == 'acm.csv')].repositoryId").value(files.id().toString()))
                .andExpect(jsonPath("$[?(@.name == 'acm.csv')].accessMode").value("SNAPSHOT"))
                .andExpect(jsonPath("$[?(@.name == 'orders')].accessMode").value("LIVE"));
    }

    @Test
    @DisplayName("a project the caller is not a member of, and another tenant, contribute nothing")
    void onlyVisibleProjects() throws Exception {
        Project mine = project(tenant, tenantId, "mine", member);
        User other = users.save(new User(UUID.randomUUID(), "other-" + UUID.randomUUID(), "o@example.com",
                "Other", Instant.now()));
        tenants.saveMembership(new Membership(UUID.randomUUID(), other.id(), tenantId, TenantRole.MEMBER,
                Instant.now()));
        Project theirs = project(tenant, tenantId, "theirs", other);

        UUID otherTenantId = UUID.randomUUID();
        tenants.save(new Tenant(otherTenantId, "elsewhere-" + otherTenantId.toString().substring(0, 8),
                "Elsewhere", Instant.now()));
        TenantContext otherTenant = new TenantContext(otherTenantId.toString());
        Project foreign = projects.save(otherTenant, new Project(
                UUID.randomUUID(), otherTenantId, "foreign", "", other.id(), Instant.now()));

        DataRepository mineRepo = repositories.save(tenant, new FileSystemRepository(
                UUID.randomUUID(), mine.id(), tenantId, "mine-files", ""));
        DataRepository theirRepo = repositories.save(tenant, new FileSystemRepository(
                UUID.randomUUID(), theirs.id(), tenantId, "their-files", ""));
        DataRepository foreignRepo = repositories.save(otherTenant, new FileSystemRepository(
                UUID.randomUUID(), foreign.id(), otherTenantId, "foreign-files", ""));
        datasets.save(tenant, new Dataset(UUID.randomUUID(), mineRepo.id(), "visible.csv", "", "s1"));
        datasets.save(tenant, new Dataset(UUID.randomUUID(), theirRepo.id(), "hidden.csv", "", "s2"));
        datasets.save(otherTenant, new Dataset(UUID.randomUUID(), foreignRepo.id(), "foreign.csv", "", "s3"));

        mockMvc.perform(get("/api/repositories").with(JwtTestHelper.subject(subject, tenantId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[*].name", containsInAnyOrder("mine-files")));
        mockMvc.perform(get("/api/datasets").with(JwtTestHelper.subject(subject, tenantId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[*].name", containsInAnyOrder("visible.csv")))
                .andExpect(jsonPath("$[*].name", not(hasItem("hidden.csv"))));
    }

    @Test
    @DisplayName("a caller who sees no project gets two empty lists, not an error")
    void noProjects() throws Exception {
        mockMvc.perform(get("/api/repositories").with(JwtTestHelper.subject(subject, tenantId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(0)));
        mockMvc.perform(get("/api/datasets").with(JwtTestHelper.subject(subject, tenantId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(0)));
    }
}
