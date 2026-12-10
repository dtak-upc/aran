package edu.upc.dtak.aran.app.security;

import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.domain.ApiTokenScope;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.AccessDeniedException;
import edu.upc.dtak.aran.core.tenant.TenantContextHolder;
import edu.upc.dtak.aran.core.util.RequestTrace;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.core.authority.AuthorityUtils;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * The actor half of a request's trace: both authentication paths bind the caller's Aran user id
 * under {@link RequestTrace#ACTOR_ID_KEY} for the chain, beside the tenant, and take it away
 * after; an anonymous request binds neither.
 */
class TenantResolutionFilterTest {

    private static final UUID USER = UUID.fromString("22222222-2222-2222-2222-222222222222");
    private static final AuthenticatedUser CALLER = new AuthenticatedUser(
            USER, "sub-1", UUID.fromString("11111111-1111-1111-1111-111111111111"), TenantRole.MEMBER);

    private final CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
    private final TenantResolutionFilter filter = new TenantResolutionFilter(currentUser,
            org.mockito.Mockito.mock(org.springframework.web.servlet.HandlerExceptionResolver.class));

    private final AtomicReference<String> actorInChain = new AtomicReference<>();
    private final AtomicReference<Boolean> tenantInChain = new AtomicReference<>();
    private final FilterChain chain = (request, response) -> {
        actorInChain.set(MDC.get(RequestTrace.ACTOR_ID_KEY));
        tenantInChain.set(TenantContextHolder.isBound());
    };

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
        MDC.clear();
    }

    private void run() throws Exception {
        filter.doFilter(new MockHttpServletRequest("GET", "/api/projects"),
                new MockHttpServletResponse(), chain);
    }

    @Test
    @DisplayName("an API token's user is the actor for the chain, and is unbound after it")
    void apiToken() throws Exception {
        SecurityContextHolder.getContext().setAuthentication(
                new ApiTokenAuthentication(CALLER, ApiTokenScope.FULL, UUID.randomUUID()));

        run();

        assertThat(actorInChain.get()).isEqualTo(USER.toString());
        assertThat(tenantInChain.get()).isTrue();
        assertThat(MDC.get(RequestTrace.ACTOR_ID_KEY)).isNull();
    }

    @Test
    @DisplayName("a JWT's resolved user is the actor for the chain, and is unbound after it")
    void jwt() throws Exception {
        Jwt jwt = Jwt.withTokenValue("t").header("alg", "none").subject("sub-1").build();
        SecurityContextHolder.getContext().setAuthentication(new JwtAuthenticationToken(jwt));
        when(currentUser.require()).thenReturn(CALLER);

        run();

        assertThat(actorInChain.get()).isEqualTo(USER.toString());
        assertThat(tenantInChain.get()).isTrue();
        assertThat(MDC.get(RequestTrace.ACTOR_ID_KEY)).isNull();
    }

    @Test
    @DisplayName("the actor is unbound even when the chain throws")
    void unboundAfterAFailure() {
        SecurityContextHolder.getContext().setAuthentication(
                new ApiTokenAuthentication(CALLER, ApiTokenScope.FULL, UUID.randomUUID()));

        assertThatThrownBy(() -> filter.doFilter(
                        new MockHttpServletRequest("GET", "/api/projects"), new MockHttpServletResponse(),
                        (request, response) -> {
                            throw new ServletException("boom");
                        }))
                .isInstanceOf(ServletException.class);
        assertThat(MDC.get(RequestTrace.ACTOR_ID_KEY)).isNull();
    }

    @Test
    @DisplayName("an anonymous request binds no actor and no tenant")
    void anonymous() throws Exception {
        SecurityContextHolder.getContext().setAuthentication(new AnonymousAuthenticationToken(
                "key", "anonymousUser", AuthorityUtils.createAuthorityList("ROLE_ANONYMOUS")));

        run();

        assertThat(actorInChain.get()).isNull();
        assertThat(tenantInChain.get()).isFalse();
    }

    @Test
    @DisplayName("a JWT whose owner has no membership binds no actor: there is no caller to name")
    void jwtWithoutMembership() throws Exception {
        Jwt jwt = Jwt.withTokenValue("t").header("alg", "none").subject("sub-1").build();
        SecurityContextHolder.getContext().setAuthentication(new JwtAuthenticationToken(jwt));
        when(currentUser.require()).thenThrow(new AccessDeniedException("no membership"));

        run();

        assertThat(actorInChain.get()).isNull();
        assertThat(tenantInChain.get()).isFalse();
    }
}
