package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.operator.OperationSpec;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorManifest;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.operator.ParameterSpec;
import edu.upc.dtak.aran.core.service.AccessDeniedException;
import edu.upc.dtak.aran.core.service.JobService;
import edu.upc.dtak.aran.core.service.UsageService;
import edu.upc.dtak.aran.operators.bootstrapping.BootstrappingOperator;
import edu.upc.dtak.aran.operators.constraintdiscovery.ConstraintDiscoveryOperator;
import edu.upc.dtak.aran.operators.joindiscovery.JoinDiscoveryOperator;
import edu.upc.dtak.aran.operators.profiling.ProfilingOperator;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalogOperator;
import edu.upc.dtak.aran.operators.queryengine.QueryEngineOperator;
import edu.upc.dtak.aran.operators.schemaintegration.SchemaIntegrationOperator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The operator API is default-deny: an operation runs through it only when its operator publishes
 * it. The two guards here make every new operation and every new id-bearing parameter a decision
 * someone has to write down, rather than something the API inherits.
 */
@DisplayName("Operator API — only published operations are callable, and their ids are gated")
class OperatorPublicOperationsTest {

    /**
     * Every active operator, built with no collaborators: {@code manifest()} and
     * {@code publicOperations()} only build records and sets.
     */
    static List<Operator> operators() {
        return List.of(
                new QueryEngineOperator(null, null, null, null, null, null, null, null, null),
                new MappingCatalogOperator(null, null),
                new BootstrappingOperator(null, null, null, null, null, null, null, null, null, null),
                new ProfilingOperator("", "", null, null),
                new JoinDiscoveryOperator("", "", null, null),
                new SchemaIntegrationOperator(null, null, null),
                new ConstraintDiscoveryOperator(null, null, null));
    }

    /**
     * Operations deliberately kept internal: Aran's own services drive them in-process. Each one
     * is here because a client of the operator API has no use for it, or because it writes what
     * only a project-scoped route may write.
     */
    private static final Map<String, Set<String>> INTERNAL = Map.of(
            "query-engine", Set.of("oql-references", "validate-constraint", "verify-wrapper",
                    "materialize-oql", "preview-parquet", "materialize-product-sql", "materialize-source-sql",
                    "dataset-reach"),
            "mapping-catalog", Set.of("default"),
            "bootstrapping", Set.of("ping", "drift-check"),
            "profiling", Set.of(),
            "join-discovery", Set.of("ping"),
            "schema-integration", Set.of("ping", "compile", "validate", "incremental-integrate",
                    "suggest-alignments"),
            "constraint-discovery", Set.of("ping", "discover"));

    @Test
    @DisplayName("every manifest operation is either published or listed here as internal")
    void everyOperationIsClassified() {
        for (Operator operator : operators()) {
            Set<String> internal = INTERNAL.getOrDefault(operator.getOperatorId(), Set.of());
            for (OperationSpec op : operator.manifest().operations()) {
                assertThat(operator.publicOperations().keySet().contains(op.name()) || internal.contains(op.name()))
                        .describedAs("%s '%s' is neither published nor listed as internal in this test."
                                + " Decide whether a client needs it: publicOperations() on the"
                                + " operator, or INTERNAL here.", operator.getOperatorId(), op.name())
                        .isTrue();
                assertThat(operator.publicOperations().keySet().contains(op.name()) && internal.contains(op.name()))
                        .describedAs("%s '%s' is both published and listed as internal",
                                operator.getOperatorId(), op.name())
                        .isFalse();
            }
            Set<String> documented = new HashSet<>();
            operator.manifest().operations().forEach(op -> documented.add(op.name()));
            assertThat(documented).describedAs("a published operation must be in the manifest")
                    .containsAll(operator.publicOperations().keySet());
        }
    }

    /**
     * What each published operation needs of the caller's project. A read is allowed to a viewer;
     * a change needs an editor. Bootstrapping, drift probing, profiling and join discovery all
     * write to the catalog, so they are changes even though a client calls them to learn something.
     */
    private static final Map<String, Map<String, ProjectAccess.Need>> EXPECTED_ACCESS = Map.of(
            "query-engine", Map.of("catalog", ProjectAccess.Need.READ, "cube-evidence", ProjectAccess.Need.READ,
                    "explain", ProjectAccess.Need.READ, "run", ProjectAccess.Need.READ,
                    "rewrite-oql", ProjectAccess.Need.READ, "check-oql", ProjectAccess.Need.READ,
                    "run-oql", ProjectAccess.Need.READ, "constraint-impact", ProjectAccess.Need.READ),
            "bootstrapping", Map.of("bootstrap", ProjectAccess.Need.CHANGE,
                    "drift-probe", ProjectAccess.Need.CHANGE),
            "profiling", Map.of("profile", ProjectAccess.Need.CHANGE),
            "join-discovery", Map.of("discover", ProjectAccess.Need.CHANGE));

    @Test
    @DisplayName("every published operation declares whether it reads or changes, and the declaration is the reviewed one")
    void everyPublishedOperationDeclaresItsAccess() {
        for (Operator operator : operators()) {
            assertThat(operator.publicOperations())
                    .describedAs("%s's published operations and the access each needs", operator.getOperatorId())
                    .isEqualTo(EXPECTED_ACCESS.getOrDefault(operator.getOperatorId(), Map.of()));
        }
    }

    private static final Pattern ID_PARAMETER = Pattern.compile("[dD]atasetId|[pP]rojectId|[sS]napshotId");

    @Test
    @DisplayName("every dataset, project or snapshot id a published operation takes is checked against the caller's projects")
    void everyIdParameterOfAPublishedOperationIsGated() {
        Set<String> gated = new HashSet<>(OperatorParameterAccess.DATASET_PARAMETERS);
        gated.addAll(OperatorParameterAccess.PROJECT_PARAMETERS);
        gated.addAll(OperatorParameterAccess.SNAPSHOT_PARAMETERS);
        for (Operator operator : operators()) {
            for (OperationSpec op : operator.manifest().operations()) {
                if (!operator.publicOperations().keySet().contains(op.name())) {
                    continue;
                }
                for (ParameterSpec parameter : op.parameters()) {
                    if (ID_PARAMETER.matcher(parameter.name()).find()) {
                        assertThat(gated)
                                .describedAs("%s '%s' takes '%s', which names a dataset or project, but"
                                        + " OperatorParameterAccess does not check it", operator.getOperatorId(),
                                        op.name(), parameter.name())
                                .contains(parameter.name());
                    }
                }
            }
        }
    }

    // ── The controller ────────────────────────────────────────────────────────

    private final OperatorOrchestrator orchestrator = mock(OperatorOrchestrator.class);
    private final CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
    private final JobService jobService = mock(JobService.class);
    private final OperatorParameterAccess parameterAccess = mock(OperatorParameterAccess.class);

    private OperatorInvocationController controller() {
        when(currentUser.require()).thenReturn(new AuthenticatedUser(
                UUID.randomUUID(), "subject", UUID.randomUUID(), TenantRole.OWNER));
        SchemaIntegrationOperator schemaIntegration = new SchemaIntegrationOperator(null, null, null);
        QueryEngineOperator queryEngine = new QueryEngineOperator(null, null, null, null, null, null, null, null, null);
        when(orchestrator.find("schema-integration")).thenReturn(Optional.of(schemaIntegration));
        when(orchestrator.find("query-engine")).thenReturn(Optional.of(queryEngine));
        when(orchestrator.activeOperators()).thenReturn(List.of(schemaIntegration, queryEngine));
        when(orchestrator.execute(anyString(), any(OperatorRequest.class))).thenReturn(OperatorResult.success(Map.of()));
        return new OperatorInvocationController(orchestrator, currentUser, jobService, mock(UsageService.class),
                parameterAccess);
    }

    private static OperatorInvocationController.InvocationRequest compile() {
        return new OperatorInvocationController.InvocationRequest("compile", Map.of(
                "sourceDatasetIds", "[]", "alignments", "[]", "classWrappers", "[]"));
    }

    @Test
    @DisplayName("invoking an internal operation is a 403 that says so, even for an owner, and nothing runs")
    void invokeRefusesAnInternalOperation() {
        OperatorInvocationController controller = controller();
        assertThatThrownBy(() -> controller.invoke("schema-integration", compile()))
                .isInstanceOf(AccessDeniedException.class)
                .hasMessageContaining("internal to Aran");
        assertThatThrownBy(() -> controller.invoke("query-engine",
                new OperatorInvocationController.InvocationRequest("materialize-oql", Map.of("oql", "SELECT C.p"))))
                .isInstanceOf(AccessDeniedException.class);
        verify(orchestrator, never()).execute(anyString(), any(OperatorRequest.class));
    }

    @Test
    @DisplayName("submitting an internal operation is a 403, and no job is started")
    void submitRefusesAnInternalOperation() {
        OperatorInvocationController controller = controller();
        assertThatThrownBy(() -> controller.submit("schema-integration", compile()))
                .isInstanceOf(AccessDeniedException.class);
        verify(jobService, never()).submit(any(), any(), any(), any(), any(), any());
    }

    @Test
    @DisplayName("a published operation runs, after its parameters pass the project gate")
    void aPublishedOperationRuns() {
        OperatorInvocationController controller = controller();
        Map<String, String> parameters = Map.of("oql", "SELECT C.p", "projectId", UUID.randomUUID().toString());
        controller.invoke("query-engine", new OperatorInvocationController.InvocationRequest("run-oql", parameters));
        verify(parameterAccess).requireAccess(any(), any(), org.mockito.ArgumentMatchers.eq(edu.upc.dtak.aran.core.identity.ProjectAccess.Need.READ));
        verify(orchestrator).execute(any(), any(OperatorRequest.class));
    }

    @Test
    @DisplayName("a published query operation without a projectId is a 400 that says a project is required, and nothing runs")
    void aQueryWithoutAProjectIsRefused() {
        OperatorInvocationController controller = controller();
        assertThatThrownBy(() -> controller.invoke("query-engine",
                new OperatorInvocationController.InvocationRequest("run-oql", Map.of("oql", "SELECT C.p"))))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage(OperatorParameterAccess.PROJECT_REQUIRED);
        verify(orchestrator, never()).execute(anyString(), any(OperatorRequest.class));
    }

    @Test
    @DisplayName("a projectId that is not an id is a 400 that says a project is required, not passed on unchecked")
    void aMalformedProjectIdIsRefused() {
        ProjectAccess projectAccess = mock(ProjectAccess.class);
        OperatorParameterAccess gate = new OperatorParameterAccess(
                mock(edu.upc.dtak.aran.core.domain.DatasetRepository.class),
                mock(edu.upc.dtak.aran.core.domain.DataRepositoryRepository.class), projectAccess);
        AuthenticatedUser caller = mock(AuthenticatedUser.class);
        assertThatThrownBy(() -> gate.requireAccess(caller, Map.of("oql", "SELECT C.p", "projectId", "abc"),
                ProjectAccess.Need.READ))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage(OperatorParameterAccess.PROJECT_REQUIRED);
        verify(projectAccess, never()).requireReadable(any(), any());
    }

    @Test
    @DisplayName("GET /api/operators lists only the published operations")
    void theListingShowsOnlyPublishedOperations() {
        List<OperatorManifest> listed = controller().listOperators().getBody();
        assertThat(listed).isNotNull();
        assertThat(listed).filteredOn(m -> m.operatorId().equals("schema-integration"))
                .singleElement().satisfies(m -> assertThat(m.operations()).isEmpty());
        assertThat(listed).filteredOn(m -> m.operatorId().equals("query-engine"))
                .singleElement().satisfies(m -> assertThat(m.operations()).extracting(OperationSpec::name)
                        .containsExactlyInAnyOrder("catalog", "cube-evidence", "explain", "run",
                                "rewrite-oql", "check-oql", "run-oql", "constraint-impact"));
    }
}
