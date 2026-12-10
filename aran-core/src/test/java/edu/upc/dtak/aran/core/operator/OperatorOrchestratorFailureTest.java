package edu.upc.dtak.aran.core.operator;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.service.ConflictException;
import edu.upc.dtak.aran.core.util.RequestTrace;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;

@DisplayName("OperatorOrchestrator — what an operator's exception tells the caller")
class OperatorOrchestratorFailureTest {

    private static final String INTERNAL = "/var/lib/aran/tmp/q-7.parquet: Cannot invoke \"String.length()\"";

    @AfterEach
    void clearTrace() {
        MDC.remove(RequestTrace.CORRELATION_ID_KEY);
    }

    private static OperatorResult runThrowing(RuntimeException thrown) {
        Operator failing = new Operator() {
            @Override public String getOperatorId() { return "probe"; }
            @Override public String getDisplayName() { return "Probe"; }
            @Override public OperatorResult execute(OperatorRequest request) {
                throw thrown;
            }
        };
        return new OperatorOrchestrator(List.of(failing)).execute("probe",
                new OperatorRequest(UUID.randomUUID().toString(), null, "x", Map.of()));
    }

    @Test
    @DisplayName("an unplanned exception is the generic sentence with the reference, never the exception's text")
    void unplannedTextIsHidden() {
        MDC.put(RequestTrace.CORRELATION_ID_KEY, "corr-7");

        OperatorResult result = runThrowing(new NullPointerException(INTERNAL));

        assertThat(result.success()).isFalse();
        assertThat(result.errorCode()).isEqualTo("OPERATOR_EXECUTION_FAILURE");
        assertThat(result.errorMessage()).doesNotContain("String.length").doesNotContain("/var/lib")
                .contains("corr-7");
    }

    @Test
    @DisplayName("an on-purpose refusal keeps its code and its sentence")
    void onPurposeRefusalIsKept() {
        OperatorResult result = runThrowing(new ConflictException("COMPILE_ALREADY_RUNNING",
                "A compile of this model is already running."));

        assertThat(result.errorCode()).isEqualTo("COMPILE_ALREADY_RUNNING");
        assertThat(result.errorMessage()).isEqualTo("A compile of this model is already running.");
    }
}
