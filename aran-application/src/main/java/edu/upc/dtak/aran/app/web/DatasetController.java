package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.dto.DatasetDtos.DatasetCreatedResponse;
import edu.upc.dtak.aran.app.web.dto.DatasetDtos.DatasetProfilesResponse;
import edu.upc.dtak.aran.app.web.dto.DatasetDtos.DatasetRequest;
import edu.upc.dtak.aran.app.web.dto.DatasetDtos.DatasetResponse;
import edu.upc.dtak.aran.app.web.dto.DatasetDtos.ImportIcebergTableRequest;
import edu.upc.dtak.aran.app.web.dto.DatasetDtos.ImportStreamRequest;
import edu.upc.dtak.aran.app.web.dto.DatasetDtos.ImportTableRequest;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetPreview;
import edu.upc.dtak.aran.core.domain.DatasetRegistration;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.service.DataRepositoryService;
import edu.upc.dtak.aran.core.service.DatasetService;
import edu.upc.dtak.aran.core.service.SchemaDriftService;
import edu.upc.dtak.aran.core.source.DatasetAccessMode;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import jakarta.validation.Valid;
import jakarta.validation.Validator;
import java.net.URI;
import java.util.List;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.http.MediaType;
import org.springframework.web.multipart.MultipartFile;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.web.bind.annotation.*;

/**
 * REST controller for dataset definition, listing, scanning, and dynamic previews.
 */
@Tag(name = "Datasets")
@RestController
@RequestMapping("/api/projects/{projectId}/repositories/{repositoryId}")
public class DatasetController {

    private final DatasetService datasetService;
    private final DataRepositoryService repositoryService;
    private final CurrentUserResolver currentUser;
    private final ObjectMapper objectMapper;
    private final DatasetResponses responses;
    private final SchemaDriftService driftService;
    private final Validator validator;

    public DatasetController(
            DatasetService datasetService,
            DataRepositoryService repositoryService,
            CurrentUserResolver currentUser,
            ObjectMapper objectMapper,
            DatasetResponses responses,
            SchemaDriftService driftService,
            Validator validator) {
        this.datasetService = datasetService;
        this.repositoryService = repositoryService;
        this.currentUser = currentUser;
        this.objectMapper = objectMapper;
        this.responses = responses;
        this.driftService = driftService;
        this.validator = validator;
    }

    @Operation(operationId = "listDatasets")
    @GetMapping("/datasets")
    public List<DatasetResponse> listDatasets(
            @PathVariable UUID projectId,
            @PathVariable UUID repositoryId) {
        AuthenticatedUser caller = currentUser.require();
        DataRepository repository = repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.READ);
        return responses.list(caller.tenant(),
                datasetService.listDatasets(caller, projectId, repositoryId).stream()
                        .map(d -> new DatasetResponses.Row(d, repository))
                        .toList());
    }

    /**
     * Register a dataset with no file. For a table a federated repository reads live, the
     * bootstrap starts as a job and its id comes back as {@code bootstrapJobId}, as it does for
     * an upload; otherwise the job id is null.
     */
    @Operation(operationId = "registerDataset")
    @ApiResponse(responseCode = "201", description = "Created.")
    @ApiResponse(responseCode = "402", description = "An upload would exceed the license's storage limit.")
    @ApiResponse(responseCode = "409", description = "NAME_TAKEN: an upload names a dataset the repository already has.")
    @PostMapping("/datasets")
    public ResponseEntity<DatasetCreatedResponse> registerDataset(
            @PathVariable UUID projectId,
            @PathVariable UUID repositoryId,
            @Valid @RequestBody DatasetRequest request) {
        AuthenticatedUser caller = currentUser.require();
        UUID datasetId = UUID.randomUUID();
        Dataset domainModel = request.toDomain(datasetId, repositoryId);
        DatasetRegistration created =
                datasetService.registerDatasetForLiveRead(caller, projectId, repositoryId, domainModel);

        return created(projectId, repositoryId, created);
    }

    @Operation(operationId = "registerDataset")
    @ApiResponse(responseCode = "201", description = "Created.")
    @ApiResponse(responseCode = "402", description = "An upload would exceed the license's storage limit.")
    @ApiResponse(responseCode = "409", description = "NAME_TAKEN: an upload names a dataset the repository already has.")
    @PostMapping(value = "/datasets", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<DatasetCreatedResponse> registerDatasetWithFile(
            @PathVariable UUID projectId,
            @PathVariable UUID repositoryId,
            @RequestPart("dataset") String datasetJson,
            @RequestPart("file") MultipartFile file) throws Exception {
        AuthenticatedUser caller = currentUser.require();
        DatasetRequest request = datasetPart(datasetJson);

        UUID datasetId = UUID.randomUUID();
        Dataset domainModel = request.toDomain(datasetId, repositoryId);

        byte[] fileBytes = file.getBytes();
        String contentType = Uploads.contentTypeOf(file);
        // F14: the browser's uploaded file name is
        // only ever available here — the dataset's own display name has no reliable
        // extension (e.g. "venues", not "venues.parquet") and format detection was
        // silently falling back to it, which fails whenever the browser also could not
        // sniff a MIME type for the file (parquet is not a browser-native type).
        String originalFilename = file.getOriginalFilename();

        DatasetRegistration created = datasetService.registerDatasetWithFile(caller, projectId, repositoryId, domainModel, fileBytes, contentType, originalFilename);

        return created(projectId, repositoryId, created);
    }

    /**
     * The upload's {@code dataset} part, held to the same rules as the JSON route's body. It
     * arrives as text, so Spring's {@code @Valid} never sees it: without this a malformed or
     * nameless part, or a name longer than the column, failed later as a 500.
     */
    private DatasetRequest datasetPart(String json) {
        DatasetRequest request;
        try {
            // Unknown fields are ignored, as the JSON route's body ignores them.
            request = objectMapper.readerFor(DatasetRequest.class)
                    .without(com.fasterxml.jackson.databind.DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                    .readValue(json);
        } catch (JsonProcessingException e) {
            // Jackson's own message names the DTO's class and repeats the caller's input, which the
            // JSON route never answers with either: say which field, or that it is not JSON.
            throw new IllegalArgumentException(datasetPartProblem(e));
        }
        if (request == null) {
            throw new IllegalArgumentException("The 'dataset' part is empty: it needs at least a name.");
        }
        validator.validate(request).stream()
                .min(java.util.Comparator.comparing(v -> v.getPropertyPath().toString()))
                .ifPresent(v -> {
                    throw new IllegalArgumentException(v.getPropertyPath() + ": " + v.getMessage());
                });
        return request;
    }

    private static String datasetPartProblem(JsonProcessingException e) {
        if (e instanceof com.fasterxml.jackson.databind.exc.MismatchedInputException mismatch
                && !mismatch.getPath().isEmpty()) {
            String field = mismatch.getPath().get(mismatch.getPath().size() - 1).getFieldName();
            if (field != null) {
                return "The 'dataset' part's field '" + field
                        + "' has a value that does not match its expected type.";
            }
        }
        return "The 'dataset' part could not be parsed as valid JSON.";
    }

    /**
     * Import a table from a (PostgreSQL) relational repository as a durable parquet
     * snapshot in the lake, then bootstrap it like any upload. Complementary to live
     * federation — this makes a copy; a federated repository passes queries through.
     */
    @Operation(operationId = "importDatasetFromTable")
    @ApiResponse(responseCode = "201", description = "Created.")
    @PostMapping("/datasets/import")
    public ResponseEntity<DatasetCreatedResponse> importDatasetFromTable(
            @PathVariable UUID projectId,
            @PathVariable UUID repositoryId,
            @Valid @RequestBody ImportTableRequest request) {
        AuthenticatedUser caller = currentUser.require();
        DatasetRegistration created = datasetService.registerDatasetFromRepositoryTable(
                caller, projectId, repositoryId, request.tableName());
        return created(projectId, repositoryId, created);
    }

    /**
     * Import one stream of a Singer tap as a parquet snapshot in the lake, then bootstrap it (T6).
     *
     * <p>Its own route rather than a mode on {@code /datasets/import}: a tap and a table are
     * different upstreams reached by different mechanisms, and one endpoint taking either a
     * {@code tableName} or a {@code stream} would be a body whose valid shape depends on a
     * repository the caller has to look up first.
     */
    @Operation(operationId = "importDatasetFromStream")
    @ApiResponse(responseCode = "201", description = "Created.")
    @PostMapping("/datasets/import-stream")
    public ResponseEntity<DatasetCreatedResponse> importDatasetFromStream(
            @PathVariable UUID projectId,
            @PathVariable UUID repositoryId,
            @Valid @RequestBody ImportStreamRequest request) {
        AuthenticatedUser caller = currentUser.require();
        DatasetRegistration created = datasetService.registerDatasetFromSingerStream(
                caller, projectId, repositoryId, request.stream());
        return created(projectId, repositoryId, created);
    }

    /**
     * Import one table of an Iceberg REST catalog as a parquet snapshot in the lake, then
     * bootstrap it (Gap 2). Its own route for the same reason {@code /datasets/import-stream} is:
     * a catalog table and a JDBC table are different upstreams reached by different mechanisms.
     * The federated alternative — no copy, {@code iceberg_scan} at query time — goes through the
     * plain {@code POST /datasets} registration with the table identifier as the dataset name.
     */
    @Operation(operationId = "importDatasetFromIcebergTable")
    @ApiResponse(responseCode = "201", description = "Created.")
    @PostMapping("/datasets/import-iceberg")
    public ResponseEntity<DatasetCreatedResponse> importDatasetFromIcebergTable(
            @PathVariable UUID projectId,
            @PathVariable UUID repositoryId,
            @Valid @RequestBody ImportIcebergTableRequest request) {
        AuthenticatedUser caller = currentUser.require();
        DatasetRegistration created = datasetService.registerDatasetFromIcebergTable(
                caller, projectId, repositoryId, request.tableIdentifier());
        return created(projectId, repositoryId, created);
    }

    /** 201 with the new dataset's URL, the one answer every registration route gives. */
    private static ResponseEntity<DatasetCreatedResponse> created(UUID projectId, UUID repositoryId,
                                                                  DatasetRegistration created) {
        return ResponseEntity
                .created(URI.create("/api/projects/" + projectId + "/repositories/" + repositoryId + "/datasets/" + created.dataset().id()))
                .body(DatasetCreatedResponse.from(created));
    }

    @Operation(operationId = "updateDataset")
    @ApiResponse(responseCode = "409", description = "The change is refused by the dataset's state: a dataset read live cannot be "
            + "renamed and an identifier cannot change.")
    @PutMapping("/datasets/{datasetId}")
    public ResponseEntity<DatasetResponse> updateDataset(
            @PathVariable UUID projectId,
            @PathVariable UUID repositoryId,
            @PathVariable UUID datasetId,
            @Valid @RequestBody DatasetRequest request) {
        AuthenticatedUser caller = currentUser.require();
        Dataset domainModel = request.toDomain(datasetId, repositoryId);
        Dataset updated = datasetService.updateDataset(caller, projectId, repositoryId, domainModel);
        DataRepository repository = repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        return ResponseEntity.ok(DatasetResponse.from(updated, DatasetAccessMode.of(repository, updated)));
    }

    @Operation(operationId = "deleteDataset")
    @DeleteMapping("/datasets/{datasetId}")
    public ResponseEntity<Void> deleteDataset(
            @PathVariable UUID projectId,
            @PathVariable UUID repositoryId,
            @PathVariable UUID datasetId) {
        AuthenticatedUser caller = currentUser.require();
        datasetService.deleteDataset(caller, projectId, repositoryId, datasetId);
        return ResponseEntity.noContent().build();
    }

    @Operation(operationId = "scanAvailableDatasets")
    @ApiResponse(responseCode = "502")
    @GetMapping("/scan")
    public List<String> scanAvailableDatasets(
            @PathVariable UUID projectId,
            @PathVariable UUID repositoryId) {
        AuthenticatedUser caller = currentUser.require();
        return repositoryService.listAvailableDatasets(caller, projectId, repositoryId, ProjectAccess.Need.READ);
    }

    @Operation(operationId = "previewRepositoryObject")
    @ApiResponse(responseCode = "502")
    @GetMapping("/preview")
    public DatasetPreview previewDataset(
            @PathVariable UUID projectId,
            @PathVariable UUID repositoryId,
            @RequestParam String datasetName) {
        AuthenticatedUser caller = currentUser.require();
        return repositoryService.previewDataset(caller, projectId, repositoryId, datasetName);
    }

    @Operation(operationId = "previewDatasetRows")
    @ApiResponse(responseCode = "409", description = "NO_SNAPSHOT: the dataset has no stored copy to preview.")
    @ApiResponse(responseCode = "502")
    @GetMapping("/datasets/{datasetId}/preview")
    public DatasetPreview previewDatasetById(
            @PathVariable UUID projectId,
            @PathVariable UUID repositoryId,
            @PathVariable UUID datasetId) {
        AuthenticatedUser caller = currentUser.require();
        TenantContext tenant = caller.tenant();
        // When the copy shown was taken, so its caption says how old the sample is (J2-F29).
        return datasetService.previewRawDataset(caller, projectId, repositoryId, datasetId,
                snapshotId -> driftService.snapshotTakenAt(tenant, datasetId, snapshotId));
    }

    /**
     * The column profiles already stored for a dataset (J3-F1) — read from the registry, never
     * computed: running profiling is the {@code profiling} operator's job, and a read that
     * silently re-profiled would supersede the stored generation it was asked to show.
     */
    @Operation(operationId = "listColumnProfiles")
    @GetMapping("/datasets/{datasetId}/profiles")
    public DatasetProfilesResponse listColumnProfiles(
            @PathVariable UUID projectId,
            @PathVariable UUID repositoryId,
            @PathVariable UUID datasetId) {
        AuthenticatedUser caller = currentUser.require();
        DatasetService.StoredProfiles stored =
                datasetService.storedProfiles(caller, projectId, repositoryId, datasetId);
        return DatasetProfilesResponse.from(datasetId, stored.columns(), stored.runs());
    }

    @Operation(operationId = "previewDatasetWrapper")
    @ApiResponse(responseCode = "409", description = "NO_SNAPSHOT: the dataset has no stored copy to preview.")
    @ApiResponse(responseCode = "502")
    @PostMapping("/datasets/{datasetId}/preview-wrapper")
    public DatasetPreview previewWrapper(
            @PathVariable UUID projectId,
            @PathVariable UUID repositoryId,
            @PathVariable UUID datasetId,
            @RequestBody java.util.Map<String, String> body) {
        AuthenticatedUser caller = currentUser.require();
        String wrapperSql = body.get("wrapper");
        if (wrapperSql == null || wrapperSql.isBlank()) {
            throw new IllegalArgumentException("wrapper SQL is required");
        }
        return datasetService.previewWrapper(caller, projectId, repositoryId, datasetId, wrapperSql);
    }
}
