package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.security.TokenScopePolicy;
import edu.upc.dtak.aran.app.web.dto.JobDtos.JobSubmission;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.UsageKind;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorManifest;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.operator.ParameterSpec;
import edu.upc.dtak.aran.core.service.AccessDeniedException;
import edu.upc.dtak.aran.core.service.DependencyUnavailableException;
import edu.upc.dtak.aran.core.service.JobFailureException;
import edu.upc.dtak.aran.core.service.JobService;
import edu.upc.dtak.aran.core.service.ResourceNotFoundException;
import edu.upc.dtak.aran.core.service.UsageService;
import edu.upc.dtak.aran.core.service.UserFacingError;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.Nullable;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * REST controller for listing and invoking platform capability operators.
 *
 * <p>Acts as the secure, authenticated boundary mapping OIDC-resolved tenant contexts
 * to core Spring DI {@link OperatorOrchestrator} executions.
 */
@Tag(name = "Operators")
@RestController
@RequestMapping("/api/operators")
public class OperatorInvocationController {

    private final OperatorOrchestrator orchestrator;
    private final CurrentUserResolver currentUser;
    private final JobService jobService;
    private final UsageService usage;
    private final OperatorParameterAccess parameterAccess;

    /**
     * The query-engine operations that are a user running a query, as opposed to the catalog and
     * explain lookups the UI makes to render itself. Only these are metered: counting every
     * catalog fetch as an operation would make idle browsing look like consumption. The same goes
     * for {@code check-oql}, which an editor sends on every pause in typing (W-B1).
     */
    private static final java.util.Set<String> METERED_QUERY_OPERATIONS =
            java.util.Set.of("run", "run-oql");

    public OperatorInvocationController(OperatorOrchestrator orchestrator,
                                         CurrentUserResolver currentUser,
                                         JobService jobService,
                                         UsageService usage,
                                         OperatorParameterAccess parameterAccess) {
        this.orchestrator = orchestrator;
        this.currentUser = currentUser;
        this.jobService = jobService;
        this.usage = usage;
        this.parameterAccess = parameterAccess;
    }

    /**
     * Lists active operators as self-describing manifests, each with only the operations this API
     * accepts ({@link Operator#publicOperations}). Any authenticated, tenant-resolved caller may
     * read this.
     */
    @Operation(operationId = "listOperators")
    @GetMapping
    public ResponseEntity<List<OperatorManifest>> listOperators() {
        currentUser.require(); // enforces JWT validity + tenant membership
        List<OperatorManifest> manifests = orchestrator.activeOperators().stream()
                .map(OperatorInvocationController::publicManifest)
                .toList();
        return ResponseEntity.ok(manifests);
    }

    private static OperatorManifest publicManifest(Operator operator) {
        OperatorManifest full = operator.manifest();
        java.util.Set<String> callable = operator.publicOperations().keySet();
        return new OperatorManifest(full.operatorId(), full.displayName(), full.operations().stream()
                .filter(op -> callable.contains(op.name()))
                .toList());
    }

    /**
     * Invokes an operator capability. The tenant and authenticated user-id both come
     * from the caller's resolved identity (never from the request body).
     */
    @Operation(operationId = "invokeOperator")
    @ApiResponse(responseCode = "404", description = "No active operator has that id, or a parameter names something the caller cannot"
            + " read.")
    @ApiResponse(responseCode = "422", description = "The operation ran and failed; the body is the operator's result, "
            + "with success false and its errorCode.",
            content = @Content(schema = @Schema(implementation = OperatorResult.class)))
    @ApiResponse(responseCode = "500", description = "An unexpected failure, answered as the operator's result with "
            + "the generic errorCode or as a problem body. Neither carries its cause.")
    @PostMapping("/{operatorId}/invoke")
    public ResponseEntity<OperatorResult> invoke(
            @PathVariable String operatorId,
            @Valid @RequestBody InvocationRequest body) {

        AuthenticatedUser caller = currentUser.require();
        // The scope check in the authentication filter can only see the path, and this one path
        // carries every query-engine operation. This is where the operation is known.
        TokenScopePolicy.requireOperationAllowed(operatorId, body.operation());

        OperatorRequest request = new OperatorRequest(
                caller.tenantId().toString(),
                caller.userId(),
                body.operation(),
                body.parameters());

        // Fail closed: nothing reaches execute() without passing admit(), whatever find() returns.
        Operator operator = orchestrator.find(operatorId).orElseThrow(() -> unknownOperator(operatorId));
        admit(operator, caller, body);

        long started = System.currentTimeMillis();
        OperatorResult result = orchestrator.execute(operatorId, request);

        // The workbench's read path. Recorded here rather than inside the operator because the
        // operator is also what QueryExportService and AranMeta drive, and those record their own
        // kinds — metering in the operator would count one export as both an EXPORT and a QUERY.
        if ("query-engine".equals(operatorId)
                && METERED_QUERY_OPERATIONS.contains(body.operation())
                && result.success()) {
            usage.record(caller, UsageKind.QUERY, System.currentTimeMillis() - started,
                    rowCountOrNull(result), null);
        }

        // An unreachable lake or graph store is not a refused query: the 503 every other route
        // gives an outage, so a client retries instead of rewriting its statement.
        DependencyUnavailableException outage = DependencyUnavailableException.fromFailure(result);
        if (outage != null) {
            throw outage;
        }
        if (result.success()) {
            return ResponseEntity.ok(result);
        }
        // A failure nobody anticipated is the server's: a 500, so a client does not rewrite a
        // statement that was fine, and monitoring counts it. Every other failure is the caller's.
        return ResponseEntity.status(UserFacingError.GENERIC_CODE.equals(result.errorCode()) ? 500 : 422)
                .body(result);
    }

    /** The refusal of an operator id that names no active operator: the 404 of anything missing. */
    private static ResourceNotFoundException unknownOperator(String operatorId) {
        return new ResourceNotFoundException("No active operator with id '" + operatorId + "'");
    }

    /**
     * The row count an operator reported, or null when it reported none.
     *
     * <p>Null rather than zero, so "this operation does not count rows" cannot be averaged in
     * with "this query matched nothing".
     */
    private static @Nullable Long rowCountOrNull(OperatorResult result) {
        String raw = result.data().get("rowCount");
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return Long.parseLong(raw);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /**
     * Submits the same invocation as a durable job and returns immediately.
     *
     * <p>Same body as {@code /invoke}, same tenant and actor resolution — the only
     * difference is that the work runs on the job substrate, so its stages, result
     * and error survive the request. Poll {@code GET /api/jobs/{id}} or subscribe
     * to {@code GET /api/jobs/{id}/events}.
     *
     * <p>An operator that fails (a non-success {@link OperatorResult}) fails the
     * job, carrying its {@code errorCode} onto the row rather than burying it.
     */
    @Operation(operationId = "submitOperator")
    @ApiResponse(responseCode = "202", description = "The job started; follow it with GET /api/jobs/{jobId}.")
    @ApiResponse(responseCode = "404", description = "No active operator has that id, or a parameter names something the caller cannot"
            + " read.")
    @PostMapping("/{operatorId}/submit")
    public ResponseEntity<JobSubmission> submit(
            @PathVariable String operatorId,
            @Valid @RequestBody InvocationRequest body) {

        AuthenticatedUser caller = currentUser.require();
        TokenScopePolicy.requireOperationAllowed(operatorId, body.operation());

        OperatorRequest request = new OperatorRequest(
                caller.tenantId().toString(),
                caller.userId(),
                body.operation(),
                body.parameters());

        Operator operator = orchestrator.find(operatorId).orElseThrow(() -> unknownOperator(operatorId));
        // A job is its project's data: its parameters name the project's datasets and its result
        // what it touched, and only those who read the project may list or read it. So it is
        // filed under the project its dataset or projectId names, and a job no project would
        // hold is not started.
        UUID projectId = admit(operator, caller, body);
        if (projectId == null) {
            throw new IllegalArgumentException(JOB_PROJECT_REQUIRED);
        }

        TenantContext tenant = caller.tenant();

        Job job = jobService.submit(
                tenant,
                projectId,
                "operator:" + operatorId + ":" + body.operation(),
                body.parameters(),
                caller.userId(),
                progress -> {
                    OperatorResult result = orchestrator.execute(operatorId, request, progress);
                    if (!result.success()) {
                        throw new JobFailureException(
                                result.errorCodeOr("OPERATOR_FAILED"),
                                result.errorMessageOr("operator reported failure"));
                    }
                    return result.data();
                });

        return ResponseEntity.accepted().body(new JobSubmission(job.id()));
    }

    /**
     * Everything this API checks before an operation runs, in one order for {@code invoke} and
     * {@code submit}: the operation is callable from outside, its required parameters are there,
     * none is internal, and every dataset or project it names is one the caller may read, or for
     * an operation that changes, one they are an editor or admin of, and all of one project.
     *
     * @return that project, or null when the parameters name none
     */
    private @Nullable UUID admit(Operator operator, AuthenticatedUser caller, InvocationRequest body) {
        ProjectAccess.Need need = requirePublicOperation(operator, body.operation());
        validateParameters(operator, body);
        refuseInternalParameters(operator, body);
        return parameterAccess.requireAccess(caller, body.parameters(), need);
    }

    /** The refusal of a submission whose parameters name no project to file the job under. */
    static final String JOB_PROJECT_REQUIRED = "A job belongs to a project: name a dataset of one of your projects,"
            + " or pass projectId.";

    /**
     * Refuses an operation the operator does not publish ({@link Operator#publicOperations}). A 403,
     * not a 404: every operation name is in the source, so refusing one confirms nothing.
     */
    private static ProjectAccess.Need requirePublicOperation(Operator operator, @Nullable String operation) {
        ProjectAccess.@Nullable Need need = operation == null ? null : operator.publicOperations().get(operation);
        if (need != null) {
            return need;
        }
        boolean declared = operator.manifest().operations().stream().anyMatch(op -> op.name().equals(operation));
        throw new AccessDeniedException(declared
                ? "The operation '" + operation + "' of " + operator.getOperatorId()
                        + " is internal to Aran and cannot be called through the operator API."
                : "'" + operation + "' is not an operation of " + operator.getOperatorId()
                        + " that can be called through the operator API.");
    }

    /**
     * Rejects a request that omits a required parameter for the operation named in
     * the body, per the operator's own {@link OperatorManifest}. An operation name
     * the manifest does not list is left to the operator itself (e.g. the
     * {@code UNSUPPORTED_OPERATION} failure), since the manifest is documentation,
     * not an exhaustive gate.
     */
    private void validateParameters(Operator operator, InvocationRequest body) {
        operator.manifest().operations().stream()
                .filter(op -> op.name().equals(body.operation()))
                .findFirst()
                .ifPresent(spec -> {
                    for (ParameterSpec param : spec.parameters()) {
                        if (param.required()) {
                            String value = body.parameters().get(param.name());
                            if (value == null || value.isBlank()) {
                                if (OperatorParameterAccess.PROJECT_PARAMETERS.contains(param.name())) {
                                    throw new IllegalArgumentException(OperatorParameterAccess.PROJECT_REQUIRED);
                                }
                                throw new IllegalArgumentException(
                                        "Required parameter '" + param.name() + "' is missing for operation '"
                                                + body.operation() + "'");
                            }
                        }
                    }
                });
    }

    /**
     * Refuses a parameter only Aran's own services may set ({@link Operator#internalParameters}):
     * this endpoint is the public surface, and an internal parameter here is a caller reaching
     * past the route that owns it. A 400 rather than a silent strip, so the caller learns the
     * parameter did nothing.
     */
    private void refuseInternalParameters(Operator operator, InvocationRequest body) {
        java.util.Set<String> internal = operator.internalParameters(body.operation());
        for (String name : body.parameters().keySet()) {
            if (internal.contains(name)) {
                throw new IllegalArgumentException("Parameter '" + name + "' of operation '" + body.operation()
                        + "' is set by Aran itself and cannot be passed through the operator API");
            }
        }
    }

    /** Request body for an operator invocation. */
    public record InvocationRequest(@NotBlank String operation, Map<String, @NotNull String> parameters) {
        public InvocationRequest {
            // An operation that takes no parameters may be invoked without the map.
            parameters = parameters == null ? Map.of() : parameters;
        }
    }
}
