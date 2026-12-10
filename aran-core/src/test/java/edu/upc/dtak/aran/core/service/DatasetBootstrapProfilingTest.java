package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.spi.ILoggingEvent;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.JobStatus;
import edu.upc.dtak.aran.core.domain.ParquetExtract;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.domain.TableExtractor;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.fake.CapturingLakeClient;
import edu.upc.dtak.aran.core.fake.InMemoryDatasetRefreshRepository;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.operator.ProgressReporter;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.testing.LogCapture;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Bootstrap's profiling step reports failure as an operator result, not an exception. The job
 * stays SUCCEEDED, since the dataset is usable, but its result and the log must say profiling did
 * not run and why — on the first bootstrap and on a refresh alike, which share the pipeline.
 */
@DisplayName("Bootstrap pipeline — a profiling failure is recorded, not dropped")
class DatasetBootstrapProfilingTest {

    private static final UUID TENANT = UUID.randomUUID();
    private static final UUID PROJECT = UUID.randomUUID();
    private static final UUID REPOSITORY = UUID.randomUUID();
    private static final UUID DATASET = UUID.randomUUID();
    private static final TenantContext CTX = new TenantContext(TENANT.toString());

    private final DatasetRepository datasets = mock(DatasetRepository.class);
    private final DataRepositoryService repositories = mock(DataRepositoryService.class);
    private final JobService jobService = mock(JobService.class);
    private final Map<UUID, Dataset> stored = new LinkedHashMap<>();
    private final List<Map<String, String>> jobResults = new ArrayList<>();
    private final ScriptedOperator profiling = new ScriptedOperator("profiling");

    private static final class ScriptedOperator implements Operator {
        private final String id;
        OperatorResult next = OperatorResult.success(Map.of());

        ScriptedOperator(String id) {
            this.id = id;
        }

        @Override public String getOperatorId() {
            return id;
        }

        @Override public String getDisplayName() {
            return id;
        }

        @Override public OperatorResult execute(OperatorRequest request) {
            return next;
        }
    }

    private DatasetService service() {
        ScriptedOperator bootstrap = new ScriptedOperator("bootstrapping");
        bootstrap.next = OperatorResult.success(Map.of("applied", "true"));
        TableExtractor extractor = (repository, table, maxBytes) ->
                new ParquetExtract("PAR1-refreshed".getBytes(StandardCharsets.UTF_8), 3);
        return DatasetServiceFixture.over(datasets, repositories, new CapturingLakeClient())
                .operators(bootstrap, profiling).jobService(jobService)
                .tableExtractor(Optional.of(extractor))
                .refreshes(Optional.of(new InMemoryDatasetRefreshRepository()))
                .build();
    }

    @BeforeEach
    void setUp() {
        stored.put(DATASET, new Dataset(DATASET, REPOSITORY, "orders", "", "snap-1",
                List.of(), null, DatasetStatus.PENDING));
        when(datasets.save(any(), any())).thenAnswer(inv -> {
            Dataset d = inv.getArgument(1);
            stored.put(d.id(), d);
            return d;
        });
        when(datasets.findById(any(), any()))
                .thenAnswer(inv -> Optional.ofNullable(stored.get(inv.<UUID>getArgument(1))));
        when(repositories.getRepository(any(), any(), any(), any())).thenReturn(new RelationalDatabaseRepository(
                REPOSITORY, PROJECT, TENANT, "box", "", "MYSQL", "db.internal", 3306, "sales",
                "u", "p", null, false));
        when(repositories.listAvailableDatasets(any(), any(), any(), any())).thenReturn(List.of("orders"));
        when(jobService.submit(any(), any(), any(), any(), any(), any(), any())).thenAnswer(inv -> {
            JobService.JobTask task = inv.getArgument(5);
            jobResults.add(task.run(ProgressReporter.NOOP));
            return new Job(UUID.randomUUID(), TENANT, PROJECT, inv.getArgument(2), JobStatus.PENDING,
                    Map.of(), null, null, null, null, null, null, Instant.now(), null, null);
        });
    }

    @Test
    @DisplayName("a failed profiling run puts profiling=failed, its code and a reason without the service's address in the job result, and logs one WARN")
    void failed_profiling_is_in_the_result_and_the_log() {
        profiling.next = OperatorResult.failure("PROFILING_INVOCATION_FAILED",
                "Exception during profiling invocation: could not connect to http://freyja.internal:8086/profile");

        List<Map<String, String>> results = new ArrayList<>();
        List<ILoggingEvent> logged = LogCapture.capture(DatasetService.class, () -> results.add(
                service().runBootstrapPipeline(CTX, UUID.randomUUID(), DATASET, null, false,
                        ProgressReporter.NOOP)));

        Map<String, String> result = results.get(0);
        assertThat(result)
                .containsEntry(DatasetService.PROFILING, DatasetService.PROFILING_FAILED)
                .containsEntry(DatasetService.PROFILING_ERROR_CODE, "PROFILING_INVOCATION_FAILED")
                .containsEntry("applied", "true");
        assertThat(result.get(DatasetService.PROFILING_ERROR))
                .contains("could not connect")
                .doesNotContain("freyja.internal");
        assertThat(stored.get(DATASET).bootstrapStatus())
                .as("the dataset is usable without profiles")
                .isEqualTo(DatasetStatus.READY);
        LogCapture.assertWarned(logged, DATASET.toString(), "PROFILING_INVOCATION_FAILED");
    }

    @Test
    @DisplayName("the recorded reason names no host, written as a URL, a host= setting or a name:port pair")
    void the_reason_names_no_host() {
        assertThat(DatasetService.publicReason("Unable to connect to Postgres at \"dbname='db'"
                + " user='u' password='secret' host='db-host' port=5432\": connection refused"))
                .doesNotContain("db-host")
                .doesNotContain("secret")
                .contains("connection refused");
        assertThat(DatasetService.publicReason("Connection refused: freyja/10.0.0.7:8086"))
                .doesNotContain("10.0.0.7")
                .doesNotContain("freyja");
        assertThat(DatasetService.publicReason("could not reach freyja.internal:8086 in time"))
                .isEqualTo("could not reach <address> in time");
        assertThat(DatasetService.publicReason("FREYJA sidecar profiling failed with status 503: unavailable"))
                .as("a status line is not an address")
                .isEqualTo("FREYJA sidecar profiling failed with status 503: unavailable");
    }

    @Test
    @DisplayName("a successful profiling run adds nothing to the job result")
    void successful_profiling_adds_nothing() {
        Map<String, String> result = service().runBootstrapPipeline(
                CTX, UUID.randomUUID(), DATASET, null, false, ProgressReporter.NOOP);

        assertThat(result).doesNotContainKeys(DatasetService.PROFILING,
                DatasetService.PROFILING_ERROR_CODE, DatasetService.PROFILING_ERROR);
    }

    @Test
    @DisplayName("a refresh whose profiling fails succeeds with the same fields in its job result")
    void refresh_records_the_failure_too() {
        stored.put(DATASET, stored.get(DATASET).withBootstrapStatus(DatasetStatus.READY));
        profiling.next = OperatorResult.failure("PROFILING_ERROR",
                "FREYJA sidecar profiling failed with status 503: unavailable");

        service().refreshDataset(new AuthenticatedUser(UUID.randomUUID(), "sub", TENANT, TenantRole.OWNER),
                PROJECT, REPOSITORY, DATASET,
                DatasetRefresh.manual(DATASET, TENANT, REPOSITORY, PROJECT, UUID.randomUUID(), "orders"));

        assertThat(jobResults).singleElement().satisfies(result -> assertThat(result)
                .containsEntry(DatasetService.PROFILING, DatasetService.PROFILING_FAILED)
                .containsEntry(DatasetService.PROFILING_ERROR_CODE, "PROFILING_ERROR")
                .containsEntry(DatasetService.PROFILING_ERROR,
                        "FREYJA sidecar profiling failed with status 503: unavailable"));
    }
}
