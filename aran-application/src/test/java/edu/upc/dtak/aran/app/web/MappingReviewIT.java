package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.web.servlet.MockMvc;

/**
 * The review stage's two routes over real Postgres (UI audit J3-F15, J4-F26): a discovery run's
 * candidates are kept as SUGGESTED joins with their evidence (jsonb) and come back on the bundle;
 * a decision carries its label and reason, and both survive the read. A second keep of the same
 * pair, reversed, adds nothing.
 */
@DisplayName("Review queue routes — kept join suggestions and decisions with reasons (J3-F15, J4-F26)")
class MappingReviewIT extends BaseIntegrationTest {

    @Autowired MockMvc mockMvc;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired LicenseAdminPort licenseAdmin;

    private UUID tenantId;
    private String ownerSubject;

    @BeforeEach
    void setUp() {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        TenantSeeder.Seeded seeded = seeder.tenant("review", "Review", LicensePlan.PRO);
        tenantId = seeded.tenantId();
        ownerSubject = "reviewer-" + seeded.suffix();
        seeder.member(tenantId, ownerSubject, "Reviewer", TenantRole.OWNER);
    }

    private JwtRequestPostProcessor owner() {
        return JwtTestHelper.subject(ownerSubject, tenantId);
    }

    @Test
    @DisplayName("kept candidates are suggested joins with evidence; a decision keeps its label and reason")
    void keepThenDecide() throws Exception {
        UUID project = createProject();
        String a = "http://ex/source/a/acm/author_ref";
        String b = "http://ex/source/b/researchers/rid";

        String kept = mockMvc.perform(post("/api/projects/{p}/model/suggestions/joins", project).with(owner())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"candidates\":[{\"iriA\":\"" + a + "\",\"iriB\":\"" + b + "\","
                                + "\"label\":\"join_author_ref_rid\","
                                + "\"evidence\":{\"score\":0.49,\"method\":\"exact\",\"columnA\":\"author_ref\"}}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].status").value("SUGGESTED"))
                .andExpect(jsonPath("$[0].kind").value("join"))
                .andExpect(jsonPath("$[0].evidence.score").value(0.49))
                .andReturn().getResponse().getContentAsString();
        String id = JsonPath.read(kept, "$[0].id");

        // The same pair, reversed: remembered, not proposed again.
        String again = mockMvc.perform(post("/api/projects/{p}/model/suggestions/joins", project).with(owner())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"candidates\":[{\"iriA\":\"" + b + "\",\"iriB\":\"" + a + "\","
                                + "\"label\":\"join_rid_author_ref\",\"evidence\":{}}]}"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertThat(JsonPath.<List<String>>read(again, "$[*].id")).containsExactly(id);

        mockMvc.perform(patch("/api/projects/{p}/model/mappings/{id}", project, id).with(owner())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"status\":\"ACCEPTED\",\"label\":\"author|hasAuthor|forward\","
                                + "\"comment\":\"every author_ref is a researcher id\"}"))
                .andExpect(status().isNoContent());

        mockMvc.perform(get("/api/projects/{p}/model", project).with(owner()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.mappings.length()").value(1))
                .andExpect(jsonPath("$.mappings[0].status").value("ACCEPTED"))
                .andExpect(jsonPath("$.mappings[0].label").value("author|hasAuthor|forward"))
                .andExpect(jsonPath("$.mappings[0].comment").value("every author_ref is a researcher id"))
                .andExpect(jsonPath("$.mappings[0].evidence.method").value("exact"))
                .andExpect(jsonPath("$.mappings[0].application.state").value("PENDING"));
    }

    @Test
    @DisplayName("a status-only PATCH still works, and a candidate with no columns is a 400")
    void oldClientsAndBadCandidates() throws Exception {
        UUID project = createProject();
        String kept = mockMvc.perform(post("/api/projects/{p}/model/suggestions/joins", project).with(owner())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"candidates\":[{\"iriA\":\"http://ex/x\",\"iriB\":\"http://ex/y\",\"label\":\"j\"}]}"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        String id = JsonPath.read(kept, "$[0].id");

        mockMvc.perform(patch("/api/projects/{p}/model/mappings/{id}", project, id).with(owner())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"status\":\"REJECTED\"}"))
                .andExpect(status().isNoContent());
        mockMvc.perform(get("/api/projects/{p}/model", project).with(owner()))
                .andExpect(jsonPath("$.mappings[0].status").value("REJECTED"))
                .andExpect(jsonPath("$.mappings[0].comment").doesNotExist());

        mockMvc.perform(post("/api/projects/{p}/model/suggestions/joins", project).with(owner())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"candidates\":[{\"iriA\":\"\",\"iriB\":\"http://ex/y\",\"label\":\"j\"}]}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("validate on a model with no enrolled source answers 'empty', and writes nothing")
    void validateAnEmptyModel() throws Exception {
        UUID project = createProject();

        mockMvc.perform(post("/api/projects/{p}/model/validate", project).with(owner()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("empty"))
                .andExpect(jsonPath("$.integratedClasses.length()").value(0))
                .andExpect(jsonPath("$.deferred.length()").value(0));
        mockMvc.perform(get("/api/projects/{p}/model", project).with(owner()))
                .andExpect(jsonPath("$.latestDraftRun").doesNotExist());
    }

    private UUID createProject() throws Exception {
        String body = mockMvc.perform(post("/api/projects").with(owner())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"review-" + UUID.randomUUID() + "\",\"description\":\"\"}"))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        return UUID.fromString(JsonPath.read(body, "$.id"));
    }
}
