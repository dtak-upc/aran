package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.UUID;
import org.apache.jena.rdf.model.Model;
import org.jspecify.annotations.NullMarked;

/**
 * The two whole-graph reads the integration model makes — a project's live schema graph and a
 * dataset's bootstrapped source graph — shared by {@link IntegrationModelService} and
 * {@link WrapperVerdicts} so each query is spelled once.
 */
@NullMarked
final class SchemaGraphReader {

    private final GraphStore graphStore;

    SchemaGraphReader(GraphStore graphStore) {
        this.graphStore = graphStore;
    }

    /**
     * The active schema graph, read once so a caller needing more than one answer from it pays for
     * one Fuseki round trip rather than one per answer — see
     * {@link IntegrationModelService#activeModelFacts}.
     */
    Model activeSchemaGraph(TenantContext tenant, UUID projectId) {
        return graphStore.query(tenant, SchemaGraphs.constructAll(SchemaGraphs.active(projectId)));
    }

    /** A dataset's bootstrapped source graph; empty when the dataset was never bootstrapped. */
    Model constructSourceGraph(TenantContext tenant, UUID datasetId) {
        return graphStore.query(tenant, SchemaGraphs.constructAll(SchemaGraphs.source(datasetId)));
    }
}
