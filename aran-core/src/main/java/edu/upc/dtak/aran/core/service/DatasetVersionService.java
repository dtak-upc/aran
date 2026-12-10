package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRefreshRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.PendingDatasetVersion;
import edu.upc.dtak.aran.core.domain.PendingDatasetVersionRepository;
import edu.upc.dtak.aran.core.domain.UsageKind;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.licensing.LicenseService;
import edu.upc.dtak.aran.core.operator.BootstrapResultKeys;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.operator.ProgressReporter;
import edu.upc.dtak.aran.core.source.AccessMode;
import edu.upc.dtak.aran.core.source.SourceAccess;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

/**
 * Uploading a new version of an uploaded dataset (audit J2-F23).
 *
 * <p>A file exported quarterly used to mean a new dataset every quarter: register, re-enrol, redo
 * the alignments, delete the old one. Now the new file replaces the dataset's copy in place,
 * through the same bootstrap the first upload ran — and through the same drift gate. The one
 * difference from a refresh is the order of the gate and the attach:
 *
 * <ol>
 *   <li>the new bytes go to the lake (in the request, as the first upload's do);</li>
 *   <li>the job checks the new file's schema against the recorded baseline <em>before</em>
 *       attaching it ({@code drift-check} with {@code candidateSnapshotId});</li>
 *   <li>nothing that matters changed → attach and bootstrap, exactly as an upload;</li>
 *   <li>a mapping compiled into the active schema would break → the version is <b>held</b>
 *       ({@link PendingDatasetVersion}, V50): the dataset keeps serving its current copy, reads
 *       {@code DRIFTED}, and the job <em>succeeds</em> with {@code held=true} in its result —
 *       nothing went wrong and there is nothing to retry, a decision waits (the same shape as a
 *       bootstrap the gate withheld, {@code applied=false}). They review it later
 *       ({@code GET …/drift} checks the held version), then apply it — repairing the mappings
 *       first, or anyway — or discard it.</li>
 * </ol>
 *
 * <p>A refresh attaches first and rolls back on drift (REFRESH_DRIFT-1); for a held version
 * there is nothing to roll back, so no query ever reads the new bytes through wrappers compiled
 * for the old ones. Exemplars: Airbyte's and Fivetran's schema-change review, which hold a sync
 * whose source changed shape until a person approves it.
 *
 * <p>Uploads only. A dataset read live has no copy to replace, and a dataset with an upstream
 * (an imported table, a tap stream) is refreshed from it: a file uploaded over it would be
 * overwritten by the next refresh, silently.
 */
@Service
@NullMarked
public class DatasetVersionService {

    private static final Logger log = LoggerFactory.getLogger(DatasetVersionService.class);

    /**
     * The result key saying the new version was held for review, not applied: {@code "true"}. A
     * held version is the job's outcome, not its failure — a red "failed" card and a failed count
     * in the jobs drawer said the opposite of the dataset's own SCHEMA DRIFT row.
     */
    public static final String HELD_KEY = "held";
    /** Refused: the dataset is read live, so there is no copy for a file to replace. */
    public static final String DATASET_READ_LIVE = "DATASET_READ_LIVE";
    /** Refused: the dataset is refreshed from an upstream, which would overwrite the file. */
    public static final String DATASET_HAS_UPSTREAM = "DATASET_HAS_UPSTREAM";
    /**
     * Refused: the dataset's first bootstrap or import, a refresh of it, or another new version's
     * check, apply or discard, is running.
     */
    public static final String DATASET_BUSY = "DATASET_BUSY";
    /** Refused: there is no held version to apply or discard. */
    public static final String NO_PENDING_VERSION = "NO_PENDING_VERSION";
    /**
     * The drift-check parameter naming the bytes to check instead of the attached copy: a new
     * version before it is attached, or the one held. Internal to Aran — the public operator API
     * refuses it ({@code Operator.internalParameters}).
     */
    public static final String CANDIDATE_SNAPSHOT_ID = "candidateSnapshotId";

    private static final String JOB_UPLOAD = "dataset:version";
    private static final String JOB_APPLY = "dataset:version-apply";

    private final DatasetService datasets;
    private final DatasetRepository datasetRepository;
    private final DataRepositoryService repositoryService;
    private final LakeClient lakeClient;
    private final OperatorOrchestrator orchestrator;
    private final JobService jobService;
    private final UsageService usage;
    private final LicenseService licenses;
    private final PendingDatasetVersionRepository pendingVersions;
    private final Optional<DatasetRefreshRepository> refreshes;
    private final IntegrationModelService integrationModels;
    public DatasetVersionService(DatasetService datasets,
                                 DatasetRepository datasetRepository,
                                 DataRepositoryService repositoryService,
                                 LakeClient lakeClient,
                                 OperatorOrchestrator orchestrator,
                                 JobService jobService,
                                 UsageService usage,
                                 LicenseService licenses,
                                 PendingDatasetVersionRepository pendingVersions,
                                 Optional<DatasetRefreshRepository> refreshes,
                                 IntegrationModelService integrationModels) {
        this.datasets = datasets;
        this.datasetRepository = datasetRepository;
        this.repositoryService = repositoryService;
        this.lakeClient = lakeClient;
        this.orchestrator = orchestrator;
        this.jobService = jobService;
        this.usage = usage;
        this.licenses = licenses;
        this.pendingVersions = pendingVersions;
        this.refreshes = refreshes;
        this.integrationModels = integrationModels;
    }

    /**
     * Upload a new version of the dataset and start the job that checks and applies it.
     *
     * <p>The refusals come before a byte reaches the lake: an upload is the expensive half.
     *
     * @return the job checking (and, when nothing breaks, applying) the new version
     */
    public Job uploadVersion(AuthenticatedUser caller, UUID projectId, UUID repositoryId, UUID datasetId,
                             byte[] fileBytes, String contentType, @Nullable String filename) {
        DataRepository repository = repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        TenantContext tenant = caller.tenant();
        Dataset dataset = requireDataset(tenant, repositoryId, datasetId);
        // The upstream first: an imported table of a federated repository is read live AND has a
        // copy, and what keeps a file off it is the refresh that would overwrite that copy — not
        // "there is no copy", which would be false of it (C3 review).
        if (refreshes.flatMap(r -> r.findByDataset(tenant, datasetId)).isPresent()) {
            throw new ConflictException(DATASET_HAS_UPSTREAM,
                    "'" + dataset.shownName() + "' is copied from an upstream and refreshed from it, "
                            + "so the next refresh would replace an uploaded file. Nothing was uploaded. "
                            + "Use Refresh now instead.");
        }
        if (SourceAccess.resolve(repository, dataset.name(), dataset.snapshotId() != null)
                == AccessMode.FEDERATED) {
            throw new ConflictException(DATASET_READ_LIVE, dataset.snapshotId() == null
                    ? "'" + dataset.shownName() + "' is read live from its source: there is no copy for "
                            + "a file to replace. Nothing was uploaded."
                    : "'" + dataset.shownName() + "' is read live from its source, and the copy it also "
                            + "has is the source's, not a file's: queries read the source, so an uploaded "
                            + "file would not be what they read. Nothing was uploaded.");
        }
        if (dataset.bootstrapStatus() == DatasetStatus.PENDING) {
            throw new ConflictException(DATASET_BUSY,
                    "'" + dataset.shownName() + "' is still being bootstrapped. Nothing was uploaded; "
                            + "try again once it is ready.");
        }
        reserve(tenant, dataset, "Nothing was uploaded; try again once it has finished.");
        try {
            long started = System.currentTimeMillis();
            long sizeBytes = fileBytes.length;
            licenses.requireWithinStorageLimit(caller, sizeBytes);
            String snapshotId = LakeUploads.upload(lakeClient, caller.tenantId(), datasetId, fileBytes, contentType);
            usage.record(caller, UsageKind.UPLOAD, System.currentTimeMillis() - started, null, sizeBytes);

            Map<String, String> parameters = new HashMap<>();
            parameters.put("datasetId", datasetId.toString());
            if (filename != null && !filename.isBlank()) {
                parameters.put("filename", filename);
            }
            PendingDatasetVersion candidate = new PendingDatasetVersion(datasetId, caller.tenantId(), snapshotId,
                    filename, Instant.now(), caller.userId());
            return jobService.submit(tenant, projectId, JOB_UPLOAD, parameters, caller.userId(),
                    progress -> releasingAfter(datasetId, () -> checkThenApply(tenant, caller.userId(), candidate, progress)));
        } catch (RuntimeException e) {
            // Refused or failed before a job took the dataset over: nothing holds it.
            datasets.releaseCopy(datasetId);
            throw e;
        }
    }

    /**
     * Claim the dataset for one version job or discard, or refuse: another new version is being
     * checked, applied or discarded on it, or its copy is being imported or refreshed, right now.
     * The claim is {@link DatasetService}'s, the one an import and a refresh take.
     */
    private void reserve(TenantContext tenant, Dataset dataset, String nothingDone) {
        datasets.claimCopy(tenant, dataset.id(), DatasetService.CopyWork.VERSION, nothingDone);
    }

    /** A version job's body, releasing the dataset however it ends. */
    private Map<String, String> releasingAfter(UUID datasetId,
                                               java.util.concurrent.Callable<Map<String, String>> body)
            throws Exception {
        try {
            return body.call();
        } finally {
            datasets.releaseCopy(datasetId);
        }
    }

    /** The upload job's body: the gate first, then the ordinary bootstrap of the new copy. */
    private Map<String, String> checkThenApply(TenantContext tenant, UUID actor,
                                               PendingDatasetVersion candidate, ProgressReporter progress) {
        UUID datasetId = candidate.datasetId();
        progress.stage("checking the new version's schema");
        Map<String, String> params = new HashMap<>();
        params.put("datasetId", datasetId.toString());
        params.put(CANDIDATE_SNAPSHOT_ID, candidate.snapshotId());
        if (candidate.filename() != null) {
            params.put("filenameHint", candidate.filename());
        }
        OperatorResult check = orchestrator.execute("bootstrapping",
                new OperatorRequest(tenant.value(), actor, "drift-check", params), progress);
        if (!check.success()) {
            // The new file could not be read at all — nothing was attached, so nothing changed.
            throw new JobFailureException(
                    check.errorCodeOr("VERSION_UNREADABLE"),
                    "The new version could not be read, so the dataset was left as it was: "
                            + check.errorMessageOr("no reason given"));
        }
        if ("BREAKING".equals(check.data().get(BootstrapResultKeys.DRIFT_VERDICT))) {
            // drift-check has already marked the dataset DRIFTED; holding the version is what makes
            // that badge mean "a decision is waiting", not "something went wrong".
            return hold(tenant, candidate, check.data().getOrDefault(BootstrapResultKeys.DRIFT_SUMMARY, ""), progress);
        }
        // A version held earlier is superseded by this one — only once this one is live (released
        // by attachAndBootstrap when the operator has written its graph): had its bootstrap failed,
        // the earlier one would still be waiting for its review.
        Map<String, String> result = attachAndBootstrap(tenant, actor, datasetId, candidate.snapshotId(),
                candidate.filename(), false, null, progress);
        if ("false".equals(result.get(BootstrapResultKeys.APPLIED))) {
            // The bootstrap's own gate withheld it after the check passed (an alignment changed in
            // between): attachAndBootstrap has put the current copy back, so this is held like any
            // other version that would break a mapping.
            return hold(tenant, candidate, result.getOrDefault(BootstrapResultKeys.DRIFT_SUMMARY, ""), progress);
        }
        return result;
    }

    /** Hold the version for review: saved, the dataset DRIFTED, the job's result saying so. */
    private Map<String, String> hold(TenantContext tenant, PendingDatasetVersion candidate, String summary,
                                     ProgressReporter progress) {
        pendingVersions.save(tenant, candidate);
        datasets.updateBootstrapStatus(tenant, candidate.datasetId(), DatasetStatus.DRIFTED);
        progress.stage("held for review");
        Map<String, String> result = new HashMap<>();
        result.put(HELD_KEY, "true");
        result.put(BootstrapResultKeys.APPLIED, "false");
        result.put(BootstrapResultKeys.DRIFT_VERDICT, "BREAKING");
        result.put("message", "The new version was not applied: its schema would break alignments in the active "
                + "schema. The dataset keeps serving its current version — review the schema changes to apply "
                + "or discard the new one.");
        if (!summary.isBlank()) {
            result.put(BootstrapResultKeys.DRIFT_SUMMARY, summary);
        }
        return result;
    }

    /**
     * Attach the new copy and bootstrap it. When the bootstrapping operator fails, or its gate
     * withholds the new schema, the source graph was not rewritten, so the previous copy is put
     * back: queries never read new bytes through the old wrappers. A failure AFTER the operator
     * wrote the graph (marking READY, re-seeding wrappers) restores nothing — the new graph
     * describes the new bytes, and putting the old ones back under it would be the same mismatch
     * the other way round.
     *
     * <p>The held version is released the moment the operator has written the graph: once the
     * attached bytes are live, a held row is either the version just applied or one this upload
     * superseded, and a post-write failure (a wrapper re-seed that throws) must not leave it on a
     * dataset whose graph describes other bytes (C3 review).
     *
     * @param appliedHeldSnapshotId the held version this attaches, for an apply: the release then
     *        deletes only the held row carrying those bytes, so a different version held in the
     *        meantime is not lost with it. Null for an upload, whose new bytes supersede whatever
     *        is held — the release is unconditional.
     */
    private Map<String, String> attachAndBootstrap(TenantContext tenant, UUID actor, UUID datasetId,
                                                   String snapshotId, @Nullable String filename,
                                                   boolean force, @Nullable String appliedHeldSnapshotId,
                                                   ProgressReporter progress) {
        Dataset before = datasetRepository.findById(tenant, datasetId)
                .orElseThrow(() -> new JobFailureException("DATASET_GONE", "the dataset was deleted"));
        // A check that comes back after its job was ended does not attach the new version.
        progress.requireLive();
        Instant takenBefore = datasets.copyTakenAt(tenant, datasetId);
        datasets.attachSnapshot(tenant, datasetId, snapshotId);
        Runnable restore = () -> restore(tenant, before, takenBefore);
        Runnable releaseHeld = appliedHeldSnapshotId == null
                ? () -> pendingVersions.delete(tenant, datasetId)
                : () -> pendingVersions.deleteIfSnapshot(tenant, datasetId, appliedHeldSnapshotId);
        Map<String, String> result = datasets.runBootstrapPipeline(tenant, actor, datasetId, filename, force,
                restore, releaseHeld, progress);
        if ("false".equals(result.get(BootstrapResultKeys.APPLIED))) {
            restore.run();
            return result;
        }
        try {
            // The new bytes invalidate an EXPANDED wrapper verdict computed against the old ones,
            // as a refresh's do (T2, WRAPPER_VERIFY-1).
            integrationModels.markWrapperVerdictsStale(tenant, datasetId);
        } catch (RuntimeException e) {
            log.warn("Could not mark wrapper verdicts stale for dataset {} after a new version", datasetId, e);
        }
        return result;
    }

    /** Put the copy that served before the attempt back, with the status it had then. */
    private void restore(TenantContext tenant, Dataset before, @Nullable Instant takenBefore) {
        // The previous copy and its graph serve again, exactly as before the attempt: DRIFTED while
        // a version still waits for its review (a held one is only released once its successor is
        // live), else whatever it said then.
        datasets.restoreCopy(tenant, before, takenBefore,
                pendingVersions.find(tenant, before.id()).isPresent()
                        ? DatasetStatus.DRIFTED
                        : before.bootstrapStatus() == null ? DatasetStatus.READY : before.bootstrapStatus());
    }

    /** The version held for review on this dataset, if any. */
    public Optional<PendingDatasetVersion> pendingVersion(AuthenticatedUser caller, UUID projectId,
                                                         UUID repositoryId, UUID datasetId) {
        repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.READ);
        TenantContext tenant = caller.tenant();
        requireDataset(tenant, repositoryId, datasetId);
        return pendingVersions.find(tenant, datasetId);
    }

    /** The held versions among these datasets, keyed by dataset — for the list responses. */
    public Map<UUID, PendingDatasetVersion> pendingVersions(TenantContext tenant, Collection<UUID> datasetIds) {
        Map<UUID, PendingDatasetVersion> byDataset = new HashMap<>();
        pendingVersions.findAll(tenant, datasetIds).forEach(v -> byDataset.put(v.datasetId(), v));
        return byDataset;
    }

    /**
     * Apply the held version: attach it and bootstrap with the drift gate overridden — the person
     * has seen what breaks and decided (after repairing the mappings, or anyway).
     */
    public Job applyPendingVersion(AuthenticatedUser caller, UUID projectId, UUID repositoryId, UUID datasetId) {
        repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        TenantContext tenant = caller.tenant();
        Dataset dataset = requireDataset(tenant, repositoryId, datasetId);
        // The claim first, the held row under it: read before the claim, the row could be the one a
        // discard that answered "discarded" deletes a moment later, or one an upload then replaces
        // — and this would attach bytes nobody is reviewing any more.
        reserve(tenant, dataset, "Nothing was applied; try again once it has finished.");
        try {
            PendingDatasetVersion held = pendingVersions.find(tenant, datasetId)
                    .orElseThrow(() -> noPendingVersion(datasetId));
            Map<String, String> parameters = new HashMap<>();
            parameters.put("datasetId", datasetId.toString());
            if (held.filename() != null) {
                parameters.put("filename", held.filename());
            }
            return jobService.submit(tenant, projectId, JOB_APPLY, parameters, caller.userId(),
                    // Released by attachAndBootstrap only once it is live: a failed apply keeps the
                    // version held for another try. It releases the row for THESE bytes only.
                    progress -> releasingAfter(datasetId, () -> attachAndBootstrap(tenant, caller.userId(),
                            datasetId, held.snapshotId(), held.filename(), true, held.snapshotId(), progress)));
        } catch (RuntimeException e) {
            datasets.releaseCopy(datasetId);
            throw e;
        }
    }

    /**
     * Discard the held version. The dataset goes back to READY: its current copy is the one its
     * recorded baseline was taken from, so nothing about it has drifted — the held version was the
     * only thing that had (an upload's identifier cannot change since UI-OD8, which was the other
     * way an upload's own copy could read as drifted).
     */
    public void discardPendingVersion(AuthenticatedUser caller, UUID projectId, UUID repositoryId, UUID datasetId) {
        repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        TenantContext tenant = caller.tenant();
        Dataset dataset = requireDataset(tenant, repositoryId, datasetId);
        // The same claim an apply takes, held for the delete: checking and then deleting left a
        // window in which an apply reserved, and the version this answered "discarded" for went
        // live (C3 review). An apply already attaching this very version is refused the same way.
        // The check is made under the claim, for the same reason as the apply's: a row seen before
        // it could have been replaced by an upload's, which this would then discard unseen.
        reserve(tenant, dataset, "Nothing was discarded; try again once it has finished.");
        try {
            if (pendingVersions.find(tenant, datasetId).isEmpty()) {
                throw noPendingVersion(datasetId);
            }
            pendingVersions.delete(tenant, datasetId);
            if (dataset.bootstrapStatus() == DatasetStatus.DRIFTED) {
                datasets.updateBootstrapStatus(tenant, datasetId, DatasetStatus.READY);
            }
        } finally {
            datasets.releaseCopy(datasetId);
        }
    }

    private Dataset requireDataset(TenantContext tenant, UUID repositoryId, UUID datasetId) {
        return DatasetService.requireDatasetIn(datasetRepository, tenant, repositoryId, datasetId,
                "dataset not found");
    }

    private static ConflictException noPendingVersion(UUID datasetId) {
        return new ConflictException(NO_PENDING_VERSION,
                "Dataset " + datasetId + " has no new version waiting for review.");
    }
}
