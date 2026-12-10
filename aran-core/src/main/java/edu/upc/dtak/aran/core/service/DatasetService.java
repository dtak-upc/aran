package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.ColumnProfile;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import edu.upc.dtak.aran.core.domain.DatasetRefreshRepository;
import edu.upc.dtak.aran.core.domain.DatasetRegistration;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.IcebergRestRepository;
import edu.upc.dtak.aran.core.domain.IcebergTableExtractor;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.ObjectStorageExtractor;
import edu.upc.dtak.aran.core.domain.ObjectStorageRepository;
import edu.upc.dtak.aran.core.domain.ParquetExtract;
import edu.upc.dtak.aran.core.domain.RelationalCatalogHarvestTrigger;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.domain.SingerTapExtractor;
import edu.upc.dtak.aran.core.domain.SingerTapRepository;
import edu.upc.dtak.aran.core.domain.TableExtractor;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.licensing.LicenseService;
import edu.upc.dtak.aran.core.operator.BootstrapResultKeys;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.UsageKind;
import edu.upc.dtak.aran.core.source.AccessMode;
import edu.upc.dtak.aran.core.source.RelationalEngine;
import edu.upc.dtak.aran.core.source.RelationalEngines;
import edu.upc.dtak.aran.core.source.SourceAccess;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.util.Credentials;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * Domain service for managing dataset definitions.
 */
@Service
@Transactional
public class DatasetService {

    private static final Logger log = LoggerFactory.getLogger(DatasetService.class);

    private final DatasetRepository datasetRepository;
    private final DataRepositoryService repositoryService;
    private final LakeClient lakeClient;
    private final OperatorOrchestrator orchestrator;
    private final JobService jobService;
    private final UsageService usage;
    private final LicenseService licenses;

    /**
     * The generic JDBC extract, or null in a build without the bootstrapping operator on the
     * classpath. Null is reachable and handled rather than assumed away: the operator modules are
     * {@code runtimeOnly} in the application, so the core must not require one to construct.
     */
    private final @Nullable TableExtractor tableExtractor;

    /**
     * The object-storage copy-to-parquet extractor, or null in a build without the bootstrapping
     * operator on the classpath — same {@code runtimeOnly} reasoning as {@link #tableExtractor}, and
     * handled the same way: a MATERIALIZED object-storage import refuses cleanly when it is absent
     * rather than NPEing.
     */
    private final @Nullable ObjectStorageExtractor objectStorageExtractor;

    /**
     * Refresh policies, absent in a build assembled without the persistence adapter (the core's own
     * test slice). Import still works there; the dataset simply records no upstream.
     */
    private final Optional<DatasetRefreshRepository> datasetRefreshRepository;

    /**
     * Best-effort relational catalog harvest (Phase 4B Task 5), absent in a build assembled
     * without the bootstrapping operator — same {@code runtimeOnly} reasoning as {@link
     * #tableExtractor}. Triggered at relational-dataset enrolment ({@link #registerDataset},
     * {@link #registerDatasetFromRepositoryTable}) and on every refresh ({@link #refreshDataset},
     * reused by both the scheduled cadence and a manual refresh-now).
     */
    private final Optional<RelationalCatalogHarvestTrigger> harvestTrigger;

    /**
     * T6: the Singer tap extract, or null in a build without the bootstrapping operator on the
     * classpath — same {@code runtimeOnly} reasoning as {@link #tableExtractor} and the same
     * handling: a tap import refuses cleanly when it is absent rather than NPEing.
     */
    private final @Nullable SingerTapExtractor singerTapExtractor;

    /**
     * Gap 2: the Iceberg copy-to-parquet extract, or null in a build without the bootstrapping
     * operator on the classpath — same {@code runtimeOnly} reasoning and handling as
     * {@link #tableExtractor}.
     */
    private final @Nullable IcebergTableExtractor icebergExtractor;

    /**
     * The datasets whose copy a job is replacing right now — an import, a refresh, or a new
     * version's check, apply or discard — and which of those holds each. One claim for all of
     * them: two jobs that each attach a copy and bootstrap it overwrite each other's pointer, and
     * the one that fails puts back what it read as "the previous copy", which may be the other's.
     * In memory, because the job substrate already assumes one backend JVM: after a restart the
     * orphan sweep has failed every job that held one.
     */
    private final Map<UUID, Claim> copyWork = new java.util.concurrent.ConcurrentHashMap<>();

    /**
     * One holding of a dataset's claim. Compared by identity, so a rolled-back caller lets go of
     * its own holding only, never one a later job took after it.
     */
    private static final class Claim {
        private final CopyWork work;

        private Claim(CopyWork work) {
            this.work = work;
        }
    }

    /** What holds a dataset's claim, as the refusal of a second request names it. */
    enum CopyWork {
        IMPORT("'%s' is still being imported."),
        REFRESH("'%s' is already being refreshed from its upstream."),
        VERSION("A new version of '%s' is already being checked, applied or discarded.");

        private final String busy;

        CopyWork(String busy) {
            this.busy = busy;
        }
    }

    /**
     * The model side of a dataset's lifecycle. Three callers, one collaborator:
     *
     * <ul>
     *   <li>T1.8 — dataset deletion's model-side cleanup ({@link #deleteDataset});</li>
     *   <li>T2 — the refresh tail downgrades EXPANDED wrapper verdicts the new bytes invalidate;</li>
     *   <li>V47 — after every successful (re)bootstrap, unedited stored wrappers are re-seeded from
     *       the regenerated source graph, so a refreshed schema is not silently overwritten at the
     *       next compile by the enrolment-time copy.</li>
     * </ul>
     *
     * <p>Mandatory, not {@code Optional} like the extractors above: a dataset whose deletion
     * cannot clean up its enrolment is exactly the defect T1.8 exists to stop, so a build that
     * assembles this service without the model stack must fail at wiring rather than silently skip
     * the cleanup.
     */
    private final IntegrationModelService integrationModels;

    /**
     * The snapshot previews. Built here rather than injected: nothing substitutes it, and
     * injecting it would add a constructor parameter to every construction of the service.
     */
    private final DatasetPreviewer previewer;

    /**
     * Ceiling on one extract, guarding backend memory and disk rather than the tenant's quota —
     * {@link #uploadExtract} still applies the licence's storage limit to the parquet an extract
     * produces. The lake has {@code materialize_max_bytes} for the same job on its side; this is
     * the Java path's equivalent and should become configuration once anyone needs a different
     * number.
     */
    private static final long MAX_EXTRACT_BYTES = 2L * 1024 * 1024 * 1024;

    /**
     * Ceiling on one lake-native import, and how often it is asked whether it is done. Generous by
     * default: a legitimate import of a large table is legitimately slow, and the deadline is here
     * to stop an unbounded wait, not to cap useful work.
     */
    private final Duration lakeImportTimeout;
    private final Duration lakePollInterval;

    /**
     * How many polls in a row may fail before the import does. {@code HttpLakeClient} throws on
     * <em>any</em> non-200 or IO error, so with no tolerance a single blip on the loopback call
     * failed a Java import whose lake job kept running, registered a snapshot, and left it attached
     * to nothing (S16-3). Consecutive, not cumulative: a lake that answers once has proved it is
     * still there, so the count resets.
     */
    private static final int MAX_CONSECUTIVE_POLL_FAILURES = 5;

    @org.springframework.beans.factory.annotation.Autowired
    public DatasetService(DatasetRepository datasetRepository,
                          DataRepositoryService repositoryService,
                          LakeClient lakeClient,
                          OperatorOrchestrator orchestrator,
                          JobService jobService,
                          UsageService usage,
                          LicenseService licenses,
                          Optional<TableExtractor> tableExtractor,
                          Optional<ObjectStorageExtractor> objectStorageExtractor,
                          Optional<DatasetRefreshRepository> datasetRefreshRepository,
                          Optional<RelationalCatalogHarvestTrigger> harvestTrigger,
                          IntegrationModelService integrationModels,
                          Optional<SingerTapExtractor> singerTapExtractor,
                          Optional<IcebergTableExtractor> icebergExtractor,
                          @Value("${aran.lake.import-timeout:30m}") Duration lakeImportTimeout,
                          @Value("${aran.lake.import-poll-interval:2s}") Duration lakePollInterval) {
        this.lakeImportTimeout = lakeImportTimeout;
        this.lakePollInterval = lakePollInterval;
        this.singerTapExtractor = singerTapExtractor.orElse(null);
        this.icebergExtractor = icebergExtractor.orElse(null);
        this.datasetRepository = datasetRepository;
        this.repositoryService = repositoryService;
        this.lakeClient = lakeClient;
        this.orchestrator = orchestrator;
        this.jobService = jobService;
        this.usage = usage;
        this.licenses = licenses;
        this.tableExtractor = tableExtractor.orElse(null);
        this.objectStorageExtractor = objectStorageExtractor.orElse(null);
        this.datasetRefreshRepository = datasetRefreshRepository;
        this.harvestTrigger = harvestTrigger;
        this.integrationModels = integrationModels;
        this.previewer = new DatasetPreviewer(repositoryService, datasetRepository, lakeClient);
    }

    /**
     * List all datasets defined within a given repository, after verifying user access.
     */
    @Transactional(readOnly = true)
    public List<Dataset> listDatasets(AuthenticatedUser caller, UUID projectId, UUID repositoryId) {
        repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.READ);
        return datasetRepository.findAllByRepository(caller.tenant(), repositoryId);
    }

    /** A dataset with the repository it belongs to — what its access mode is decided from. */
    public record ListedDataset(Dataset dataset, DataRepository repository) {
    }

    /**
     * Every dataset of every repository the caller can see (UI audit J8-F2): the Datasets list's
     * one read, where the SPA asked each project for its repositories and each repository for its
     * datasets — an N+1 over HTTP that re-paid every round trip on each visit, and that let one
     * slow source silently hide its rows. Visibility is exactly
     * {@link DataRepositoryService#listVisibleRepositories}'s.
     *
     * <p>Grouped in the order of those repositories, so two loads list the same data the same way.
     */
    @Transactional(readOnly = true)
    public List<ListedDataset> listVisibleDatasets(AuthenticatedUser caller) {
        List<DataRepository> repositories = repositoryService.listVisibleRepositories(caller);
        java.util.Map<UUID, DataRepository> byId = new java.util.LinkedHashMap<>();
        java.util.Map<UUID, Integer> position = new java.util.HashMap<>();
        for (DataRepository repository : repositories) {
            position.put(repository.id(), byId.size());
            byId.put(repository.id(), repository);
        }
        List<Dataset> datasets = datasetRepository.findAllByRepositories(
                caller.tenant(), List.copyOf(byId.keySet()));
        return datasets.stream()
                .filter(d -> byId.containsKey(d.repositoryId()))
                .sorted(java.util.Comparator.comparingInt(d -> position.getOrDefault(d.repositoryId(), Integer.MAX_VALUE)))
                .map(d -> new ListedDataset(d, java.util.Objects.requireNonNull(byId.get(d.repositoryId()))))
                .toList();
    }

    /**
     * The column profiles stored for one dataset, every generation (subject) at once (J3-F1), with
     * what each generation's run observed beside them (J3-F10): the rows it read, how long it took,
     * and the columns it left out — none of which the columns can say.
     *
     * <p>Bootstrap persists a SNAPSHOT generation, a compile persists WRAPPER_OUTPUT (and
     * FEDERATED_LIVE for a live class), and a relational harvest persists HARVESTED rows — none of
     * which the Profile tab could show, so it claimed there was no profile and invited a re-run.
     * Reads the registry only: nothing is profiled, and no lake or source is touched.
     *
     * <p>The dataset must belong to the repository named in the path. {@code findById} is scoped
     * to the tenant, not the repository, and a by-id read that ignores the path would let a
     * member of one project read another project's evidence by guessing a dataset id. The runs
     * are read only once the dataset is known to be the path's.
     */
    @Transactional(readOnly = true)
    public StoredProfiles storedProfiles(AuthenticatedUser caller, UUID projectId,
                                         UUID repositoryId, UUID datasetId) {
        repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.READ);
        TenantContext tenant = caller.tenant();
        List<ColumnProfile> columns = requireDatasetIn(datasetRepository, tenant, repositoryId, datasetId,
                "Dataset not found: " + datasetId).columns();
        return new StoredProfiles(columns, datasetRepository.findProfileRuns(tenant, datasetId));
    }

    /**
     * The dataset, when it is the path repository's; a 404 carrying {@code notFoundMessage}
     * otherwise. {@code findById} is tenant-scoped only, so without the repository filter a URL
     * naming one repository reaches another's dataset (review UA5 — naming an upload repository
     * in the URL let a live dataset be renamed). 404 either way, never "it exists elsewhere".
     *
     * <p>Static, over the port, so a test that mocks this service cannot turn the check into a
     * null; and not a default method on the port, which a Mockito mock would answer with empty.
     */
    static Dataset requireDatasetIn(DatasetRepository datasetRepository, TenantContext tenant,
                                    UUID repositoryId, UUID datasetId, String notFoundMessage) {
        return datasetRepository.findById(tenant, datasetId)
                .filter(d -> d.repositoryId().equals(repositoryId))
                .orElseThrow(() -> new ResourceNotFoundException(notFoundMessage));
    }

    /**
     * The dataset, when the caller has {@code need} of the repository's project and the dataset is
     * that repository's; a 404 otherwise, for a route outside this service that names a dataset
     * under a repository.
     */
    @Transactional(readOnly = true)
    public Dataset getDataset(AuthenticatedUser caller, UUID projectId, UUID repositoryId,
                              UUID datasetId, ProjectAccess.Need need) {
        repositoryService.getRepository(caller, projectId, repositoryId, need);
        return requireDatasetIn(datasetRepository, caller.tenant(), repositoryId, datasetId,
                "Dataset not found: " + datasetId);
    }

    /** The profile rows of a dataset and the run summary of each generation that has one. */
    public record StoredProfiles(List<ColumnProfile> columns, List<edu.upc.dtak.aran.core.domain.ProfileRun> runs) {}

    /**
     * The dataset, when it is one of this project's — its repository belongs to the project — for
     * a project-scoped route that names a dataset by id alone (the model's wrapper save and its dry
     * run, review of C1). {@code findById} is tenant-scoped, not project-scoped: without this a
     * member of project A could run verify-wrapper over project B's dataset by putting B's id in
     * A's path, and read B's column names out of a binder error. Another project's dataset is a
     * 404, as an unknown one is — the answer must not confirm it exists.
     */
    @Transactional(readOnly = true)
    public Dataset getProjectDataset(AuthenticatedUser caller, UUID projectId, UUID datasetId,
                                     ProjectAccess.Need need) {
        TenantContext tenant = caller.tenant();
        Dataset dataset = datasetRepository.findById(tenant, datasetId)
                .orElseThrow(() -> new ResourceNotFoundException("Dataset not found: " + datasetId));
        try {
            repositoryService.getRepository(caller, projectId, dataset.repositoryId(), need);
        } catch (ProjectRoleRequiredException readableNotChangeable) {
            // The caller reads this project, so the 403 confirms nothing; a 404 would tell a
            // viewer their own project's dataset does not exist.
            throw readableNotChangeable;
        } catch (ResourceNotFoundException notThisProjects) {
            // The sentence of a dataset that does not exist, word for word.
            throw new ResourceNotFoundException("Dataset not found: " + datasetId);
        }
        return dataset;
    }

    /**
     * Register a new dataset within a given repository, after verifying user access.
     *
     * <p>This is the path a federated relational table takes — no file, no snapshot, just a name
     * naming a table the repository already exposes live — so it is also relational-dataset
     * <em>enrolment</em> in the Task 5 sense: if the repository is relational, a best-effort
     * catalog harvest runs inline, right after the row lands (so it is already visible to {@code
     * HarvestPersistenceService}'s {@code findAllByRepository} scan). A harvest failure is logged
     * and swallowed — it must never turn a successful registration into a failed one.
     */
    public Dataset registerDataset(AuthenticatedUser caller, UUID projectId, UUID repositoryId, Dataset dataset) {
        DataRepository repository = repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);

        Dataset saved = datasetRepository.save(caller.tenant(), dataset);
        harvestIfRelational(caller.tenantId(), repository);
        return saved;
    }

    /**
     * {@link #registerDataset}, then — for a dataset its federated relational repository reads
     * live — the bootstrap, as a job, exactly as the upload path submits one (S4-19).
     *
     * <p>This is what {@code POST …/datasets} without a file calls. A live table has nothing to
     * upload, so registration used to be the whole request: the row came back with no status, no
     * job ran, and the dataset sat unbootstrapped until someone found a way to start one. It is
     * persisted {@code PENDING} now and the job id comes back with it. An Iceberg REST catalog's
     * table is read live the same way (audit J2-F8: its bare registration started no bootstrap at
     * all, so "read live" left a dataset no query could reach). Every other repository kind keeps
     * the plain registration: there is nothing a no-file bootstrap could read — object storage
     * resolves FEDERATED too, but bootstrap has no live path for it (V35), so it is not let in.
     */
    public DatasetRegistration registerDatasetForLiveRead(AuthenticatedUser caller, UUID projectId,
                                                          UUID repositoryId, Dataset dataset) {
        DataRepository repository = repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        boolean live = isLiveReadable(repository, dataset.name());
        if (!live) {
            return new DatasetRegistration(registerDataset(caller, projectId, repositoryId, dataset), null);
        }
        Dataset saved = registerDataset(caller, projectId, repositoryId, new Dataset(
                dataset.id(), dataset.repositoryId(), dataset.name(), dataset.description(),
                dataset.snapshotId(), dataset.columns(), dataset.graphJson(), DatasetStatus.PENDING,
                dataset.displayLabel()));
        TenantContext tenant = caller.tenant();
        UUID datasetId = saved.id();
        Job job = jobService.submit(
                tenant,
                projectId,
                "dataset:bootstrap",
                Map.of("datasetId", datasetId.toString()),
                caller.userId(),
                progress -> runBootstrapPipeline(tenant, caller.userId(), datasetId, null, progress),
                () -> failIfStillPending(tenant, datasetId));
        return new DatasetRegistration(datasetRepository.findById(tenant, datasetId).orElse(saved), job.id());
    }

    /**
     * Whether a dataset registered under this name, with no file, is one bootstrap can read live:
     * a federated relational repository's table, or an Iceberg REST catalog's (J2-F8).
     *
     * <p>Object storage is excluded although {@link SourceAccess#resolve} says FEDERATED for an
     * uncopied object: no path enrols a bucket object live yet (V35, UI-OD13 — the picker says
     * "connect only — upload files"), so such a dataset is an upload that has not landed.
     * {@code canReadLive} in {@code aran-web/src/lib/enrolment.ts} makes the same call.
     */
    public static boolean isLiveReadable(DataRepository repository, String datasetName) {
        return (repository instanceof RelationalDatabaseRepository
                        || repository instanceof IcebergRestRepository)
                && SourceAccess.resolve(repository, datasetName, false) == AccessMode.FEDERATED;
    }

    /**
     * Register a new dataset with an uploaded file, sending it directly to the S3 lake.
     *
     * <p>The upload happens in the request; the bootstrap does not. Extracting a
     * schema means downloading the snapshot again, parsing it, and writing a graph
     * — minutes on a large file, and a request that holds a connection open for
     * all of it tells the user nothing while it does. So the dataset is persisted
     * {@code PENDING} and the bootstrap is submitted as a job whose id comes back
     * with it: the UI follows the real stages instead of guessing.
     *
     * <p>{@code BootstrappingOperator} writes {@code READY} itself on success. The
     * status writes here are the safety net for the paths it cannot reach — an
     * operator failure it reports rather than throws, or an exception before its
     * own write — so the row never sits at {@code PENDING} forever.
     */
    public DatasetRegistration registerDatasetWithFile(AuthenticatedUser caller, UUID projectId, UUID repositoryId, Dataset dataset, byte[] fileBytes, String contentType) {
        return registerDatasetWithFile(caller, projectId, repositoryId, dataset, fileBytes, contentType, null);
    }

    /**
     * As the six-argument overload, but also carries the originally uploaded file's
     * name through to bootstrap-time format detection (F14). The dataset's own display name
     * ({@code dataset.name()}, e.g. "venues") routinely has no extension, so it is
     * useless as a format hint; the real filename ("venues.parquet") is only ever
     * known here, at upload time, and is otherwise discarded. May be null/blank —
     * {@code BootstrappingOperator} falls back to the dataset name when absent.
     */
    public DatasetRegistration registerDatasetWithFile(AuthenticatedUser caller, UUID projectId, UUID repositoryId, Dataset dataset, byte[] fileBytes, String contentType, String originalFilename) {
        // Visibility and ownership: refused here, before a single byte reaches the lake.
        DataRepository repository = repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        // So is a name the repository already holds (J2-F21). The row is saved only after the
        // upload, so without this the unique constraint refused it after every byte had been
        // sent — minutes of upload ending in a generic 500. A concurrent registration can still
        // win the race; the constraint stays the backstop, and it too answers 409.
        requireNameFree(caller.tenant(), repositoryId, repository,
                dataset.name());

        long started = System.currentTimeMillis();
        long sizeBytes = fileBytes.length;
        // Before the upload, and counting what it is about to add: a ceiling you only discover
        // after crossing it is not a ceiling. Unset on every OSS install by default.
        licenses.requireWithinStorageLimit(caller, sizeBytes);
        String snapshotId = LakeUploads.upload(lakeClient, caller.tenantId(), dataset.id(), fileBytes, contentType);

        Dataset datasetWithSnapshot = new Dataset(dataset.id(), dataset.repositoryId(), dataset.name(), dataset.description(), snapshotId, dataset.columns(), dataset.graphJson(), DatasetStatus.PENDING, dataset.displayLabel());
        TenantContext tenant = caller.tenant();
        Dataset saved = datasetRepository.save(tenant, datasetWithSnapshot);
        UUID datasetId = saved.id();

        // The bytes are the point of this event, so it is recorded once the upload has landed
        // and before the bootstrap job — the pipeline that follows is measured, if at all, by
        // whatever it does itself, not by the arrival of the file.
        usage.record(caller, UsageKind.UPLOAD, System.currentTimeMillis() - started, null, sizeBytes);

        Job job = jobService.submit(
                tenant,
                projectId,
                "dataset:bootstrap",
                Map.of("datasetId", datasetId.toString()),
                caller.userId(),
                progress -> runBootstrapPipeline(tenant, caller.userId(), datasetId, originalFilename, progress),
                () -> failIfStillPending(tenant, datasetId));

        return new DatasetRegistration(datasetRepository.findById(tenant, datasetId).orElse(saved), job.id());
    }

    /**
     * The bootstrap stage shared by the upload and import registration paths: run the
     * bootstrapping operator, write the READY/FAILED safety net, then trigger the
     * best-effort auto-profiling. Runs on a job worker thread.
     *
     * @param filenameHint the originally uploaded file's name, when known (F14) — null
     *                     for callers with no file of their own (e.g. table import).
     */
    private Map<String, String> runBootstrapPipeline(TenantContext tenant, UUID actor, UUID datasetId,
                                                     String filenameHint,
                                                     edu.upc.dtak.aran.core.operator.ProgressReporter progress) {
        return runBootstrapPipeline(tenant, actor, datasetId, filenameHint, false, progress);
    }

    /**
     * As above; {@code force} applies a schema the drift gate would withhold — the decision a
     * person made when they applied a held version anyway ({@link DatasetVersionService}).
     */
    Map<String, String> runBootstrapPipeline(TenantContext tenant, UUID actor, UUID datasetId,
                                             @Nullable String filenameHint, boolean force,
                                             edu.upc.dtak.aran.core.operator.ProgressReporter progress) {
        return runBootstrapPipeline(tenant, actor, datasetId, filenameHint, force, () -> { }, () -> { }, progress);
    }

    /**
     * As above, telling {@code onOperatorFailed} when — and only when — the bootstrapping operator
     * itself failed, so the source graph was not rewritten. A caller that attached new bytes before
     * the bootstrap puts the previous ones back there ({@link DatasetVersionService}); it must not
     * do so on a failure AFTER the operator wrote the graph (marking READY, re-seeding wrappers),
     * or the old bytes would serve under the new graph — the window REFRESH_DRIFT-1 closed. Runs
     * after the FAILED write, so the caller's restored status is the one that stays.
     *
     * <p>{@code onOperatorApplied} runs the moment the operator has written the new graph — before
     * this pipeline's own READY write and the post-write steps, any of which may still fail the
     * job. What the attached bytes being live settles is settled there: a held version applied, or
     * superseded, is released even when the wrapper re-seed then throws (C3 review) — otherwise it
     * stayed on a dataset whose graph already described other bytes. Runs before the READY write so
     * the status reflects the release.
     */
    Map<String, String> runBootstrapPipeline(TenantContext tenant, UUID actor, UUID datasetId,
                                             @Nullable String filenameHint, boolean force,
                                             Runnable onOperatorFailed,
                                             Runnable onOperatorApplied,
                                             edu.upc.dtak.aran.core.operator.ProgressReporter progress) {
        Map<String, String> bootstrapParams = new java.util.HashMap<>();
        bootstrapParams.put("datasetId", datasetId.toString());
        if (filenameHint != null && !filenameHint.isBlank()) {
            bootstrapParams.put("filenameHint", filenameHint);
        }
        if (force) {
            bootstrapParams.put("force", "true");
        }
        OperatorRequest req = new OperatorRequest(
                tenant.value(),
                actor,
                "bootstrap",
                bootstrapParams);
        OperatorResult result;
        try {
            result = orchestrator.execute("bootstrapping", req, progress);
        } catch (RuntimeException e) {
            markFailedThen(tenant, datasetId, onOperatorFailed);
            throw e;
        }
        if (!result.success()) {
            log.warn("Auto-bootstrap failed for dataset {}: {}", datasetId, result.errorMessage());
            markFailedThen(tenant, datasetId, onOperatorFailed);
            throw new JobFailureException(
                    result.errorCodeOr("BOOTSTRAP_FAILED"),
                    result.errorMessageOr("bootstrapping reported failure"));
        }

        // The operator succeeded but withheld the new schema because applying it would break
        // mappings compiled into the active schema. Nothing failed and nothing needs retrying —
        // a human has to decide — so the job completes and the dataset says DRIFTED.
        //
        // Forcing READY here would be actively wrong twice over: it would claim the dataset is
        // serving a schema it is not, and it would send auto-profiling off to profile a snapshot
        // whose columns never made it into the graph, silently poisoning the CBO's statistics.
        if ("false".equals(result.data().get(BootstrapResultKeys.APPLIED))) {
            log.info("Bootstrap of dataset {} withheld by schema drift: {}",
                    datasetId, result.data().get(BootstrapResultKeys.DRIFT_SUMMARY));
            updateBootstrapStatus(tenant, datasetId, DatasetStatus.DRIFTED);
            progress.stage("blocked by schema drift");
            return result.data();
        }

        onOperatorApplied.run();
        updateBootstrapStatus(tenant, datasetId, DatasetStatus.READY);

        // V47: the graph now carries this dataset's freshly generated per-class wrapper SQL. Any
        // enrolled source row whose stored wrapper nobody has edited is a copy of the PREVIOUS
        // generation of exactly that string, and the next compile would push it back over this
        // one (SchemaIntegrationOperator.applyWrapperOverrides) — which, after a refresh that
        // renamed or dropped a column, is what left the class answering nothing but a DuckDB
        // binder error. Re-seeding here, right where the new answer exists, is what keeps an
        // untouched wrapper following its source. Edited wrappers are never touched (the gate is
        // inside IntegrationModelRepository.reseedUneditedWrappers); a compile validates those
        // instead. A no-op on first import: nothing is enrolled yet.
        integrationModels.reseedUneditedWrappers(tenant, datasetId);

        // Phase 1b: Synchronous Stats Freshness — Trigger profiling immediately
        // after bootstrap completes so Calcite CBO is always in sync with the lake snapshot.
        OperatorResult profiled = null;
        try {
            Dataset ds = datasetRepository.findById(tenant, datasetId).orElse(null);
            if (ds != null && ds.snapshotId() != null) {
                OperatorRequest profileReq = new OperatorRequest(
                        tenant.value(),
                        actor,
                        "profile",
                        Map.of(
                            "snapshotId", ds.snapshotId().toString(),
                            "datasetId", datasetId.toString(),
                            "varcharOnly", "false"
                        ));
                progress.stage("triggering auto-profiling");
                profiled = orchestrator.execute("profiling", profileReq, progress);
            }
        } catch (Exception e) {
            profiled = OperatorResult.failure("PROFILING_INVOCATION_FAILED",
                    e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
        }

        // The job's last visible stage is "done" whatever became of the
        // best-effort profiling (freyja may be absent) — the job did succeed.
        progress.stage("done");
        if (profiled == null || profiled.success()) {
            return result.data();
        }
        // The profiling operator reports failure as a result, not an exception. Dropping it left a
        // READY dataset, a SUCCEEDED job and an empty Profile tab with nothing anywhere saying why:
        // join discovery found nothing and the planner fell back to guesses. The job stays
        // SUCCEEDED, since the dataset is usable, and its result carries the reason the web client
        // shows on the Profile tab and in the jobs drawer.
        String code = profiled.errorCodeOr("PROFILING_FAILED");
        String reason = publicReason(profiled.errorMessageOr("the profiling service gave no reason"));
        log.warn("Profiling did not run for dataset {} after its bootstrap succeeded: {} {}",
                datasetId, code, reason);
        Map<String, String> withProfiling = new java.util.LinkedHashMap<>(result.data());
        withProfiling.put(PROFILING, PROFILING_FAILED);
        withProfiling.put(PROFILING_ERROR_CODE, code);
        withProfiling.put(PROFILING_ERROR, reason);
        return withProfiling;
    }

    /**
     * The job-result keys a bootstrap writes when its profiling step did not run, read by the web
     * client (they do not change): {@code profiling=failed}, the operator's error code, and its
     * sentence as {@link #publicReason} leaves it.
     */
    public static final String PROFILING = "profiling";
    public static final String PROFILING_FAILED = "failed";
    public static final String PROFILING_ERROR_CODE = "profilingErrorCode";
    public static final String PROFILING_ERROR = "profilingError";

    /** The code of an import whose copy from the source failed, with the extractor's sentence. */
    public static final String IMPORT_FAILED = "IMPORT_FAILED";

    private static final java.util.regex.Pattern ADDRESS =
            java.util.regex.Pattern.compile("(?i)\\b[a-z][a-z0-9+.-]*://\\S+");
    /** A libpq-style {@code host='…'} setting, as a federated scan's refusal quotes it. */
    private static final java.util.regex.Pattern HOST_SETTING =
            java.util.regex.Pattern.compile("(?i)\\bhost\\s*=\\s*('[^']*'|\"[^\"]*\"|[^\\s\"']+)");
    /**
     * A {@code name:port} pair, as the JDK writes a refused connection; the name must hold a letter
     * or a dot, so a time such as {@code 10:00} is left alone.
     */
    private static final java.util.regex.Pattern NAME_PORT = java.util.regex.Pattern.compile(
            "\\b(?=[A-Za-z0-9._/-]*[A-Za-z.])[A-Za-z0-9][A-Za-z0-9._/-]*:\\d{1,5}\\b");

    /**
     * An operator's failure sentence as every member of the organization may read it in a job
     * result: credentials masked, and any address — a URL, a {@code host=} setting, a
     * {@code name:port} pair — replaced, since where a service runs is the deployment's business,
     * not the reader's.
     */
    static String publicReason(String message) {
        String scrubbed = ADDRESS.matcher(Credentials.scrub(message)).replaceAll("<address>");
        scrubbed = HOST_SETTING.matcher(scrubbed).replaceAll("host=<address>");
        return NAME_PORT.matcher(scrubbed).replaceAll("<address>");
    }

    /**
     * Register a dataset whose data is imported from a table in a relational repository: the table
     * is copied into the lake as parquet, then the regular bootstrap pipeline runs. Complementary
     * to live federation — federated repositories pass queries through at query time; the import
     * path copies.
     *
     * <p>The dataset row is persisted {@code PENDING} immediately; the copy and the bootstrap run
     * inside one aran job whose id comes back with the registration. <b>Nothing expensive happens
     * on the request thread</b> — an extract of a large table would otherwise look to the user
     * like a hung request rather than a running job.
     */
    public DatasetRegistration registerDatasetFromRepositoryTable(AuthenticatedUser caller, UUID projectId,
                                                                  UUID repositoryId, String tableName) {
        RelationalDatabaseRepository relational =
                requireImportableTable(caller, projectId, repositoryId, tableName);

        Dataset dataset = new Dataset(
                UUID.randomUUID(),
                repositoryId,
                tableName,
                // displayName, not the engine id: this is shown to a user, and "POSTGRESQL" is the
                // registry key rather than the name of the product.
                "Imported from " + RelationalEngines.defaults().find(relational.engine())
                        .map(RelationalEngine::displayName).orElse(relational.engine())
                        + " table " + tableName,
                null, List.of(), null, DatasetStatus.PENDING);
        // Refreshable, manual by default: a schedule nobody chose is a surprising thing to start
        // running against someone else's production database.
        return submitImport(caller, projectId, dataset, "tableName", true, filenameHintFor(tableName),
                datasetId -> progress -> materializeTable(caller, datasetId, relational, tableName, progress),
                // Relational-dataset enrolment (Task 5): the table is now a known Aran dataset, so
                // its repository's catalog is worth harvesting. Inside the job, not on the request
                // thread — this method's own contract above ("nothing expensive on the request
                // thread") applies to a live JDBC catalog read exactly as it does to the extract.
                () -> harvestCatalog(caller.tenantId(), relational));
    }

    /**
     * The import every register-from-source path makes: persist the dataset {@code PENDING},
     * record its upstream when its kind can be refreshed, then — inside one {@code dataset:import}
     * job whose id comes back with the registration — copy it, attach the copy and bootstrap it.
     *
     * <p>The dataset is named after its source (the table, stream, table identifier or object
     * key), so its name is also the job's {@code sourceParamKey} parameter and what a refresh
     * re-reads. A copy that fails marks the dataset {@code FAILED} before the job fails, since
     * no bootstrap will run to write a status; {@code afterBootstrap} runs only once the bootstrap
     * pipeline has returned.
     *
     * @param refreshable    whether to record a manual {@link DatasetRefresh} for the upstream;
     *                       false for a kind refresh is not wired for
     * @param copy           the kind's copy into the lake, given the saved dataset's id
     */
    private DatasetRegistration submitImport(AuthenticatedUser caller, UUID projectId, Dataset pending,
                                             String sourceParamKey, boolean refreshable, String filenameHint,
                                             java.util.function.Function<UUID, Rematerialize> copy,
                                             Runnable afterBootstrap) {
        UUID repositoryId = pending.repositoryId();
        String source = pending.name();
        TenantContext tenant = caller.tenant();
        Dataset saved = datasetRepository.save(tenant, pending);
        UUID datasetId = saved.id();

        if (refreshable) {
            datasetRefreshRepository.ifPresent(refreshes -> refreshes.save(tenant,
                    DatasetRefresh.manual(datasetId, caller.tenantId(), repositoryId, projectId,
                            caller.userId(), source)));
        }

        Rematerialize copyThis = copy.apply(datasetId);
        // A new dataset, so the claim is free; holding it keeps a refresh asked for before the
        // first copy lands from attaching a second one under it.
        claimCopy(tenant, datasetId, CopyWork.IMPORT, "Nothing was started.");
        Job job = submitHoldingClaim(
                tenant,
                projectId,
                "dataset:import",
                Map.of("datasetId", datasetId.toString(), sourceParamKey, source),
                caller.userId(),
                datasetId,
                progress -> {
                    String snapshotId;
                    try {
                        snapshotId = copyThis.run(progress);
                        // A copy that comes back after its job was ended is not attached.
                        progress.requireLive();
                    } catch (RuntimeException e) {
                        updateBootstrapStatus(tenant, datasetId, DatasetStatus.FAILED);
                        throw e;
                    }
                    attachSnapshot(tenant, datasetId, snapshotId);
                    Map<String, String> result = runBootstrapPipeline(
                            tenant, caller.userId(), datasetId, filenameHint, progress);
                    afterBootstrap.run();
                    return result;
                },
                () -> failIfStillPending(tenant, datasetId));

        return new DatasetRegistration(datasetRepository.findById(tenant, datasetId).orElse(saved), job.id());
    }

    /**
     * Register a dataset from one stream of a Singer tap (T6): the tap runs, its records land in
     * the lake as parquet, then the regular bootstrap pipeline runs over that snapshot.
     *
     * <p>The same {@link #submitImport} as every other import, with the same upload tail
     * ({@link #uploadExtract}). Only the acquisition differs, which is the whole point of the
     * {@link SingerTapExtractor} port: a tap is the one source kind Aran reaches by running a
     * program rather than by speaking a protocol.
     */
    public DatasetRegistration registerDatasetFromSingerStream(AuthenticatedUser caller,
            UUID projectId, UUID repositoryId, String stream) {
        SingerTapRepository tap = requireImportableStream(caller, projectId, repositoryId, stream);

        Dataset dataset = new Dataset(
                UUID.randomUUID(), repositoryId, stream,
                "Pulled by the " + tap.tapId() + " tap, stream " + stream,
                null, List.of(), null, DatasetStatus.PENDING);
        // Refreshable, manual by default like a table import: a tap calls someone else's API,
        // often against a rate limit, and a schedule nobody chose is a surprising thing to start
        // doing to it.
        return submitImport(caller, projectId, dataset, "stream", true, filenameHintFor(stream),
                datasetId -> progress -> materializeStream(caller, datasetId, tap, stream, progress),
                () -> { });
    }

    /**
     * Register a dataset copied from one table of an Iceberg REST catalog (Gap 2): the table's
     * current snapshot is read via DuckDB's {@code iceberg} extension, its rows land in the lake as
     * parquet, then the regular bootstrap pipeline runs over that snapshot. The MATERIALIZED
     * counterpart to federated Iceberg — federated re-reads the table's live metadata at query
     * time, this takes a durable copy — through the same {@link #submitImport} and upload tail as
     * every other import.
     */
    public DatasetRegistration registerDatasetFromIcebergTable(AuthenticatedUser caller,
            UUID projectId, UUID repositoryId, String tableIdentifier) {
        IcebergRestRepository catalog =
                requireImportableIcebergTable(caller, projectId, repositoryId, tableIdentifier);

        Dataset dataset = new Dataset(
                UUID.randomUUID(), repositoryId, tableIdentifier,
                "Copied from Iceberg table " + tableIdentifier,
                null, List.of(), null, DatasetStatus.PENDING);
        // Refreshable, manual by default like a table import: re-reading someone's lakehouse on a
        // schedule nobody chose is a surprising thing to start doing to it.
        return submitImport(caller, projectId, dataset, "tableIdentifier", true,
                filenameHintFor(tableIdentifier),
                datasetId -> progress -> materializeIcebergTable(
                        caller, datasetId, catalog, tableIdentifier, progress),
                () -> { });
    }

    /**
     * Check that this repository is an Iceberg catalog Aran can copy from and that it really offers
     * this table — the same re-read-the-source membership check every import path makes, because
     * the identifier ends up located through the catalog and must be a member of what it offers,
     * never free-form input.
     */
    private IcebergRestRepository requireImportableIcebergTable(
            AuthenticatedUser caller, UUID projectId, UUID repositoryId, String tableIdentifier) {
        DataRepository repo = repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        if (!(repo instanceof IcebergRestRepository catalog)) {
            throw new UnsupportedImportSourceException(
                    "Iceberg table import is only available for Iceberg REST catalog repositories. "
                    + "Use table import for relational sources or file upload for other kinds.");
        }
        requireIcebergExtractor();
        if (tableIdentifier == null || tableIdentifier.isBlank()) {
            throw new IllegalArgumentException("tableIdentifier must not be blank");
        }
        List<String> available = repositoryService.listAvailableDatasets(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        if (!available.contains(tableIdentifier)) {
            throw new IllegalArgumentException(
                    "Table '" + tableIdentifier + "' is not offered by this catalog (scan returned "
                    + available.size() + " table(s))");
        }
        return catalog;
    }

    /**
     * Copy one Iceberg table's current contents into the lake and return the new snapshot id.
     *
     * <p>Deliberately identical in shape to {@link #materializeObject}: the extractor produces
     * parquet bytes, and {@link #uploadExtract} checks the licence ceiling against the bytes
     * actually produced and uploads them. Runs on a job worker thread.
     */
    private String materializeIcebergTable(AuthenticatedUser caller, UUID datasetId,
            IcebergRestRepository catalog, String tableIdentifier,
            edu.upc.dtak.aran.core.operator.ProgressReporter progress) {
        IcebergTableExtractor extractor = requireIcebergExtractor();
        progress.stage("copying " + tableIdentifier + " via iceberg_scan");
        long started = System.currentTimeMillis();

        ParquetExtract extracted = extract(() -> extractor.extract(catalog, tableIdentifier, MAX_EXTRACT_BYTES));

        progress.stage("uploading copy");
        return uploadExtract(caller, datasetId, extracted.parquet(), started);
    }

    /**
     * Check that this repository is a tap Aran can run and that it really offers this stream.
     *
     * <p>The membership check is the relational path's, for the relational path's reason: what a
     * caller names must be a member of what the source actually offers, re-read now rather than
     * trusted from the row. A tap's stream list can change between an import and a refresh exactly
     * as a database's table list can — an API version bumps, a scope is revoked — and the string
     * ends up in the tap's own {@code --config}-driven selection, so it is not free-form input.
     */
    private SingerTapRepository requireImportableStream(
            AuthenticatedUser caller, UUID projectId, UUID repositoryId, String stream) {

        DataRepository repo = repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        if (!(repo instanceof SingerTapRepository tap)) {
            throw new UnsupportedImportSourceException(
                    "Stream import is only available for Singer tap repositories. Use table import "
                    + "for relational sources or file upload for other kinds.");
        }
        requireTapExtractor();
        if (stream == null || stream.isBlank()) {
            throw new IllegalArgumentException("stream must not be blank");
        }
        List<String> available = repositoryService.listAvailableDatasets(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        if (!available.contains(stream)) {
            throw new IllegalArgumentException(
                    "Stream '" + stream + "' is not offered by this tap (discovery returned "
                    + available.size() + " stream(s))");
        }
        return tap;
    }

    /**
     * Run one stream and put its records in the lake, returning the new snapshot id.
     *
     * <p>Deliberately identical in shape to {@link #materializeByJdbcExtract} and
     * {@link #materializeObject}: the extractor produces parquet bytes, and {@link #uploadExtract}
     * checks the licence ceiling against the bytes actually produced and uploads them. Runs on a
     * job worker thread — a tap paginating a SaaS API is minutes of work, not milliseconds.
     */
    private String materializeStream(AuthenticatedUser caller, UUID datasetId,
            SingerTapRepository tap, String stream,
            edu.upc.dtak.aran.core.operator.ProgressReporter progress) {
        SingerTapExtractor extractor = requireTapExtractor();
        progress.stage("running the " + tap.tapId() + " tap for stream " + stream);
        long started = System.currentTimeMillis();

        ParquetExtract extracted = extract(() -> extractor.extract(tap, stream, MAX_EXTRACT_BYTES));

        progress.stage("uploading records");
        return uploadExtract(caller, datasetId, extracted.parquet(), started);
    }

    /**
     * Check that this repository, engine and table can actually be imported, and return the
     * repository typed.
     *
     * <p>Shared by registration and by refresh, and the membership check is the reason: a table can
     * be dropped or renamed between the two. Trusting the {@code source_table} recorded at import
     * would mean a refresh interpolating a name the source no longer has — the same string reaching
     * SQL that the check exists to prevent.
     */
    private RelationalDatabaseRepository requireImportableTable(
            AuthenticatedUser caller, UUID projectId, UUID repositoryId, String tableName) {

        edu.upc.dtak.aran.core.domain.DataRepository repo =
                repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        RelationalEngine.BulkExtract mechanism = repo instanceof RelationalDatabaseRepository r0
                ? RelationalEngines.defaults().find(r0.engine())
                        .map(RelationalEngine::bulkExtract)
                        .orElse(RelationalEngine.BulkExtract.NONE)
                : RelationalEngine.BulkExtract.NONE;
        if (!(repo instanceof RelationalDatabaseRepository relational) || !mechanism.isImplemented()) {
            throw new UnsupportedImportSourceException(
                    "Table import is not available for this repository\'s engine. "
                    + "Use file upload for other sources, or a federated repository for live passthrough.");
        }
        if (mechanism == RelationalEngine.BulkExtract.JDBC_GENERIC) {
            requireTableExtractor(relational.engine());
        }

        // SQL-injection guard: the table name must be an exact member of what the
        // repository actually exposes — we never interpolate free-form input into SQL.
        List<String> available = repositoryService.listAvailableDatasets(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        if (!available.contains(tableName)) {
            throw new IllegalArgumentException(
                    "Table \'" + tableName + "\' is not visible in this repository (scan returned "
                    + available.size() + " tables)");
        }
        return relational;
    }

    /**
     * Copy a table\'s current contents into the lake and return the new snapshot id.
     *
     * <p>The single place a materialized copy is produced, used by the first import and by every
     * refresh after it. Keeping them one method is the point: a refresh that produced its snapshot
     * differently from the import would drift in type handling, size limits and usage accounting,
     * and the divergence would only show up as a schema change on a dataset nobody edited.
     *
     * <p>Which mechanism runs comes from {@link RelationalEngine#bulkExtract()}. {@code LAKE_NATIVE}
     * is preferred where it exists — the lake pulls the table itself with a hand-written type map,
     * which beats inferring from {@code ResultSetMetaData}. {@code JDBC_GENERIC} is the fallback
     * that makes every other engine work at all.
     *
     * <p>Runs on a job worker thread, never on a request thread.
     */
    private String materializeTable(AuthenticatedUser caller, UUID datasetId,
                                    RelationalDatabaseRepository relational, String tableName,
                                    edu.upc.dtak.aran.core.operator.ProgressReporter progress) {

        RelationalEngine.BulkExtract mechanism = RelationalEngines.defaults().find(relational.engine())
                .map(RelationalEngine::bulkExtract)
                .orElse(RelationalEngine.BulkExtract.NONE);

        return mechanism == RelationalEngine.BulkExtract.JDBC_GENERIC
                ? materializeByJdbcExtract(caller, datasetId, relational, tableName, progress)
                : materializeByLakeImport(caller, datasetId, relational, tableName, progress);
    }

    /** The lake pulls the table itself (PostgreSQL today) and hands back a snapshot id. */
    private String materializeByLakeImport(AuthenticatedUser caller, UUID datasetId,
                                           RelationalDatabaseRepository relational, String tableName,
                                           edu.upc.dtak.aran.core.operator.ProgressReporter progress) {
        progress.stage("starting lake import");
        UUID tenantUuid = caller.tenantId();
        String connectionString = repositoryService.buildPostgresConnectionUri(relational);
        // Qualified with the repository's schema (S2-7). The lake runs this text verbatim — it
        // screens the leading keyword and nothing else — and the connection URI carries no
        // search_path, so an unqualified name resolves against the server's default. That is the
        // wrong relation whenever the schema is set and a same-named table exists elsewhere, and
        // no relation at all when it does not.
        RelationalEngine engine = RelationalEngines.defaults().find(relational.engine())
                .orElseThrow(() -> new UnsupportedImportSourceException(
                        "no engine registered for '" + relational.engine() + "'"));
        String importQuery = "SELECT * FROM " + engine.qualify(relational.schema(), tableName);

        String lakeJobId = lakeClient.startImport(tenantUuid, datasetId, connectionString, importQuery);
        // Surfaced on the job row: the lake job id is otherwise a local variable, and without it
        // nobody can correlate a failed Aran import with the lake's own row (S16-3/JOBS_EVENTS-12).
        progress.stage("lake import " + lakeJobId + " running");
        LakeClient.LakeJob lakeJob = awaitLakeJob(tenantUuid, lakeJobId);
        if (!"SUCCEEDED".equals(lakeJob.status())) {
            throw new JobFailureException("LAKE_IMPORT_FAILED",
                    lakeJob.errorMessage() != null
                            ? lakeJob.errorMessage()
                            : "lake import job " + lakeJobId + " failed");
        }
        Object snapshotId = lakeJob.result().get("snapshot_id");
        if (snapshotId == null) {
            throw new JobFailureException("LAKE_IMPORT_FAILED",
                    "lake import job " + lakeJobId + " succeeded but returned no snapshot_id");
        }
        return snapshotId.toString();
    }

    /**
     * Wait for a lake job to reach a terminal state — but not forever, and not at the mercy of one
     * bad HTTP call.
     *
     * <p>Two hazards, opposite in kind, and neither was handled (S16-3). Without a deadline this
     * loop waited indefinitely on a lake job that never finished, holding a job row RUNNING that
     * nothing could end. And since {@code HttpLakeClient} throws on any non-200 or IO error, a
     * single blip on the loopback call failed a Java import whose lake job went on to succeed and
     * register a snapshot nothing ever attached — a FAILED dataset beside real bytes.
     *
     * <p>Timing out does not cancel the lake's work (there is no cancel endpoint); the message says
     * as much, so the operator knows to look on the lake side rather than assume nothing happened.
     */
    private LakeClient.LakeJob awaitLakeJob(UUID tenantUuid, String lakeJobId) {
        Instant startedAt = Instant.now();
        Instant deadline = startedAt.plus(lakeImportTimeout);
        int consecutiveFailures = 0;

        while (true) {
            try {
                LakeClient.LakeJob lakeJob = lakeClient.getLakeJob(tenantUuid, lakeJobId);
                consecutiveFailures = 0;
                if (lakeJob.isTerminal()) {
                    return lakeJob;
                }
            } catch (RuntimeException ex) {
                if (++consecutiveFailures > MAX_CONSECUTIVE_POLL_FAILURES) {
                    throw new JobFailureException("LAKE_POLL_FAILED",
                            "could not reach the lake to poll import job " + lakeJobId + " after "
                                    + consecutiveFailures + " attempts in a row (" + ex.getMessage()
                                    + "); the import itself may have completed");
                }
                log.warn("Polling lake import job {} failed ({} in a row, tolerating {})",
                        lakeJobId, consecutiveFailures, MAX_CONSECUTIVE_POLL_FAILURES, ex);
            }

            Instant now = Instant.now();
            if (!now.isBefore(deadline)) {
                throw new JobFailureException("LAKE_IMPORT_TIMEOUT",
                        "lake import job " + lakeJobId + " did not finish within " + lakeImportTimeout
                                + " (waited " + Duration.between(startedAt, now) + "); it may still be"
                                + " running in the lake — raise aran.lake.import-timeout if this table"
                                + " is legitimately this slow");
            }

            try {
                Thread.sleep(lakePollInterval);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new JobFailureException("LAKE_IMPORT_INTERRUPTED",
                        "waiting on lake import job " + lakeJobId + " was interrupted");
            }
        }
    }

    /**
     * Runs an extractor's copy, keeping the sentence of a failure it reports on purpose.
     *
     * <p>The extractors report what went wrong at the source — a tap's exit status, a driver's
     * refusal, a bucket the credentials cannot bind — as {@link IllegalStateException}, and a
     * dataset has no error of its own: the job row is the one place the person reads why. Left
     * as it is, the job would carry the generic server sentence, and nobody could tell that the
     * tap's settings or the account's permissions are what to fix. Addresses and credentials are
     * removed from the sentence as from a profiling failure's reason, since every member of the
     * project reads the job.
     */
    private static ParquetExtract extract(java.util.function.Supplier<ParquetExtract> copy) {
        try {
            return copy.get();
        } catch (IllegalStateException | edu.upc.dtak.aran.core.source.SingerTapCatalog.TapNotAllowedException e) {
            String message = e.getMessage();
            if (message == null || message.isBlank()) {
                throw e;
            }
            log.warn("Copying a dataset from its source failed", e);
            throw new JobFailureException(IMPORT_FAILED, publicReason(message));
        }
    }

    /** Aran reads the table over JDBC, writes parquet, and uploads it like any other file. */
    private String materializeByJdbcExtract(AuthenticatedUser caller, UUID datasetId,
                                            RelationalDatabaseRepository relational, String tableName,
                                            edu.upc.dtak.aran.core.operator.ProgressReporter progress) {
        TableExtractor extractor = requireTableExtractor(relational.engine());
        progress.stage("extracting " + tableName + " over JDBC");
        long started = System.currentTimeMillis();

        ParquetExtract extracted;
        try {
            extracted = extract(() -> extractor.extract(relational, tableName, MAX_EXTRACT_BYTES));
        } catch (UnsupportedOperationException e) {
            // The engine declared a mechanism this build cannot perform. That is a wiring mistake
            // rather than a user\'s, so it must not read as "your database is unsupported".
            throw new IllegalStateException(
                    "engine " + relational.engine() + " declares a bulk extract this build cannot "
                    + "run: " + e.getMessage(), e);
        }

        progress.stage("uploading extract");
        return uploadExtract(caller, datasetId, extracted.parquet(), started);
    }

    /**
     * The tail every extract shares: the licence ceiling an uploaded file gets, the upload, and
     * one usage record timed from {@code started} — the extract included.
     *
     * <p>The ceiling is checked after the extract rather than before because the source's size
     * (a table on disk, an object, a stream) is not the parquet's size, and guessing would either
     * refuse imports that fit or admit ones that do not.
     */
    private String uploadExtract(AuthenticatedUser caller, UUID datasetId, byte[] parquet, long started) {
        long sizeBytes = parquet.length;
        licenses.requireWithinStorageLimit(caller, sizeBytes);
        String snapshotId = LakeUploads.upload(
                lakeClient, caller.tenantId(), datasetId, parquet, LakeUploads.PARQUET_CONTENT_TYPE);
        usage.record(caller, UsageKind.UPLOAD, System.currentTimeMillis() - started, null, sizeBytes);
        return snapshotId;
    }

    // The extractors are runtimeOnly operator beans, so a build can genuinely lack one. Each is
    // checked when the import is requested and again where it is used, with one message each.

    private TableExtractor requireTableExtractor(String engine) {
        TableExtractor extractor = tableExtractor;
        if (extractor == null) {
            throw new UnsupportedImportSourceException(
                    "This build has no JDBC extract available, so " + engine
                    + " tables cannot be imported. Use file upload instead.");
        }
        return extractor;
    }

    private ObjectStorageExtractor requireObjectExtractor() {
        ObjectStorageExtractor extractor = objectStorageExtractor;
        if (extractor == null) {
            throw new UnsupportedImportSourceException(
                    "This build has no object-storage extractor available, so objects cannot be "
                    + "copied into the lake. Use file upload instead.");
        }
        return extractor;
    }

    private SingerTapExtractor requireTapExtractor() {
        SingerTapExtractor extractor = singerTapExtractor;
        if (extractor == null) {
            throw new UnsupportedImportSourceException(
                    "This build cannot run Singer taps, so a stream cannot be imported. Use file "
                    + "upload instead.");
        }
        return extractor;
    }

    private IcebergTableExtractor requireIcebergExtractor() {
        IcebergTableExtractor extractor = icebergExtractor;
        if (extractor == null) {
            throw new UnsupportedImportSourceException(
                    "This build has no Iceberg extractor available, so tables cannot be copied "
                    + "into the lake. Use file upload instead.");
        }
        return extractor;
    }

    /**
     * Register a dataset whose data is copied from one object in an object store: the object is read
     * live over {@code httpfs}, copied into the lake as parquet, then the regular bootstrap pipeline
     * runs over that snapshot. The MATERIALIZED counterpart to federated object storage — federated
     * reads the {@code s3://} object at query time, this takes a durable copy — through the same
     * {@link #submitImport} and upload tail ({@link #uploadExtract}) as every other import, except
     * that it records no upstream: refresh is not wired for this kind.
     *
     * @param objectKey the object's key within the repository's bucket — the specific object to copy
     * @param format    the object's format ({@code PARQUET}/{@code CSV}/…); blank degrades to PARQUET
     */
    public DatasetRegistration registerDatasetFromObjectStorage(AuthenticatedUser caller,
            UUID projectId, UUID repositoryId, String objectKey, String format) {
        ObjectStorageRepository objectStore =
                requireImportableObject(caller, projectId, repositoryId, objectKey);

        Dataset dataset = new Dataset(
                UUID.randomUUID(), repositoryId, objectKey,
                "Copied from " + objectStore.provider() + " object " + objectKey,
                null, List.of(), null, DatasetStatus.PENDING);
        return submitImport(caller, projectId, dataset, "objectKey", false, filenameHintForObject(objectKey),
                datasetId -> progress -> materializeObject(
                        caller, datasetId, objectStore, objectKey, format, progress),
                () -> { });
    }

    /**
     * Check that this repository is an object store Aran can copy from, and return it typed.
     *
     * <p>The extractor must be present: the operator modules are {@code runtimeOnly}, so a
     * build can genuinely lack it, and NPEing there would read as a bug rather than a wiring state.
     */
    private ObjectStorageRepository requireImportableObject(
            AuthenticatedUser caller, UUID projectId, UUID repositoryId, String objectKey) {
        DataRepository repo = repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        if (!(repo instanceof ObjectStorageRepository objectStore)) {
            throw new UnsupportedImportSourceException(
                    "Object copy is only available for object-storage repositories. Use table import "
                    + "for relational sources or file upload for other kinds.");
        }
        requireObjectExtractor();
        if (objectKey == null || objectKey.isBlank()) {
            throw new IllegalArgumentException("objectKey must not be blank");
        }
        return objectStore;
    }

    /**
     * Copy one object's current contents into the lake and return the new snapshot id.
     *
     * <p>Deliberately identical in shape to {@link #materializeByJdbcExtract}: the extractor produces
     * parquet bytes, and {@link #uploadExtract} checks the licence ceiling against the bytes
     * actually produced and uploads them. Only the extractor differs — one reads a table over
     * JDBC, the other an object over httpfs — which is the whole point of the
     * {@link ObjectStorageExtractor} port. Runs on a job worker thread.
     */
    private String materializeObject(AuthenticatedUser caller, UUID datasetId,
            ObjectStorageRepository objectStore, String objectKey, String format,
            edu.upc.dtak.aran.core.operator.ProgressReporter progress) {
        ObjectStorageExtractor extractor = requireObjectExtractor();
        progress.stage("copying " + objectKey + " over httpfs");
        long started = System.currentTimeMillis();

        ParquetExtract extracted = extract(() -> extractor.extract(objectStore, objectKey, format, MAX_EXTRACT_BYTES));

        progress.stage("uploading copy");
        return uploadExtract(caller, datasetId, extracted.parquet(), started);
    }

    /**
     * The filename bootstrap-time format detection should read for a copied object (F14).
     *
     * <p>The rule is F14's: the hint names the file that was <em>uploaded</em>. What
     * {@link #materializeObject} uploads is the extractor's parquet under
     * {@link LakeUploads#PARQUET_CONTENT_TYPE} — never the object's own bytes — so the hint is a
     * {@code .parquet} name whatever the key looked like. This used to pass a key containing a dot
     * through unchanged, which described the object read rather than the file produced, and for
     * {@code raw/people.csv} that is not a cosmetic mismatch: detection is N independent boolean
     * claims and refuses two, so {@code CsvConnector} (extension) and {@code ParquetConnector}
     * (content type) both claimed the copy, {@code SourceConnectors.forSource} threw "Ambiguous
     * source", and the dataset went FAILED with the copy already sitting in the lake (S4-9).
     *
     * <p>The key's stem is kept, so the source class is still recognisably {@code people}, and only
     * the <em>last path segment</em> is examined — a dot in a directory ({@code v1.2/people}) is not
     * an extension, and treating it as one left the hint with no extension at all.
     */
    private static String filenameHintForObject(String objectKey) {
        int lastSlash = objectKey.lastIndexOf('/');
        String segment = objectKey.substring(lastSlash + 1);
        int dot = segment.lastIndexOf('.');
        // dot > 0, not >= 0: a leading dot is a hidden file's name, not its extension.
        String stem = dot > 0 ? segment.substring(0, dot) : segment;
        return objectKey.substring(0, lastSlash + 1) + stem + ".parquet";
    }

    /**
     * Claim the dataset for one job that replaces its copy, or refuse: another holds it. The
     * refusal names what holds it and ends with what the refused request left undone.
     */
    void claimCopy(TenantContext tenant, UUID datasetId, CopyWork work, String nothingDone) {
        Claim claim = new Claim(work);
        Claim holder = copyWork.putIfAbsent(datasetId, claim);
        if (holder != null) {
            String name = datasetRepository.findById(tenant, datasetId)
                    .map(Dataset::shownName).orElse(datasetId.toString());
            throw new ConflictException(DatasetVersionService.DATASET_BUSY,
                    holder.work.busy.formatted(name) + " " + nothingDone);
        }
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            // JobService hands a job to the executor only once this transaction commits, so after
            // a rollback no job body runs to release the claim, and it would refuse every later
            // refresh or version of the dataset until a restart.
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCompletion(int status) {
                    if (status != STATUS_COMMITTED) {
                        copyWork.remove(datasetId, claim);
                    }
                }
            });
        }
    }

    void releaseCopy(UUID datasetId) {
        copyWork.remove(datasetId);
    }

    /**
     * Submit a job that holds the dataset's claim from now until its body ends, however it ends.
     * Released here too when the submission itself throws, since no body will run to do it.
     *
     * <p>A job the deadline ended keeps the claim until its body returns: a body stuck in a native
     * call may still come back and write, and a second copy job started under it would meet those
     * writes. {@code onTimeout} is the cleanup the deadline runs on the job's objects meanwhile.
     */
    private Job submitHoldingClaim(TenantContext tenant, UUID projectId, String type,
                                   Map<String, String> parameters, UUID actor, UUID datasetId,
                                   JobService.JobTask body, Runnable onTimeout) {
        try {
            return jobService.submit(tenant, projectId, type, parameters, actor, progress -> {
                try {
                    return body.run(progress);
                } finally {
                    releaseCopy(datasetId);
                }
            }, onTimeout);
        } catch (RuntimeException e) {
            releaseCopy(datasetId);
            throw e;
        }
    }

    /**
     * Put the copy that served before an attempt back, with the status it is to have now. Nothing
     * to do for a dataset that had no copy before: it keeps the new one.
     */
    void restoreCopy(TenantContext tenant, @Nullable Dataset before, @Nullable Instant takenBefore,
                     DatasetStatus status) {
        if (before == null || before.snapshotId() == null) {
            return;
        }
        log.warn("The new copy of dataset {} was not applied; restoring snapshot {}",
                before.id(), before.snapshotId());
        reattach(tenant, before.id(), before.snapshotId(), takenBefore);
        updateBootstrapStatus(tenant, before.id(), status);
    }

    /** When the dataset's current copy was taken, read before a new one replaces it; null if unknown. */
    @Nullable Instant copyTakenAt(TenantContext tenant, UUID datasetId) {
        return datasetRepository.snapshotTimes(tenant, List.of(datasetId)).get(datasetId);
    }

    /**
     * Attach a previous copy again with the time it was taken: attaching stamps the copy as taken
     * now, and the copy age a product's sources show would then call old bytes fresh.
     */
    private void reattach(TenantContext tenant, UUID datasetId, String snapshotId, @Nullable Instant takenAt) {
        attachSnapshot(tenant, datasetId, snapshotId);
        if (takenAt != null) {
            datasetRepository.restoreSnapshotTime(tenant, datasetId, takenAt);
        }
    }

    /**
     * Point the dataset at a newly produced snapshot.
     *
     * <p>Bootstrap reads the dataset row, so this must land before it runs. It is not the moment
     * queries start seeing the new copy: a query reads the copy the project's ACTIVE schema version
     * pins, which moves only when a rebuild that reads the re-bootstrapped source graph is promoted
     * (a dataset read live, or live with a copy, is served differently). The refresh path keeps the
     * previous snapshot id in hand and calls this a second time when the drift gate withholds the
     * new schema (REFRESH_DRIFT-1): the source graph and the bytes have to be put back together.
     */
    void attachSnapshot(TenantContext tenant, UUID datasetId, String snapshotId) {
        Dataset current = datasetRepository.findById(tenant, datasetId)
                .orElseThrow(() -> new JobFailureException("DATASET_GONE",
                        "dataset " + datasetId + " disappeared during import"));
        datasetRepository.save(tenant, current.withSnapshotId(snapshotId));
    }

    /**
     * The filename bootstrap-time format detection should read (F14).
     *
     * <p>A bare table name has no extension to detect, and every mechanism here produces parquet,
     * so the hint says so. The dataset\'s own name ("orders") is useless for this and is what the
     * detector would otherwise fall back to.
     */
    private static String filenameHintFor(String tableName) {
        return tableName + ".parquet";
    }

    /**
     * Re-copy a materialized dataset from its upstream, inside a job.
     *
     * <p>Everything after the copy is deliberately identical to the first import: same snapshot
     * attach, same bootstrap, same auto-profiling, and — Phase 4B Task 5 — the same best-effort
     * catalog harvest. This is the one method both the refresh scheduler ({@code
     * DatasetRefreshService.runDue}) and a manual refresh-now ({@code refreshNow}) call, so wiring
     * the harvest here is what makes "the existing refresh cadence re-harvests" true for both
     * without duplicating the hook in the scheduler itself. A refresh is not a lighter operation
     * than an import — the source schema may have changed, and re-running bootstrap is how that is
     * noticed.
     *
     * <p>One thing is <em>not</em> identical, and it is what noticing costs (REFRESH_DRIFT-1): a
     * first import that the drift gate withholds leaves nothing behind, whereas a refresh has
     * already replaced the copy the active graph was compiled against. So this path alone unwinds
     * that — see {@link #blockedByDrift} — and a bootstrap that fails on the new copy is unwound
     * the same way ({@link #restoreCopy}).
     *
     * <p>T6: which upstream is re-read is decided here and nowhere else. A Singer dataset's upstream
     * is a tap stream rather than a table, and everything after the re-read — the drift
     * compensation, the outcome recording, the stale wrapper verdicts — is identical, so the
     * kinds differ by exactly one lambda rather than by a copy of this method each.
     *
     * @return the submitted job
     */
    public Job refreshDataset(AuthenticatedUser caller, UUID projectId, UUID repositoryId,
                              UUID datasetId, DatasetRefresh refresh) {
        DataRepository repository = repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        if (repository instanceof SingerTapRepository) {
            SingerTapRepository tap = requireImportableStream(
                    caller, projectId, repositoryId, refresh.sourceTable());
            return submitRefresh(caller, projectId, datasetId, refresh,
                    progress -> materializeStream(
                            caller, datasetId, tap, refresh.sourceTable(), progress),
                    // No catalog to harvest: a tap has no information_schema (Phase 4B is
                    // relational-only, by its own honest limits).
                    () -> { });
        }
        if (repository instanceof IcebergRestRepository) {
            IcebergRestRepository catalog = requireImportableIcebergTable(
                    caller, projectId, repositoryId, refresh.sourceTable());
            return submitRefresh(caller, projectId, datasetId, refresh,
                    progress -> materializeIcebergTable(
                            caller, datasetId, catalog, refresh.sourceTable(), progress),
                    // Phase 4B's harvest speaks information_schema; an Iceberg catalog has none.
                    () -> { });
        }
        RelationalDatabaseRepository relational = requireImportableTable(
                caller, projectId, repositoryId, refresh.sourceTable());
        return submitRefresh(caller, projectId, datasetId, refresh,
                progress -> materializeTable(
                        caller, datasetId, relational, refresh.sourceTable(), progress),
                () -> harvestCatalog(caller.tenantId(), relational));
    }

    /**
     * How an import copies its upstream, or a refresh re-reads it. The only thing that differs
     * between source kinds.
     */
    @FunctionalInterface
    private interface Rematerialize {
        /** @return the new snapshot id */
        String run(edu.upc.dtak.aran.core.operator.ProgressReporter progress);
    }

    /**
     * The refresh job body: everything a refresh does once its upstream has been re-read.
     *
     * @param afterSuccess best-effort work that only applies to some source kinds, run last so a
     *                     failure in it cannot undo a refresh that succeeded
     */
    private Job submitRefresh(AuthenticatedUser caller, UUID projectId, UUID datasetId,
                              DatasetRefresh refresh, Rematerialize rematerialize,
                              Runnable afterSuccess) {
        TenantContext tenant = caller.tenant();
        // For the whole job: a second refresh reading this one's new copy as "the previous one"
        // would put the wrong copy back when it fails.
        claimCopy(tenant, datasetId, CopyWork.REFRESH,
                "No refresh was started; try again once it has finished.");
        return submitHoldingClaim(
                tenant,
                projectId,
                "dataset:refresh",
                Map.of("datasetId", datasetId.toString(), "tableName", refresh.sourceTable()),
                caller.userId(),
                datasetId,
                progress -> {
                    // REFRESH_DRIFT-1: read before the copy, because attaching the copy is what
                    // overwrites it. This is the only pointer that can put the dataset back where
                    // the still-active graph expects to find its bytes.
                    Dataset before = datasetRepository.findById(tenant, datasetId).orElse(null);
                    String priorSnapshotId = before == null ? null : before.snapshotId();
                    Instant priorTakenAt = copyTakenAt(tenant, datasetId);
                    DatasetStatus statusBefore = before == null || before.bootstrapStatus() == null
                            ? DatasetStatus.READY : before.bootstrapStatus();
                    String snapshotId;
                    try {
                        snapshotId = rematerialize.run(progress);
                        // A copy that comes back after its job was ended is not attached: the
                        // dataset keeps the copy it has.
                        progress.requireLive();
                    } catch (RuntimeException e) {
                        // The dataset keeps its previous snapshot and stays queryable: a failed
                        // refresh must not take a working dataset down. The failure is recorded on
                        // the refresh row, which is where a user looks for "why is this stale".
                        recordRefreshOutcome(tenant, refresh, e);
                        throw e;
                    }
                    attachSnapshot(tenant, datasetId, snapshotId);
                    Map<String, String> result;
                    try {
                        // An operator that failed on the new bytes left the graph describing the
                        // old ones, so the old copy goes back under it, as a new version's does: a
                        // read placed on the row's copy would otherwise meet bytes no graph describes.
                        result = runBootstrapPipeline(
                                tenant, caller.userId(), datasetId,
                                filenameHintFor(refresh.sourceTable()), false,
                                () -> restoreCopy(tenant, before, priorTakenAt, statusBefore), () -> { }, progress);
                    } catch (RuntimeException e) {
                        // REFRESH_DRIFT-1: same channel as the materialize failure above. Without
                        // this the refresh row stayed silent on a failed bootstrap — the freshness
                        // panel showed the previous success and no error at all.
                        recordRefreshOutcome(tenant, refresh, e);
                        throw e;
                    }
                    if ("false".equals(result.get(BootstrapResultKeys.APPLIED))) {
                        throw blockedByDrift(tenant, datasetId, refresh, priorSnapshotId, priorTakenAt, result);
                    }
                    recordRefreshOutcome(tenant, refresh, null);
                    // T2 (audit WRAPPER_VERIFY-1): the new bytes invalidate any EXPANDED wrapper
                    // verdict computed against the old ones — downgrade now so the badge is
                    // honest, re-earned at the next compile. Best-effort, like the harvest below.
                    try {
                        integrationModels.markWrapperVerdictsStale(tenant, datasetId);
                    } catch (RuntimeException e) {
                        log.warn("Could not mark wrapper verdicts stale for dataset {} after"
                                + " refresh", datasetId, e);
                    }
                    afterSuccess.run();
                    return result;
                },
                () -> recordRefreshOutcome(tenant, refresh, new JobFailureException(JobService.TIMEOUT_CODE,
                        "The refresh ran past the job time limit and was stopped. The dataset keeps its"
                                + " previous copy.")));
    }

    /**
     * REFRESH_DRIFT-1: undo a refresh whose new schema the drift gate refused to apply.
     *
     * <p>The attach has to come before the bootstrap — bootstrap reads the dataset row to find the
     * bytes it is about to describe — so by the time the gate speaks, the row points at the new copy
     * while the graph still describes the old one. Most queries read the copy the ACTIVE version
     * pins, not the row's, but two readers take the row's: a dual-access read the planner forces
     * onto the copy, and the next rebuild, which would compile the old graph's wrappers over the
     * new bytes. That is the wrong-results channel this closes: a dropped column errors, and a
     * redefined one answers differently with nothing saying so. Putting the pointer back is the
     * only thing that restores the pairing,
     * because the graph is deliberately left alone for a human to decide about.
     *
     * <p>The job is failed rather than completed with a "blocked" marker in its result map. The
     * refresh-now caller does not read this job's result — it re-reads the dataset row and the
     * refresh policy — so a marker would be invisible, while {@code lastError} on the refresh row
     * (this method's other half) and the job's own FAILED/errorCode are both surfaced. And a
     * refresh that rolled its own copy back has not succeeded in any sense a user would recognise:
     * the data is exactly as stale as before. This differs from the first-import path on purpose,
     * where a withheld bootstrap really is a clean outcome — nothing was rolled back there, because
     * nothing was serving yet.
     *
     * @param priorSnapshotId the copy the graph was compiled against, or null on a dataset that has
     *                        never had one — nothing to restore, so it keeps the new copy and the
     *                        {@code DRIFTED} status the pipeline already set
     */
    private JobFailureException blockedByDrift(TenantContext tenant, UUID datasetId,
                                               DatasetRefresh refresh,
                                               @Nullable String priorSnapshotId,
                                               @Nullable Instant priorTakenAt,
                                               Map<String, String> bootstrapResult) {
        String summary = bootstrapResult.get(BootstrapResultKeys.DRIFT_SUMMARY);
        // The advice differs with what is attached afterwards. With the previous copy back, a
        // re-bootstrap re-reads that copy and adopts nothing, so the way forward is the
        // alignments and then another refresh. With no previous copy the new one stays attached,
        // and a forced re-bootstrap does adopt it.
        String advice = priorSnapshotId == null
                ? "review the drift report, then re-bootstrap with force to adopt the new schema"
                : "the dataset keeps its previous copy. Repair or reject the alignments that use"
                        + " what changed, then refresh again";
        JobFailureException failure = new JobFailureException(
                "REFRESH_BLOCKED_BY_DRIFT",
                "blocked by schema drift — " + advice
                + (summary == null || summary.isBlank() ? "" : ". " + summary));
        // Recorded before the restore: if the dataset vanished under us, the reason the refresh
        // stopped is still the thing the user needs on the row.
        recordRefreshOutcome(tenant, refresh, failure);
        if (priorSnapshotId == null) {
            log.warn("Refresh of dataset {} was blocked by schema drift and has no previous snapshot "
                    + "to restore; it keeps the new copy and stays DRIFTED", datasetId);
        } else {
            log.warn("Refresh of dataset {} was blocked by schema drift; restoring snapshot {}",
                    datasetId, priorSnapshotId);
            reattach(tenant, datasetId, priorSnapshotId, priorTakenAt);
        }
        return failure;
    }

    private void recordRefreshOutcome(TenantContext tenant, DatasetRefresh refresh,
                                      @Nullable RuntimeException failure) {
        datasetRefreshRepository.ifPresent(refreshes -> refreshes.findByDataset(tenant, refresh.datasetId())
                .ifPresent(current -> refreshes.save(tenant, failure == null
                        ? current.succeeded(java.time.Instant.now())
                        : current.failed(failure.getMessage() == null
                                ? failure.getClass().getSimpleName()
                                : failure.getMessage()))));
    }

    /**
     * A job that timed out before its dataset's first bootstrap finished: FAILED, as at a restart,
     * so the dataset takes a new version or a retry instead of refusing both. A dataset the stuck
     * job had already moved on is left as it is.
     */
    private void failIfStillPending(TenantContext tenant, UUID datasetId) {
        datasetRepository.findById(tenant, datasetId)
                .filter(d -> d.bootstrapStatus() == DatasetStatus.PENDING)
                .ifPresent(d -> datasetRepository.save(tenant, d.withBootstrapStatus(DatasetStatus.FAILED)));
    }

    /** The operator failed: say FAILED, then let the caller restore what it changed beforehand. */
    private void markFailedThen(TenantContext tenant, UUID datasetId, Runnable onOperatorFailed) {
        try {
            updateBootstrapStatus(tenant, datasetId, DatasetStatus.FAILED);
        } finally {
            onOperatorFailed.run();
        }
    }

    /**
     * Force the dataset's bootstrap status, whatever the operator did or did not write.
     *
     * <p>Runs on the job's worker thread, outside the registering request's
     * transaction — by the time it fires, that transaction has committed.
     */
    public void updateBootstrapStatus(TenantContext tenant, UUID datasetId, DatasetStatus status) {
        datasetRepository.findById(tenant, datasetId).ifPresent(current -> {
            if (status == current.bootstrapStatus()) {
                return;
            }
            datasetRepository.save(tenant, current.withBootstrapStatus(status));
        });
    }

    /** {@link #updateDataset}'s refusal code: the dataset is read live, and its name is its table. */
    public static final String LIVE_DATASET_RENAME = "LIVE_DATASET_RENAME";

    /** {@link #updateDataset}'s refusal code: the identifier names the dataset's IRIs (UI-OD8). */
    public static final String DATASET_IDENTIFIER_IMMUTABLE = "DATASET_IDENTIFIER_IMMUTABLE";

    /**
     * Update a dataset's description and display label, after verifying user access.
     *
     * <p><b>UI-OD8 (audit J2-F6): the identifier ({@code name}) does not change.</b> A dataset
     * read live names its source table with it, so a rename pointed every query over its class at
     * a table that does not exist ({@link #LIVE_DATASET_RENAME}, Tier A); an upload's every class
     * and property IRI is minted from it, so a rename made the next re-bootstrap re-mint the whole
     * source graph and be held as BREAKING drift ({@link #DATASET_IDENTIFIER_IMMUTABLE}, C3). A
     * request that names a different identifier is refused with nothing written; what a person
     * renames is the display label, written through {@link DatasetRepository#relabel} so that a
     * job saving the row meanwhile cannot put the old one back.
     */
    public Dataset updateDataset(AuthenticatedUser caller, UUID projectId, UUID repositoryId, Dataset dataset) {
        DataRepository repository = repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);

        TenantContext tenant = caller.tenant();
        // The access mode below is read off the path repository, so the dataset must be its.
        Dataset existing = requireDatasetIn(datasetRepository, tenant, repositoryId, dataset.id(),
                "dataset not found");
        if (!existing.name().equals(dataset.name())) {
            if (SourceAccess.resolve(repository, existing.name(), existing.snapshotId() != null)
                    == AccessMode.FEDERATED) {
                throw new ConflictException(LIVE_DATASET_RENAME,
                        "'" + existing.name() + "' is read live from its source, and its name is the "
                                + "table every query reads: renaming it would break every query over "
                                + "its class. Nothing was changed. Give it a display label instead, or "
                                + "register the new table as its own dataset.");
            }
            throw new ConflictException(DATASET_IDENTIFIER_IMMUTABLE,
                    "'" + existing.name() + "' is this dataset's identifier: its classes and "
                            + "properties are named from it, so it cannot change after registration. "
                            + "Nothing was changed. Give it a display label instead.");
        }

        Dataset current = existing;
        if (!existing.description().equals(dataset.description())) {
            current = datasetRepository.save(tenant, existing.withDescription(dataset.description()));
        }
        if (!java.util.Objects.equals(existing.displayLabel(), dataset.displayLabel())) {
            current = datasetRepository.relabel(tenant, existing.id(), dataset.displayLabel())
                    .orElseThrow(() -> new ResourceNotFoundException("dataset not found"));
        }
        return current;
    }

    /**
     * Preview the first rows the given wrapper SQL produces over the dataset's snapshot. The SQL is
     * request-body text: {@link DatasetPreviewer#previewWrapper} screens it and runs it locked down.
     */
    public edu.upc.dtak.aran.core.domain.DatasetPreview previewWrapper(AuthenticatedUser caller, UUID projectId, UUID repositoryId, UUID datasetId, String wrapperSql) {
        return previewer.previewWrapper(caller, projectId, repositoryId, datasetId, wrapperSql);
    }

    /** Refuses a dataset name the repository already holds (the V7 {@code uq_dataset_repository_name}). */
    private void requireNameFree(TenantContext tenant, UUID repositoryId,
                                 @org.jspecify.annotations.Nullable DataRepository repository, String name) {
        boolean taken = datasetRepository.findAllByRepository(tenant, repositoryId).stream()
                .anyMatch(existing -> existing.name().equals(name));
        if (taken) {
            String where = repository != null ? "the repository '" + repository.name() + "'" : "this repository";
            throw new ConflictException(ConflictException.NAME_TAKEN,
                    "A dataset named '" + name + "' already exists in " + where + ". Choose another "
                            + "name — uploading a new version of an existing dataset is not "
                            + "supported yet.");
        }
    }

    /**
     * The dataset's stored copy, previewed, saying when that copy was taken
     * ({@code DatasetPreview.snapshotTakenAt}, J2-F29). {@code takenAt} answers for the very
     * snapshot this preview read — passed in rather than looked up here, so this service needs no
     * drift dependency for one timestamp. A lookup that fails leaves the time out; it never fails
     * a preview that worked.
     */
    public edu.upc.dtak.aran.core.domain.DatasetPreview previewRawDataset(
            AuthenticatedUser caller, UUID projectId, UUID repositoryId, UUID datasetId,
            java.util.function.Function<String, Optional<java.time.Instant>> takenAt) {
        return previewer.previewRawDataset(caller, projectId, repositoryId, datasetId, takenAt);
    }

    /**
     * Delete a dataset from a given repository, after verifying user access.
     */
    public void deleteDataset(AuthenticatedUser caller, UUID projectId, UUID repositoryId, UUID datasetId) {
        repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.CHANGE);
        TenantContext tenant = caller.tenant();
        requireDatasetIn(datasetRepository, tenant, repositoryId, datasetId,
                "Dataset not found: " + datasetId);
        // Model-side cleanup BEFORE the row delete (T1.8): reject the dataset's mappings, flag
        // the model for rebuild, clear the bootstrap's source graph. The model_source rows
        // themselves cascade with the row (V37). Without this, the next compile ships a class
        // over a dataset that no longer exists.
        integrationModels.detachDataset(tenant, projectId, datasetId);
        datasetRepository.delete(tenant, datasetId);
    }

    /**
     * {@link #harvestCatalog}, but for a call site that only has the generic {@link DataRepository}
     * — {@link #registerDataset} serves every repository kind, so it checks here rather than
     * requiring every caller to test {@code instanceof} itself.
     */
    private void harvestIfRelational(UUID tenantId, DataRepository repository) {
        if (repository instanceof RelationalDatabaseRepository relational) {
            harvestCatalog(tenantId, relational);
        }
    }

    /**
     * Best-effort relational catalog harvest (Phase 4B Task 5) — row counts, column NDV, and
     * declared foreign keys, feeding the query planner's DECLARED tier. Absent in a build with no
     * bootstrapping operator ({@link #harvestTrigger} empty), and a failure from the trigger itself
     * is caught and logged rather than propagated: harvest is a secondary, catalog-only signal that
     * feeds cost estimation, never a precondition a registration or a refresh should depend on. See
     * {@code RelationalCatalogHarvestTrigger}'s javadoc for the full best-effort contract this
     * try/catch is a second, defensive layer on top of.
     */
    private void harvestCatalog(UUID tenantId, RelationalDatabaseRepository relational) {
        harvestTrigger.ifPresent(trigger -> {
            try {
                trigger.harvest(TenantContext.of(tenantId), relational);
            } catch (RuntimeException e) {
                log.warn("Catalog harvest for repository {} failed: {}", relational.id(), e.toString());
            }
        });
    }
}
