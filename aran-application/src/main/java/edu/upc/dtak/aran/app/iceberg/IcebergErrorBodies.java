package edu.upc.dtak.aran.app.iceberg;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.core.MethodParameter;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.converter.HttpMessageConverter;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.http.server.ServletServerHttpRequest;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.servlet.mvc.method.annotation.ResponseBodyAdvice;

/**
 * Gives an error on the Iceberg routes the Iceberg REST specification's shape,
 * {@code {"error": {"message", "type", "code"}}}, instead of problem JSON.
 *
 * <p>An Iceberg client reads only that shape: handed problem JSON it cannot find the reason and
 * shows a generic failure, and it picks its exception from {@code type}. The status and the
 * sentence are the ones the shared exception handler already chose, so each refusal is decided
 * in one place and this class only changes how it is written. It never sends the
 * specification's optional {@code stack}. Every other route keeps its problem JSON.
 *
 * <p>Global on purpose: an unmapped path or method under these routes fails before any Iceberg
 * controller is chosen, and it must answer in the same shape.
 */
@RestControllerAdvice
@NullMarked
public class IcebergErrorBodies implements ResponseBodyAdvice<Object> {

    private static final String[] ICEBERG_ROUTES = {"/api/iceberg/v1", "/api/iceberg/files"};

    private static final Set<String> RESERVED = Set.of("message", "type", "code", "stack");

    @Override
    public boolean supports(MethodParameter returnType,
                            Class<? extends HttpMessageConverter<?>> converterType) {
        return true;
    }

    @Override
    public @Nullable Object beforeBodyWrite(@Nullable Object body, MethodParameter returnType,
                                            MediaType selectedContentType,
                                            Class<? extends HttpMessageConverter<?>> selectedConverterType,
                                            ServerHttpRequest request, ServerHttpResponse response) {
        if (!(body instanceof ProblemDetail problem) || !isIcebergRoute(request)) {
            return body;
        }
        response.getHeaders().setContentType(MediaType.APPLICATION_JSON);
        return icebergError(problem);
    }

    static Map<String, Object> icebergError(ProblemDetail problem) {
        int code = problem.getStatus();
        String message = problem.getDetail() != null ? problem.getDetail()
                : problem.getTitle() != null ? problem.getTitle() : "Request failed.";
        Map<String, Object> error = new LinkedHashMap<>();
        error.put("message", message);
        error.put("type", type(code));
        error.put("code", code);
        // The problem's own members (errorCode, a licence limit's numbers, an outage's component)
        // ride along beside the three the specification reads: Aran's own download reads them to
        // say which limit was met, and iceberg-core's parser ignores members it does not know.
        // The specification's names are never overwritten, and "stack" is never sent.
        Map<String, Object> extras = problem.getProperties();
        if (extras != null) {
            extras.forEach((name, value) -> {
                if (!RESERVED.contains(name) && value != null) {
                    error.putIfAbsent(name, value);
                }
            });
        }
        return Map.of("error", error);
    }

    /**
     * The specification's exception name where one fits; otherwise the status's reason phrase,
     * the form the specification's own example uses for a server error.
     */
    static String type(int code) {
        return switch (code) {
            case 400 -> "BadRequestException";
            case 401 -> "NotAuthorizedException";
            case 403 -> "ForbiddenException";
            case 404 -> "NotFoundException";
            case 503 -> "ServiceUnavailableException";
            default -> {
                HttpStatus status = HttpStatus.resolve(code);
                yield status != null ? status.getReasonPhrase().replace(" ", "").replace("-", "")
                        : "Error";
            }
        };
    }

    private static boolean isIcebergRoute(ServerHttpRequest request) {
        if (!(request instanceof ServletServerHttpRequest servlet)) {
            return false;
        }
        String uri = servlet.getServletRequest().getRequestURI();
        String path = uri.substring(servlet.getServletRequest().getContextPath().length());
        for (String route : ICEBERG_ROUTES) {
            if (path.equals(route) || path.startsWith(route + "/")) {
                return true;
            }
        }
        return false;
    }
}
