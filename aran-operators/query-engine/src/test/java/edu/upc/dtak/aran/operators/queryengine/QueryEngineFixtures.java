package edu.upc.dtak.aran.operators.queryengine;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.DatasetRefreshRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.IcebergCatalogClient;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.NxVocab;
import edu.upc.dtak.aran.core.testing.ParquetFiles;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.Resource;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Optional;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** What the operator-level tests share. */
final class QueryEngineFixtures {

    /** The tenant every operator-level test runs as. */
    static final String TENANT = "11111111-1111-1111-1111-111111111111";

    private QueryEngineFixtures() {}

    static OperatorBuilder operator() {
        return new OperatorBuilder();
    }

    /**
     * Adds {@code datasetId}'s snapshot pin to {@code graph} as the active schema graph carries it
     * on a source class — the facts the resolver's snapshot map reads — and returns the graph. The
     * subject is minted from the dataset id: the resolver lists subjects, it never looks one up.
     */
    static Model pinSnapshot(Model graph, String datasetId, String snapshotId, String format) {
        Resource sourceClass = graph.createResource("urn:source-class:" + datasetId);
        graph.add(sourceClass, graph.createProperty(NxVocab.DATASET_ID), datasetId);
        graph.add(sourceClass, graph.createProperty(NxVocab.NS + "snapshotId"), snapshotId);
        graph.add(sourceClass, graph.createProperty(NxVocab.NS + "format"), format);
        return graph;
    }

    /** As above, with the iterator an object-storage source records: the object's key. */
    static Model pinSnapshot(Model graph, String datasetId, String snapshotId, String format,
                             String iterator) {
        pinSnapshot(graph, datasetId, snapshotId, format);
        graph.add(graph.createResource("urn:source-class:" + datasetId),
                graph.createProperty(NxVocab.NS + "iterator"), iterator);
        return graph;
    }

    /** The lake answers a download of {@code snapshotId} by writing {@code content} to the target. */
    static void stubLakeText(LakeClient lake, String snapshotId, String content) {
        when(lake.downloadSnapshotTo(any(), eq(snapshotId), any(Path.class))).thenAnswer(call -> {
            Path target = call.getArgument(2);
            Files.writeString(target, content);
            return target.toAbsolutePath().toString();
        });
    }

    /** The lake answers a download of {@code snapshotId} by writing {@code select}'s result as parquet. */
    static void stubLakeParquet(LakeClient lake, String snapshotId, String select) {
        when(lake.downloadSnapshotTo(any(), eq(snapshotId), any(Path.class))).thenAnswer(call -> {
            Path target = call.getArgument(2);
            ParquetFiles.writeTo(target, select);
            return target.toAbsolutePath().toString();
        });
    }

    /**
     * An operator over mocks, each replaceable. Both caches start disabled: a test about execution
     * must not depend on what an earlier one fetched. Placement and the planner run at their
     * defaults, and until a test hands in a refresh store there is none — so no snapshot leaf is
     * legal, exactly as in a build without one.
     */
    static final class OperatorBuilder {
        private GraphStore graphStore = mock(GraphStore.class);
        private MappingCatalogOperator catalogOperator = mock(MappingCatalogOperator.class);
        private LakeClient lake = mock(LakeClient.class);
        private ObjectMapper mapper = new ObjectMapper();
        private IntegrationModelRepository models = mock(IntegrationModelRepository.class);
        private DatasetRepository datasets = mock(DatasetRepository.class);
        private DataRepositoryRepository repositories = mock(DataRepositoryRepository.class);
        // Unset means a disabled cache over whichever lake the operator ends up with.
        private SnapshotCache snapshots;
        private DataProductRepository products = mock(DataProductRepository.class);
        private Optional<IcebergCatalogClient> iceberg = Optional.empty();
        private WrapperOutputCache wrapperCache = WrapperOutputCache.disabled();
        private PlacementConfig placement = PlacementConfig.defaults();
        private Optional<DatasetRefreshRepository> refreshes = Optional.empty();

        private OperatorBuilder() {}

        OperatorBuilder graphStore(GraphStore graphStore) {
            this.graphStore = graphStore;
            return this;
        }

        OperatorBuilder catalogOperator(MappingCatalogOperator catalogOperator) {
            this.catalogOperator = catalogOperator;
            return this;
        }

        OperatorBuilder lake(LakeClient lake) {
            this.lake = lake;
            return this;
        }

        OperatorBuilder mapper(ObjectMapper mapper) {
            this.mapper = mapper;
            return this;
        }

        OperatorBuilder models(IntegrationModelRepository models) {
            this.models = models;
            return this;
        }

        OperatorBuilder datasets(DatasetRepository datasets) {
            this.datasets = datasets;
            return this;
        }

        OperatorBuilder repositories(DataRepositoryRepository repositories) {
            this.repositories = repositories;
            return this;
        }

        OperatorBuilder snapshots(SnapshotCache snapshots) {
            this.snapshots = snapshots;
            return this;
        }

        OperatorBuilder products(DataProductRepository products) {
            this.products = products;
            return this;
        }

        OperatorBuilder iceberg(IcebergCatalogClient iceberg) {
            this.iceberg = Optional.of(iceberg);
            return this;
        }

        OperatorBuilder wrapperCache(WrapperOutputCache wrapperCache) {
            this.wrapperCache = wrapperCache;
            return this;
        }

        OperatorBuilder placement(PlacementConfig placement) {
            this.placement = placement;
            return this;
        }

        OperatorBuilder refreshes(DatasetRefreshRepository refreshes) {
            this.refreshes = Optional.of(refreshes);
            return this;
        }

        QueryEngineOperator build() {
            return new QueryEngineOperator(graphStore, catalogOperator, lake, mapper, models, datasets,
                    repositories, snapshots != null ? snapshots : new SnapshotCache(lake, "", 0L), products,
                    iceberg, wrapperCache, placement, PlannerConfig.defaults(), refreshes,
                    new edu.upc.dtak.aran.core.net.OutboundAddressGuard(false));
        }
    }
}
