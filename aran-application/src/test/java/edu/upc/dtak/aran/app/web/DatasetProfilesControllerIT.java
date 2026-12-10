package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.ColumnProfile;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectMember;
import edu.upc.dtak.aran.core.domain.ProjectRole;
import edu.upc.dtak.aran.core.domain.ProfileRun;
import edu.upc.dtak.aran.core.domain.ProjectRepository;
import edu.upc.dtak.aran.core.domain.Tenant;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * J3-F1 against real Postgres: {@code GET …/datasets/{d}/profiles} reads the profiles bootstrap,
 * compile and harvest already persisted, grouped by what was profiled, with the planner's own key
 * evidence rule on each group — and is gated exactly like every other dataset route.
 */
@DisplayName("GET …/datasets/{datasetId}/profiles")
class DatasetProfilesControllerIT extends BaseIntegrationTest {

    @Autowired MockMvc mockMvc;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired LicenseAdminPort licenseAdmin;
    @Autowired ProjectRepository projects;
    @Autowired DataRepositoryRepository repositories;
    @Autowired DatasetRepository datasets;

    private UUID tenantId;
    private String ownerSubject;
    private String outsiderSubject;
    private UUID projectId;
    private UUID repositoryId;
    private UUID otherRepositoryId;
    private UUID datasetId;

    @BeforeEach
    void setUp() {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        TenantSeeder.Seeded seeded = seeder.tenant("profiles", "Profiles", null);
        String suffix = seeded.suffix();
        tenantId = seeded.tenantId();
        TenantContext tenant = seeded.context();

        ownerSubject = "owner-" + suffix;
        User owner = seeder.member(tenantId, ownerSubject, "Owner", TenantRole.OWNER).user();
        // Same tenant, not a member of the project: must be told it does not exist.
        outsiderSubject = "outsider-" + suffix;
        seeder.member(tenantId, outsiderSubject, "Outsider", TenantRole.MEMBER);

        Project project = projects.save(tenant, new Project(
                UUID.randomUUID(), tenantId, "profiles-" + suffix, "", owner.id(), Instant.now()));
        projectId = project.id();
        projects.addMember(tenant, new ProjectMember(UUID.randomUUID(), projectId, owner.id(), Instant.now(), ProjectRole.ADMIN));

        DataRepository repo = repositories.save(tenant, new FileSystemRepository(
                UUID.randomUUID(), projectId, tenantId, "files-" + suffix, ""));
        repositoryId = repo.id();
        DataRepository other = repositories.save(tenant, new FileSystemRepository(
                UUID.randomUUID(), projectId, tenantId, "other-" + suffix, ""));
        otherRepositoryId = other.id();

        datasetId = UUID.randomUUID();
        datasets.save(tenant, new Dataset(datasetId, repositoryId, "orders", "", "snap-1", List.of(
                profile("id", 0, ColumnProfile.SUBJECT_SNAPSHOT),
                profile("amount", 1, ColumnProfile.SUBJECT_SNAPSHOT),
                profile("id", 0, ColumnProfile.SUBJECT_HARVESTED))));
    }

    private ColumnProfile profile(String column, int index, String subject) {
        return new ColumnProfile(
                UUID.randomUUID(), datasetId, column, index, "BIGINT",
                12L, 3.1, 1.0, 0.0,
                1.0, 1L, 1L, 0.0, 0.0,
                0.0, 0.0, 0.0, 0.08,
                2, 1, 1.5,
                12L, 1, 1, 1.0, 0.0,
                "1", "12",
                false, false,
                List.of("1", "2"), List.of(),
                subject, null);
    }

    @Test
    @DisplayName("answers the stored generations, snapshot first, with key evidence only on freyja's own measurement")
    void answersStoredProfiles() throws Exception {
        mockMvc.perform(get("/api/projects/{p}/repositories/{r}/datasets/{d}/profiles",
                        projectId, repositoryId, datasetId)
                        .with(JwtTestHelper.subject(ownerSubject, tenantId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.datasetId").value(datasetId.toString()))
                .andExpect(jsonPath("$.groups", hasSize(2)))
                .andExpect(jsonPath("$.groups[0].subject").value("SNAPSHOT"))
                .andExpect(jsonPath("$.groups[0].keyEvidence").value(true))
                .andExpect(jsonPath("$.groups[0].columns", hasSize(2)))
                .andExpect(jsonPath("$.groups[0].columns[0].columnName").value("id"))
                .andExpect(jsonPath("$.groups[0].columns[0].cardinality").value(12))
                .andExpect(jsonPath("$.groups[0].columns[0].emptyColumn").value(false))
                .andExpect(jsonPath("$.groups[0].columns[0].valueHashSample").doesNotExist())
                .andExpect(jsonPath("$.groups[1].subject").value("HARVESTED"))
                .andExpect(jsonPath("$.groups[1].keyEvidence").value(false));
    }

    @Test
    @DisplayName("each generation carries its run; a re-run replaces it, and a run with no columns is still a group (V51, J3-F10)")
    void answersTheRunBesideEachGeneration() throws Exception {
        TenantContext tenant = new TenantContext(tenantId.toString());
        ProfileRun first = new ProfileRun(datasetId, ColumnProfile.SUBJECT_SNAPSHOT, null, 40, 900,
                Instant.parse("2026-10-01T09:00:00Z"), List.of(), List.of());
        datasets.saveProfileRun(tenant, first);
        // The same generation again: one row, the later answer. The snapshot's class_iri is NULL, so
        // this is also the proof that the generation lookup matches NULL (the unique index is
        // NULLS NOT DISTINCT and would refuse a second row).
        datasets.saveProfileRun(tenant, new ProfileRun(datasetId, ColumnProfile.SUBJECT_SNAPSHOT, null, 50, 1250,
                Instant.parse("2026-10-01T10:00:00Z"),
                List.of(new ProfileRun.ColumnNote("fax", "every value is NULL, so there is nothing to measure")),
                List.of(new ProfileRun.ColumnNote("notes", "out of memory"))));
        // A generation whose run stored no columns at all.
        datasets.saveProfileRun(tenant, new ProfileRun(datasetId, "WRAPPER_OUTPUT", "http://ex/Order", 0, 40,
                Instant.parse("2026-10-01T10:05:00Z"), List.of(), List.of()));

        mockMvc.perform(get("/api/projects/{p}/repositories/{r}/datasets/{d}/profiles",
                        projectId, repositoryId, datasetId)
                        .with(JwtTestHelper.subject(ownerSubject, tenantId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.groups", hasSize(3)))
                .andExpect(jsonPath("$.groups[0].subject").value("SNAPSHOT"))
                .andExpect(jsonPath("$.groups[0].run.rowCount").value(50))
                .andExpect(jsonPath("$.groups[0].run.elapsedMs").value(1250))
                .andExpect(jsonPath("$.groups[0].run.excluded[0].column").value("fax"))
                .andExpect(jsonPath("$.groups[0].run.errors[0].reason").value("out of memory"))
                .andExpect(jsonPath("$.groups[1].subject").value("WRAPPER_OUTPUT"))
                .andExpect(jsonPath("$.groups[1].columns", hasSize(0)))
                .andExpect(jsonPath("$.groups[1].run.rowCount").value(0))
                .andExpect(jsonPath("$.groups[2].subject").value("HARVESTED"))
                .andExpect(jsonPath("$.groups[2].run").doesNotExist());
    }

    @Test
    @DisplayName("deleting the dataset takes its run summaries with it")
    void aDeletedDatasetTakesItsRuns() {
        TenantContext tenant = new TenantContext(tenantId.toString());
        datasets.saveProfileRun(tenant, new ProfileRun(datasetId, ColumnProfile.SUBJECT_SNAPSHOT, null, 5, 10,
                Instant.now(), List.of(), List.of()));
        assertThat(datasets.findProfileRuns(tenant, datasetId)).hasSize(1);

        datasets.delete(tenant, datasetId);

        assertThat(datasets.findProfileRuns(tenant, datasetId)).isEmpty();
    }

    @Test
    @DisplayName("a run for a dataset the tenant does not have is not recorded under the tenant")
    void aRunForAnotherTenantsDatasetIsNotRecorded() {
        UUID otherTenant = UUID.randomUUID();
        tenants.save(new Tenant(otherTenant, "other-" + otherTenant.toString().substring(0, 8), "Other", Instant.now()));

        datasets.saveProfileRun(new TenantContext(otherTenant.toString()),
                new ProfileRun(datasetId, ColumnProfile.SUBJECT_SNAPSHOT, null, 5, 10, Instant.now(), List.of(), List.of()));

        assertThat(datasets.findProfileRuns(new TenantContext(tenantId.toString()), datasetId)).isEmpty();
        assertThat(datasets.findProfileRuns(new TenantContext(otherTenant.toString()), datasetId)).isEmpty();
    }

    @Test
    @DisplayName("a dataset named under a repository it does not belong to is not found")
    void refusesTheWrongRepository() throws Exception {
        mockMvc.perform(get("/api/projects/{p}/repositories/{r}/datasets/{d}/profiles",
                        projectId, otherRepositoryId, datasetId)
                        .with(JwtTestHelper.subject(ownerSubject, tenantId)))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("a tenant member outside the project is told the project does not exist")
    void refusesANonMember() throws Exception {
        mockMvc.perform(get("/api/projects/{p}/repositories/{r}/datasets/{d}/profiles",
                        projectId, repositoryId, datasetId)
                        .with(JwtTestHelper.subject(outsiderSubject, tenantId)))
                .andExpect(status().isNotFound());
    }
}
