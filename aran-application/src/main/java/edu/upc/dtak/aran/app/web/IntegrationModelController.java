package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.web.dto.JobDtos.JobSubmission;
import edu.upc.dtak.aran.app.web.dto.ModelDtos;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.AddConstraintRequest;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.AddMappingRequest;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.KeepJoinSuggestionsRequest;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.ModelValidationDto;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.AddSourceRequest;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.ConstraintEnforcedRequest;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.MappingStatusRequest;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.ModelBundleDto;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.ModelConstraintDto;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.ModelMappingDto;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.ModelSourceDto;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.SuggestRequest;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.WrapperCheckDto;
import edu.upc.dtak.aran.app.web.dto.ModelDtos.WrapperRequest;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.ModelBundle;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.service.AuditService;
import edu.upc.dtak.aran.core.service.DatasetService;
import edu.upc.dtak.aran.core.service.IntegrationModelService;
import edu.upc.dtak.aran.core.service.JobService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import jakarta.validation.Valid;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.ObjectMapper;

/**
 * REST controller for a project's durable integration model (V16).
 *
 * <p>The model is the single owner of a project's alignments, per-class wrappers and
 * constraints. Integration is {@code POST /compile}, which runs on the job substrate and
 * produces a DRAFT {@code GraphVersion} — the request-body {@code integrate} operator path
 * is deprecated in favour of this.
 *
 * <p>Every endpoint asks {@link ProjectAccess} first (S2-1). The gate sits here, at the only
 * entry into {@link IntegrationModelService} that carries a caller, because the service's
 * project-scoped methods double as job bodies and internal dataset-lifecycle calls that run with
 * a tenant and no person; moving the check into them is D11 tranche 1's remaining half. For the
 * job endpoints this means the check runs at submission — a caller who cannot see the project
 * never gets a job.
 */
@Tag(name = "Integration model")
@RestController
@RequestMapping("/api/projects/{projectId}/model")
public class IntegrationModelController {

    private final IntegrationModelService modelService;
    private final JobService jobService;
    private final ProjectCaller projectCaller;
    private final ObjectMapper objectMapper;
    private final GraphVersionPort versionPort;
    private final AuditService audit;
    private final DatasetService datasets;
    /** Makes a compile's running-check and its submit one step; see {@link #submitCompile}. */
    private final Object compileSubmission = new Object();

    public IntegrationModelController(IntegrationModelService modelService,
                                      JobService jobService,
                                      ProjectCaller projectCaller,
                                      ObjectMapper objectMapper,
                                      GraphVersionPort versionPort,
                                      AuditService audit,
                                      DatasetService datasets) {
        this.modelService = modelService;
        this.jobService = jobService;
        this.projectCaller = projectCaller;
        this.objectMapper = objectMapper;
        this.versionPort = versionPort;
        this.audit = audit;
        this.datasets = datasets;
    }

    @Operation(operationId = "getIntegrationModel")
    @GetMapping
    public ModelBundleDto get(@PathVariable UUID projectId) {
        AuthenticatedUser caller = projectCaller.requireRead(projectId);
        TenantContext tenant = caller.tenant();
        // One read of the active graph for both answers, not one each — V49: this endpoint loads
        // a page, and the second round trip V42 added to it widened a frontend race far enough to
        // lose typed wrapper SQL. See IntegrationModelService.activeModelFacts.
        //
        // The bundle is read FIRST, keeping the order the two separate calls had. The two reads are
        // not in one transaction, so a promote landing between them is possible either way — and
        // this order is the one that errs safe. Graph-after-bundle can only make the active class
        // set NEWER than the constraint rows, so a class the promote just started serving is
        // reported live; graph-first could mark a constraint orphaned against a catalog that had
        // already moved on, which is exactly the false "this is not enforced" V42 exists to stop.
        ModelBundle bundle = modelService.getBundle(tenant, projectId);
        var active = modelService.activeModelFacts(tenant, projectId);
        var state = modelService.integrationState(tenant, projectId);
        return ModelBundleDto.from(bundle, objectMapper,
                active.integratedDatasetIds(), active.activeClassIris(),
                state, versionId -> versionPort.findById(tenant, versionId),
                runningCompile(tenant, projectId));
    }

    /** The job types {@link #compile} and {@link #incrementalIntegrate} submit. */
    static final Set<String> COMPILE_JOB_TYPES = Set.of("model:compile", "model:incremental-integrate");

    /**
     * The project's compile still in flight, newest first — so a reload re-attaches to it instead
     * of re-enabling Rebuild and starting a second one (review UA5, audit J4-F5). The single
     * backend instance (D7) sweeps a dead instance's PENDING/RUNNING jobs at startup, so a
     * non-terminal job here is a live one.
     */
    private @org.jspecify.annotations.Nullable Job runningCompile(TenantContext tenant, UUID projectId) {
        return jobService.findInFlight(tenant, projectId, COMPILE_JOB_TYPES).stream()
                .filter(j -> COMPILE_JOB_TYPES.contains(j.jobType()) && !j.isTerminal())
                .findFirst()
                .orElse(null);
    }

    // ── sources ───────────────────────────────────────────────────────────────

    @Operation(operationId = "addModelSource")
    @PostMapping("/sources")
    @ResponseStatus(HttpStatus.CREATED)
    public List<ModelSourceDto> addSource(@PathVariable UUID projectId,
                                          @Valid @RequestBody AddSourceRequest body) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        // A model enrols only its own project's datasets: the enrolment exposes the dataset's
        // classes and wrappers to this project's compile and queries.
        datasets.getProjectDataset(caller, projectId, body.datasetId(), ProjectAccess.Need.CHANGE);
        return modelService.addSource(caller.tenant(), projectId, body.datasetId())
                .stream().map(ModelSourceDto::from).toList();
    }

    @Operation(operationId = "removeModelSource")
    @DeleteMapping("/sources/{datasetId}")
    public ResponseEntity<Void> removeSource(@PathVariable UUID projectId,
                                             @PathVariable UUID datasetId) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        modelService.removeSource(caller.tenant(), projectId, datasetId);
        return ResponseEntity.noContent().build();
    }

    @Operation(operationId = "setSourceWrapper")
    @PutMapping("/sources/{datasetId}/wrappers")
    public ResponseEntity<Void> setWrapper(@PathVariable UUID projectId,
                                           @PathVariable UUID datasetId,
                                           @Valid @RequestBody WrapperRequest body) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        // verify-wrapper runs over the dataset's data: it must be this project's (review of C1).
        datasets.getProjectDataset(caller, projectId, datasetId, ProjectAccess.Need.CHANGE);
        modelService.setWrapper(caller.tenant(), projectId, datasetId, body.classIri(), body.sql());
        return ResponseEntity.noContent().build();
    }

    /**
     * Save's checks without the save (UI Tier C1, J4-F13): the Wrapper tab's Validate runs this, so
     * a wrapper it passes is one Save accepts. A POST, not a GET: the SQL rides in the body, and it
     * runs verify-wrapper — on a dataset read live, against the source.
     */
    @Operation(operationId = "checkSourceWrapper")
    @PostMapping("/sources/{datasetId}/wrappers/check")
    public WrapperCheckDto checkWrapper(@PathVariable UUID projectId,
                                        @PathVariable UUID datasetId,
                                        @Valid @RequestBody WrapperRequest body) {
        AuthenticatedUser caller = projectCaller.requireRead(projectId);
        // Save's scope as well as Save's checks: another project's dataset is a 404 here too, never
        // a free, side-effect-free probe of its columns or of a live source (review of C1).
        datasets.getProjectDataset(caller, projectId, datasetId, ProjectAccess.Need.READ);
        String sql = body.sql();
        if (sql == null) {
            throw new IllegalArgumentException("Wrapper SQL cannot be empty");
        }
        return WrapperCheckDto.from(modelService.checkWrapper(caller.tenant(), projectId, datasetId,
                body.classIri(), sql));
    }

    // ── mappings ──────────────────────────────────────────────────────────────

    @Operation(operationId = "addMapping")
    @PostMapping("/mappings")
    @ResponseStatus(HttpStatus.CREATED)
    public ModelMappingDto addMapping(@PathVariable UUID projectId,
                                      @Valid @RequestBody AddMappingRequest body) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        return ModelMappingDto.from(
                modelService.addMapping(caller.tenant(), projectId, body.kind().name().toLowerCase(),
                        body.sourceIri(), body.targetIri(), body.label(),
                        caller.userId(), body.comment()),
                objectMapper);
    }

    @Operation(operationId = "suggestMappings")
    @PostMapping("/suggest")
    public List<ModelMappingDto> suggest(@PathVariable UUID projectId,
                                         @Valid @RequestBody SuggestRequest body) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        // The suggestions carry each dataset's class and property names, and are kept in this
        // project's model: both datasets must be this project's.
        datasets.getProjectDataset(caller, projectId, body.leftDatasetId(), ProjectAccess.Need.CHANGE);
        datasets.getProjectDataset(caller, projectId, body.rightDatasetId(), ProjectAccess.Need.CHANGE);
        return modelService.suggest(caller.tenant(), projectId,
                        body.leftDatasetId(), body.rightDatasetId(), caller.userId())
                .stream().map(m -> ModelMappingDto.from(m, objectMapper)).toList();
    }

    @Operation(operationId = "updateMapping")
    @PatchMapping("/mappings/{mappingId}")
    public ResponseEntity<Void> updateMapping(@PathVariable UUID projectId,
                                              @PathVariable UUID mappingId,
                                              @Valid @RequestBody MappingStatusRequest body) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        modelService.reviewMapping(caller.tenant(), projectId, mappingId, body.status().name(),
                body.label(), body.comment());
        return ResponseEntity.noContent().build();
    }

    /**
     * What a rebuild would produce right now, computed without writing a draft (UI audit J4-P5,
     * J4-F8) — a POST because it runs the integrator, though it changes nothing.
     */
    @Operation(operationId = "validateModel")
    @PostMapping("/validate")
    public ModelValidationDto validate(@PathVariable UUID projectId) {
        AuthenticatedUser caller = projectCaller.requireRead(projectId);
        return ModelValidationDto.from(modelService.validateModel(caller.tenant(), projectId));
    }

    /**
     * Keep a join-discovery run's candidates as SUGGESTED join mappings (UI audit J4-F26). Answers
     * the row that now stands for each candidate pair — kept here, or already in the model — so the
     * client accepts exactly that row from the discovery panel or the review stage.
     */
    @Operation(operationId = "keepJoinSuggestions")
    @PostMapping("/suggestions/joins")
    public List<ModelMappingDto> keepJoinSuggestions(@PathVariable UUID projectId,
                                                     @Valid @RequestBody KeepJoinSuggestionsRequest body) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        List<IntegrationModelService.JoinSuggestion> candidates = body.candidates() == null ? List.of()
                : body.candidates().stream()
                        .map(c -> new IntegrationModelService.JoinSuggestion(c.iriA(), c.iriB(), c.label(),
                                c.evidence() == null || c.evidence().isNull() ? null : c.evidence().toString()))
                        .toList();
        return modelService.keepJoinSuggestions(caller.tenant(), projectId, candidates, caller.userId())
                .stream().map(m -> ModelMappingDto.from(m, objectMapper)).toList();
    }

    @Operation(operationId = "deleteMapping")
    @DeleteMapping("/mappings/{mappingId}")
    public ResponseEntity<Void> deleteMapping(@PathVariable UUID projectId,
                                              @PathVariable UUID mappingId) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        modelService.deleteMapping(caller.tenant(), projectId, mappingId);
        return ResponseEntity.noContent().build();
    }

    // ── constraints ─────────────────────────────────────────────────────────────

    @Operation(operationId = "addConstraint")
    @PostMapping("/constraints")
    @ResponseStatus(HttpStatus.CREATED)
    public ModelConstraintDto addConstraint(@PathVariable UUID projectId,
                                            @Valid @RequestBody AddConstraintRequest body) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        TenantContext tenant = caller.tenant();
        // Marked against the same active-catalog set the bundle read uses, rather than assumed
        // live: a constraint may legitimately be authored against a class the active schema does
        // not serve (validate-constraint accepts one it cannot find), and the created row must
        // describe itself the same way the next GET will.
        return ModelConstraintDto.from(
                modelService.addConstraint(tenant, projectId, body.classIri(), body.expression()),
                modelService.activeIntegratedClassIris(tenant, projectId));
    }

    @Operation(operationId = "updateConstraint")
    @PatchMapping("/constraints/{constraintId}")
    public ResponseEntity<Void> updateConstraint(@PathVariable UUID projectId,
                                                 @PathVariable UUID constraintId,
                                                 @Valid @RequestBody ConstraintEnforcedRequest body) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        modelService.setConstraintEnforced(caller.tenant(), projectId, constraintId, body.enforced());
        return ResponseEntity.noContent().build();
    }

    @Operation(operationId = "deleteConstraint")
    @DeleteMapping("/constraints/{constraintId}")
    public ResponseEntity<Void> deleteConstraint(@PathVariable UUID projectId,
                                                 @PathVariable UUID constraintId) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        modelService.deleteConstraint(caller.tenant(), projectId, constraintId);
        return ResponseEntity.noContent().build();
    }

    /**
     * Run LIMA denial-constraint discovery for one enrolled class and persist the survivors as
     * unenforced, DISCOVERED-origin constraints (Phase 3B). Long-running like {@code compile} —
     * it downloads a snapshot and samples it — so it runs on the same job substrate rather than
     * blocking the request; there is no separate accept endpoint, a candidate is reviewed and
     * enforced through the existing {@code PATCH /constraints/{id}} above.
     */
    @Operation(operationId = "discoverConstraints")
    @ApiResponse(responseCode = "202", description = "The job started; follow it with GET /api/jobs/{jobId}.")
    @PostMapping("/constraints/discover")
    public ResponseEntity<JobSubmission> discoverConstraints(@PathVariable UUID projectId,
                                                             @Valid @RequestBody ModelDtos.DiscoverConstraintsRequest body) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        // The active schema graph is the organization's, so without this a project could run
        // discovery over, and store constraints for, another project's dataset.
        datasets.getProjectDataset(caller, projectId, body.datasetId(), ProjectAccess.Need.CHANGE);
        TenantContext tenant = caller.tenant();
        UUID actor = caller.userId();
        Job job = jobService.submit(
                tenant, projectId, "model:discover-constraints",
                Map.of("projectId", projectId.toString(), "datasetId", body.datasetId().toString(),
                        "classIri", body.classIri()),
                actor,
                progress -> modelService.discoverConstraints(tenant, projectId, body.datasetId(), body.classIri()));
        return ResponseEntity.accepted().body(new JobSubmission(job.id()));
    }

    // ── compile ──────────────────────────────────────────────────────────────

    /**
     * Submits a compile unless one of the project's model is still pending or running. Two at
     * once each supersede the other's draft when they start, so one can end with its alignments
     * back to pending under a draft the other made. The check and the submit run under one
     * monitor, so two requests cannot both pass the check; the submit only writes the PENDING
     * row, so the wait is short. One monitor is enough because Aran runs as one instance.
     */
    private Job submitCompile(TenantContext tenant, UUID projectId, String jobType,
                              Map<String, String> parameters, UUID actor, JobService.JobTask task) {
        synchronized (compileSubmission) {
            Job running = runningCompile(tenant, projectId);
            if (running != null) {
                throw new CompileAlreadyRunningException(running.id());
            }
            return jobService.submit(tenant, projectId, jobType, parameters, actor, task);
        }
    }

    /** Rebuild the integration model — full re-integration of every enrolled source. */
    @Operation(operationId = "compileModel")
    @ApiResponse(responseCode = "202", description = "The job started; follow it with GET /api/jobs/{jobId}.")
    @ApiResponse(responseCode = "409", description = "COMPILE_ALREADY_RUNNING: a compile of this model is running; jobId names it.")
    @PostMapping("/compile")
    public ResponseEntity<JobSubmission> compile(@PathVariable UUID projectId) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        TenantContext tenant = caller.tenant();
        UUID actor = caller.userId();
        Job job = submitCompile(
                tenant, projectId, "model:compile",
                Map.of("projectId", projectId.toString()), actor,
                progress -> modelService.rebuildToDraft(tenant, projectId, actor, progress));
        return ResponseEntity.accepted().body(new JobSubmission(job.id()));
    }

    /** Add one source incrementally on top of the model's promoted baseline. */
    @Operation(operationId = "incrementalIntegrate")
    @ApiResponse(responseCode = "202", description = "The job started; follow it with GET /api/jobs/{jobId}.")
    @ApiResponse(responseCode = "409", description = "COMPILE_ALREADY_RUNNING: a compile of this model is running; jobId names it.")
    @PostMapping("/incremental-integrate")
    public ResponseEntity<JobSubmission> incrementalIntegrate(@PathVariable UUID projectId,
                                                              @Valid @RequestBody AddSourceRequest body) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        // The same rule as POST /sources: integrating a dataset exposes its classes to this
        // project, so it must be one of the project's own.
        datasets.getProjectDataset(caller, projectId, body.datasetId(), ProjectAccess.Need.CHANGE);
        TenantContext tenant = caller.tenant();
        UUID actor = caller.userId();
        UUID datasetId = body.datasetId();
        Job job = submitCompile(
                tenant, projectId, "model:incremental-integrate",
                Map.of("projectId", projectId.toString(), "datasetId", datasetId.toString()), actor,
                progress -> modelService.incrementalIntegrateToDraft(tenant, projectId, datasetId, actor, progress));
        return ResponseEntity.accepted().body(new JobSubmission(job.id()));
    }

    /**
     * Model-aware promotion of a DRAFT integration run's draft version. Unlike the generic
     * schema-version promote, this updates run + application state and clears the rebuild flag.
     */
    @Operation(operationId = "promoteIntegrationRun")
    @ApiResponse(responseCode = "409", description = "NOT_A_DRAFT or DRAFT_SUPERSEDED: the run's draft can no longer be promoted.")
    @PostMapping("/runs/{runId}/promote")
    public ResponseEntity<ModelDtos.PromoteRunResponse> promoteRun(@PathVariable UUID projectId,
                                                          @PathVariable UUID runId) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        IntegrationModelService.PromoteOutcome outcome = modelService.promoteRunWithOutcome(
                caller.tenant(), projectId, runId, caller.userId());
        GraphVersion promoted = outcome.version();
        // Audit J7-F1. Recorded here because promotion has three doors and no single owner yet
        // (D5 part A) — after promoteRun's own stale-marking, and never fatal (AfterTheFactAudit).
        // The project id is what lets this line reach the project's members' dashboards (UI-OD11).
        AfterTheFactAudit.record("promote of schema version " + promoted.versionNumber(),
                () -> audit.schemaPromoted(caller, promoted.id(), promoted.versionNumber(),
                        projectId));
        return ResponseEntity.ok(new ModelDtos.PromoteRunResponse(
                promoted.id().toString(),
                String.valueOf(promoted.versionNumber()),
                outcome.laterModelChanges()));
    }
}
