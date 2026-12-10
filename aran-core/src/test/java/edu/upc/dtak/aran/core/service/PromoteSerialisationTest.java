package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import edu.upc.dtak.aran.core.fake.InMemoryIntegrationModelRepository;
import edu.upc.dtak.aran.core.fake.StubOperator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Promotes of one organisation happen one at a time. The active graph and the version rows live in
 * two stores with no transaction across them, so two promotes that interleave can leave queries
 * reading one version while the versions page shows another.
 */
@DisplayName("IntegrationModelService — promotes are serialised per organisation")
class PromoteSerialisationTest {

    private static final String NS = "http://www.essi.upc.edu/DTIM/NextiaDI/integration/";

    private final TenantContext tenant = new TenantContext(UUID.randomUUID().toString());
    private final UUID actor = UUID.randomUUID();
    private final UUID project = UUID.randomUUID();

    private final InMemoryIntegrationModelRepository repo = new InMemoryIntegrationModelRepository();
    private final SchemaVersionServiceRollbackTest.InMemoryGraphVersionPort port =
            new SchemaVersionServiceRollbackTest.InMemoryGraphVersionPort(tenant);
    private final SchemaVersionServiceRollbackTest.InMemoryNamedGraphStore graphs =
            new SchemaVersionServiceRollbackTest.InMemoryNamedGraphStore(port);
    private final MeetingGraphStore store = new MeetingGraphStore(graphs);

    private final IntegrationModelService service = new IntegrationModelService(repo, store,
            new OperatorOrchestrator(List.of(StubOperator.of("schema-integration",
                    req -> StubOperator.draftWritten(store, tenant, req, schema())))),
            new ObjectMapper(), mock(DatasetRepository.class), mock(DataProductService.class),
            Optional.empty(), new SchemaVersionLock());

    @Test
    @DisplayName("two promotes of one draft started together: one lands, the other gets NOT_A_DRAFT, and both stores agree")
    void twoPromotesOfOneDraftEndWithOneActiveRow() throws Exception {
        UUID run = UUID.fromString(service.rebuildToDraft(tenant, project, actor).get("integrationRunId"));
        store.meetBeforeWriting = true;

        List<CompletableFuture<@Nullable Throwable>> attempts = new ArrayList<>();
        for (int i = 0; i < 2; i++) {
            attempts.add(CompletableFuture.supplyAsync(() -> {
                try {
                    service.promoteRun(tenant, project, run, actor);
                    return null;
                } catch (RuntimeException e) {
                    return e;
                }
            }));
        }
        List<@Nullable Throwable> outcomes = new ArrayList<>();
        for (CompletableFuture<@Nullable Throwable> attempt : attempts) {
            outcomes.add(attempt.get(10, TimeUnit.SECONDS));
        }

        assertThat(outcomes).filteredOn(o -> o == null).as("exactly one promote lands").hasSize(1);
        assertThat(outcomes).filteredOn(o -> o != null).singleElement()
                .isInstanceOfSatisfying(ConflictException.class,
                        e -> assertThat(e.errorCode()).isEqualTo(ConflictException.NOT_A_DRAFT));
        assertThat(store.mostInside.get()).as("never two graph writes at once").isEqualTo(1);
        List<GraphVersion> active = port.findAll(tenant, project).stream()
                .filter(v -> "ACTIVE".equals(v.status())).toList();
        assertThat(active).hasSize(1);
        assertThat(graphs.query(tenant, SchemaGraphs.constructAll(SchemaGraphs.active(project)))
                .isIsomorphicWith(graphs.readVersion(tenant, active.get(0).id())))
                .as("the active graph is the ACTIVE row's version graph").isTrue();
    }

    private static Model schema() {
        Model graph = ModelFactory.createDefaultModel();
        graph.add(graph.createResource(NS + "Paper"), RDF.type, RDFS.Class);
        return graph;
    }

    /**
     * Holds each promote at the graph write until a second promote arrives there too, or a second
     * has passed. Without serialisation both arrive and both write; with it the second waits at
     * the lock, so the first goes on alone after the second.
     */
    private static final class MeetingGraphStore implements GraphStore {
        private final GraphStore delegate;
        private final AtomicInteger arrived = new AtomicInteger();
        private final AtomicInteger inside = new AtomicInteger();
        final AtomicInteger mostInside = new AtomicInteger();
        volatile boolean meetBeforeWriting;

        MeetingGraphStore(GraphStore delegate) {
            this.delegate = delegate;
        }

        @Override
        public GraphVersion promote(TenantContext tenant, UUID projectId, UUID draftVersionId,
                                    AuditedActor actor) {
            if (meetBeforeWriting) {
                arrived.incrementAndGet();
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(1);
                while (arrived.get() < 2 && System.nanoTime() < deadline) {
                    Thread.onSpinWait();
                }
            }
            mostInside.accumulateAndGet(inside.incrementAndGet(), Math::max);
            try {
                return delegate.promote(tenant, projectId, draftVersionId, actor);
            } finally {
                inside.decrementAndGet();
            }
        }

        @Override public void provision(TenantContext tenant) { delegate.provision(tenant); }
        @Override public Model query(TenantContext tenant, String sparql) { return delegate.query(tenant, sparql); }
        @Override public GraphVersion replaceDraft(TenantContext tenant, UUID projectId, Model fullGraph,
                                                   AuditedActor actor) {
            return delegate.replaceDraft(tenant, projectId, fullGraph, actor);
        }
        @Override public @Nullable GraphVersion currentVersion(TenantContext tenant, UUID projectId) {
            return delegate.currentVersion(tenant, projectId);
        }
        @Override public Model readVersion(TenantContext tenant, UUID versionId) {
            return delegate.readVersion(tenant, versionId);
        }
        @Override public void addTriples(TenantContext tenant, String graphUri, Model triples) {
            delegate.addTriples(tenant, graphUri, triples);
        }
        @Override public void clearGraph(TenantContext tenant, String graphUri) {
            delegate.clearGraph(tenant, graphUri);
        }
    }
}
