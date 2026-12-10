package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.dto.GraphDtos;
import edu.upc.dtak.aran.app.web.dto.SchemaVersionDtos.PromoteRequest;
import edu.upc.dtak.aran.app.web.dto.SchemaVersionDtos.PromoteResponse;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.service.IntegrationModelService;
import edu.upc.dtak.aran.core.service.ResourceNotFoundException;
import edu.upc.dtak.aran.core.service.SourceGraphSerializer;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import jakarta.validation.Valid;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.jena.rdf.model.Model;
import org.jspecify.annotations.NullMarked;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import java.util.List;
import java.util.UUID;

@Tag(name = "Schema versions")
@RestController
@RequestMapping("/api/graph")
@NullMarked
public class SourceGraphController {

    private static final Logger log = LoggerFactory.getLogger(SourceGraphController.class);

    private final GraphStore graphStore;
    private final GraphVersionPort versionPort;
    private final DatasetRepository datasetRepository;
    private final DataRepositoryRepository repositoryRepository;
    private final CurrentUserResolver currentUser;
    private final IntegrationModelService modelService;
    private final ProjectAccess projectAccess;
    private final ObjectMapper objectMapper;
    private final edu.upc.dtak.aran.core.service.AuditService audit;

    public SourceGraphController(GraphStore graphStore,
                                 GraphVersionPort versionPort,
                                 DatasetRepository datasetRepository,
                                 DataRepositoryRepository repositoryRepository,
                                 CurrentUserResolver currentUser,
                                 IntegrationModelService modelService,
                                 ProjectAccess projectAccess,
                                 ObjectMapper objectMapper,
                                 edu.upc.dtak.aran.core.service.AuditService audit) {
        this.graphStore = graphStore;
        this.versionPort = versionPort;
        this.datasetRepository = datasetRepository;
        this.repositoryRepository = repositoryRepository;
        this.currentUser = currentUser;
        this.modelService = modelService;
        this.projectAccess = projectAccess;
        this.objectMapper = objectMapper;
        this.audit = audit;
    }

    @Operation(operationId = "getSourceGraph")
    @ApiResponse(responseCode = "404")
    @GetMapping("/source/{datasetId}")
    public ResponseEntity<GraphDtos.SourceGraphResponseDto> getSourceGraph(@PathVariable String datasetId) {
        var caller = currentUser.require();
        var tenant = caller.tenant();

        UUID datasetUuid;
        try {
            datasetUuid = UUID.fromString(datasetId);
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().build();
        }

        // A dataset's source graph is its project's data: not found unless the caller reads the
        // dataset's project (a dataset belongs to its repository's project).
        var datasetOpt = datasetRepository.findById(tenant, datasetUuid);
        boolean readable = datasetOpt
                .flatMap(d -> repositoryRepository.findById(tenant, d.repositoryId()))
                .map(r -> isReadable(caller, r.projectId()))
                .orElse(false);
        if (!readable) {
            throw new ResourceNotFoundException("Dataset not found: " + datasetId);
        }
        if (datasetOpt.get().graphJson() != null) {
            try {
                GraphDtos.SourceGraphResponseDto cachedGraph = objectMapper.readValue(datasetOpt.get().graphJson(), GraphDtos.SourceGraphResponseDto.class);
                return ResponseEntity.ok(cachedGraph);
            } catch (Exception e) {
                // fall back to Fuseki on deserialization failure
            }
        }

        String graphUri = SchemaGraphs.source(datasetId);
        Model model = queryModel(tenant, graphUri,
                "Could not query Fuseki for dataset graph {} (likely empty or not yet bootstrapped): {}",
                datasetId);

        var graph = SourceGraphSerializer.build(model, false);

        var response = new GraphDtos.SourceGraphResponseDto(
                datasetId,
                graphUri,
                model.size(),
                model.isEmpty(),
                toNodeDtos(graph),
                toEdgeDtos(graph)
        );
        return ResponseEntity.ok(response);
    }

    @Operation(operationId = "promoteSchemaVersion")
    @ApiResponse(responseCode = "404")
    @ApiResponse(responseCode = "409", description = "NOT_A_DRAFT or DRAFT_SUPERSEDED: the draft can no longer be promoted.")
    @PostMapping("/promote/{draftVersionId}")
    public ResponseEntity<PromoteResponse> promoteDraft(
            @PathVariable String draftVersionId,
            @Valid @RequestBody(required = false) PromoteRequest body) {
        var caller = currentUser.require();
        var tenant = caller.tenant();

        UUID draftUuid;
        try {
            draftUuid = UUID.fromString(draftVersionId);
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().build();
        }

        // A draft is promoted into the live schema of the project its row belongs to, so only
        // that project's editors and admins may (an owner outside it reads and changes nothing).
        // A caller who cannot read the project is told the version does not exist.
        GraphVersion draft = versionPort.findById(tenant, draftUuid)
                .orElseThrow(() -> new ResourceNotFoundException("Schema version not found: " + draftVersionId));
        try {
            projectAccess.requireEditable(caller, draft.projectId());
        } catch (ResourceNotFoundException notVisible) {
            throw new ResourceNotFoundException("Schema version not found: " + draftVersionId);
        }

        // One promote owner (J4-F2): a model run's draft is promoted as that run, so the model
        // gets its baseline; stale-marking of the project's products happens inside.
        var promoted = modelService.promoteDraftVersion(tenant, draft.projectId(), draftUuid, caller.userId());

        // Optional promotion notes: persist them onto the freshly-promoted version.
        String notes = body != null ? body.notes() : null;
        if (notes != null && !notes.isBlank()) {
            promoted = versionPort.save(tenant, new GraphVersion(
                    promoted.id(),
                    promoted.tenantId(),
                    promoted.projectId(),
                    promoted.versionNumber(),
                    promoted.status(),
                    promoted.createdAt(),
                    promoted.createdBy(),
                    promoted.promotedAt(),
                    notes));
        }

        // Audit J7-F1, written last and never fatal (AfterTheFactAudit), under the version's
        // project, whose members it concerns (UI-OD11).
        var recorded = promoted;
        AfterTheFactAudit.record("promote of schema version " + recorded.versionNumber(),
                () -> audit.schemaPromoted(caller, recorded.id(), recorded.versionNumber(), recorded.projectId()));

        return ResponseEntity.ok(PromoteResponse.from(promoted));
    }

    @Operation(operationId = "getSchemaGraph")
    @ApiResponse(responseCode = "404")
    @GetMapping("/schema/{versionId}")
    public ResponseEntity<GraphDtos.SchemaGraphResponseDto> getSchemaGraph(@PathVariable String versionId) {
        var caller = currentUser.require();
        var tenant = caller.tenant();

        UUID versionUuid;
        try {
            versionUuid = UUID.fromString(versionId);
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().build();
        }

        // The version graph is its project's data: readable by whoever reads the project, and
        // not found for anyone else, in the words of a version that does not exist.
        boolean readable = versionPort.findById(tenant, versionUuid)
                .map(v -> isReadable(caller, v.projectId()))
                .orElse(false);
        if (!readable) {
            throw new ResourceNotFoundException("Schema version not found: " + versionId);
        }

        String graphUri = SchemaGraphs.version(versionId);
        Model model = queryModel(tenant, graphUri,
                "Could not query Fuseki for schema version graph {} (likely empty): {}",
                versionId);

        var graph = SourceGraphSerializer.build(model, true);

        var response = new GraphDtos.SchemaGraphResponseDto(
                versionId,
                graphUri,
                model.size(),
                model.isEmpty(),
                toNodeDtos(graph),
                toEdgeDtos(graph)
        );
        return ResponseEntity.ok(response);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────────

    private boolean isReadable(edu.upc.dtak.aran.core.identity.AuthenticatedUser caller, UUID projectId) {
        try {
            projectAccess.requireReadable(caller, projectId);
            return true;
        } catch (ResourceNotFoundException notVisible) {
            return false;
        }
    }

    private static List<GraphDtos.GraphNodeDto> toNodeDtos(SourceGraphSerializer.Graph graph) {
        return graph.nodes().stream()
                .map(n -> new GraphDtos.GraphNodeDto(n.id(), n.label(), n.iri(), n.type()))
                .toList();
    }

    private static List<GraphDtos.GraphEdgeDto> toEdgeDtos(SourceGraphSerializer.Graph graph) {
        return graph.edges().stream()
                .map(e -> new GraphDtos.GraphEdgeDto(e.source(), e.target(), e.label()))
                .toList();
    }

    private Model queryModel(TenantContext tenant, String graphUri, String warnTemplate, String id) {
        try {
            return graphStore.query(tenant, SchemaGraphs.constructAll(graphUri));
        } catch (Exception e) {
            log.warn(warnTemplate, id, e.getMessage());
            return org.apache.jena.rdf.model.ModelFactory.createDefaultModel();
        }
    }
}
