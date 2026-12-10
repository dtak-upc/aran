package edu.upc.dtak.aran.operators.bootstrapping;

import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.source.SourceConnectors;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Unit tests for BootstrappingOperator. Stubs lake, graphStore, and datasetRepository
 * so we only exercise the operator routing and error-handling logic.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("BootstrappingOperator")
class BootstrappingOperatorTest {

    @Mock LakeClient lakeClient;
    @Mock GraphStore graphStore;
    @Mock DatasetRepository datasetRepository;
    @Mock edu.upc.dtak.aran.core.domain.DataRepositoryRepository dataRepositoryRepository;
    @Mock edu.upc.dtak.aran.core.service.SchemaDriftService driftService;
    @Mock edu.upc.dtak.aran.core.domain.IntegrationModelRepository integrationModels;

    private BootstrappingOperator operator;

    private static final String TENANT_ID = UUID.randomUUID().toString();
    private static final UUID USER_ID = UUID.randomUUID();
    private static final UUID DATASET_ID = UUID.randomUUID();
    private static final String SNAPSHOT_ID = "snap-abc";

    @BeforeEach
    void setUp() {
        // Real registry with the production connectors — the operator's dispatch is
        // exactly what runs in prod; only lake/graph/repo are mocked.
        SourceConnectors connectors = new SourceConnectors(
                List.of(new CsvConnector(), new JsonConnector(), new ParquetConnector()));
        operator = new BootstrappingOperator(lakeClient, graphStore, datasetRepository, connectors,
                dataRepositoryRepository, driftService, integrationModels,
                new com.fasterxml.jackson.databind.ObjectMapper(),
                new edu.upc.dtak.aran.core.net.OutboundAddressGuard(false),
                org.mockito.Mockito.mock(edu.upc.dtak.aran.core.domain.PendingDatasetVersionRepository.class));

        // These tests are about the operator's dispatch and write path, not about drift. Default
        // the check to "no baseline recorded", which is what a first bootstrap actually sees and
        // is the only verdict that never withholds the write. Drift behaviour has its own tests.
        org.mockito.Mockito.lenient()
                .when(driftService.check(org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.any()))
                .thenAnswer(call -> edu.upc.dtak.aran.core.domain.drift.DriftReport.baseline(
                        call.getArgument(1), "candidate"));
    }

    @Nested
    @DisplayName("ping")
    class Ping {
        @Test
        @DisplayName("returns success with status=ok")
        void ping_returns_ok() {
            OperatorResult result = operator.execute(req("ping", Map.of()));
            assertThat(result.success()).isTrue();
            assertThat(result.data().get("operator")).isEqualTo("bootstrapping");
        }
    }

    @Nested
    @DisplayName("bootstrap operation")
    class BootstrapOp {

        @Test
        @DisplayName("fails with MISSING_PARAMETER when datasetId is absent")
        void missing_dataset_id() {
            OperatorResult result = operator.execute(req("bootstrap", Map.of()));
            assertThat(result.success()).isFalse();
            assertThat(result.errorCode()).isEqualTo("MISSING_PARAMETER");
        }

        @Test
        @DisplayName("fails with INVALID_PARAMETER when datasetId is not a UUID")
        void invalid_dataset_id() {
            OperatorResult result = operator.execute(req("bootstrap", Map.of("datasetId", "not-a-uuid")));
            assertThat(result.success()).isFalse();
            assertThat(result.errorCode()).isEqualTo("INVALID_PARAMETER");
        }

        @Test
        @DisplayName("fails with DATASET_NOT_FOUND when repository returns empty")
        void dataset_not_found() {
            when(datasetRepository.findById(any(), eq(DATASET_ID))).thenReturn(Optional.empty());
            OperatorResult result = operator.execute(req("bootstrap",
                    Map.of("datasetId", DATASET_ID.toString())));
            assertThat(result.success()).isFalse();
            assertThat(result.errorCode()).isEqualTo("DATASET_NOT_FOUND");
        }

        @Test
        @DisplayName("fails with NO_SNAPSHOT when dataset has no snapshot")
        void no_snapshot() {
            Dataset ds = new Dataset(DATASET_ID, UUID.randomUUID(), "orders", "");
            when(datasetRepository.findById(any(), eq(DATASET_ID))).thenReturn(Optional.of(ds));
            OperatorResult result = operator.execute(req("bootstrap",
                    Map.of("datasetId", DATASET_ID.toString())));
            assertThat(result.success()).isFalse();
            assertThat(result.errorCode()).isEqualTo("NO_SNAPSHOT");
        }

        @Test
        @DisplayName("fails with LAKE_DOWNLOAD_FAILED when lake throws, and removes the half-written scratch file")
        void lake_download_fails() {
            Dataset ds = new Dataset(DATASET_ID, UUID.randomUUID(), "orders", "", SNAPSHOT_ID);
            when(datasetRepository.findById(any(), eq(DATASET_ID))).thenReturn(Optional.of(ds));
            // Half a snapshot reaches the scratch file before the lake fails: that file must not
            // outlive the job, or a failed large import leaves gigabytes on disk until restart.
            java.util.concurrent.atomic.AtomicReference<java.nio.file.Path> target =
                    new java.util.concurrent.atomic.AtomicReference<>();
            when(lakeClient.downloadSnapshotTo(any(), eq(SNAPSHOT_ID), any(java.nio.file.Path.class)))
                    .thenAnswer(call -> {
                        target.set(call.getArgument(2));
                        java.nio.file.Files.write(target.get(), new byte[1024]);
                        throw new RuntimeException("lake unreachable");
                    });
            OperatorResult result = operator.execute(req("bootstrap",
                    Map.of("datasetId", DATASET_ID.toString())));
            assertThat(result.success()).isFalse();
            assertThat(result.errorCode()).isEqualTo("LAKE_DOWNLOAD_FAILED");
            assertThat(target.get()).isNotNull().doesNotExist();
        }

        @Test
        @DisplayName("fails with UNKNOWN_FORMAT when MIME is opaque and no extension hint")
        void unknown_format() {
            Dataset ds = new Dataset(DATASET_ID, UUID.randomUUID(), "archive", "", SNAPSHOT_ID);
            when(datasetRepository.findById(any(), eq(DATASET_ID))).thenReturn(Optional.of(ds));
            LakeStubs.servesOnlyAsAFile(lakeClient, SNAPSHOT_ID,
                    "a,b\n1,2\n".getBytes(StandardCharsets.UTF_8), "application/octet-stream");
            OperatorResult result = operator.execute(req("bootstrap",
                    Map.of("datasetId", DATASET_ID.toString())));
            assertThat(result.success()).isFalse();
            assertThat(result.errorCode()).isEqualTo("UNKNOWN_FORMAT");
        }

        @Test
        @DisplayName("succeeds for a CSV dataset: clears old graph and writes new triples")
        void bootstrap_csv_success() {
            Dataset ds = new Dataset(DATASET_ID, UUID.randomUUID(), "orders.csv", "", SNAPSHOT_ID);
            when(datasetRepository.findById(any(), eq(DATASET_ID))).thenReturn(Optional.of(ds));
            LakeStubs.servesOnlyAsAFile(lakeClient, SNAPSHOT_ID,
                    "id,amount\n1,99.50\n".getBytes(StandardCharsets.UTF_8), "text/csv");

            OperatorResult result = operator.execute(req("bootstrap",
                    Map.of("datasetId", DATASET_ID.toString())));

            assertThat(result.success()).isTrue();
            assertThat(result.data()).containsKey("graphUri");
            assertThat(result.data().get("format")).isEqualTo("CSV");
            verify(graphStore).clearGraph(any(), eq(BootstrapEngine.sourceGraphUri(DATASET_ID.toString())));
            verify(graphStore).addTriples(any(), eq(BootstrapEngine.sourceGraphUri(DATASET_ID.toString())), any());
            verify(datasetRepository).save(any(), any(Dataset.class));
        }

        @Test
        @DisplayName("a parquet snapshot bootstraps from the file it was streamed to, which is then deleted")
        void bootstrap_parquet_from_a_file() throws Exception {
            // An import's parquet can reach 10 GiB, past the heap and past what an array can hold.
            // The lake fake refuses the array download, so this fails while bootstrap uses it.
            java.nio.file.Path fixture = edu.upc.dtak.aran.core.testing.ParquetFiles.write(
                    "aran-bootstrap-test-", "SELECT 1 AS id, 'ada' AS name, 4.5::DOUBLE AS score");
            List<java.nio.file.Path> downloadedTo = new java.util.ArrayList<>();
            try {
                Dataset ds = new Dataset(DATASET_ID, UUID.randomUUID(), "people", "", SNAPSHOT_ID);
                when(datasetRepository.findById(any(), eq(DATASET_ID))).thenReturn(Optional.of(ds));
                org.mockito.Mockito.lenient().when(lakeClient.downloadSnapshot(any(), any()))
                        .thenThrow(new AssertionError("bootstrap must not hold the snapshot as an array"));
                when(lakeClient.downloadSnapshotTo(any(), eq(SNAPSHOT_ID), any(java.nio.file.Path.class)))
                        .thenAnswer(call -> {
                            java.nio.file.Path target = call.getArgument(2, java.nio.file.Path.class);
                            downloadedTo.add(target);
                            java.nio.file.Files.copy(fixture, target,
                                    java.nio.file.StandardCopyOption.REPLACE_EXISTING);
                            return "application/vnd.apache.parquet";
                        });

                OperatorResult result = operator.execute(req("bootstrap",
                        Map.of("datasetId", DATASET_ID.toString())));

                assertThat(result.success()).as(result.errorMessage()).isTrue();
                assertThat(result.data().get("format")).isEqualTo("PARQUET");
                org.mockito.ArgumentCaptor<org.apache.jena.rdf.model.Model> written =
                        org.mockito.ArgumentCaptor.forClass(org.apache.jena.rdf.model.Model.class);
                verify(graphStore).addTriples(any(), any(), written.capture());
                assertThat(written.getValue().listObjectsOfProperty(WrapperVocab.SOURCE_REF).toList())
                        .extracting(n -> n.asLiteral().getString())
                        .containsExactlyInAnyOrder("id", "name", "score");
                assertThat(downloadedTo).singleElement()
                        .satisfies(file -> assertThat(file).as("the downloaded snapshot is deleted").doesNotExist());
            } finally {
                java.nio.file.Files.deleteIfExists(fixture);
            }
        }

        @Test
        @DisplayName("a class whose wrapper cannot be built fails the bootstrap and writes nothing")
        void unbuildable_wrapper_fails_the_bootstrap() {
            // A connector that hands back a class with two array-of-primitive properties, the one
            // shape the wrapper builder refuses. The shipped JSON connector refuses it first; this
            // is any connector that does not.
            edu.upc.dtak.aran.core.source.SourceConnector twoArrays = new edu.upc.dtak.aran.core.source.SourceConnector() {
                @Override public String sourceKind() { return "TWO_ARRAYS"; }
                @Override public boolean supports(edu.upc.dtak.aran.core.source.SourceDescriptor source) { return true; }
                @Override public edu.upc.dtak.aran.core.source.SourceSchema introspect(
                        edu.upc.dtak.aran.core.source.SourceDescriptor source) {
                    org.apache.jena.rdf.model.Model m = org.apache.jena.rdf.model.ModelFactory.createDefaultModel();
                    org.apache.jena.rdf.model.Resource cls = m.createResource("http://ex/ds/Thing");
                    m.add(cls, org.apache.jena.vocabulary.RDF.type, org.apache.jena.vocabulary.RDFS.Class);
                    WrapperVocab.attachClassWrapper(m, cls, "ds", "snap", "JSON", "$[*]", WrapperVocab.Shape.DOCUMENT);
                    for (String ref : List.of("tags[*]", "colors[*]")) {
                        org.apache.jena.rdf.model.Resource p =
                                m.createResource("http://ex/ds/Thing/" + ref.replace("[*]", ""));
                        m.add(p, org.apache.jena.vocabulary.RDFS.domain, cls);
                        m.add(p, org.apache.jena.vocabulary.RDFS.range, org.apache.jena.vocabulary.XSD.xstring);
                        m.add(p, WrapperVocab.SOURCE_REF, ref);
                    }
                    return new edu.upc.dtak.aran.core.source.SourceSchema(m);
                }
            };
            BootstrappingOperator withBadConnector = new BootstrappingOperator(lakeClient, graphStore,
                    datasetRepository, new SourceConnectors(List.of(twoArrays)),
                    dataRepositoryRepository, driftService, integrationModels,
                    new com.fasterxml.jackson.databind.ObjectMapper(),
                    new edu.upc.dtak.aran.core.net.OutboundAddressGuard(false),
                    org.mockito.Mockito.mock(edu.upc.dtak.aran.core.domain.PendingDatasetVersionRepository.class));
            Dataset ds = new Dataset(DATASET_ID, UUID.randomUUID(), "things", "", SNAPSHOT_ID);
            when(datasetRepository.findById(any(), eq(DATASET_ID))).thenReturn(Optional.of(ds));
            LakeStubs.servesOnlyAsAFile(lakeClient, SNAPSHOT_ID,
                    "[]".getBytes(StandardCharsets.UTF_8), "application/json");

            OperatorResult result = withBadConnector.execute(req("bootstrap",
                    Map.of("datasetId", DATASET_ID.toString())));

            assertThat(result.success()).isFalse();
            assertThat(result.errorCode()).isEqualTo("BOOTSTRAP_FAILED");
            assertThat(result.errorMessage()).contains("No wrapper could be built for class 'Thing'");
            org.mockito.Mockito.verify(graphStore, org.mockito.Mockito.never()).addTriples(any(), any(), any());
            org.mockito.Mockito.verify(datasetRepository, org.mockito.Mockito.never()).save(any(), any(Dataset.class));
        }

        @Test
        @DisplayName("explicit format=JSON parameter overrides content-type inference")
        void explicit_format_overrides_content_type() {
            byte[] json = "{\"id\":1}".getBytes(StandardCharsets.UTF_8);
            Dataset ds = new Dataset(DATASET_ID, UUID.randomUUID(), "file", "", SNAPSHOT_ID);
            when(datasetRepository.findById(any(), eq(DATASET_ID))).thenReturn(Optional.of(ds));
            LakeStubs.servesOnlyAsAFile(lakeClient, SNAPSHOT_ID, json, "application/octet-stream");

            OperatorResult result = operator.execute(req("bootstrap",
                    Map.of("datasetId", DATASET_ID.toString(), "format", "JSON")));

            assertThat(result.success()).isTrue();
            assertThat(result.data().get("format")).isEqualTo("JSON");
            verify(datasetRepository).save(any(), any(Dataset.class));
        }
    }

    @Nested
    @DisplayName("datasetId on every operation that reads a dataset")
    class DatasetIdParameter {

        // bootstrap and drift-check read the dataset through prepareCandidate, drift-probe on its
        // own; all three answer a bad or unknown id in the same words.
        @ParameterizedTest(name = "{0}")
        @ValueSource(strings = {"bootstrap", "drift-check", "drift-probe"})
        @DisplayName("absent, malformed and unknown ids fail with the same codes and messages")
        void sameRefusals(String operation) {
            assertThat(operator.execute(req(operation, Map.of())))
                    .extracting(OperatorResult::errorCode, OperatorResult::errorMessage)
                    .containsExactly("MISSING_PARAMETER", "datasetId is required");
            assertThat(operator.execute(req(operation, Map.of("datasetId", " "))))
                    .extracting(OperatorResult::errorCode, OperatorResult::errorMessage)
                    .containsExactly("MISSING_PARAMETER", "datasetId is required");
            assertThat(operator.execute(req(operation, Map.of("datasetId", "not-a-uuid"))))
                    .extracting(OperatorResult::errorCode, OperatorResult::errorMessage)
                    .containsExactly("INVALID_PARAMETER", "datasetId must be a UUID");

            when(datasetRepository.findById(any(), eq(DATASET_ID))).thenReturn(Optional.empty());
            assertThat(operator.execute(req(operation, Map.of("datasetId", DATASET_ID.toString()))))
                    .extracting(OperatorResult::errorCode, OperatorResult::errorMessage)
                    .containsExactly("DATASET_NOT_FOUND",
                            "Dataset " + DATASET_ID + " not found in this organization");
        }
    }

    @Nested
    @DisplayName("drift-probe screens the stored target")
    class DriftProbeScreen {
        @Test
        @DisplayName("a federated host that now resolves to a link-local address is refused, not probed")
        void storedTargetScreenedAgain() {
            UUID repoId = UUID.randomUUID();
            when(datasetRepository.findById(any(), eq(DATASET_ID))).thenReturn(Optional.of(
                    new edu.upc.dtak.aran.core.domain.Dataset(DATASET_ID, repoId, "people", "")));
            when(dataRepositoryRepository.findById(any(), eq(repoId))).thenReturn(Optional.of(
                    new edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository(repoId,
                            UUID.randomUUID(), UUID.randomUUID(), "pg", "", "POSTGRESQL",
                            "169.254.169.254", 5432, "db", "u", "p", "public", true)));

            OperatorResult result = operator.execute(
                    req("drift-probe", Map.of("datasetId", DATASET_ID.toString())));

            assertThat(result.success()).isFalse();
            assertThat(result.errorCode()).isEqualTo("PROBE_UNAVAILABLE");
            assertThat(result.errorMessage()).contains("link-local");
        }
    }

    @Nested
    @DisplayName("unsupported operation")
    class UnsupportedOp {
        @Test
        @DisplayName("returns UNSUPPORTED_OPERATION for any unknown operation key")
        void unknown_operation() {
            OperatorResult result = operator.execute(req("unknown-op", Map.of()));
            assertThat(result.success()).isFalse();
            assertThat(result.errorCode()).isEqualTo("UNSUPPORTED_OPERATION");
        }
    }

    private OperatorRequest req(String operation, Map<String, String> params) {
        return new OperatorRequest(TENANT_ID, USER_ID, operation, params);
    }
}
