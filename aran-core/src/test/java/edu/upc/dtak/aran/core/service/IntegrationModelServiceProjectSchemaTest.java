package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.IntegrationRunStatus;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import edu.upc.dtak.aran.core.fake.InMemoryIntegrationModelRepository;
import edu.upc.dtak.aran.core.fake.StubOperator;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * One live schema per project: a compile writes its project's draft, a promote replaces only that
 * project's live graph, and the generic promote of a model draft still goes through its run (J4-F2).
 */
@DisplayName("IntegrationModelService — one live schema per project")
class IntegrationModelServiceProjectSchemaTest {

    private static final String NS = "http://www.essi.upc.edu/DTIM/NextiaDI/integration/";

    private final TenantContext tenant = new TenantContext(UUID.randomUUID().toString());
    private final UUID actor = UUID.randomUUID();
    private final UUID projectA = UUID.randomUUID();
    private final UUID projectB = UUID.randomUUID();

    private final InMemoryIntegrationModelRepository repo = new InMemoryIntegrationModelRepository();
    private final SchemaVersionServiceRollbackTest.InMemoryGraphVersionPort port =
            new SchemaVersionServiceRollbackTest.InMemoryGraphVersionPort(tenant);
    private final SchemaVersionServiceRollbackTest.InMemoryNamedGraphStore store =
            new SchemaVersionServiceRollbackTest.InMemoryNamedGraphStore(port);

    /** What the stub compile writes for each project: the local names of its classes. */
    private final Map<String, List<String>> classesByProject = new HashMap<>();

    private final DatasetRepository datasets = mock(DatasetRepository.class);
    private final DataRepositoryRepository repositories = mock(DataRepositoryRepository.class);
    private final DataProductService products = mock(DataProductService.class);

    private final IntegrationModelService service = new IntegrationModelService(repo, store,
            new OperatorOrchestrator(List.of(stubCompiler())), new ObjectMapper(),
            datasets, products, Optional.of(repositories));

    /** A schema-integration stand-in whose draft holds exactly the classes its project declares. */
    private Operator stubCompiler() {
        return StubOperator.of("schema-integration", req -> {
            Model graph = graphOf(classesByProject.getOrDefault(req.parameters().get("projectId"), List.of()));
            return StubOperator.draftWritten(store, tenant, req, graph);
        });
    }

    private static Model graphOf(List<String> localNames) {
        Model graph = ModelFactory.createDefaultModel();
        for (String name : localNames) {
            graph.add(graph.createResource(NS + name), RDF.type, RDFS.Class);
        }
        return graph;
    }

    /** Compile a project with the given classes; returns the run id. */
    private UUID compile(UUID project, String... classes) {
        classesByProject.put(project.toString(), List.of(classes));
        return UUID.fromString(service.rebuildToDraft(tenant, project, actor).get("integrationRunId"));
    }

    private UUID draftOf(UUID runId) {
        return repo.findRun(tenant, runId).orElseThrow().draftVersionId();
    }

    private Model live(UUID project) {
        return store.query(tenant, "GRAPH <" + SchemaGraphs.active(project) + ">");
    }

    /** A dataset whose repository belongs to {@code project}. */
    private UUID datasetOf(UUID project) {
        UUID datasetId = UUID.randomUUID();
        UUID repositoryId = UUID.randomUUID();
        when(datasets.findById(tenant, datasetId)).thenReturn(Optional.of(
                new Dataset(datasetId, repositoryId, "authors.csv", "", "snap-1")));
        when(repositories.findById(tenant, repositoryId)).thenReturn(Optional.of(new FileSystemRepository(
                repositoryId, project, UUID.fromString(tenant.value()), "uploads", "")));
        return datasetId;
    }

    @Test
    @DisplayName("two projects with the same class names each promote their own live schema")
    void sameLabelledClassesLiveSideBySide() {
        service.promoteRun(tenant, projectA, compile(projectA, "Author", "Paper"), actor);
        service.promoteRun(tenant, projectB, compile(projectB, "Author"), actor);

        assertThat(live(projectA).contains(live(projectA).createResource(NS + "Paper"), RDF.type, RDFS.Class))
                .as("B's promote must not replace A's live schema")
                .isTrue();
        assertThat(live(projectB).contains(live(projectB).createResource(NS + "Paper"), RDF.type, RDFS.Class))
                .isFalse();
        assertThat(store.currentVersion(tenant, projectA).projectId()).isEqualTo(projectA);
        assertThat(store.currentVersion(tenant, projectB).projectId()).isEqualTo(projectB);
    }

    @Test
    @DisplayName("a promote in B leaves A's live version, version list and products alone")
    void aPromoteInBLeavesA() {
        GraphVersion a = service.promoteRun(tenant, projectA, compile(projectA, "Author"), actor);
        List<GraphVersion> aVersions = port.findAll(tenant, projectA);
        org.mockito.Mockito.clearInvocations(products);

        GraphVersion b = service.promoteRun(tenant, projectB, compile(projectB, "Venue"), actor);

        assertThat(b.versionNumber()).as("version numbers start at 1 in each project").isEqualTo(1);
        assertThat(a.versionNumber()).isEqualTo(1);
        assertThat(store.currentVersion(tenant, projectA).id()).isEqualTo(a.id());
        assertThat(port.findAll(tenant, projectA)).isEqualTo(aVersions);
        verify(products).markStaleForVersionChange(tenant, projectB);
        verify(products, never()).markStaleForVersionChange(any(), eq(projectA));
    }

    @Test
    @DisplayName("promoting a run of another project's model is not found, in the words of an unknown run")
    void aRunOfAnotherProjectIsNotFound() {
        UUID theirRun = compile(projectB, "Venue");
        UUID noRun = UUID.randomUUID();

        assertThatThrownBy(() -> service.promoteRun(tenant, projectA, theirRun, actor))
                .isInstanceOf(ResourceNotFoundException.class)
                .hasMessage("Run not found: " + theirRun);
        assertThatThrownBy(() -> service.promoteRun(tenant, projectA, noRun, actor))
                .isInstanceOf(ResourceNotFoundException.class)
                .hasMessage("Run not found: " + noRun);
        assertThat(port.findAll(tenant, projectA)).as("nothing of A moved").isEmpty();
    }

    @Test
    @DisplayName("a compile refuses a model source whose dataset belongs to another project")
    void aCompileRefusesAnotherProjectsDataset() {
        IntegrationModel model = repo.getOrCreate(tenant, projectA);
        repo.addSource(tenant, new ModelSource(UUID.randomUUID(), UUID.fromString(tenant.value()),
                model.id(), datasetOf(projectB), NS + "Author", null, null, null, false));

        UUID theirs = repo.load(tenant, projectA).sources().getFirst().datasetId();
        assertThatThrownBy(() -> compile(projectA, "Author"))
                .isInstanceOf(JobFailureException.class)
                .hasMessageContaining("not a dataset of this project")
                .isInstanceOfSatisfying(JobFailureException.class, e -> assertThat(e.detail())
                        .as("the id the model already holds, and no name")
                        .containsExactly(Map.entry("datasetId", theirs.toString())));
        IntegrationModelService.ModelValidation check = service.validateModel(tenant, projectA);
        assertThat(check.status()).as("the Check says so before a compile").isEqualTo("invalid");
        assertThat(check.errorCode()).isEqualTo("DATASET_OF_ANOTHER_PROJECT");
        assertThat(check.detail()).containsExactly(Map.entry("datasetId", theirs.toString()));
        assertThat(port.findAll(tenant, projectA)).as("nothing was drafted").isEmpty();
    }

    @Test
    @DisplayName("enrolling or suggesting over another project's dataset is not found, whoever calls the service")
    void enrolmentAndSuggestionTakeOnlyTheProjectsDatasets() {
        UUID ours = datasetOf(projectA);
        UUID theirs = datasetOf(projectB);

        assertThatThrownBy(() -> service.addSource(tenant, projectA, theirs))
                .isInstanceOf(ResourceNotFoundException.class)
                .as("the sentence of a dataset that does not exist, word for word")
                .hasMessage("Dataset not found: " + theirs);
        assertThatThrownBy(() -> service.suggest(tenant, projectA, ours, theirs, actor))
                .isInstanceOf(ResourceNotFoundException.class);
        assertThatThrownBy(() -> service.suggest(tenant, projectA, theirs, ours, actor))
                .isInstanceOf(ResourceNotFoundException.class);
        assertThat(repo.load(tenant, projectA).sources()).as("nothing was enrolled").isEmpty();
        assertThat(repo.load(tenant, projectA).mappings()).as("nothing was suggested").isEmpty();
    }

    @Test
    @DisplayName("J4-F2: a model draft promoted from Schema versions becomes that model's baseline")
    void genericPromoteOfAModelDraftDelegatesToTheRun() {
        UUID run = compile(projectA, "Author");

        GraphVersion promoted = service.promoteDraftVersion(tenant, projectA, draftOf(run), actor);

        IntegrationModel model = repo.getOrCreate(tenant, projectA);
        assertThat(model.activeIntegrationRunId())
                .as("without this the next incremental add is refused NO_BASELINE")
                .isEqualTo(run);
        assertThat(repo.findRun(tenant, run).orElseThrow().status()).isEqualTo(IntegrationRunStatus.PROMOTED);
        assertThat(store.currentVersion(tenant, projectA).id()).isEqualTo(promoted.id());
    }

    @Test
    @DisplayName("J4-F2: a superseded draft is refused, not promoted behind its model's back")
    void genericPromoteOfASupersededDraftIsRefused() {
        UUID first = compile(projectA, "Author");
        compile(projectA, "Author", "Paper");

        assertThatThrownBy(() -> service.promoteDraftVersion(tenant, projectA, draftOf(first), actor))
                .isInstanceOfSatisfying(PromoteConflictException.class,
                        e -> assertThat(e.errorCode()).isEqualTo(PromoteConflictException.DRAFT_SUPERSEDED));
        assertThat(store.currentVersion(tenant, projectA)).isNull();
    }
}
