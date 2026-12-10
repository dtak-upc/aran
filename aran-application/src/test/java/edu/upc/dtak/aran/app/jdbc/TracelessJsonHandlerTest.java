package edu.upc.dtak.aran.app.jdbc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.spi.ILoggingEvent;
import com.jayway.jsonpath.JsonPath;
import edu.upc.dtak.aran.core.licensing.LicenseLimitExceededException;
import edu.upc.dtak.aran.core.service.DependencyUnavailableException;
import edu.upc.dtak.aran.core.service.DependencyUnavailableException.Component;
import edu.upc.dtak.aran.core.testing.LogCapture;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.service.QueryFailedException;
import edu.upc.dtak.aran.core.service.ResourceNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import org.apache.calcite.avatica.NoSuchConnectionException;
import org.apache.calcite.avatica.metrics.noop.NoopMetricsSystem;
import org.apache.calcite.avatica.remote.Service;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

class TracelessJsonHandlerTest {

    private final TracelessJsonHandler handler =
            new TracelessJsonHandler(mock(Service.class), NoopMetricsSystem.getInstance());

    private List<ILoggingEvent> errorFor(Exception e) {
        return LogCapture.capture(TracelessJsonHandler.class, Level.DEBUG,
                () -> handler.convertToErrorResponse(e));
    }

    @Test
    @DisplayName("the frame keeps the sentence and carries no stack trace")
    void frameKeepsTheSentenceAndNoTrace() {
        String frame = handler.convertToErrorResponse(
                new IllegalArgumentException("Table 'no_such_table' does not exist.")).getResponse();

        assertThat((String) JsonPath.read(frame, "$.errorMessage")).contains("Table 'no_such_table' does not exist.");
        assertThat((List<?>) JsonPath.read(frame, "$.exceptions")).isEmpty();
        assertThat(frame).doesNotContain("\\tat ").doesNotContain("edu.upc.dtak");
    }

    @Test
    @DisplayName("a refusal the caller caused is logged at DEBUG only, whatever its class")
    void callerRefusalsStayAtDebug() {
        for (Exception refusal : List.of(
                new IllegalArgumentException("Query is empty."),
                new UnsupportedOperationException("prepared statements are not supported"),
                new LicenseLimitExceededException("maxMonthlyEgressBytes", 2, 1),
                new NoSuchConnectionException("c-1"),
                new RuntimeException(new org.apache.calcite.avatica.NoSuchStatementException(null)))) {
            assertThat(errorFor(refusal)).as(refusal.toString())
                    .singleElement().extracting(ILoggingEvent::getLevel).isEqualTo(Level.DEBUG);
        }
    }

    @Test
    @DisplayName("an outage is one WARN line without a trace, as the REST routes log it")
    void outageIsAWarnWithoutATrace() {
        List<ILoggingEvent> events = errorFor(new DependencyUnavailableException(Component.DATABASE,
                "connection refused", new java.net.ConnectException("refused")));

        assertThat(events).singleElement().satisfies(event -> {
            assertThat(event.getLevel()).isEqualTo(Level.WARN);
            assertThat(event.getThrowableProxy()).isNull();
        });
    }

    @Test
    @DisplayName("an unexpected failure is a WARN with its trace, the only place it can be read")
    void unexpectedFailureIsAWarnWithItsTrace() {
        List<ILoggingEvent> events = errorFor(new IllegalStateException("returned no file path"));

        assertThat(events).singleElement().satisfies(event -> {
            assertThat(event.getLevel()).isEqualTo(Level.WARN);
            assertThat(event.getThrowableProxy()).isNotNull();
        });
    }

    @Test
    @DisplayName("a refused statement's frame carries its code's SQLState and the code before today's sentence")
    void refusalCarriesSqlStateAndCode() {
        // Avatica hands the handler the Meta's exception wrapped in a plain RuntimeException.
        String frame = handler.convertToErrorResponse(new RuntimeException(
                new QueryFailedException("INVALID_OQL", "Unknown property: Paper.titel"))).getResponse();

        assertThat((String) JsonPath.read(frame, "$.sqlState")).isEqualTo("42000");
        assertThat((String) JsonPath.read(frame, "$.errorMessage"))
                .startsWith("[INVALID_OQL] ").contains("Unknown property: Paper.titel");
    }

    @Test
    @DisplayName("each kind of failure gets the code and SQLState a client can branch on")
    void eachFailureGetsItsCodeAndState() {
        Map<Exception, String> expected = Map.of(
                new DependencyUnavailableException(Component.LAKE, "refused", null),
                "[DEPENDENCY_UNAVAILABLE] 08006",
                new LicenseLimitExceededException("maxMonthlyEgressBytes", 2, 1),
                "[LICENSE_LIMIT_EXCEEDED] 54000",
                new ResourceNotFoundException("Catalog 'nope' does not exist."), "[NOT_FOUND] 3D000",
                new IllegalArgumentException("Query is empty."), "[INVALID_PARAMETER] 42000",
                new QueryFailedException("UNSUPPORTED_STATEMENT", "read-only"), "[UNSUPPORTED_STATEMENT] 0A000",
                new IllegalStateException("returned no file path"), "[OPERATOR_EXECUTION_FAILURE] HY000");
        expected.forEach((thrown, codeAndState) -> {
            String frame = handler.convertToErrorResponse(new RuntimeException(thrown)).getResponse();
            String message = JsonPath.read(frame, "$.errorMessage");
            assertThat(message.substring(0, message.indexOf(']') + 1) + " " + JsonPath.read(frame, "$.sqlState"))
                    .as(thrown.toString()).isEqualTo(codeAndState);
        });
    }

    @Test
    @DisplayName("a server fault's frame carries the generic sentence with the log reference, never the thrown text")
    void serverFaultCarriesTheGenericSentence() {
        org.slf4j.MDC.put(edu.upc.dtak.aran.core.util.RequestTrace.CORRELATION_ID_KEY, "corr-42");
        try {
            String frame = handler.convertToErrorResponse(new RuntimeException(new IllegalStateException(
                    "could not read the query result: IO Error: /tmp/aran-jdbc/result-7.parquet"))).getResponse();

            assertThat((String) JsonPath.read(frame, "$.errorMessage"))
                    .startsWith("[OPERATOR_EXECUTION_FAILURE] The operation failed on the server.")
                    .contains("corr-42")
                    .doesNotContain("/tmp/").doesNotContain("could not read the query result");
        } finally {
            org.slf4j.MDC.remove(edu.upc.dtak.aran.core.util.RequestTrace.CORRELATION_ID_KEY);
        }
    }

    @Test
    @DisplayName("the engine's own server-fault sentence is relayed as the engine wrote it")
    void engineServerFaultKeepsItsSentence() {
        String sentence = "The operation failed on the server. Trying again may work; if it keeps failing, "
                + "give your administrator this reference: engine-7.";
        org.slf4j.MDC.put(edu.upc.dtak.aran.core.util.RequestTrace.CORRELATION_ID_KEY, "corr-42");
        try {
            String frame = handler.convertToErrorResponse(
                    new QueryFailedException("OPERATOR_EXECUTION_FAILURE", sentence)).getResponse();

            assertThat((String) JsonPath.read(frame, "$.errorMessage"))
                    .startsWith("[OPERATOR_EXECUTION_FAILURE] ").contains(sentence).doesNotContain("corr-42");
        } finally {
            org.slf4j.MDC.remove(edu.upc.dtak.aran.core.util.RequestTrace.CORRELATION_ID_KEY);
        }
    }

    @Test
    @DisplayName("a client that outlived its session gets Avatica's own frame, which its driver knows")
    void sessionErrorsKeepAvaticasFrame() {
        String frame = handler.convertToErrorResponse(new NoSuchConnectionException("c-1")).getResponse();

        assertThat(String.valueOf((Object) JsonPath.read(frame, "$.errorMessage"))).doesNotStartWith("[");
    }

    @Test
    @DisplayName("the register lists under the JDBC route exactly the codes with a SQLState of their own")
    void sqlStatesMatchTheRegister() throws IOException {
        JsonNode register = register();
        Set<String> jdbcCodes = new TreeSet<>();
        for (JsonNode entry : register.path("codes")) {
            for (JsonNode door : entry.path("doors")) {
                if (door.asText().equals("JDBC")) {
                    jdbcCodes.add(entry.path("code").asText());
                }
            }
        }

        assertThat(new TreeSet<>(TracelessJsonHandler.SQL_STATES.keySet())).isEqualTo(jdbcCodes);
    }

    /*
     * Which codes reach this route is not derived: any code an engine operation or an on-purpose
     * exception carries can. So the register's JDBC table lists the codes with a state of their
     * own, and its words must say that every other code arrives under the general state.
     */
    @Test
    @DisplayName("a code without a SQLState of its own arrives as HY000, and the register says so")
    void anyOtherCodeIsTheGeneralState() throws IOException {
        String frame = handler.convertToErrorResponse(new RuntimeException(
                new QueryFailedException("CATALOG_ERROR", "The catalog could not be read."))).getResponse();

        assertThat((String) JsonPath.read(frame, "$.sqlState")).isEqualTo(TracelessJsonHandler.OTHER_STATE);
        assertThat(register().path("doors").path("JDBC").asText())
                .contains("any other code").contains(TracelessJsonHandler.OTHER_STATE);
    }

    private JsonNode register() throws IOException {
        try (InputStream in = getClass().getResourceAsStream("/aran/error-codes.json")) {
            return new ObjectMapper().readTree(in);
        }
    }
}
