package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.service.DependencyUnavailableException.Component;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("An outage crosses the operator boundary as an outage")
class DependencyUnavailableExceptionTest {

    private static final String ADDRESS = "http://graph.internal:3030";

    @Test
    @DisplayName("an operator result built from the outage turns back into the same component, and carries no address")
    void roundTripsThroughAnOperatorResult() {
        OperatorResult result = new DependencyUnavailableException(Component.GRAPH_STORE,
                "Fuseki request to " + ADDRESS + " failed", null).toFailure();

        assertThat(result.errorCode()).isEqualTo("DEPENDENCY_UNAVAILABLE");
        assertThat(result.errorMessage()).startsWith("The graph store is not reachable right now.")
                .doesNotContain(ADDRESS);
        DependencyUnavailableException back = DependencyUnavailableException.fromFailure(result);
        assertThat(back).isNotNull();
        assertThat(back.component()).isEqualTo(Component.GRAPH_STORE);
    }

    @Test
    @DisplayName("any other failure is not an outage")
    void otherFailuresAreNotOutages() {
        assertThat(DependencyUnavailableException.fromFailure(
                OperatorResult.failure("QUERY_ENGINE_ERROR", "boom"))).isNull();
        assertThat(DependencyUnavailableException.fromFailure(
                OperatorResult.failure("DEPENDENCY_UNAVAILABLE", "no component"))).isNull();
    }

    @Test
    @DisplayName("the orchestrator reports an operator's outage as the outage, not as OPERATOR_EXECUTION_FAILURE with its text")
    void orchestratorReportsTheOutage() {
        Operator failing = new Operator() {
            @Override public String getOperatorId() { return "probe"; }
            @Override public String getDisplayName() { return "Probe"; }
            @Override public OperatorResult execute(OperatorRequest request) {
                throw new IllegalStateException("wrapped", new DependencyUnavailableException(
                        Component.LAKE, "Lake request to http://lake.internal failed", null));
            }
        };
        OperatorResult result = new OperatorOrchestrator(List.of(failing)).execute("probe",
                new OperatorRequest(UUID.randomUUID().toString(), null, "x", Map.of()));

        assertThat(result.errorCode()).isEqualTo("DEPENDENCY_UNAVAILABLE");
        assertThat(result.data()).containsEntry("component", "LAKE");
        assertThat(result.errorMessage()).doesNotContain("lake.internal");
    }
}
