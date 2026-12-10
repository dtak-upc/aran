package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.UsageKind;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.service.JobService;
import edu.upc.dtak.aran.core.service.UsageService;
import edu.upc.dtak.aran.operators.queryengine.QueryEngineOperator;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Which query-engine invocations count as a user running a query. A check is not a query: the
 * editor sends {@code check-oql} on every pause in typing (W-B1), and metering it would turn a
 * minute of writing into dozens of recorded "queries".
 */
@DisplayName("Operator invocation — what the usage meter counts")
class OperatorInvocationMeteringTest {

    private final OperatorOrchestrator orchestrator = mock(OperatorOrchestrator.class);
    private final CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
    private final UsageService usage = mock(UsageService.class);
    private final AuthenticatedUser caller = new AuthenticatedUser(
            UUID.randomUUID(), "subject", UUID.randomUUID(), TenantRole.MEMBER);

    private OperatorInvocationController controller;

    @BeforeEach
    void setUp() {
        when(currentUser.require()).thenReturn(caller);
        // The real operator, for its published operations and manifest; execute() is the mock's.
        when(orchestrator.find("query-engine")).thenReturn(Optional.of(
                new QueryEngineOperator(null, null, null, null, null, null, null, null, null)));
        when(orchestrator.execute(eq("query-engine"), any(OperatorRequest.class)))
                .thenReturn(OperatorResult.success(Map.of("status", "ok", "rowCount", "3")));
        controller = new OperatorInvocationController(orchestrator, currentUser, mock(JobService.class), usage,
                mock(OperatorParameterAccess.class));
    }

    private void invoke(String operation) {
        controller.invoke("query-engine",
                new OperatorInvocationController.InvocationRequest(operation,
                        Map.of("oql", "SELECT C.p", "projectId", UUID.randomUUID().toString())));
    }

    @Test
    @DisplayName("W-B1: check-oql is never metered")
    void checkOqlIsNotMetered() {
        invoke("check-oql");
        invoke("check-oql");

        verify(usage, never()).record(any(AuthenticatedUser.class), any(UsageKind.class), any(), any(), any());
    }

    @Test
    @DisplayName("run-oql is metered once per run, as before")
    void runOqlIsMetered() {
        invoke("run-oql");

        verify(usage, times(1)).record(eq(caller), eq(UsageKind.QUERY), anyLong(), eq(3L), any());
    }
}
