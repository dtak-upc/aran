package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.IntegrationRun;
import edu.upc.dtak.aran.core.domain.IntegrationRunMode;
import edu.upc.dtak.aran.core.domain.MappingKinds;
import edu.upc.dtak.aran.core.domain.ModelMapping;
import edu.upc.dtak.aran.core.fake.InMemoryIntegrationModelRepository;
import edu.upc.dtak.aran.core.fake.StubOperator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * A full rebuild reads the model when it starts. An edit made after that is not in its draft, so
 * promoting the draft must leave the model marked for a rebuild instead of clearing the mark, and
 * say so.
 */
@DisplayName("IntegrationModelService — a promote keeps the rebuild mark for edits its draft lacks")
class RebuildMarkAfterPromoteTest {

    private final TenantContext tenant = new TenantContext(UUID.randomUUID().toString());
    private final UUID actor = UUID.randomUUID();
    private final UUID project = UUID.randomUUID();

    /** Runs just before a mapping write lands: the moment a rebuild may start between two statements. */
    private Runnable beforeMappingWrite = () -> { };

    private final InMemoryIntegrationModelRepository repo = new InMemoryIntegrationModelRepository() {
        @Override
        public synchronized void updateMappingStatus(TenantContext t, UUID mappingId, String status) {
            beforeMappingWrite.run();
            super.updateMappingStatus(t, mappingId, status);
        }

        @Override
        public synchronized void deleteMapping(TenantContext t, UUID mappingId) {
            beforeMappingWrite.run();
            super.deleteMapping(t, mappingId);
        }
    };
    private final SchemaVersionServiceRollbackTest.InMemoryGraphVersionPort port =
            new SchemaVersionServiceRollbackTest.InMemoryGraphVersionPort(tenant);
    private final SchemaVersionServiceRollbackTest.InMemoryNamedGraphStore store =
            new SchemaVersionServiceRollbackTest.InMemoryNamedGraphStore(port);

    private final IntegrationModelService service = new IntegrationModelService(repo, store,
            new OperatorOrchestrator(List.of(StubOperator.of("schema-integration",
                    req -> StubOperator.draftWritten(store, tenant, req, schema())))),
            new ObjectMapper(), mock(DatasetRepository.class), mock(DataProductService.class));

    @Test
    @DisplayName("a wrapper saved after the rebuild read the model: the promote keeps the mark, and an incremental add is refused")
    void wrapperSavedDuringTheRebuild() {
        promote(rebuild());
        UUID second = rebuild();
        service.setWrapper(tenant, project, UUID.randomUUID(), "http://ex/A/Paper", null);

        IntegrationModelService.PromoteOutcome outcome =
                service.promoteRunWithOutcome(tenant, project, second, actor);

        assertThat(outcome.laterModelChanges()).isTrue();
        assertThat(model().rebuildRequired()).isTrue();
        assertThatThrownBy(() -> service.incrementalIntegrateToDraft(tenant, project, UUID.randomUUID(), actor))
                .isInstanceOf(JobFailureException.class)
                .extracting(e -> ((JobFailureException) e).errorCode())
                .isEqualTo("REBUILD_REQUIRED");
    }

    @Test
    @DisplayName("an applied alignment rejected after the rebuild read the model: the promote keeps the mark")
    void appliedAlignmentRejectedDuringTheRebuild() {
        ModelMapping mapping = service.addMapping(tenant, project, MappingKinds.CLASS,
                "http://ex/A/Paper", "http://ex/B/Article", "Paper", actor, null);
        UUID first = rebuild();
        GraphVersion v1 = promote(first);
        repo.markMappingsApplied(tenant, first, v1.id(), List.of(mapping.id()));
        UUID second = rebuild();
        service.reviewMapping(tenant, project, mapping.id(), ModelMapping.REJECTED, null, null);

        assertThat(service.promoteRunWithOutcome(tenant, project, second, actor).laterModelChanges()).isTrue();
        assertThat(model().rebuildRequired()).isTrue();
    }

    @Test
    @DisplayName("a rebuild that starts as an applied alignment's reject is written read the old alignment: the promote keeps the mark")
    void rebuildStartingJustBeforeARejectLands() {
        ModelMapping mapping = appliedAlignment();
        UUID[] second = new UUID[1];
        beforeMappingWrite = () -> {
            beforeMappingWrite = () -> { };
            second[0] = rebuild();
        };
        service.reviewMapping(tenant, project, mapping.id(), ModelMapping.REJECTED, null, null);

        assertThat(service.promoteRunWithOutcome(tenant, project, second[0], actor).laterModelChanges()).isTrue();
        assertThat(model().rebuildRequired()).isTrue();
    }

    @Test
    @DisplayName("a rebuild that starts as an applied alignment's delete is written read the old alignment: the promote keeps the mark")
    void rebuildStartingJustBeforeADeleteLands() {
        ModelMapping mapping = appliedAlignment();
        UUID[] second = new UUID[1];
        beforeMappingWrite = () -> {
            beforeMappingWrite = () -> { };
            second[0] = rebuild();
        };
        service.deleteMapping(tenant, project, mapping.id());

        assertThat(service.promoteRunWithOutcome(tenant, project, second[0], actor).laterModelChanges()).isTrue();
        assertThat(model().rebuildRequired()).isTrue();
    }

    @Test
    @DisplayName("a suggestion rejected while a draft waits is no model change: the promote clears the mark")
    void suggestionRejectedWhileADraftWaits() {
        promote(rebuild());
        ModelMapping suggestion = suggestion();
        UUID second = rebuild();
        service.reviewMapping(tenant, project, suggestion.id(), ModelMapping.REJECTED, null, null);

        assertThat(service.promoteRunWithOutcome(tenant, project, second, actor).laterModelChanges()).isFalse();
        assertThat(model().rebuildRequired()).isFalse();
    }

    @Test
    @DisplayName("a suggestion deleted while a draft waits is no model change: the promote clears the mark")
    void suggestionDeletedWhileADraftWaits() {
        promote(rebuild());
        ModelMapping suggestion = suggestion();
        UUID second = rebuild();
        service.deleteMapping(tenant, project, suggestion.id());

        assertThat(service.promoteRunWithOutcome(tenant, project, second, actor).laterModelChanges()).isFalse();
        assertThat(model().rebuildRequired()).isFalse();
    }

    @Test
    @DisplayName("no baseline yet: an edit during the first rebuild sets the mark at its promote")
    void editDuringTheFirstRebuild() {
        UUID first = rebuild();
        service.setWrapper(tenant, project, UUID.randomUUID(), "http://ex/A/Paper", null);
        assertThat(model().rebuildRequired()).as("no baseline, so the edit alone does not mark").isFalse();

        assertThat(service.promoteRunWithOutcome(tenant, project, first, actor).laterModelChanges()).isTrue();
        assertThat(model().rebuildRequired()).isTrue();
    }

    @Test
    @DisplayName("a rebuild started after the edit clears the mark at its promote")
    void unchangedModelClearsTheMark() {
        promote(rebuild());
        service.setWrapper(tenant, project, UUID.randomUUID(), "http://ex/A/Paper", null);
        assertThat(model().rebuildRequired()).isTrue();

        assertThat(service.promoteRunWithOutcome(tenant, project, rebuild(), actor).laterModelChanges()).isFalse();
        assertThat(model().rebuildRequired()).isFalse();
    }

    @Test
    @DisplayName("a run from before the counter clears the mark, as every rebuild's promote did")
    void runWithoutACounterClearsTheMark() {
        IntegrationModel model = model();
        repo.recordModelChange(tenant, model.id(), true);
        IntegrationRun run = repo.startRun(tenant, model.id(), IntegrationRunMode.REBUILD, null, null, null);
        GraphVersion draft = store.replaceDraft(tenant, project, schema(), new AuditedActor(actor));
        repo.recordDraft(tenant, run.id(), draft.id());

        assertThat(service.promoteRunWithOutcome(tenant, project, run.id(), actor).laterModelChanges()).isFalse();
        assertThat(model().rebuildRequired()).isFalse();
    }

    /** An alignment the promoted baseline applied. */
    private ModelMapping appliedAlignment() {
        ModelMapping mapping = service.addMapping(tenant, project, MappingKinds.CLASS,
                "http://ex/A/Paper", "http://ex/B/Article", "Paper", actor, null);
        UUID first = rebuild();
        repo.markMappingsApplied(tenant, first, promote(first).id(), List.of(mapping.id()));
        return mapping;
    }

    /** A join suggestion, as join discovery keeps one: no compile reads it. */
    private ModelMapping suggestion() {
        return repo.addMapping(tenant, new ModelMapping(UUID.randomUUID(), tenant.uuid(), model().id(),
                MappingKinds.JOIN, "http://ex/A/Paper/id", "http://ex/B/Article/id", "Cites",
                ModelMapping.SUGGESTED, null, actor, null, Instant.now()));
    }

    private UUID rebuild() {
        return UUID.fromString(service.rebuildToDraft(tenant, project, actor).get("integrationRunId"));
    }

    private GraphVersion promote(UUID runId) {
        return service.promoteRun(tenant, project, runId, actor);
    }

    private IntegrationModel model() {
        return repo.getOrCreate(tenant, project);
    }

    private static Model schema() {
        Model graph = ModelFactory.createDefaultModel();
        graph.add(graph.createResource("http://www.essi.upc.edu/DTIM/NextiaDI/integration/Paper"),
                RDF.type, RDFS.Class);
        return graph;
    }
}
