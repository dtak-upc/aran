package edu.upc.dtak.aran.app.web;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.licensing.LicenseService;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.service.DependencyUnavailableException;
import edu.upc.dtak.aran.core.service.DependencyUnavailableException.Component;
import edu.upc.dtak.aran.core.service.JobService;
import edu.upc.dtak.aran.core.service.QueryExportService;
import edu.upc.dtak.aran.core.service.UsageService;
import edu.upc.dtak.aran.operators.queryengine.QueryEngineOperator;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.hamcrest.Matchers;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * Which status a failed operation answers: the server's own fault is a 500, a neighbour's outage
 * a 503, and the caller's fault a 4xx carrying the operator's code and detail — on the operator
 * route and on the export route alike.
 */
@DisplayName("A failed operation — whose fault the status says")
class OperatorFailureStatusTest {

    private static final String GENERIC = "The operation failed on the server. Trying again may work;"
            + " if it keeps failing, give your administrator this reference: corr-1.";

    private final OperatorOrchestrator orchestrator = mock(OperatorOrchestrator.class);
    private final AuthenticatedUser caller = new AuthenticatedUser(
            UUID.randomUUID(), "subject", UUID.randomUUID(), TenantRole.MEMBER);
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
        when(currentUser.require()).thenReturn(caller);
        // The real operator, for its published operations; execute() is the mock's.
        when(orchestrator.find("query-engine")).thenReturn(Optional.of(
                new QueryEngineOperator(null, null, null, null, null, null, null, null, null)));
        when(orchestrator.find("nope")).thenReturn(Optional.empty());
        QueryExportService export = new QueryExportService(orchestrator, mock(UsageService.class),
                mock(LicenseService.class));
        mvc = MockMvcBuilders.standaloneSetup(
                        new OperatorInvocationController(orchestrator, currentUser, mock(JobService.class),
                                mock(UsageService.class), mock(OperatorParameterAccess.class)),
                        new QueryExportController(export, currentUser, mock(ProjectAccess.class)))
                .setControllerAdvice(new ApiExceptionHandler())
                .build();
    }

    private void engineAnswers(OperatorResult result) {
        when(orchestrator.execute(eq("query-engine"), any(OperatorRequest.class))).thenReturn(result);
    }

    private ResultActions invoke(String operatorId) throws Exception {
        return mvc.perform(post("/api/operators/" + operatorId + "/invoke")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"operation\":\"run-oql\",\"parameters\":{\"oql\":\"SELECT C.p FROM C\",\"projectId\":\""
                        + UUID.randomUUID() + "\"}}"));
    }

    private ResultActions export() throws Exception {
        return mvc.perform(post("/api/query/export")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"projectId\":\"" + UUID.randomUUID() + "\",\"oql\":\"SELECT C.p FROM C\"}"));
    }

    private static OperatorResult invalidOql() {
        return OperatorResult.failure("INVALID_OQL", "Unknown class 'Paper'.",
                Map.of("stage", "plan", "token", "Paper", "alternatives", "[\"IPaper\"]"));
    }

    @Test
    @DisplayName("invoke: the generic failure is the server's fault, a 500 with its code and sentence")
    void invokeGenericIs500() throws Exception {
        engineAnswers(OperatorResult.failure("OPERATOR_EXECUTION_FAILURE", GENERIC));

        invoke("query-engine").andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.errorCode").value("OPERATOR_EXECUTION_FAILURE"))
                .andExpect(jsonPath("$.errorMessage").value(GENERIC));
    }

    @Test
    @DisplayName("invoke: a refused query stays a 422 with its code and detail")
    void invokeRefusalIs422() throws Exception {
        engineAnswers(invalidOql());

        invoke("query-engine").andExpect(status().isUnprocessableContent())
                .andExpect(jsonPath("$.errorCode").value("INVALID_OQL"))
                .andExpect(jsonPath("$.data.token").value("Paper"));
    }

    @Test
    @DisplayName("invoke: an unknown operator is the 404 submit gives")
    void invokeUnknownOperatorIs404() throws Exception {
        invoke("nope").andExpect(status().isNotFound())
                .andExpect(jsonPath("$.title").value("Resource not found"))
                .andExpect(jsonPath("$.detail").value("No active operator with id 'nope'"));
        mvc.perform(post("/api/operators/nope/submit")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"operation\":\"run-oql\",\"parameters\":{}}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.title").value("Resource not found"))
                .andExpect(jsonPath("$.detail").value("No active operator with id 'nope'"));
    }

    @Test
    @DisplayName("export: a refused query is a 422 with the engine's code and its detail, as the run route gives it")
    void exportRefusalKeepsCodeAndDetail() throws Exception {
        engineAnswers(invalidOql());

        export().andExpect(status().isUnprocessableContent())
                .andExpect(jsonPath("$.errorCode").value("INVALID_OQL"))
                .andExpect(jsonPath("$.detail").value("Unknown class 'Paper'."))
                .andExpect(jsonPath("$.data.stage").value("plan"))
                .andExpect(jsonPath("$.data.token").value("Paper"))
                .andExpect(jsonPath("$.data.alternatives").value("[\"IPaper\"]"));
    }

    @Test
    @DisplayName("export: the generic failure is a 500 with its code and sentence, not a 400 blaming the query")
    void exportGenericIs500() throws Exception {
        engineAnswers(OperatorResult.failure("OPERATOR_EXECUTION_FAILURE", GENERIC));

        export().andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.errorCode").value("OPERATOR_EXECUTION_FAILURE"))
                .andExpect(jsonPath("$.detail").value(GENERIC))
                .andExpect(jsonPath("$.data").doesNotExist());
    }

    @Test
    @DisplayName("export: a neighbour's outage is the 503 naming it")
    void exportOutageIs503() throws Exception {
        engineAnswers(new DependencyUnavailableException(Component.LAKE, "down", null).toFailure());

        export().andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.errorCode").value("DEPENDENCY_UNAVAILABLE"))
                .andExpect(jsonPath("$.component").value("LAKE"))
                .andExpect(jsonPath("$.detail", Matchers.startsWith("The lake storage service")));
    }
}
