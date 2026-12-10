package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.service.JobService;
import edu.upc.dtak.aran.core.service.UsageService;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The public operator API refuses a parameter only Aran's own services may set (C3 review): a
 * drift check with {@code candidateSnapshotId} reads any snapshot of the tenant and marks the
 * dataset DRIFTED from it, so it belongs to the drift route and the new-version job, not to a
 * caller of {@code /api/operators}.
 */
@DisplayName("Operator invocation — internal parameters are refused on the public API")
class OperatorInternalParametersTest {

    private final OperatorOrchestrator orchestrator = mock(OperatorOrchestrator.class);
    private final CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
    private final JobService jobService = mock(JobService.class);
    private final AuthenticatedUser caller = new AuthenticatedUser(
            UUID.randomUUID(), "subject", UUID.randomUUID(), TenantRole.MEMBER);

    private OperatorInvocationController controller;

    /** An operator declaring one internal parameter on one operation, as bootstrapping does. */
    private static final class WithInternalParameter implements Operator {
        @Override public String getOperatorId() {
            return "bootstrapping";
        }

        @Override public String getDisplayName() {
            return "bootstrapping";
        }

        @Override public OperatorResult execute(OperatorRequest request) {
            return OperatorResult.success(Map.of());
        }

        @Override public Set<String> internalParameters(String operation) {
            return "drift-check".equals(operation) ? Set.of("candidateSnapshotId") : Set.of();
        }

        @Override public Map<String, edu.upc.dtak.aran.core.identity.ProjectAccess.Need> publicOperations() {
            return Map.of("drift-check", edu.upc.dtak.aran.core.identity.ProjectAccess.Need.CHANGE,
                    "bootstrap", edu.upc.dtak.aran.core.identity.ProjectAccess.Need.CHANGE);
        }
    }

    @BeforeEach
    void setUp() {
        when(currentUser.require()).thenReturn(caller);
        when(orchestrator.find("bootstrapping")).thenReturn(Optional.of(new WithInternalParameter()));
        when(orchestrator.execute(anyString(), any(OperatorRequest.class))).thenReturn(OperatorResult.success(Map.of()));
        controller = new OperatorInvocationController(orchestrator, currentUser, jobService, mock(UsageService.class),
                mock(OperatorParameterAccess.class));
    }

    private static OperatorInvocationController.InvocationRequest driftCheck(Map<String, String> parameters) {
        return new OperatorInvocationController.InvocationRequest("drift-check", parameters);
    }

    @Test
    @DisplayName("submit with an internal parameter is a 400, and no job is started")
    void submitRefusesAnInternalParameter() {
        assertThatThrownBy(() -> controller.submit("bootstrapping", driftCheck(
                Map.of("datasetId", UUID.randomUUID().toString(), "candidateSnapshotId", "snap-elsewhere"))))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("candidateSnapshotId");
        verify(jobService, never()).submit(any(), any(), any(), any(), any(), any());
    }

    @Test
    @DisplayName("invoke with an internal parameter is a 400, and the operator never runs")
    void invokeRefusesAnInternalParameter() {
        assertThatThrownBy(() -> controller.invoke("bootstrapping", driftCheck(
                Map.of("datasetId", UUID.randomUUID().toString(), "candidateSnapshotId", "snap-elsewhere"))))
                .isInstanceOf(IllegalArgumentException.class);
        verify(orchestrator, never()).execute(anyString(), any(OperatorRequest.class));
    }

    @Test
    @DisplayName("the same operation without it runs as before")
    void theOperationItselfStillRuns() {
        controller.invoke("bootstrapping", driftCheck(Map.of("datasetId", UUID.randomUUID().toString())));
        verify(orchestrator).execute(eq("bootstrapping"), any(OperatorRequest.class));
        assertThat(controller.invoke("bootstrapping", new OperatorInvocationController.InvocationRequest(
                "bootstrap", Map.of("datasetId", UUID.randomUUID().toString(), "candidateSnapshotId", "x")))
                .getStatusCode().value())
                .describedAs("internal to drift-check only").isEqualTo(200);
    }
}
