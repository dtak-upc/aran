package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.IntegrationRun;
import edu.upc.dtak.aran.core.domain.IntegrationRunStatus;
import edu.upc.dtak.aran.core.fake.InMemoryIntegrationModelRepository;
import edu.upc.dtak.aran.core.fake.StubOperator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * A promote whose row flip landed but whose run bookkeeping did not leaves the run DRAFT and its
 * version ACTIVE. A retry must finish the bookkeeping instead of answering "not a draft".
 */
@DisplayName("IntegrationModelService — a retried promote completes an interrupted one")
class PromoteRetryTest {

    private final TenantContext tenant = new TenantContext(UUID.randomUUID().toString());
    private final UUID actor = UUID.randomUUID();
    private final UUID project = UUID.randomUUID();

    private boolean failNextActiveRunWrite;

    private final InMemoryIntegrationModelRepository repo = new InMemoryIntegrationModelRepository() {
        @Override
        public synchronized void setActiveIntegrationRun(TenantContext t, UUID modelId, UUID runId) {
            if (failNextActiveRunWrite) {
                failNextActiveRunWrite = false;
                throw new IllegalStateException("database went away");
            }
            super.setActiveIntegrationRun(t, modelId, runId);
        }
    };
    private final SchemaVersionServiceRollbackTest.InMemoryGraphVersionPort port =
            new SchemaVersionServiceRollbackTest.InMemoryGraphVersionPort(tenant);
    private final SchemaVersionServiceRollbackTest.InMemoryNamedGraphStore store =
            new SchemaVersionServiceRollbackTest.InMemoryNamedGraphStore(port);
    private final DataProductService products = mock(DataProductService.class);

    private final IntegrationModelService service = new IntegrationModelService(repo, store,
            new OperatorOrchestrator(List.of(StubOperator.of("schema-integration",
                    req -> StubOperator.draftWritten(store, tenant, req, schema())))),
            new ObjectMapper(), mock(DatasetRepository.class), products);

    @Test
    @DisplayName("run DRAFT with its version already ACTIVE: the retry marks the run promoted and sets the baseline")
    void retryFinishesTheBookkeeping() {
        UUID runId = UUID.fromString(service.rebuildToDraft(tenant, project, actor).get("integrationRunId"));
        UUID draft = repo.findRun(tenant, runId).orElseThrow().draftVersionId();
        // The interrupted promote: the graph and the rows moved, the run's bookkeeping did not.
        store.promote(tenant, project, draft, new AuditedActor(actor));

        GraphVersion promoted = service.promoteRun(tenant, project, runId, actor);

        assertThat(promoted.id()).isEqualTo(draft);
        IntegrationRun run = repo.findRun(tenant, runId).orElseThrow();
        assertThat(run.status()).isEqualTo(IntegrationRunStatus.PROMOTED);
        assertThat(run.promotedVersionId()).isEqualTo(draft);
        IntegrationModel after = repo.getOrCreate(tenant, project);
        assertThat(after.activeIntegrationRunId()).isEqualTo(runId);
        assertThat(repo.latestPromotedRun(tenant, after.id())).map(IntegrationRun::id).contains(runId);
        verify(products).markStaleForVersionChange(tenant, project);
        assertThat(port.findAll(tenant, project)).filteredOn(v -> "ACTIVE".equals(v.status())).hasSize(1);
    }

    @Test
    @DisplayName("bookkeeping that failed after the row flip: the run stays a draft and the retry finishes it")
    void failureInTheBookkeepingIsRetryable() {
        UUID runId = UUID.fromString(service.rebuildToDraft(tenant, project, actor).get("integrationRunId"));
        UUID draft = repo.findRun(tenant, runId).orElseThrow().draftVersionId();
        failNextActiveRunWrite = true;

        assertThatThrownBy(() -> service.promoteRun(tenant, project, runId, actor))
                .hasMessageContaining("database went away");
        assertThat(repo.findRun(tenant, runId).orElseThrow().status())
                .as("a run marked PROMOTED here would refuse the retry").isEqualTo(IntegrationRunStatus.DRAFT);

        service.promoteRun(tenant, project, runId, actor);

        assertThat(repo.findRun(tenant, runId).orElseThrow().status()).isEqualTo(IntegrationRunStatus.PROMOTED);
        assertThat(repo.getOrCreate(tenant, project).activeIntegrationRunId()).isEqualTo(runId);
        assertThat(repo.getOrCreate(tenant, project).rebuildRequired()).isFalse();
        verify(products).markStaleForVersionChange(tenant, project);
        assertThat(port.findAll(tenant, project)).filteredOn(v -> "ACTIVE".equals(v.status()))
                .singleElement().extracting(GraphVersion::id).isEqualTo(draft);
    }

    private static Model schema() {
        Model graph = ModelFactory.createDefaultModel();
        graph.add(graph.createResource("http://www.essi.upc.edu/DTIM/NextiaDI/integration/Paper"),
                RDF.type, RDFS.Class);
        return graph;
    }
}
