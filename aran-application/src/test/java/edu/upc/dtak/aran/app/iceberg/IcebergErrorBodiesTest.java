package edu.upc.dtak.aran.app.iceberg;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;

@DisplayName("Iceberg error bodies — the specification's shape over the shared handler's decision")
class IcebergErrorBodiesTest {

    @Test
    @DisplayName("a status the specification names gets its exception name; any other its reason phrase")
    void typeNames() {
        assertThat(IcebergErrorBodies.type(400)).isEqualTo("BadRequestException");
        assertThat(IcebergErrorBodies.type(401)).isEqualTo("NotAuthorizedException");
        assertThat(IcebergErrorBodies.type(403)).isEqualTo("ForbiddenException");
        assertThat(IcebergErrorBodies.type(503)).isEqualTo("ServiceUnavailableException");
        assertThat(IcebergErrorBodies.type(402)).isEqualTo("PaymentRequired");
        assertThat(IcebergErrorBodies.type(404)).isEqualTo("NotFoundException");
        assertThat(IcebergErrorBodies.type(429)).isEqualTo("TooManyRequests");
        assertThat(IcebergErrorBodies.type(500)).isEqualTo("InternalServerError");
    }

    @Test
    @DisplayName("the body is message, type and code from the problem's status and sentence, and no stack")
    void bodyFromProblem() {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.PAYMENT_REQUIRED,
                "This organisation has used its egress allowance.");
        problem.setTitle("License limit exceeded");

        assertThat(IcebergErrorBodies.icebergError(problem)).isEqualTo(Map.of("error", Map.of(
                "message", "This organisation has used its egress allowance.",
                "type", "PaymentRequired",
                "code", 402)));
    }

    @Test
    @DisplayName("the problem's own members ride along, and never replace the specification's three or add a stack")
    void problemMembersRideAlong() {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.PAYMENT_REQUIRED,
                "license limit 'maxMonthlyEgressBytes' exceeded: 2 / 1");
        problem.setProperty("errorCode", "LICENSE_LIMIT_EXCEEDED");
        problem.setProperty("limit", "maxMonthlyEgressBytes");
        problem.setProperty("currentUsage", 2L);
        problem.setProperty("maxAllowed", 1L);
        problem.setProperty("code", "NOT_THE_STATUS");
        problem.setProperty("stack", List.of("frame"));

        assertThat(IcebergErrorBodies.icebergError(problem)).isEqualTo(Map.of("error", Map.of(
                "message", "license limit 'maxMonthlyEgressBytes' exceeded: 2 / 1",
                "type", "PaymentRequired",
                "code", 402,
                "errorCode", "LICENSE_LIMIT_EXCEEDED",
                "limit", "maxMonthlyEgressBytes",
                "currentUsage", 2L,
                "maxAllowed", 1L)));
    }

    @Test
    @DisplayName("a problem with no sentence falls back to its title")
    void titleWhenNoDetail() {
        ProblemDetail problem = ProblemDetail.forStatus(HttpStatus.METHOD_NOT_ALLOWED);
        problem.setTitle("Method Not Allowed");

        assertThat(IcebergErrorBodies.icebergError(problem))
                .extracting(body -> ((Map<?, ?>) body.get("error")).get("message"))
                .isEqualTo("Method Not Allowed");
    }
}
