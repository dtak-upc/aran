package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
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
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * The worksheet store (UI audit W-B9, UI-OD5) through the real controller and a Postgres that has
 * applied V48: the round trip, {@code If-Match} as a compare-and-set, owner-only writes, project
 * visibility, the caps, the audit trail, and the project's foreign key.
 */
// Same property set as DataProductProvenanceIT / ProjectScopedAuthorizationIT: one cached context.
@TestPropertySource(properties = "aran.cubes.enabled=true")
@DisplayName("Saved worksheets — round trip, If-Match, owner-only writes, caps and audit (W-B9)")
class WorksheetIT extends BaseIntegrationTest {

    @Autowired MockMvc mockMvc;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired LicenseAdminPort licenseAdmin;
    @Autowired JdbcTemplate jdbc;

    private UUID tenantId;
    private User ada;
    private User bo;
    private User cy;

    @BeforeEach
    void setUp() {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        TenantSeeder.Seeded seeded = seeder.tenant("ws", "Worksheets", LicensePlan.PRO);
        tenantId = seeded.tenantId();
        String suffix = seeded.suffix();
        ada = seeder.member(tenantId, "ada-" + suffix, "Ada Owner", TenantRole.OWNER).user();
        bo = seeder.member(tenantId, "bo-" + suffix, "Bo Colleague", TenantRole.MEMBER).user();
        cy = seeder.member(tenantId, "cy-" + suffix, "Cy Outsider", TenantRole.MEMBER).user();
    }

    private JwtRequestPostProcessor as(User u) {
        return JwtTestHelper.subject(u.subject(), tenantId);
    }

    /** A project ada created and shared with bo; cy is in the tenant but not the project. */
    private UUID sharedProject() throws Exception {
        String body = mockMvc.perform(post("/api/projects").with(as(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"ws-" + UUID.randomUUID() + "\",\"description\":\"\"}"))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        UUID project = UUID.fromString(com.jayway.jsonpath.JsonPath.read(body, "$.id"));
        mockMvc.perform(post("/api/projects/{p}/members", project).with(as(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"userId\":\"" + bo.id() + "\"}"))
                .andExpect(status().isCreated());
        return project;
    }

    private static String worksheet(String title, String oql) {
        return """
                {"title":"%s","tabs":[
                  {"id":"tab-1","title":"Papers","lang":"oql","oql":"%s","sql":"",
                   "lastRun":{"ranAt":"2026-09-30T10:15:00Z","lang":"oql","rowCount":1000,"hasMore":true,
                              "plannedMs":412,"ranMs":35,"schemaVersion":3,"access":"MIXED"}},
                  {"id":"tab-2","title":"Debug","lang":"sql","oql":"","sql":"SELECT * FROM acm_papers"}]}
                """.formatted(title, oql);
    }

    private UUID create(UUID project, String title) throws Exception {
        String body = mockMvc.perform(post("/api/projects/{p}/worksheets", project).with(as(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(worksheet(title, "SELECT IPaper.title FROM IPaper")))
                .andExpect(status().isCreated())
                .andExpect(header().string("ETag", "\"1\""))
                .andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.ownedByCaller").value(true))
                .andReturn().getResponse().getContentAsString();
        return UUID.fromString(com.jayway.jsonpath.JsonPath.read(body, "$.id"));
    }

    @Test
    @DisplayName("a worksheet saved by its owner reads back whole, run metadata included, and lists without its tabs")
    void roundTrip() throws Exception {
        UUID project = sharedProject();
        UUID id = create(project, "Monthly papers");

        mockMvc.perform(get("/api/projects/{p}/worksheets/{w}", project, id).with(as(ada)))
                .andExpect(status().isOk())
                .andExpect(header().string("ETag", "\"1\""))
                .andExpect(jsonPath("$.title").value("Monthly papers"))
                // The display name is the one the sign-in carried (CurrentUserResolver keeps it current).
                .andExpect(jsonPath("$.ownerName").value("Seeded User"))
                .andExpect(jsonPath("$.ownerId").value(ada.id().toString()))
                .andExpect(jsonPath("$.tabs", hasSize(2)))
                .andExpect(jsonPath("$.tabs[0].oql").value("SELECT IPaper.title FROM IPaper"))
                .andExpect(jsonPath("$.tabs[0].lastRun.rowCount").value(1000))
                .andExpect(jsonPath("$.tabs[0].lastRun.access").value("MIXED"))
                .andExpect(jsonPath("$.tabs[1].lang").value("sql"))
                .andExpect(jsonPath("$.tabs[1].lastRun").doesNotExist());

        mockMvc.perform(get("/api/projects/{p}/worksheets", project).with(as(ada)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(1)))
                .andExpect(jsonPath("$[0].title").value("Monthly papers"))
                .andExpect(jsonPath("$[0].tabs").doesNotExist());
    }

    @Test
    @DisplayName("If-Match is a compare-and-set: the matching save lands, the stale one is a 409, a missing one a 428")
    void ifMatchGuardsEverySave() throws Exception {
        UUID project = sharedProject();
        UUID id = create(project, "W");

        mockMvc.perform(put("/api/projects/{p}/worksheets/{w}", project, id).with(as(ada))
                        .header("If-Match", "\"1\"")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(worksheet("W renamed", "SELECT B.x FROM B")))
                .andExpect(status().isOk())
                .andExpect(header().string("ETag", "\"2\""))
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.title").value("W renamed"));

        // A second browser that opened version 1 tries to save over version 2.
        mockMvc.perform(put("/api/projects/{p}/worksheets/{w}", project, id).with(as(ada))
                        .header("If-Match", "\"1\"")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(worksheet("lost", "SELECT C.x FROM C")))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.errorCode").value("VERSION_CONFLICT"))
                .andExpect(jsonPath("$.detail").value(containsString("it is now v2")));

        mockMvc.perform(put("/api/projects/{p}/worksheets/{w}", project, id).with(as(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(worksheet("unguarded", "SELECT C.x FROM C")))
                .andExpect(status().isPreconditionRequired());

        mockMvc.perform(get("/api/projects/{p}/worksheets/{w}", project, id).with(as(ada)))
                .andExpect(jsonPath("$.title").value("W renamed"))
                .andExpect(jsonPath("$.tabs[0].oql").value("SELECT B.x FROM B"));
    }

    @Test
    @DisplayName("a project member reads it read-only; a save or a delete by them is a 403 naming the way out")
    void onlyTheOwnerWrites() throws Exception {
        UUID project = sharedProject();
        UUID id = create(project, "Ada's");

        mockMvc.perform(get("/api/projects/{p}/worksheets", project).with(as(bo)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].ownedByCaller").value(false))
                .andExpect(jsonPath("$[0].ownerId").value(ada.id().toString()));
        mockMvc.perform(get("/api/projects/{p}/worksheets/{w}", project, id).with(as(bo)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ownedByCaller").value(false));

        mockMvc.perform(put("/api/projects/{p}/worksheets/{w}", project, id).with(as(bo))
                        .header("If-Match", "\"1\"")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(worksheet("Bo's now", "SELECT B.x FROM B")))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.detail").value(containsString("Duplicate it to edit")));
        mockMvc.perform(delete("/api/projects/{p}/worksheets/{w}", project, id).with(as(bo)))
                .andExpect(status().isForbidden());

        // Duplicate to edit: bo saves a copy of his own, which he then owns.
        mockMvc.perform(post("/api/projects/{p}/worksheets", project).with(as(bo))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(worksheet("Copy of Ada's", "SELECT IPaper.title FROM IPaper")))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.ownerId").value(bo.id().toString()))
                .andExpect(jsonPath("$.ownedByCaller").value(true));
    }

    @Test
    @DisplayName("a tenant member outside the project is told the project does not exist — list, read and create")
    void outsidersSeeNothing() throws Exception {
        UUID project = sharedProject();
        UUID id = create(project, "W");

        mockMvc.perform(get("/api/projects/{p}/worksheets", project).with(as(cy)))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/projects/{p}/worksheets/{w}", project, id).with(as(cy)))
                .andExpect(status().isNotFound());
        mockMvc.perform(post("/api/projects/{p}/worksheets", project).with(as(cy))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(worksheet("intruder", "SELECT A.x FROM A")))
                .andExpect(status().isNotFound());
        // A project ada can see is no door to a worksheet of another project, by id.
        UUID other = sharedProject();
        mockMvc.perform(get("/api/projects/{p}/worksheets/{w}", other, id).with(as(ada)))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("over 50 tabs, or over 64 KB in a tab, is a 400 with its reason")
    void capsAreRefused() throws Exception {
        UUID project = sharedProject();
        StringBuilder tabs = new StringBuilder();
        for (int i = 0; i < 51; i++) {
            if (i > 0) tabs.append(',');
            tabs.append("{\"id\":\"t").append(i).append("\",\"title\":\"T\",\"lang\":\"oql\",\"oql\":\"\",\"sql\":\"\"}");
        }
        mockMvc.perform(post("/api/projects/{p}/worksheets", project).with(as(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"title\":\"many\",\"tabs\":[" + tabs + "]}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(containsString("at most 50 tabs")));

        mockMvc.perform(post("/api/projects/{p}/worksheets", project).with(as(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(worksheet("big", "x".repeat(64 * 1024 + 1))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(containsString("64 KB")));
    }

    @Test
    @DisplayName("create, save and delete each leave a worksheet line tied to the project — title, never the text")
    void auditTrail() throws Exception {
        UUID project = sharedProject();
        UUID id = create(project, "Audited");
        mockMvc.perform(put("/api/projects/{p}/worksheets/{w}", project, id).with(as(ada))
                        .header("If-Match", "\"1\"")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(worksheet("Audited", "SELECT B.x FROM B")))
                .andExpect(status().isOk());
        mockMvc.perform(delete("/api/projects/{p}/worksheets/{w}", project, id).with(as(ada))
                        .header("If-Match", "\"1\""))
                .andExpect(status().isConflict());
        mockMvc.perform(delete("/api/projects/{p}/worksheets/{w}", project, id).with(as(ada))
                        .header("If-Match", "\"2\""))
                .andExpect(status().isNoContent());
        mockMvc.perform(get("/api/projects/{p}/worksheets/{w}", project, id).with(as(ada)))
                .andExpect(status().isNotFound());

        var actions = jdbc.queryForList(
                "SELECT action FROM audit_event WHERE tenant_id = ? AND target_id = ? ORDER BY occurred_at",
                String.class, tenantId, id);
        assertThat(actions).containsExactlyInAnyOrder("worksheet.created", "worksheet.saved", "worksheet.deleted");
        var metadata = jdbc.queryForList(
                "SELECT metadata::text FROM audit_event WHERE tenant_id = ? AND target_id = ?", String.class, tenantId, id);
        assertThat(metadata).allSatisfy(m -> assertThat(m).contains(project.toString()).doesNotContain("SELECT"));
    }

    @Test
    @DisplayName("the worksheet belongs to its project: removing the project removes it (V48 cascade)")
    void projectCascade() throws Exception {
        UUID project = sharedProject();
        UUID id = create(project, "W");
        jdbc.update("DELETE FROM project_member WHERE project_id = ?", project);
        jdbc.update("DELETE FROM project WHERE id = ?", project);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM worksheet WHERE id = ?", Integer.class, id)).isZero();
    }
}
