package edu.upc.dtak.aran.app.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.ApiExceptionHandler;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.service.ApiTokenService;
import jakarta.servlet.FilterChain;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.converter.json.JacksonJsonHttpMessageConverter;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.web.context.support.StaticWebApplicationContext;
import org.springframework.web.servlet.mvc.method.annotation.ExceptionHandlerExceptionResolver;

/**
 * The two filters that read the caller from the database before any controller runs answer a
 * lost database with the advice's 503, through the same exception resolver MVC uses, instead of
 * letting it escape to the container's bare 500.
 */
@DisplayName("A lost database met while resolving the caller is the 503")
class FilterOutagesTest {

    private final AtomicBoolean chainRan = new AtomicBoolean();
    private final FilterChain chain = (request, response) -> chainRan.set(true);

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    private static ExceptionHandlerExceptionResolver adviceResolver() {
        StaticWebApplicationContext context = new StaticWebApplicationContext();
        context.registerSingleton("apiExceptionHandler", ApiExceptionHandler.class);
        context.refresh();
        ExceptionHandlerExceptionResolver resolver = new ExceptionHandlerExceptionResolver();
        resolver.setApplicationContext(context);
        resolver.setMessageConverters(List.of(new JacksonJsonHttpMessageConverter()));
        resolver.afterPropertiesSet();
        return resolver;
    }

    @Test
    @DisplayName("a signed-in request whose membership read finds no database answers 503 DATABASE")
    void membershipRead() throws Exception {
        CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
        when(currentUser.require()).thenThrow(
                new CannotCreateTransactionException("Could not open JPA EntityManager for transaction"));
        SecurityContextHolder.getContext().setAuthentication(new JwtAuthenticationToken(
                Jwt.withTokenValue("t").header("alg", "none").subject("s").build()));
        MockHttpServletResponse response = new MockHttpServletResponse();

        new TenantResolutionFilter(currentUser, adviceResolver())
                .doFilter(new MockHttpServletRequest("GET", "/api/projects"), response, chain);

        assertDatabaseOutage(response);
    }

    @Test
    @DisplayName("an API-token request whose token lookup finds no database answers 503 DATABASE")
    void tokenLookup() throws Exception {
        ApiTokenService tokens = mock(ApiTokenService.class);
        when(tokens.authenticate(anyString())).thenThrow(
                new DataAccessResourceFailureException("Unable to acquire JDBC Connection"));
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/projects");
        request.addHeader("Authorization", "Bearer " + ApiTokenService.TOKEN_PREFIX + "0123456789abcdef");
        MockHttpServletResponse response = new MockHttpServletResponse();

        new ApiTokenAuthenticationFilter(tokens, mock(UserRepository.class), mock(TenantRepository.class),
                adviceResolver()).doFilter(request, response, chain);

        assertDatabaseOutage(response);
    }

    private void assertDatabaseOutage(MockHttpServletResponse response) throws Exception {
        assertThat(chainRan).isFalse();
        assertThat(response.getStatus()).isEqualTo(503);
        assertThat(response.getContentAsString())
                .contains("\"errorCode\":\"DEPENDENCY_UNAVAILABLE\"")
                .contains("\"component\":\"DATABASE\"");
    }
}
