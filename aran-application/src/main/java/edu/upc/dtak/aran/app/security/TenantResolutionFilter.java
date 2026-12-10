package edu.upc.dtak.aran.app.security;

import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.tenant.TenantContextHolder;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.annotation.Order;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.AccessDeniedException;
import edu.upc.dtak.aran.core.util.RequestTrace;
import org.jspecify.annotations.Nullable;
import org.slf4j.MDC;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.servlet.HandlerExceptionResolver;

/**
 * Resolves the tenant for each request and binds it as the active
 * {@link TenantContext} for the duration of request processing.
 *
 * <p>Runs <em>after</em> Spring Security's authentication filters (hence the
 * late {@link Order}) so the authenticated caller is already known. The tenant
 * comes from Aran's own membership row — never from a request header or
 * parameter, which a caller could forge, and no longer from a JWT claim backed
 * by a Keycloak user attribute.
 *
 * <p>Binding happens via {@link TenantContextHolder#runWith}, so the scope is
 * torn down automatically when the chain returns — there is no
 * {@code ThreadLocal} to leak onto a pooled thread, which matters because the
 * platform runs request handling on virtual threads.
 *
 * <p>Unauthenticated requests (the public actuator endpoints) simply pass
 * through without a tenant bound; any tenant-scoped code they somehow reach
 * will fail loudly in {@link TenantContextHolder#require()}, which is the
 * desired behaviour.
 */
@Component
@Order(Integer.MAX_VALUE - 100)
public class TenantResolutionFilter extends OncePerRequestFilter {

    private final CurrentUserResolver currentUser;
    private final HandlerExceptionResolver exceptionResolver;

    public TenantResolutionFilter(CurrentUserResolver currentUser,
                                  @Qualifier("handlerExceptionResolver") HandlerExceptionResolver exceptionResolver) {
        this.currentUser = currentUser;
        this.exceptionResolver = exceptionResolver;
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain) throws ServletException, IOException {

        AuthenticatedUser caller;
        try {
            caller = resolveCaller();
        } catch (RuntimeException e) {
            // The membership read needs the database; a lost one is the 503, not the container's 500.
            if (FilterOutages.answered(exceptionResolver, request, response, e)) {
                return;
            }
            throw e;
        }
        if (caller == null) {
            // No authenticated tenant on this request (e.g. public endpoint).
            filterChain.doFilter(request, response);
            return;
        }

        // The acting user rides the MDC beside CorrelationIdFilter's id, so log lines name them
        // and HttpLakeClient can send X-Actor-Id; a job submitted from here inherits both.
        MDC.put(RequestTrace.ACTOR_ID_KEY, caller.userId().toString());
        try {
            TenantContextHolder.runWith(caller.tenant(), () -> {
                try {
                    filterChain.doFilter(request, response);
                } catch (IOException | ServletException e) {
                    // Re-thrown below; wrapped only to cross the Runnable boundary.
                    throw new FilterExecutionException(e);
                }
            });
        } catch (FilterExecutionException wrapper) {
            Throwable cause = wrapper.getCause();
            if (cause instanceof IOException io) {
                throw io;
            }
            if (cause instanceof ServletException se) {
                throw se;
            }
            throw new ServletException(cause);
        } finally {
            MDC.remove(RequestTrace.ACTOR_ID_KEY);
        }
    }

    /**
     * The caller this request acts as, and so the tenant it acts within, or {@code null} if it has
     * no authenticated caller.
     *
     * <p><b>Both authentication paths bind.</b> This used to read the JWT's {@code tenant_id}
     * claim and return {@code null} for anything else — which meant every API-token request ran
     * with the {@code ScopedValue} unbound, and code that read the ambient tenant rather than
     * taking one explicitly saw none for token callers. That was survivable while tokens were a
     * rarity; the Python SDK and the JDBC endpoint made them a first-class path.
     *
     * <p>Resolution is delegated so there is exactly one answer to "which tenant is this": for a
     * token, the row the filter already resolved; for a JWT, the caller's membership.
     */
    private @Nullable AuthenticatedUser resolveCaller() {
        var authentication = SecurityContextHolder.getContext().getAuthentication();

        if (authentication instanceof ApiTokenAuthentication apiToken) {
            return apiToken.user();
        }
        if (!(authentication instanceof JwtAuthenticationToken)) {
            return null;
        }
        try {
            return currentUser.require();
        } catch (AccessDeniedException | IllegalStateException e) {
            // A validated token whose owner has no membership. Binding nothing lets the request
            // continue to the endpoint, which answers 403 through the normal path — this filter
            // has no business deciding what an unauthorised request looks like.
            return null;
        }
    }

    /** Internal carrier so checked exceptions can cross the {@code Runnable}. */
    private static final class FilterExecutionException extends RuntimeException {
        @java.io.Serial
        private static final long serialVersionUID = 1L;

        FilterExecutionException(Throwable cause) {
            super(cause);
        }
    }
}
