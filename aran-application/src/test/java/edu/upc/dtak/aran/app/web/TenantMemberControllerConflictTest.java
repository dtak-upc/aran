package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.entry;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.jayway.jsonpath.JsonPath;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.ConflictException;
import edu.upc.dtak.aran.core.service.TenantMemberService;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * A member create the tenant cannot take leaves through the shared conflict handler (J6-25): the
 * same body it had as the controller's own 409 — status, title, the service's sentence and the
 * request path as {@code instance} — plus the {@code errorCode} it never carried. The refusals
 * themselves are {@code TenantMemberServiceTest}'s; this pins the route and the body around them.
 */
@DisplayName("POST /api/tenant/members — a refused create is the shared 409 body with an errorCode (J6-25)")
class TenantMemberControllerConflictTest {

    private final TenantMemberService members = mock(TenantMemberService.class);
    private final CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
    private final MockMvc mvc = MockMvcBuilders
            .standaloneSetup(new TenantMemberController(members, currentUser))
            .setControllerAdvice(new ApiExceptionHandler())
            .build();

    private MockHttpServletResponse createRefusedWith(ConflictException refusal) throws Exception {
        when(currentUser.require()).thenReturn(
                new AuthenticatedUser(UUID.randomUUID(), "sub", UUID.randomUUID(), TenantRole.OWNER));
        doThrow(refusal).when(members).createMember(any(), any(), any(), any());
        return mvc.perform(post("/api/tenant/members")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"s@x.com\",\"displayName\":\"S\"}"))
                .andReturn().getResponse();
    }

    @Test
    @DisplayName("the whole body: status, title, the service's sentence, the path and the code — nothing else")
    void theWholeBody() throws Exception {
        String sentence = "s@x.com belongs to another organization. An account can belong to one "
                + "organization only.";

        MockHttpServletResponse response = createRefusedWith(new ConflictException(
                ConflictException.MEMBER_OF_ANOTHER_ORGANIZATION, sentence));

        assertThat(response.getStatus()).isEqualTo(409);
        assertThat(response.getContentType()).isEqualTo(MediaType.APPLICATION_PROBLEM_JSON_VALUE);
        Map<String, Object> body = JsonPath.read(response.getContentAsString(), "$");
        assertThat(body).containsOnly(
                entry("status", 409),
                entry("title", "Conflict"),
                entry("detail", sentence),
                entry("instance", "/api/tenant/members"),
                entry("errorCode", "MEMBER_OF_ANOTHER_ORGANIZATION"));
    }

    @Test
    @DisplayName("each refusal carries its own code")
    void eachRefusalItsCode() throws Exception {
        for (String code : new String[] {ConflictException.ALREADY_A_MEMBER,
                ConflictException.ACCOUNT_NEVER_SIGNED_IN,
                ConflictException.NOT_REMOVED_FROM_THIS_ORGANIZATION}) {
            MockHttpServletResponse response = createRefusedWith(new ConflictException(code, "no"));

            assertThat(response.getStatus()).as(code).isEqualTo(409);
            assertThat((String) JsonPath.read(response.getContentAsString(), "$.errorCode"))
                    .isEqualTo(code);
        }
    }
}
