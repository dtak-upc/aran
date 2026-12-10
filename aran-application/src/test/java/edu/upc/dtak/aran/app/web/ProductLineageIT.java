package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.DataProductStatus;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Product lineage (UI audit W-B10) through the real controller and a Postgres that has applied
 * V48: the worksheet and tab a product came from read back by name, follow a rename, and outlive
 * the worksheet only as "from a worksheet since deleted" — the foreign key nulls the link and
 * nothing the product does afterwards writes it back.
 */
// Same property set as DataProductProvenanceIT: one cached context.
@TestPropertySource(properties = "aran.cubes.enabled=true")
@DisplayName("Product lineage — From worksheet X, written once, nulled by the database on delete (W-B10)")
class ProductLineageIT extends BaseIntegrationTest {

    @Autowired MockMvc mockMvc;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired LicenseAdminPort licenseAdmin;
    @Autowired DataProductRepository products;
    @Autowired GraphVersionPort graphVersions;
    @Autowired JdbcTemplate jdbc;

    private record Fixture(TenantContext tenant, UUID tenantId, UUID project, JwtRequestPostProcessor owner,
                           GraphVersion active) {}

    private Fixture fixture() throws Exception {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        TenantSeeder.Seeded seeded = seeder.tenant("lin", "Lineage", LicensePlan.PRO);
        UUID tenantId = seeded.tenantId();
        JwtRequestPostProcessor as = seeder.member(tenantId, "lin-owner-" + seeded.suffix(), "Owner",
                TenantRole.OWNER).as();
        TenantContext tenant = seeded.context();
        UUID project = project(as);
        GraphVersion active = graphVersions.save(tenant, new GraphVersion(
                UUID.randomUUID(), tenantId, project, 1, "ACTIVE", Instant.now(), null, null, null));
        return new Fixture(tenant, tenantId, project, as, active);
    }

    private UUID project(JwtRequestPostProcessor as) throws Exception {
        String body = mockMvc.perform(post("/api/projects").with(as)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"lin-" + UUID.randomUUID() + "\",\"description\":\"\"}"))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        return UUID.fromString(com.jayway.jsonpath.JsonPath.read(body, "$.id"));
    }

    private UUID worksheet(Fixture f, UUID project, String title) throws Exception {
        String body = mockMvc.perform(post("/api/projects/{p}/worksheets", project).with(f.owner())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(worksheetBody(title, "Papers")))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        return UUID.fromString(com.jayway.jsonpath.JsonPath.read(body, "$.id"));
    }

    private static String worksheetBody(String title, String tabTitle) {
        return """
                {"title":"%s","tabs":[{"id":"tab-1","title":"%s","lang":"oql",
                  "oql":"SELECT IPaper.title FROM IPaper","sql":""}]}
                """.formatted(title, tabTitle);
    }

    private DataProduct productFrom(Fixture f, UUID worksheetId) {
        return products.save(f.tenant(), DataProduct.draft(UUID.randomUUID(), f.tenantId(), f.project(),
                "papers-" + UUID.randomUUID().toString().substring(0, 6), "", "SELECT IPaper.title FROM IPaper",
                f.active().id(), null, Instant.now()).withOrigin(worksheetId, "tab-1"));
    }

    @Test
    @DisplayName("a product reads back the worksheet and tab it came from, by their current names")
    void readsBackItsOrigin() throws Exception {
        Fixture f = fixture();
        UUID ws = worksheet(f, f.project(), "Monthly papers");
        DataProduct product = productFrom(f, ws);

        mockMvc.perform(get("/api/projects/{p}/products/{id}", f.project(), product.id()).with(f.owner()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.originWorksheetId").value(ws.toString()))
                .andExpect(jsonPath("$.originTabId").value("tab-1"))
                .andExpect(jsonPath("$.originWorksheetTitle").value("Monthly papers"))
                .andExpect(jsonPath("$.originTabTitle").value("Papers"));

        // A rename shows: the names are read now, the ids are what was recorded.
        mockMvc.perform(put("/api/projects/{p}/worksheets/{w}", f.project(), ws).with(f.owner())
                        .header("If-Match", "\"1\"")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(worksheetBody("Papers by month", "Titles")))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/projects/{p}/products", f.project()).with(f.owner()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].originWorksheetTitle").value("Papers by month"))
                .andExpect(jsonPath("$[0].originTabTitle").value("Titles"));
    }

    @Test
    @DisplayName("deleting the worksheet nulls the link and keeps the product; a later save does not write it back")
    void deleteNullsTheLink() throws Exception {
        Fixture f = fixture();
        UUID ws = worksheet(f, f.project(), "Short-lived");
        DataProduct product = productFrom(f, ws);

        mockMvc.perform(delete("/api/projects/{p}/worksheets/{w}", f.project(), ws).with(f.owner()))
                .andExpect(status().isNoContent());

        assertThat(jdbc.queryForObject("SELECT origin_worksheet_id FROM data_product WHERE id = ?", UUID.class,
                product.id())).as("V48's ON DELETE SET NULL").isNull();
        // The product, loaded before the delete, is saved again (a refresh's status move): the
        // insert-only column is not in the UPDATE, so the stale id it carries is not written back.
        products.save(f.tenant(), product.withStatus(DataProductStatus.STALE));
        assertThat(jdbc.queryForObject("SELECT origin_worksheet_id FROM data_product WHERE id = ?", UUID.class,
                product.id())).isNull();

        mockMvc.perform(get("/api/projects/{p}/products/{id}", f.project(), product.id()).with(f.owner()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("STALE"))
                .andExpect(jsonPath("$.originWorksheetId").value(nullValue()))
                .andExpect(jsonPath("$.originTabId").value("tab-1"))
                .andExpect(jsonPath("$.originWorksheetTitle").value(nullValue()));
    }

    @Test
    @DisplayName("lineage is insert-only: a save of an existing product cannot move it")
    void lineageIsInsertOnly() throws Exception {
        Fixture f = fixture();
        UUID first = worksheet(f, f.project(), "First");
        UUID second = worksheet(f, f.project(), "Second");
        DataProduct product = productFrom(f, first);

        products.save(f.tenant(), product.withOrigin(second, "tab-1"));

        assertThat(products.findById(f.tenant(), product.id()).orElseThrow().originWorksheetId()).isEqualTo(first);
    }

    @Test
    @DisplayName("a create naming another project's worksheet as its origin is refused before any planning")
    void createRefusesAForeignOrigin() throws Exception {
        Fixture f = fixture();
        UUID other = project(f.owner());
        UUID foreign = worksheet(f, other, "Elsewhere");

        mockMvc.perform(post("/api/projects/{p}/products", f.project()).with(f.owner())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"papers","oql":"SELECT IPaper.title FROM IPaper",
                                 "originWorksheetId":"%s","originTabId":"tab-1"}
                                """.formatted(foreign)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(containsString("not a saved worksheet of this project")))
                // Coded, so the workbench can create the product without the stale origin and say so.
                .andExpect(jsonPath("$.errorCode").value("ORIGIN_NOT_SAVED"));
        assertThat(products.findByProject(f.tenant(), f.project())).isEmpty();
    }
}
