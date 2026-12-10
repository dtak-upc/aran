package edu.upc.dtak.aran.app.web;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.ProductAccessMode;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;

/**
 * A product preview the engine refuses says why, through the real engine, service, controller and
 * handler: the product page and an agent's read see the engine's code and sentence, not a 500.
 */
// Same property set as ProductLineageIT: one cached context.
@TestPropertySource(properties = "aran.cubes.enabled=true")
@DisplayName("A failed product preview answers the engine's refusal")
class ProductPreviewFailureIT extends BaseIntegrationTest {

    @Autowired MockMvc mockMvc;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired LicenseAdminPort licenseAdmin;
    @Autowired DataProductRepository products;
    @Autowired GraphVersionPort graphVersions;

    @Test
    // The engine refuses here with NO_SCHEMA: this tenant's version row is ACTIVE but the shared
    // in-memory graph store holds no promoted graph for it, and promoting one there would change
    // what every other test in this cached context sees. The unknown-class refusal is pinned in
    // DataProductServiceTest; what this pins is the real engine's refusal reaching the caller.
    @DisplayName("a VIRTUAL product the engine refuses previews as a 422 with the engine's code and sentence, not a 500")
    void virtualProductThatNoLongerPlans() throws Exception {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        TenantSeeder.Seeded seeded = seeder.tenant("pvf", "Preview failure", LicensePlan.PRO);
        JwtRequestPostProcessor owner = seeder.member(seeded.tenantId(), "pvf-owner-" + seeded.suffix(),
                "Owner", TenantRole.OWNER).as();
        String body = mockMvc.perform(post("/api/projects").with(owner)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"pvf-" + UUID.randomUUID() + "\",\"description\":\"\"}"))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        UUID project = UUID.fromString(com.jayway.jsonpath.JsonPath.read(body, "$.id"));
        GraphVersion active = graphVersions.save(seeded.context(), new GraphVersion(
                UUID.randomUUID(), seeded.tenantId(), project, 1, "ACTIVE", Instant.now(), null, null, null));
        DataProduct product = products.save(seeded.context(), DataProduct.draft(UUID.randomUUID(),
                seeded.tenantId(), project, "gone_papers", "", "SELECT Gone.title FROM Gone",
                active.id(), null, Instant.now(), ProductAccessMode.VIRTUAL).virtualReady(null));

        mockMvc.perform(get("/api/projects/{p}/products/{id}/preview", project, product.id()).with(owner))
                .andExpect(status().isUnprocessableContent())
                .andExpect(jsonPath("$.title").value("Query failed"))
                .andExpect(jsonPath("$.errorCode").value("NO_SCHEMA"))
                .andExpect(jsonPath("$.detail").value(
                        "No active global schema — promote an integrated schema version first."));
    }
}
