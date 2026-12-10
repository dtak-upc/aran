package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.MappingApplication;
import edu.upc.dtak.aran.core.domain.MappingApplicationState;
import edu.upc.dtak.aran.core.domain.MappingKinds;
import edu.upc.dtak.aran.core.domain.ModelMapping;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.fake.InMemoryIntegrationModelRepository;
import edu.upc.dtak.aran.core.fake.StubOperator;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.apache.jena.rdf.model.ModelFactory;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Audit J4-F8: a deferred alignment's application row used to say "deferred by integration run"
 * whatever kept it out. The operator now reports each deferral's reason; the service persists the
 * reason with the row it belongs to, so the model bundle (and every accepted row's "deferred"
 * chip) says why after a reload, not only in the compile job's own report.
 */
@DisplayName("A deferred alignment keeps the compiler's reason (J4-F8)")
class DeferralReasonPersistenceTest {

    private final TenantContext tenant = new TenantContext(UUID.randomUUID().toString());
    private final UUID projectId = UUID.randomUUID();
    private final UUID actor = UUID.randomUUID();
    private final InMemoryIntegrationModelRepository repo = new InMemoryIntegrationModelRepository();
    private final SchemaVersionServiceRollbackTest.InMemoryGraphVersionPort port =
            new SchemaVersionServiceRollbackTest.InMemoryGraphVersionPort(tenant);
    private final SchemaVersionServiceRollbackTest.InMemoryNamedGraphStore store =
            new SchemaVersionServiceRollbackTest.InMemoryNamedGraphStore(port);

    @Test
    @DisplayName("each deferred mapping's row carries its own reason")
    void eachDeferredRowCarriesItsReason() {
        AtomicReference<String> unused = new AtomicReference<>("[]");
        AtomicReference<String> deferredIds = new AtomicReference<>("");
        Operator operator = StubOperator.of("schema-integration", req -> {
            GraphVersion draft = store.replaceDraft(tenant, projectId, ModelFactory.createDefaultModel(),
                    new AuditedActor(req.userId()));
            return OperatorResult.success(Map.of(
                    "draftVersionId", draft.id().toString(),
                    "appliedMappingIds", "",
                    "deferredMappingIds", deferredIds.get(),
                    "unusedAlignments", unused.get()));
        });
        IntegrationModelService service = new IntegrationModelService(repo, store,
                new OperatorOrchestrator(List.of(operator)), new ObjectMapper(),
                mock(DatasetRepository.class), mock(DataProductService.class));
        IntegrationModel model = repo.getOrCreate(tenant, projectId);
        repo.addSource(tenant, new ModelSource(UUID.randomUUID(), UUID.fromString(tenant.value()),
                model.id(), UUID.randomUUID(), "http://a/Paper", null, null, null, false));
        ModelMapping title = service.addMapping(tenant, projectId, MappingKinds.DATATYPE,
                "http://a/title", "http://b/name", "title", actor, null);
        ModelMapping ghost = service.addMapping(tenant, projectId, MappingKinds.CLASS,
                "http://a/Paper", "http://c/Ghost", "Paper", actor, null);
        deferredIds.set(title.id() + "," + ghost.id());
        unused.set("[{\"mappingId\":\"" + title.id() + "\",\"iriA\":\"http://a/title\",\"iriB\":\"http://b/name\","
                + "\"label\":\"title\",\"type\":\"datatype\",\"reason\":\"Its classes, Paper and Article, are not"
                + " aligned into one integrated class yet\",\"classA\":\"http://a/Paper\",\"classB\":\"http://b/Article\"},"
                + "{\"mappingId\":\"" + ghost.id() + "\",\"iriA\":\"http://a/Paper\",\"iriB\":\"http://c/Ghost\","
                + "\"label\":\"Paper\",\"type\":\"class\",\"reason\":\"Ghost is not in the schema of any source\"}]");

        service.rebuildToDraft(tenant, projectId, actor);

        assertThat(application(title)).satisfies(app -> {
            assertThat(app.state()).isEqualTo(MappingApplicationState.DEFERRED);
            assertThat(app.reason()).isEqualTo("Its classes, Paper and Article, are not aligned into one integrated class yet");
        });
        assertThat(application(ghost).reason()).isEqualTo("Ghost is not in the schema of any source");
    }

    @Test
    @DisplayName("an operator that names no reason still leaves a sentence, never a blank")
    void noReasonFallsBackToASentence() {
        Operator operator = StubOperator.of("schema-integration", req -> {
            GraphVersion draft = store.replaceDraft(tenant, projectId, ModelFactory.createDefaultModel(),
                    new AuditedActor(req.userId()));
            String ids = String.join(",", repo.load(tenant, projectId).mappings().stream()
                    .map(m -> m.id().toString()).toList());
            return OperatorResult.success(Map.of(
                    "draftVersionId", draft.id().toString(),
                    "appliedMappingIds", "",
                    "deferredMappingIds", ids));
        });
        IntegrationModelService service = new IntegrationModelService(repo, store,
                new OperatorOrchestrator(List.of(operator)), new ObjectMapper(),
                mock(DatasetRepository.class), mock(DataProductService.class));
        IntegrationModel model = repo.getOrCreate(tenant, projectId);
        repo.addSource(tenant, new ModelSource(UUID.randomUUID(), UUID.fromString(tenant.value()),
                model.id(), UUID.randomUUID(), "http://a/Paper", null, null, null, false));
        ModelMapping m = service.addMapping(tenant, projectId, MappingKinds.DATATYPE,
                "http://a/title", "http://b/name", "title", actor, null);

        service.rebuildToDraft(tenant, projectId, actor);

        assertThat(application(m).reason()).isEqualTo("deferred by integration run");
    }

    private MappingApplication application(ModelMapping m) {
        return repo.findMappingApplication(tenant, m.id()).orElseThrow();
    }
}
