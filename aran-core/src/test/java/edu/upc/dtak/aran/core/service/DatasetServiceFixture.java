package edu.upc.dtak.aran.core.service;

import static org.mockito.Mockito.mock;

import edu.upc.dtak.aran.core.domain.DatasetRefreshRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.ObjectStorageExtractor;
import edu.upc.dtak.aran.core.domain.RelationalCatalogHarvestTrigger;
import edu.upc.dtak.aran.core.domain.SingerTapExtractor;
import edu.upc.dtak.aran.core.domain.TableExtractor;
import edu.upc.dtak.aran.core.fake.RecordingUsageEventRepository;
import edu.upc.dtak.aran.core.fake.UncappedLicenses;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import java.time.Duration;
import java.util.List;
import java.util.Optional;

/**
 * Builds a {@link DatasetService} through its Spring constructor, so a test names only the
 * collaborators it is about. The rest are inert: no operators, a mocked job service and model
 * service, an uncapped licence, no extractor, refresh store or harvest trigger, and the production
 * lake-import deadline and poll interval.
 */
final class DatasetServiceFixture {

    private final DatasetRepository datasetRepository;
    private final DataRepositoryService repositoryService;
    private final LakeClient lakeClient;
    private OperatorOrchestrator orchestrator = new OperatorOrchestrator(List.of());
    private JobService jobService;
    private UsageService usage;
    private Optional<TableExtractor> tableExtractor = Optional.empty();
    private Optional<ObjectStorageExtractor> objectStorageExtractor = Optional.empty();
    private Optional<DatasetRefreshRepository> refreshes = Optional.empty();
    private Optional<RelationalCatalogHarvestTrigger> harvestTrigger = Optional.empty();
    private IntegrationModelService integrationModels;
    private Optional<SingerTapExtractor> singerTapExtractor = Optional.empty();
    private Duration lakeImportTimeout = Duration.ofMinutes(30);
    private Duration lakePollInterval = Duration.ofSeconds(2);

    private DatasetServiceFixture(DatasetRepository datasetRepository,
                                  DataRepositoryService repositoryService, LakeClient lakeClient) {
        this.datasetRepository = datasetRepository;
        this.repositoryService = repositoryService;
        this.lakeClient = lakeClient;
    }

    static DatasetServiceFixture over(DatasetRepository datasetRepository,
                                      DataRepositoryService repositoryService, LakeClient lakeClient) {
        return new DatasetServiceFixture(datasetRepository, repositoryService, lakeClient);
    }

    DatasetServiceFixture operators(Operator... operators) {
        return orchestrator(new OperatorOrchestrator(List.of(operators)));
    }

    DatasetServiceFixture orchestrator(OperatorOrchestrator orchestrator) {
        this.orchestrator = orchestrator;
        return this;
    }

    DatasetServiceFixture jobService(JobService jobService) {
        this.jobService = jobService;
        return this;
    }

    DatasetServiceFixture usage(UsageService usage) {
        this.usage = usage;
        return this;
    }

    DatasetServiceFixture tableExtractor(Optional<TableExtractor> tableExtractor) {
        this.tableExtractor = tableExtractor;
        return this;
    }

    DatasetServiceFixture objectStorageExtractor(Optional<ObjectStorageExtractor> objectStorageExtractor) {
        this.objectStorageExtractor = objectStorageExtractor;
        return this;
    }

    DatasetServiceFixture refreshes(Optional<DatasetRefreshRepository> refreshes) {
        this.refreshes = refreshes;
        return this;
    }

    DatasetServiceFixture harvestTrigger(Optional<RelationalCatalogHarvestTrigger> harvestTrigger) {
        this.harvestTrigger = harvestTrigger;
        return this;
    }

    DatasetServiceFixture integrationModels(IntegrationModelService integrationModels) {
        this.integrationModels = integrationModels;
        return this;
    }

    DatasetServiceFixture singerTapExtractor(Optional<SingerTapExtractor> singerTapExtractor) {
        this.singerTapExtractor = singerTapExtractor;
        return this;
    }

    DatasetServiceFixture lakeImport(Duration timeout, Duration pollInterval) {
        this.lakeImportTimeout = timeout;
        this.lakePollInterval = pollInterval;
        return this;
    }

    DatasetService build() {
        return new DatasetService(
                datasetRepository, repositoryService, lakeClient, orchestrator,
                jobService != null ? jobService : mock(JobService.class),
                usage != null ? usage : new UsageService(new RecordingUsageEventRepository()),
                UncappedLicenses.create(),
                tableExtractor, objectStorageExtractor, refreshes, harvestTrigger,
                integrationModels != null ? integrationModels : mock(IntegrationModelService.class),
                singerTapExtractor, Optional.empty(), lakeImportTimeout, lakePollInterval);
    }
}
