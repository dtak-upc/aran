package edu.upc.dtak.aran.operators.bootstrapping;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.PendingDatasetVersionRepository;
import edu.upc.dtak.aran.core.domain.drift.DriftImpactAnalyzer;
import edu.upc.dtak.aran.core.domain.drift.DriftReport;
import edu.upc.dtak.aran.core.domain.drift.DriftSeverity;
import edu.upc.dtak.aran.core.domain.drift.SchemaChange;
import edu.upc.dtak.aran.core.domain.drift.SchemaChangeKind;
import edu.upc.dtak.aran.core.domain.drift.SchemaDiff;
import edu.upc.dtak.aran.core.domain.drift.SchemaFingerprint;
import edu.upc.dtak.aran.core.domain.drift.SchemaFingerprintRepository;
import edu.upc.dtak.aran.core.domain.drift.SourceGraphFingerprinter;
import edu.upc.dtak.aran.core.domain.drift.StoredSchemaFingerprint;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.service.DatasetVersionService;
import edu.upc.dtak.aran.core.service.SchemaDriftService;
import edu.upc.dtak.aran.core.source.SourceConnectors;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/**
 * Two column names that give one IRI fragment are told apart by a suffix given in column order.
 * Swap them in the file and each column's identifier passes to the other: the drift check must
 * see that and hold the version, because everything naming those identifiers would otherwise
 * read the other column, with no error.
 */
@ExtendWith(MockitoExtension.class)
class CollidingColumnDriftTest {

    private static final String ORIGINAL = "Город,Улица\nBarcelona,Rambla\n";
    private static final String SWAPPED = "Улица,Город\nRambla,Barcelona\n";

    @Mock LakeClient lakeClient;
    @Mock GraphStore graphStore;
    @Mock DatasetRepository datasetRepository;
    @Mock edu.upc.dtak.aran.core.domain.DataRepositoryRepository dataRepositoryRepository;
    @Mock SchemaFingerprintRepository fingerprints;
    @Mock edu.upc.dtak.aran.core.domain.IntegrationModelRepository integrationModels;
    @Mock PendingDatasetVersionRepository pendingVersions;

    private static SchemaFingerprint fingerprintOf(String csv) throws Exception {
        return SourceGraphFingerprinter.of(new CsvBootstrap().bootstrap("ds-1", "streets", "snap-1",
                csv.getBytes(StandardCharsets.UTF_8)), "ds-1");
    }

    @Test
    @DisplayName("bootstrap, fingerprint and diff: swapping two colliding columns is a BREAKING change with no mapping at all")
    void swapIsBreaking() throws Exception {
        List<SchemaChange> changes = SchemaDiff.between(fingerprintOf(ORIGINAL), fingerprintOf(SWAPPED));

        assertThat(changes).extracting(SchemaChange::kind).containsExactly(
                SchemaChangeKind.COLUMN_IRI_CHANGED, SchemaChangeKind.COLUMN_IRI_CHANGED);
        DriftReport report = new DriftReport(UUID.randomUUID(), "before", "after",
                DriftImpactAnalyzer.analyse(changes, List.of()));
        assertThat(report.verdict()).isEqualTo(DriftSeverity.BREAKING);
    }

    @Test
    @DisplayName("a new version with the colliding columns swapped is reported BREAKING by the check an upload runs")
    void uploadCheckSaysBreaking() {
        UUID datasetId = UUID.randomUUID();
        String tenant = UUID.randomUUID().toString();
        BootstrappingOperator operator = new BootstrappingOperator(lakeClient, graphStore, datasetRepository,
                new SourceConnectors(List.of(new CsvConnector(), new JsonConnector(), new ParquetConnector())),
                dataRepositoryRepository, new SchemaDriftService(fingerprints, integrationModels, new ObjectMapper()),
                integrationModels, new ObjectMapper(),
                new edu.upc.dtak.aran.core.net.OutboundAddressGuard(false), pendingVersions);
        when(datasetRepository.findById(any(), eq(datasetId))).thenReturn(Optional.of(new Dataset(datasetId,
                UUID.randomUUID(), "streets.csv", "", "snap-1", List.of(), null, DatasetStatus.READY)));
        LakeStubs.servesOnlyAsAFile(lakeClient, "snap-1", ORIGINAL.getBytes(StandardCharsets.UTF_8), "text/csv");
        LakeStubs.servesOnlyAsAFile(lakeClient, "snap-2", SWAPPED.getBytes(StandardCharsets.UTF_8), "text/csv");

        // The first bootstrap records the baseline; the check of the new version reads it back.
        AtomicReference<StoredSchemaFingerprint> baseline = new AtomicReference<>();
        when(fingerprints.findLatest(any(), eq(datasetId), any()))
                .thenAnswer(inv -> Optional.ofNullable(baseline.get()));
        when(fingerprints.save(any(), any())).thenAnswer(inv -> {
            baseline.set(inv.getArgument(1));
            return inv.getArgument(1);
        });
        assertThat(operator.execute(new OperatorRequest(tenant, UUID.randomUUID(), "bootstrap",
                Map.of("datasetId", datasetId.toString()))).success()).isTrue();
        assertThat(baseline.get()).isNotNull();

        OperatorResult check = operator.execute(new OperatorRequest(tenant, UUID.randomUUID(), "drift-check",
                Map.of("datasetId", datasetId.toString(), DatasetVersionService.CANDIDATE_SNAPSHOT_ID, "snap-2")));

        // DatasetVersionService holds a version whose check says BREAKING.
        assertThat(check.success()).isTrue();
        assertThat(check.data()).containsEntry("driftVerdict", "BREAKING");
    }
}
