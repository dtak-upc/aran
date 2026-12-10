package edu.upc.dtak.aran.app.security;

import edu.upc.dtak.aran.app.web.ApiExceptionHandler;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.jspecify.annotations.NullMarked;
import org.springframework.web.servlet.HandlerExceptionResolver;

/**
 * Answers an outage a security filter meets the way the endpoint would have answered it.
 *
 * <p>The filters that resolve the caller read the database before any controller runs, so the
 * {@link ApiExceptionHandler} advice never saw a lost database there and the container answered
 * its bare 500. Handing the exception to the MVC resolver gives the same 503 body, built in one
 * place, as an outage met inside an endpoint.
 */
@NullMarked
final class FilterOutages {

    private FilterOutages() {
    }

    /** True when {@code thrown} was an outage and the response now carries its 503. */
    static boolean answered(HandlerExceptionResolver resolver, HttpServletRequest request,
                            HttpServletResponse response, RuntimeException thrown) {
        return ApiExceptionHandler.isOutage(thrown)
                && resolver.resolveException(request, response, null, thrown) != null;
    }
}
