package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.ActivityService;
import edu.upc.dtak.aran.core.service.ActivityService.Cursor;
import edu.upc.dtak.aran.core.service.ActivityService.Entry;
import edu.upc.dtak.aran.core.service.ActivityService.Filter;
import edu.upc.dtak.aran.core.service.ActivityService.Page;
import edu.upc.dtak.aran.core.service.ActivityService.Scope;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * {@code GET /api/activity}'s HTTP contract (UI audit J7-F9): the parameters reach the service as
 * the filter they mean, the cursor is opaque and round-trips, and one a client invented is a 400.
 * Who sees which line is {@code ActivityServiceTest}'s, over a database in {@code ActivityControllerIT}.
 */
@DisplayName("GET /api/activity — filters in, an opaque cursor out")
class ActivityControllerTest {

    private final ActivityService activity = mock(ActivityService.class);
    private final CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
    private final AuthenticatedUser caller =
            new AuthenticatedUser(UUID.randomUUID(), "sub", UUID.randomUUID(), TenantRole.OWNER);
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        when(currentUser.require()).thenReturn(caller);
        mvc = MockMvcBuilders.standaloneSetup(new ActivityController(activity, currentUser))
                .setControllerAdvice(new ApiExceptionHandler())
                .build();
    }

    private static Entry entry(Instant at) {
        return new Entry(UUID.randomUUID(), at, UUID.randomUUID(), "Alice Owner", "tenant.member.added",
                "tenant", UUID.randomUUID(), null, UUID.randomUUID(), "Bo Member", null, null,
                Map.of("role", "MEMBER"));
    }

    @Test
    @DisplayName("every parameter reaches the service as the filter it names")
    void parametersBecomeTheFilter() throws Exception {
        when(activity.page(any(), any(), anyInt())).thenReturn(new Page(List.of(), false, null, Scope.TENANT));
        UUID actor = UUID.randomUUID();
        UUID project = UUID.randomUUID();

        mvc.perform(get("/api/activity")
                        .param("action", "tenant.member.added", "token.created")
                        .param("actorId", actor.toString())
                        .param("projectId", project.toString())
                        .param("from", "2026-09-01T00:00:00Z")
                        .param("to", "2026-10-01T00:00:00Z")
                        .param("limit", "25"))
                .andExpect(status().isOk());

        ArgumentCaptor<Filter> filter = ArgumentCaptor.forClass(Filter.class);
        verify(activity).page(eq(caller), filter.capture(), eq(25));
        assertThat(filter.getValue().actions()).containsExactly("tenant.member.added", "token.created");
        assertThat(filter.getValue().actorId()).isEqualTo(actor);
        assertThat(filter.getValue().projectId()).isEqualTo(project);
        assertThat(filter.getValue().from()).isEqualTo(Instant.parse("2026-09-01T00:00:00Z"));
        assertThat(filter.getValue().to()).isEqualTo(Instant.parse("2026-10-01T00:00:00Z"));
        assertThat(filter.getValue().before()).isNull();
    }

    @Test
    @DisplayName("with no parameters: the newest 50, any action, no cursor")
    void defaults() throws Exception {
        when(activity.page(any(), any(), anyInt())).thenReturn(new Page(List.of(), false, null, Scope.PROJECTS));

        mvc.perform(get("/api/activity"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.events.length()").value(0))
                .andExpect(jsonPath("$.hasMore").value(false))
                .andExpect(jsonPath("$.scope").value("PROJECTS"));

        verify(activity).page(eq(caller), any(), eq(ActivityService.DEFAULT_LIMIT));
    }

    @Test
    @DisplayName("a page's cursor comes back as an opaque token that decodes to the same place")
    void cursorRoundTrips() throws Exception {
        Instant at = Instant.parse("2026-09-30T10:00:00.123456Z");
        UUID id = UUID.randomUUID();
        when(activity.page(any(), any(), anyInt())).thenReturn(
                new Page(List.of(entry(at)), true, new Cursor(at, id), Scope.TENANT));

        String body = mvc.perform(get("/api/activity"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.events[0].actorName").value("Alice Owner"))
                .andExpect(jsonPath("$.events[0].subjectName").value("Bo Member"))
                .andExpect(jsonPath("$.events[0].detail.role").value("MEMBER"))
                .andExpect(jsonPath("$.hasMore").value(true))
                .andReturn().getResponse().getContentAsString();
        String next = com.jayway.jsonpath.JsonPath.read(body, "$.next");

        assertThat(next).doesNotContain(id.toString()).doesNotContain("2026");
        Cursor decoded = ActivityController.decode(next);
        assertThat(decoded).isEqualTo(new Cursor(at, id));
    }

    @Test
    @DisplayName("a cursor the server did not issue is a 400 that says to start over, not a 500")
    void aMadeUpCursorIsRefused() throws Exception {
        for (String bad : List.of("not-base64!", "bm9wZQ", "MjAyNnx4")) {
            mvc.perform(get("/api/activity").param("before", bad))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.detail", containsString("start from the newest page")));
        }
    }

    @Test
    @DisplayName("a time bound or an id that does not parse is a 400 that names the parameter, not a 500")
    void aMalformedFilterIsRefused() throws Exception {
        mvc.perform(get("/api/activity").param("from", "yesterday"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail", containsString("'from'")));
        mvc.perform(get("/api/activity").param("actorId", "alice"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail", containsString("'actorId'")));
        mvc.perform(get("/api/activity").param("projectId", "papers"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail", containsString("'projectId'")));
    }

    @Test
    @DisplayName("a page size that is not a number is a 400 that names the parameter, not a 500 (C5 review)")
    void aPageSizeThatIsNotANumberIsRefused() throws Exception {
        mvc.perform(get("/api/activity").param("limit", "abc"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail", containsString("'limit'")));
        // Beyond an int is still not a page size the caller can have meant.
        mvc.perform(get("/api/activity").param("limit", "99999999999"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail", containsString("'limit'")));
    }

    @Test
    @DisplayName("a blank page size is the default, and a numeric one still pages")
    void aBlankOrNumericPageSizeIsAccepted() throws Exception {
        when(activity.page(any(), any(), anyInt())).thenReturn(new Page(List.of(), false, null, Scope.TENANT));

        mvc.perform(get("/api/activity").param("limit", "")).andExpect(status().isOk());
        verify(activity).page(eq(caller), any(), eq(ActivityService.DEFAULT_LIMIT));
        mvc.perform(get("/api/activity").param("limit", " 5 ")).andExpect(status().isOk());
        verify(activity).page(eq(caller), any(), eq(5));
    }
}
