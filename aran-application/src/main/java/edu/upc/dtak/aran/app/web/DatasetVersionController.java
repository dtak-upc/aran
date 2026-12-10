package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.dto.DatasetDtos.PendingVersionSummary;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.DatasetVersionService;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/**
 * A new version of an uploaded dataset (audit J2-F23): upload it, and — when its schema change
 * was held for review — apply or discard it. See {@link DatasetVersionService} for why the check
 * runs before the attach, and the drift routes ({@code …/drift}) for what the review reads.
 */
@Tag(name = "Datasets")
@RestController
@NullMarked
@RequestMapping("/api/projects/{projectId}/repositories/{repositoryId}/datasets/{datasetId}/versions")
public class DatasetVersionController {

    private final DatasetVersionService versions;
    private final CurrentUserResolver currentUser;

    public DatasetVersionController(DatasetVersionService versions, CurrentUserResolver currentUser) {
        this.versions = versions;
        this.currentUser = currentUser;
    }

    /** The job that checks the new version and, when nothing it breaks is mapped, applies it. */
    public record VersionJobResponse(UUID jobId) {}

    /**
     * Upload a new version. 202 with the job: the check and the bootstrap take a while, and a held
     * version is the job's outcome (it succeeds with {@code held=true} in its result), not a
     * refusal of the request. Refused with 409 before a byte reaches the lake for a dataset read
     * live, one refreshed from an upstream, one still being bootstrapped, or one another new
     * version is being checked, applied or discarded on.
     */
    @Operation(operationId = "uploadDatasetVersion")
    @ApiResponse(responseCode = "202", description = "The job started; follow it with GET /api/jobs/{jobId}.")
    @ApiResponse(responseCode = "402")
    @ApiResponse(responseCode = "409", description = "The dataset cannot take a new version now: it has an upstream source, is read "
            + "live, or is busy.")
    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<VersionJobResponse> upload(@PathVariable UUID projectId,
                                                     @PathVariable UUID repositoryId,
                                                     @PathVariable UUID datasetId,
                                                     @RequestPart("file") MultipartFile file) throws Exception {
        AuthenticatedUser caller = currentUser.require();
        String contentType = Uploads.contentTypeOf(file);
        // F14: the uploaded file's own name is the format hint; it exists only here.
        Job job = versions.uploadVersion(caller, projectId, repositoryId, datasetId,
                file.getBytes(), contentType, file.getOriginalFilename());
        return ResponseEntity.accepted().body(new VersionJobResponse(job.id()));
    }

    /** The version held for review, or 404 when none waits. */
    @Operation(operationId = "getPendingDatasetVersion")
    @ApiResponse(responseCode = "404", description = "No version is held for review (an empty body), or nothing the caller can read is"
            + " at this address (a problem body).")
    @GetMapping("/pending")
    public ResponseEntity<PendingVersionSummary> pending(@PathVariable UUID projectId,
                                                        @PathVariable UUID repositoryId,
                                                        @PathVariable UUID datasetId) {
        AuthenticatedUser caller = currentUser.require();
        return versions.pendingVersion(caller, projectId, repositoryId, datasetId)
                .map(v -> ResponseEntity.ok(PendingVersionSummary.from(v)))
                .orElseGet(() -> ResponseEntity.notFound().build());
    }

    /**
     * Apply the held version anyway — after repairing the mappings it breaks (`…/drift/repair`),
     * or deliberately leaving them to repair later. 409 {@code NO_PENDING_VERSION} when none waits.
     */
    @Operation(operationId = "applyPendingDatasetVersion")
    @ApiResponse(responseCode = "202", description = "The job started; follow it with GET /api/jobs/{jobId}.")
    @ApiResponse(responseCode = "409", description = "There is no held version to apply, or the dataset is busy.")
    @PostMapping("/pending/apply")
    public ResponseEntity<VersionJobResponse> apply(@PathVariable UUID projectId,
                                                    @PathVariable UUID repositoryId,
                                                    @PathVariable UUID datasetId) {
        AuthenticatedUser caller = currentUser.require();
        Job job = versions.applyPendingVersion(caller, projectId, repositoryId, datasetId);
        return ResponseEntity.accepted().body(new VersionJobResponse(job.id()));
    }

    /**
     * Discard the held version; the dataset keeps the version it serves. 409 {@code DATASET_BUSY}
     * while a version is being checked or applied on it — the discard takes the same claim, so it
     * cannot answer "discarded" for a version an apply is putting live.
     */
    @Operation(operationId = "discardPendingDatasetVersion")
    @ApiResponse(responseCode = "409", description = "NO_PENDING_VERSION: there is no held version to discard.")
    @DeleteMapping("/pending")
    public ResponseEntity<Void> discard(@PathVariable UUID projectId,
                                        @PathVariable UUID repositoryId,
                                        @PathVariable UUID datasetId) {
        AuthenticatedUser caller = currentUser.require();
        versions.discardPendingVersion(caller, projectId, repositoryId, datasetId);
        return ResponseEntity.noContent().build();
    }
}
