package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.MappingKinds;
import edu.upc.dtak.aran.core.domain.ModelMapping;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.fake.FakeGraphStore;
import edu.upc.dtak.aran.core.fake.InMemoryIntegrationModelRepository;
import edu.upc.dtak.aran.core.fake.StubOperator;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * "Compile validates" (UI audit J4-P5, J4-F8): the model can be asked what a rebuild would do —
 * which integrated classes, under which names, and which accepted alignments would wait and why —
 * without a run being started, a draft superseded or a graph written.
 */
@DisplayName("Validating a model before a rebuild (J4-P5, J4-F8)")
class ModelValidationServiceTest {

    private final TenantContext tenant = new TenantContext(UUID.randomUUID().toString());
    private final UUID projectId = UUID.randomUUID();
    private final InMemoryIntegrationModelRepository repo = new InMemoryIntegrationModelRepository();
    private final AtomicReference<OperatorRequest> sent = new AtomicReference<>();

    private IntegrationModelService serviceAnswering(OperatorResult answer) {
        Operator operator = StubOperator.of("schema-integration", request -> {
            sent.set(request);
            return answer;
        });
        return new IntegrationModelService(repo, new FakeGraphStore(), new OperatorOrchestrator(List.of(operator)),
                new ObjectMapper(), mock(DatasetRepository.class), mock(DataProductService.class));
    }

    private void enrol(UUID datasetId) {
        IntegrationModel model = repo.getOrCreate(tenant, projectId);
        repo.addSource(tenant, new ModelSource(UUID.randomUUID(), UUID.fromString(tenant.value()),
                model.id(), datasetId, "http://src/" + datasetId + "/c", null, null, null, false));
    }

    @Test
    @DisplayName("sends the enrolled sources and accepted alignments to validate, and reads its report")
    void readsTheReport() {
        UUID d1 = UUID.randomUUID();
        enrol(d1);
        UUID applied = UUID.randomUUID();
        UUID deferred = UUID.randomUUID();
        IntegrationModelService service = serviceAnswering(OperatorResult.success(Map.of(
                "integratedClasses", "[{\"iri\":\"http://i/Person\",\"name\":\"Person\",\"sourceClasses\":[\"http://a/P\",\"http://b/E\"]}]",
                "appliedMappingIds", applied.toString(),
                "deferredMappingIds", deferred.toString(),
                "unusedAlignments", "[{\"mappingId\":\"" + deferred + "\",\"iriA\":\"http://a/name\",\"iriB\":\"http://b/full\","
                        + "\"label\":\"name\",\"type\":\"datatype\",\"reason\":\"Its classes, P and E, are not aligned\","
                        + "\"classA\":\"http://a/P\",\"classB\":\"http://b/E\"}]")));
        ModelMapping m = service.addMapping(tenant, projectId, MappingKinds.CLASS, "http://a/P", "http://b/E",
                "Person", null, null);

        IntegrationModelService.ModelValidation v = service.validateModel(tenant, projectId);

        assertThat(sent.get().operation()).isEqualTo("validate");
        // The operator refuses a check that names no project: a draft belongs to one.
        assertThat(sent.get().parameters().get("projectId")).isEqualTo(projectId.toString());
        assertThat(sent.get().parameters().get("sourceDatasetIds")).contains(d1.toString());
        assertThat(sent.get().parameters().get("alignments")).contains(m.id().toString());
        assertThat(v.status()).isEqualTo("ok");
        assertThat(v.integratedClasses()).singleElement().satisfies(c -> {
            assertThat(c.name()).isEqualTo("Person");
            assertThat(c.sourceClasses()).containsExactly("http://a/P", "http://b/E");
        });
        assertThat(v.appliedMappingIds()).containsExactly(applied);
        assertThat(v.deferred()).singleElement().satisfies(d -> {
            assertThat(d.mappingId()).isEqualTo(deferred);
            assertThat(d.reason()).contains("not aligned");
            assertThat(d.classA()).isEqualTo("http://a/P");
        });
        // Nothing was started or written.
        assertThat(repo.load(tenant, projectId).model().activeIntegrationRunId()).isNull();
        assertThat(repo.latestDraftRun(tenant, repo.getOrCreate(tenant, projectId).id())).isEmpty();
    }

    @Test
    @DisplayName("a refused alignment is a validation result, not an error")
    void aRefusalIsAResult() {
        enrol(UUID.randomUUID());
        IntegrationModelService service = serviceAnswering(
                OperatorResult.failure("INVALID_ALIGNMENT", "http://a/P is not an rdfs:Class"));

        IntegrationModelService.ModelValidation v = service.validateModel(tenant, projectId);

        assertThat(v.status()).isEqualTo("invalid");
        assertThat(v.errorCode()).isEqualTo("INVALID_ALIGNMENT");
        assertThat(v.message()).contains("rdfs:Class");
        assertThat(v.detail()).isEmpty();
    }

    @Test
    @DisplayName("a refusal's detail — the alignment it was working on — is reported beside its sentence")
    void aRefusalCarriesItsDetail() {
        enrol(UUID.randomUUID());
        String mapping = UUID.randomUUID().toString();
        IntegrationModelService service = serviceAnswering(OperatorResult.failure("INVALID_ALIGNMENT",
                "Invalid CLASS alignment (Person): http://a/P is not an rdfs:Class",
                Map.of("mappingId", mapping, "classIri", "http://a/P")));

        IntegrationModelService.ModelValidation v = service.validateModel(tenant, projectId);

        assertThat(v.message()).isEqualTo("Invalid CLASS alignment (Person): http://a/P is not an rdfs:Class");
        assertThat(v.detail()).containsEntry("mappingId", mapping).containsEntry("classIri", "http://a/P");
    }

    @Test
    @DisplayName("a model with no enrolled source says so without asking the operator")
    void noSources() {
        IntegrationModelService service = serviceAnswering(OperatorResult.success(Map.of()));

        assertThat(service.validateModel(tenant, projectId).status()).isEqualTo("empty");
        assertThat(sent.get()).isNull();
    }
}
