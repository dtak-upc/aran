package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.AuditEvent;
import edu.upc.dtak.aran.core.domain.AuditPort;
import edu.upc.dtak.aran.core.domain.Membership;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectMember;
import edu.upc.dtak.aran.core.domain.ProjectRole;
import edu.upc.dtak.aran.core.domain.ProjectRepository;
import edu.upc.dtak.aran.core.domain.Tenant;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.service.AuditService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;

/**
 * The Activity read over HTTP and real Postgres (UI audit J7-F9, J1-F11): the native, JSONB-aware
 * query behind it — project scoping, filters, the keyset — and who sees which line (UI-OD11).
 * The same lines, read by an owner and by a member, are not the same page.
 */
@DisplayName("GET /api/activity — scoped, filtered, paged and named, against Postgres")
class ActivityControllerIT extends BaseIntegrationTest {

    @Autowired MockMvc mockMvc;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired ProjectRepository projects;
    @Autowired AuditPort audit;
    @Autowired LicenseAdminPort licenseAdmin;

    private UUID tenantId;
    private TenantContext tenant;
    private User owner;
    private User member;
    private Project papers;
    private Project finance;
    private final Instant base = Instant.parse("2026-09-30T10:00:00Z");

    @BeforeEach
    void setUp() {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        // The plan that carries the audit-export feature; the FREE case is its own test.
        TenantSeeder.Seeded seeded = seeder.tenant("activity", "Activity", LicensePlan.PRO);
        tenantId = seeded.tenantId();
        tenant = seeded.context();
        owner = seeder.member(tenantId, "owner-" + seeded.suffix(), "Olga Owner", TenantRole.OWNER).user();
        member = seeder.member(tenantId, "member-" + seeded.suffix(), "Mario Member", TenantRole.MEMBER).user();
        papers = project("papers", owner, member);
        finance = project("finance", owner);
    }

    private Project project(String name, User... members) {
        Project project = projects.save(tenant, new Project(UUID.randomUUID(), tenantId, name, "", owner.id(),
                Instant.now()));
        for (User m : members) {
            projects.addMember(tenant, new ProjectMember(UUID.randomUUID(), project.id(), m.id(), Instant.now(), ProjectRole.ADMIN));
        }
        return project;
    }

    private AuditEvent record(int second, User actor, String action, String targetType, UUID target,
                              Map<String, String> metadata) {
        return audit.record(tenant, new AuditEvent(UUID.randomUUID(), tenantId, actor.id(), action, targetType,
                target, metadata, base.plusSeconds(second)));
    }

    private void seed() {
        record(1, owner, "project.created", "project", papers.id(), Map.of("name", "papers"));
        record(2, owner, "project.created", "project", finance.id(), Map.of("name", "finance"));
        record(3, owner, "tenant.member.added", "tenant", tenantId,
                Map.of("addedUserId", member.id().toString(), "role", "MEMBER"));
        record(4, owner, "token.created", "token", UUID.randomUUID(), Map.of("name", "notebook", "scope", "READ"));
        record(5, member, "worksheet.saved", "worksheet", UUID.randomUUID(),
                Map.of(AuditService.PROJECT_ID_KEY, papers.id().toString(), "title", "Monthly", "version", "2", "tabs", "1"));
        record(6, owner, "schema.promoted", "schema_version", UUID.randomUUID(),
                Map.of("version", "3", AuditService.PROJECT_ID_KEY, finance.id().toString()));
        record(7, owner, "schema.promoted", "schema_version", UUID.randomUUID(), Map.of("version", "4"));
    }

    private String asOwner(String query) throws Exception {
        return mockMvc.perform(get("/api/activity" + query)
                        .with(JwtTestHelper.subject(owner.subject(), tenantId)))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
    }

    private String asMember(String query) throws Exception {
        return mockMvc.perform(get("/api/activity" + query)
                        .with(JwtTestHelper.subject(member.subject(), tenantId)))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
    }

    @Test
    @DisplayName("UI-OD11: an owner reads the whole log newest first; a member only the lines of the project they are in")
    void ownerAndMemberReadDifferentPages() throws Exception {
        seed();

        String ownerPage = asOwner("");
        assertThat(JsonPath.<List<String>>read(ownerPage, "$.events[*].action")).containsExactly(
                "schema.promoted", "schema.promoted", "worksheet.saved", "token.created",
                "tenant.member.added", "project.created", "project.created");
        assertThat((String) JsonPath.read(ownerPage, "$.scope")).isEqualTo("TENANT");

        String memberPage = asMember("");
        assertThat(JsonPath.<List<String>>read(memberPage, "$.events[*].action"))
                .containsExactly("worksheet.saved", "project.created");
        assertThat(JsonPath.<List<String>>read(memberPage, "$.events[*].projectName")).containsOnly("papers");
        assertThat((String) JsonPath.read(memberPage, "$.scope")).isEqualTo("PROJECTS");
        // Nothing of finance, governance or tokens reaches a member: not in the lines, not in their text.
        assertThat(memberPage).doesNotContain("finance").doesNotContain("notebook")
                .doesNotContain("tenant.member.added");
    }

    @Test
    @DisplayName("a line names its actor, who it is about and what its target is called")
    void linesAreNamed() throws Exception {
        seed();

        // The sign-in re-syncs a user's profile from the token, so the names are read as the table
        // holds them once the request has been made, not as this test seeded them.
        String added = asOwner("?action=tenant.member.added");
        assertThat(JsonPath.<List<Object>>read(added, "$.events")).hasSize(1);
        assertThat((String) JsonPath.read(added, "$.events[0].actorName"))
                .isNotBlank().isEqualTo(users.findById(owner.id()).orElseThrow().displayName());
        assertThat((String) JsonPath.read(added, "$.events[0].subjectName"))
                .isNotBlank().isEqualTo(users.findById(member.id()).orElseThrow().displayName());
        assertThat((String) JsonPath.read(added, "$.events[0].detail.role")).isEqualTo("MEMBER");
        mockMvc.perform(get("/api/activity?action=token.created")
                        .with(JwtTestHelper.subject(owner.subject(), tenantId)))
                .andExpect(jsonPath("$.events[0].targetLabel").value("notebook"));
        mockMvc.perform(get("/api/activity?action=schema.promoted")
                        .with(JwtTestHelper.subject(owner.subject(), tenantId)))
                .andExpect(jsonPath("$.events[*].targetLabel", contains("v4", "v3")));
    }

    @Test
    @DisplayName("filters narrow by action, actor, project and time — and a member's filter stays inside their scope")
    void filters() throws Exception {
        seed();

        assertThat(JsonPath.<List<String>>read(asOwner("?action=token.created&action=tenant.member.added"),
                "$.events[*].action")).containsExactly("token.created", "tenant.member.added");
        assertThat(JsonPath.<List<String>>read(asOwner("?actorId=" + member.id()), "$.events[*].action"))
                .containsExactly("worksheet.saved");
        assertThat(JsonPath.<List<String>>read(asOwner("?projectId=" + finance.id()), "$.events[*].action"))
                .containsExactly("schema.promoted", "project.created");
        // [from, to) = seconds 3 and 4.
        assertThat(JsonPath.<List<String>>read(
                asOwner("?from=" + base.plusSeconds(3) + "&to=" + base.plusSeconds(5)), "$.events[*].action"))
                .containsExactly("token.created", "tenant.member.added");
        // A member naming the project they are not in learns nothing: an empty page, not a refusal.
        assertThat(JsonPath.<List<?>>read(asMember("?projectId=" + finance.id()), "$.events")).isEmpty();
        // A member asking for governance lines gets none: the filter narrows their scope, never widens it.
        assertThat(JsonPath.<List<?>>read(asMember("?action=token.created"), "$.events")).isEmpty();
    }

    @Test
    @DisplayName("paging back by the cursor visits every line once, in order, and the last page says there is no more")
    void pagingByCursor() throws Exception {
        seed();

        List<String> seen = new ArrayList<>();
        String before = null;
        int pages = 0;
        boolean more = true;
        while (more) {
            String page = asOwner("?limit=3" + (before == null ? "" : "&before=" + before));
            seen.addAll(JsonPath.<List<String>>read(page, "$.events[*].id"));
            more = JsonPath.<Boolean>read(page, "$.hasMore");
            before = more ? JsonPath.<String>read(page, "$.next") : null;
            pages++;
            assertThat(pages).isLessThan(10);
        }

        assertThat(pages).isEqualTo(3);
        assertThat(seen).hasSize(7).doesNotHaveDuplicates();
    }

    @Test
    @DisplayName("lines recorded in the same instant keep one order across a page boundary")
    void sameInstantKeysetIsStable() throws Exception {
        for (int i = 0; i < 5; i++) {
            record(1, owner, "project.created", "project", papers.id(), Map.of("name", "papers"));
        }

        List<String> seen = new ArrayList<>();
        String before = null;
        for (int page = 0; page < 5; page++) {
            String body = asOwner("?limit=1" + (before == null ? "" : "&before=" + before));
            seen.addAll(JsonPath.<List<String>>read(body, "$.events[*].id"));
            before = JsonPath.<Boolean>read(body, "$.hasMore") ? JsonPath.<String>read(body, "$.next") : null;
        }

        assertThat(seen).hasSize(5).doesNotHaveDuplicates();
        assertThat(before).isNull();
    }

    @Test
    @DisplayName("another tenant's lines never appear, owner or not")
    void otherTenantsLinesStayOut() throws Exception {
        seed();
        UUID otherId = UUID.randomUUID();
        tenants.save(new Tenant(otherId, "other-" + otherId.toString().substring(0, 8), "Other", Instant.now()));
        audit.record(new TenantContext(otherId.toString()), new AuditEvent(UUID.randomUUID(), otherId, owner.id(),
                "token.created", "token", UUID.randomUUID(), Map.of("name", "foreign-token"), base.plusSeconds(99)));

        assertThat(asOwner("?limit=500")).doesNotContain("foreign-token");
    }

    @Test
    @DisplayName("a cursor the server did not issue is a 400; a limit past 500 is clamped, not refused")
    void boundaries() throws Exception {
        seed();

        mockMvc.perform(get("/api/activity?before=garbage")
                        .with(JwtTestHelper.subject(owner.subject(), tenantId)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail", containsString("start from the newest page")));
        assertThat(JsonPath.<List<?>>read(asOwner("?limit=100000"), "$.events")).hasSize(7);
    }

    @Test
    @DisplayName("export: an owner on a plan with the feature downloads the filtered log as CSV, with names and the row count")
    void ownerExportsCsv() throws Exception {
        seed();

        String csv = mockMvc.perform(get("/api/activity/export?action=tenant.member.added&action=token.created")
                        .with(JwtTestHelper.subject(owner.subject(), tenantId)))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("text/csv"))
                .andExpect(header().string("Content-Disposition", containsString("aran-activity-")))
                .andExpect(header().string("X-Aran-Row-Count", "2"))
                .andExpect(header().string("X-Aran-Export-Truncated", "false"))
                .andReturn().getResponse().getContentAsString();

        String[] lines = csv.split("\r\n");
        assertThat(lines).hasSize(3);
        assertThat(lines[0]).startsWith("time_utc,action,actor,");
        assertThat(lines[1]).contains(",token.created,").contains(",notebook,");
        assertThat(lines[2]).contains(",tenant.member.added,").contains("role=MEMBER");
    }

    @Test
    @DisplayName("export: a member is refused, and an API token never reaches the route (an admin route)")
    void memberCannotExport() throws Exception {
        seed();

        mockMvc.perform(get("/api/activity/export").with(JwtTestHelper.subject(member.subject(), tenantId)))
                .andExpect(status().isForbidden());
    }

    @Test
    @DisplayName("export: an owner whose plan lacks the audit-export feature is told so with a 402, not handed an empty file")
    void freePlanIsToldSo() throws Exception {
        UUID freeId = UUID.randomUUID();
        tenants.save(new Tenant(freeId, "free-" + freeId.toString().substring(0, 8), "Free", Instant.now()));
        User freeOwner = users.save(new User(UUID.randomUUID(), "free-owner-" + freeId, "fo@example.com", "Free Owner",
                Instant.now()));
        tenants.saveMembership(new Membership(UUID.randomUUID(), freeOwner.id(), freeId, TenantRole.OWNER, Instant.now()));
        licenseAdmin.issueInitialLicense(freeId, LicensePlan.FREE);

        mockMvc.perform(get("/api/activity/export").with(JwtTestHelper.subject(freeOwner.subject(), freeId)))
                .andExpect(status().isPaymentRequired());
        // The page itself is not a paid feature: the same owner still reads their log.
        mockMvc.perform(get("/api/activity").with(JwtTestHelper.subject(freeOwner.subject(), freeId)))
                .andExpect(status().isOk());
    }
}
