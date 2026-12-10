package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.UsageKind;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.service.UsageService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * The object pages' server facts (UI Tier C1) over real HTTP and a Postgres that has applied V49:
 * a dataset's copy age is stamped whenever its snapshot changes and never otherwise; a product's
 * reads carry its id and come back aggregated by kind and by person, with names; "used by" lists
 * only the products of projects the caller is a member of; a product's sources and creator answer
 * on its own routes.
 */
// Same property set as ProductLineageIT and DataProductProvenanceIT: one cached context.
@TestPropertySource(properties = "aran.cubes.enabled=true")
@DisplayName("Object pages — copy age, product readers, used-by and sources (C1)")
class ObjectPageFactsIT extends BaseIntegrationTest {

    @Autowired MockMvc mockMvc;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired LicenseAdminPort licenseAdmin;
    @Autowired DataProductRepository products;
    @Autowired DatasetRepository datasets;
    @Autowired DataRepositoryRepository repositories;
    @Autowired GraphVersionPort graphVersions;
    @Autowired UsageService usage;

    private record Fixture(TenantContext tenant, UUID tenantId, User owner, JwtRequestPostProcessor as,
                           UUID project, GraphVersion active) {}

    private Fixture fixture() throws Exception {
        TenantSeeder.Seeded seeded = seeder().tenant("obj", "Objects", LicensePlan.PRO);
        UUID tenantId = seeded.tenantId();
        TenantSeeder.Member owner = seeder().member(tenantId, "obj-owner-" + seeded.suffix(), "Seeded User",
                TenantRole.OWNER);
        JwtRequestPostProcessor as = owner.as();
        TenantContext tenant = seeded.context();
        UUID project = project(as);
        GraphVersion active = graphVersions.save(tenant, new GraphVersion(
                UUID.randomUUID(), tenantId, project, 1, "ACTIVE", Instant.now(), null, null, null));
        return new Fixture(tenant, tenantId, owner.user(), as, project, active);
    }

    private TenantSeeder seeder() {
        return new TenantSeeder(tenants, users, licenseAdmin);
    }

    private UUID project(JwtRequestPostProcessor as) throws Exception {
        String body = mockMvc.perform(post("/api/projects").with(as)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"obj-" + UUID.randomUUID() + "\",\"description\":\"\"}"))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        return UUID.fromString(com.jayway.jsonpath.JsonPath.read(body, "$.id"));
    }

    private DataProduct product(Fixture f, UUID project, String name, UUID createdBy) {
        return products.save(f.tenant(), DataProduct.draft(UUID.randomUUID(), f.tenantId(), project,
                name, "", "SELECT IPaper.title FROM IPaper", f.active().id(), createdBy, Instant.now()));
    }

    @Test
    @DisplayName("a dataset's copy age is stamped when its snapshot changes, and only then (V49)")
    void snapshotAgeIsStampedOnChange() throws Exception {
        Fixture f = fixture();
        FileSystemRepository repo = (FileSystemRepository) repositories.save(f.tenant(),
                new FileSystemRepository(UUID.randomUUID(), f.project(), f.tenantId(), "uploads", ""));
        UUID id = UUID.randomUUID();
        datasets.save(f.tenant(), new Dataset(id, repo.id(), "acm.csv", "", null));
        assertThat(datasets.snapshotTimes(f.tenant(), List.of(id))).as("no copy, no age").isEmpty();

        Instant before = Instant.now().minusSeconds(1);
        datasets.save(f.tenant(), new Dataset(id, repo.id(), "acm.csv", "", "snap-1"));
        Instant first = datasets.snapshotTimes(f.tenant(), List.of(id)).get(id);
        assertThat(first).isAfter(before);

        Thread.sleep(20);
        // A rename keeps the copy, and so its age.
        datasets.save(f.tenant(), new Dataset(id, repo.id(), "acm_papers.csv", "", "snap-1"));
        assertThat(datasets.snapshotTimes(f.tenant(), List.of(id)).get(id)).isEqualTo(first);

        datasets.save(f.tenant(), new Dataset(id, repo.id(), "acm_papers.csv", "", "snap-2"));
        assertThat(datasets.snapshotTimes(f.tenant(), List.of(id)).get(id)).isAfter(first);

        // A previous copy put back after a failed refresh or version keeps the time it was taken.
        datasets.save(f.tenant(), new Dataset(id, repo.id(), "acm_papers.csv", "", "snap-1"));
        datasets.restoreSnapshotTime(f.tenant(), id, first);
        assertThat(datasets.snapshotTimes(f.tenant(), List.of(id)).get(id)).isEqualTo(first);
        datasets.restoreSnapshotTime(new TenantContext(UUID.randomUUID().toString()), id, Instant.EPOCH);
        assertThat(datasets.snapshotTimes(f.tenant(), List.of(id)).get(id))
                .as("another tenant cannot move it").isEqualTo(first);

        // Another tenant's ids answer nothing.
        assertThat(datasets.snapshotTimes(new TenantContext(UUID.randomUUID().toString()), List.of(id))).isEmpty();
    }

    @Test
    @DisplayName("a product's reads come back by kind and by reader, with names; a build is no reader; another product's do not (J6-F9)")
    void productUsageByKindAndReader() throws Exception {
        Fixture f = fixture();
        DataProduct read = product(f, f.project(), "papers", f.owner().id());
        DataProduct other = product(f, f.project(), "venues", f.owner().id());
        usage.recordForProduct(f.tenantId(), f.owner().id(), UsageKind.JDBC, read.id(), 10L, 40L, 2048L);
        usage.recordForProduct(f.tenantId(), f.owner().id(), UsageKind.JDBC, read.id(), 12L, 2L, 1024L);
        usage.recordForProduct(f.tenantId(), f.owner().id(), UsageKind.PREVIEW, read.id(), 5L, 100L, null);
        usage.recordForProduct(f.tenantId(), null, UsageKind.MATERIALIZE, read.id(), 900L, 40L, 4096L);
        usage.recordForProduct(f.tenantId(), f.owner().id(), UsageKind.JDBC, other.id(), 1L, 1L, 1L);
        usage.record(f.tenantId(), f.owner().id(), UsageKind.QUERY, 1L, 1L, null);

        mockMvc.perform(get("/api/projects/{p}/products/{id}/usage", f.project(), read.id()).with(f.as()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.days").value(30))
                .andExpect(jsonPath("$.byKind[0].kind").value("JDBC"))
                .andExpect(jsonPath("$.byKind[0].events").value(2))
                .andExpect(jsonPath("$.byKind[0].rows").value(42))
                .andExpect(jsonPath("$.byKind[0].bytes").value(3072))
                .andExpect(jsonPath("$.byKind[*].kind", containsInAnyOrder("JDBC", "PREVIEW", "MATERIALIZE")))
                // A build is not a read: the scheduled one is counted by kind above and names no
                // reader (review of C1 — a refresh used to list its owner under "Who" as a reader).
                .andExpect(jsonPath("$.readers", hasSize(1)))
                .andExpect(jsonPath("$.readers[0].name").value("Seeded User"))
                .andExpect(jsonPath("$.readers[0].events").value(3));

        // An owner who only refreshed a product is not its reader.
        DataProduct built = product(f, f.project(), "built_only", f.owner().id());
        usage.recordForProduct(f.tenantId(), f.owner().id(), UsageKind.MATERIALIZE, built.id(), 900L, 40L, 4096L);
        usage.recordForProduct(f.tenantId(), f.owner().id(), UsageKind.MATERIALIZE, built.id(), 900L, 40L, 4096L);
        mockMvc.perform(get("/api/projects/{p}/products/{id}/usage", f.project(), built.id()).with(f.as()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.byKind[0].kind").value("MATERIALIZE"))
                .andExpect(jsonPath("$.byKind[0].events").value(2))
                .andExpect(jsonPath("$.readers", hasSize(0)));

        mockMvc.perform(get("/api/projects/{p}/products/{id}/usage?days=0", f.project(), read.id()).with(f.as()))
                .andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("used-by lists only the products of projects the caller reads — an owner reads every project; each says whether it resolves")
    void referencesAreVisibilityScoped() throws Exception {
        Fixture f = fixture();
        DataProduct mine = product(f, f.project(), "papers", f.owner().id());
        // A project of the same tenant, created by a member: the owner is not in it.
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        TenantSeeder.Member stranger = seeder().member(f.tenantId(), "obj-s-" + suffix, "Stranger",
                TenantRole.MEMBER);
        UUID theirs = project(stranger.as());
        DataProduct hidden = product(f, theirs, "secret", stranger.user().id());

        // The member reads only their own project, so the owner's product is not listed to them.
        String body = mockMvc.perform(get("/api/products/references").with(stranger.as()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[*].productId", containsInAnyOrder(hidden.id().toString())))
                .andExpect(jsonPath("$[0].projectId").value(theirs.toString()))
                .andExpect(jsonPath("$[0].name").value("secret"))
                .andReturn().getResponse().getContentAsString();
        assertThat(body).doesNotContain(mine.id().toString());
        // This context's catalog is empty (nothing promoted into the in-memory graph): the product
        // is listed, and says why it reads nothing, instead of being dropped.
        assertThat(com.jayway.jsonpath.JsonPath.<Boolean>read(body, "$[0].resolves")).isFalse();
        assertThat(com.jayway.jsonpath.JsonPath.<String>read(body, "$[0].message")).isNotBlank();

        // An organization owner reads every project, a member's included.
        mockMvc.perform(get("/api/products/references").with(f.as()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[*].productId",
                        containsInAnyOrder(mine.id().toString(), hidden.id().toString())));
    }

    @Test
    @DisplayName("a product says who created it and what columns it has; its sources say when it no longer plans")
    void productCreatorColumnsAndSources() throws Exception {
        Fixture f = fixture();
        DataProduct product = product(f, f.project(), "papers", f.owner().id());

        mockMvc.perform(get("/api/projects/{p}/products/{id}", f.project(), product.id()).with(f.as()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.createdByName").value("Seeded User"))
                .andExpect(jsonPath("$.columns").isArray());

        mockMvc.perform(get("/api/projects/{p}/products/{id}/sources", f.project(), product.id()).with(f.as()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.planned").value(false))
                .andExpect(jsonPath("$.reason", containsString("schema")))
                .andExpect(jsonPath("$.leaves", hasSize(0)));

        // Another project's id in the path is a 404, never this product's facts.
        mockMvc.perform(get("/api/projects/{p}/products/{id}/sources", UUID.randomUUID(), product.id()).with(f.as()))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/projects/{p}/products/{id}/usage", UUID.randomUUID(), product.id()).with(f.as()))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("the version history names each version's author (J4-F18)")
    void versionHistoryNamesAuthors() throws Exception {
        Fixture f = fixture();
        graphVersions.save(f.tenant(), new GraphVersion(
                UUID.randomUUID(), f.tenantId(), f.project(), 2, "DRAFT", Instant.now(), f.owner().id(), null, null));

        mockMvc.perform(get("/api/schema/versions").param("projectId", f.project().toString()).with(f.as()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.versionNumber == 2)].createdByName").value(org.hamcrest.Matchers.contains("Seeded User")))
                .andExpect(jsonPath("$[?(@.versionNumber == 1)].createdByName").value(org.hamcrest.Matchers.contains((Object) null)));
    }

    @Test
    @DisplayName("a wrapper's dry run answers with Save's refusal, in Save's words, and writes nothing (J4-F13)")
    void wrapperCheckRefusesInSavesWords() throws Exception {
        Fixture f = fixture();
        UUID dataset = datasetIn(f, f.project());
        String body = "{\"classIri\":\"http://ex/Paper\",\"sql\":\"SELECT * FROM read_csv('/etc/passwd')\"}";

        String refusal = com.jayway.jsonpath.JsonPath.read(
                mockMvc.perform(post("/api/projects/{p}/model/sources/{d}/wrappers/check", f.project(), dataset)
                                .with(f.as()).contentType(MediaType.APPLICATION_JSON).content(body))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.saves").value(false))
                        .andExpect(jsonPath("$.refusals", hasSize(1)))
                        .andExpect(jsonPath("$.expansionStatus").doesNotExist())
                        .andReturn().getResponse().getContentAsString(),
                "$.refusals[0]");
        assertThat(refusal).startsWith("Forbidden construct in wrapper SQL");

        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .put("/api/projects/{p}/model/sources/{d}/wrappers", f.project(), dataset)
                        .with(f.as()).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(refusal));

        mockMvc.perform(post("/api/projects/{p}/model/sources/{d}/wrappers/check", f.project(), dataset)
                        .with(f.as()).contentType(MediaType.APPLICATION_JSON).content("{\"classIri\":\"http://ex/Paper\"}"))
                .andExpect(status().isBadRequest());
        // A project the caller cannot see is a 404, as Save's route is.
        mockMvc.perform(post("/api/projects/{p}/model/sources/{d}/wrappers/check", UUID.randomUUID(), dataset)
                        .with(f.as()).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("a wrapper's dry run and its save refuse another project's dataset with a 404 — no probe of its columns (review of C1)")
    void wrapperRoutesAreProjectScoped() throws Exception {
        Fixture f = fixture();
        // Another project of the same tenant, one the caller can see: the path names project A,
        // the dataset is B's. Before the review this ran verify-wrapper over B's data.
        UUID other = project(f.as());
        UUID theirs = datasetIn(f, other);
        String body = "{\"classIri\":\"http://ex/Paper\",\"sql\":\"SELECT nope FROM ${SNAPSHOT}\"}";

        mockMvc.perform(post("/api/projects/{p}/model/sources/{d}/wrappers/check", f.project(), theirs)
                        .with(f.as()).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isNotFound());
        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .put("/api/projects/{p}/model/sources/{d}/wrappers", f.project(), theirs)
                        .with(f.as()).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isNotFound());
        // An id that names no dataset at all answers the same.
        mockMvc.perform(post("/api/projects/{p}/model/sources/{d}/wrappers/check", f.project(), UUID.randomUUID())
                        .with(f.as()).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isNotFound());
        // Its own project's route still answers for it.
        mockMvc.perform(post("/api/projects/{p}/model/sources/{d}/wrappers/check", other, theirs)
                        .with(f.as()).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"classIri\":\"http://ex/Paper\",\"sql\":\"SELECT * FROM read_csv('/etc/passwd')\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.saves").value(false));
    }

    /** A file-upload repository in {@code project} holding one dataset with no copy yet. */
    private UUID datasetIn(Fixture f, UUID project) {
        FileSystemRepository repo = (FileSystemRepository) repositories.save(f.tenant(),
                new FileSystemRepository(UUID.randomUUID(), project, f.tenantId(), "uploads-" + UUID.randomUUID(), ""));
        UUID id = UUID.randomUUID();
        datasets.save(f.tenant(), new Dataset(id, repo.id(), "acm.csv", "", null));
        return id;
    }
}
