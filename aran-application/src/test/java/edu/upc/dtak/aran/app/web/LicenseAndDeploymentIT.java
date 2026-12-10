package edu.upc.dtak.aran.app.web;

import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.licensing.LicenseService;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

/**
 * UI Tier D7 over real HTTP and Postgres (database licensing mode, as every IT runs): what the
 * licence permits and where it comes from (J7-F12), the read-only refusal saying why, and the
 * owner's Deployment block (J7-F15).
 */
@DisplayName("Licence and deployment surfaces (D7)")
class LicenseAndDeploymentIT extends BaseIntegrationTest {

    @Autowired MockMvc mockMvc;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired LicenseAdminPort licenseAdmin;
    @Autowired LicenseService licensing;
    @Autowired JdbcTemplate jdbc;

    private UUID tenantId;
    private String ownerSubject;
    private String memberSubject;

    @BeforeEach
    void setUp() {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        TenantSeeder.Seeded seeded = seeder.tenant("d7", "D7", LicensePlan.FREE);
        tenantId = seeded.tenantId();
        ownerSubject = "d7-owner-" + seeded.suffix();
        memberSubject = "d7-member-" + seeded.suffix();
        seeder.member(tenantId, ownerSubject, ownerSubject, TenantRole.OWNER);
        seeder.member(tenantId, memberSubject, memberSubject, TenantRole.MEMBER);
    }

    @AfterEach
    void tearDown() {
        // Projects are tenant-scoped and this tenant is this class's own; the cached entitlements
        // must not outlive the row this class edited.
        jdbc.update("DELETE FROM project WHERE tenant_id = ?", tenantId);
        licensing.invalidate(tenantId);
    }

    @Test
    @DisplayName("J7-F12: the licence summary says where its limits come from and what else it caps")
    void licenceSummarySaysWhereItComesFrom() throws Exception {
        mockMvc.perform(get("/api/tenants/" + tenantId + "/license")
                        .with(JwtTestHelper.subject(memberSubject, tenantId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.mode").value("database"))
                .andExpect(jsonPath("$.plan").value("FREE"))
                .andExpect(jsonPath("$.mutationsAllowed").value(true))
                .andExpect(jsonPath("$.currentUsers").value(2))
                // FREE carries no byte ceilings, so no usage is read against them.
                .andExpect(jsonPath("$.maxStorageBytes").value(nullValue()))
                .andExpect(jsonPath("$.storageBytesEstimate").value(nullValue()))
                .andExpect(jsonPath("$.maxMonthlyEgressBytes").value(nullValue()))
                .andExpect(jsonPath("$.egressBytesInWindow").value(nullValue()))
                .andExpect(jsonPath("$.egressWindowDays").value(30));
    }

    @Test
    @DisplayName("J7-F12: an expired licence refuses a write with its code, its standing and when it lapsed")
    void expiredLicenceRefusalSaysWhy() throws Exception {
        jdbc.update("UPDATE license SET expires_at = ? WHERE tenant_id = ?",
                java.sql.Timestamp.from(Instant.parse("2026-01-31T00:00:00Z")), tenantId);
        licensing.invalidate(tenantId);

        mockMvc.perform(post("/api/projects")
                        .with(JwtTestHelper.subject(ownerSubject, tenantId))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"after expiry\",\"description\":\"\"}"))
                .andExpect(status().isPaymentRequired())
                .andExpect(jsonPath("$.title").value("License expired"))
                .andExpect(jsonPath("$.errorCode").value("LICENSE_EXPIRED"))
                .andExpect(jsonPath("$.licenseStatus").value("EXPIRED"))
                .andExpect(jsonPath("$.expiresAt").value("2026-01-31T00:00:00Z"));

        // Reads keep working, and the summary the banner reads says the organization is read-only.
        mockMvc.perform(get("/api/tenants/" + tenantId + "/license")
                        .with(JwtTestHelper.subject(memberSubject, tenantId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.mutationsAllowed").value(false))
                .andExpect(jsonPath("$.expiresAt").value(notNullValue()));
    }

    @Test
    @DisplayName("J7-F12: a quota refusal names itself as one")
    void quotaRefusalCarriesItsCode() throws Exception {
        for (int i = 0; i < 3; i++) {
            mockMvc.perform(post("/api/projects")
                            .with(JwtTestHelper.subject(ownerSubject, tenantId))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"name\":\"p" + i + "\",\"description\":\"\"}"))
                    .andExpect(status().isCreated());
        }
        mockMvc.perform(post("/api/projects")
                        .with(JwtTestHelper.subject(ownerSubject, tenantId))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"one too many\",\"description\":\"\"}"))
                .andExpect(status().isPaymentRequired())
                .andExpect(jsonPath("$.errorCode").value("LICENSE_LIMIT_EXCEEDED"))
                .andExpect(jsonPath("$.limit").value("maxProjects"))
                .andExpect(jsonPath("$.currentUsage").value(3))
                .andExpect(jsonPath("$.maxAllowed").value(3));
    }

    @Test
    @DisplayName("J7-F15: an owner reads what the deployment turns on, each value with its property")
    void ownerReadsTheDeployment() throws Exception {
        mockMvc.perform(get("/api/tenant/admin/deployment")
                        .with(JwtTestHelper.subject(ownerSubject, tenantId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.licensingMode.value").value("database"))
                .andExpect(jsonPath("$.licensingMode.property").value("aran.licensing.mode"))
                .andExpect(jsonPath("$.licensingMode.env").value("ARAN_LICENSING_MODE"))
                .andExpect(jsonPath("$.cubes.property").value("aran.cubes.enabled"))
                .andExpect(jsonPath("$.cubes.value").isBoolean())
                .andExpect(jsonPath("$.singerTaps.value").isArray())
                .andExpect(jsonPath("$.singerTaps.env").value(nullValue()))
                .andExpect(jsonPath("$.placement.value").isBoolean())
                .andExpect(jsonPath("$.placementLiveLambda.value").isNumber())
                .andExpect(jsonPath("$.wrapperCacheMaxBytes.property").value("aran.query.wrapper-cache.max-bytes"));
    }

    @Test
    @DisplayName("J7-F15: a member is refused the deployment block, as the rest of System")
    void memberIsRefused() throws Exception {
        mockMvc.perform(get("/api/tenant/admin/deployment")
                        .with(JwtTestHelper.subject(memberSubject, tenantId)))
                .andExpect(status().isForbidden());
    }
}
