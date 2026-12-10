package edu.upc.dtak.aran.app.e2e;

import static edu.upc.dtak.aran.app.testsupport.SourceGraphs.align;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.source.SnapshotFormats;
import edu.upc.dtak.aran.core.source.SourceDescriptor;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.testing.InMemoryGraphStore;
import edu.upc.dtak.aran.operators.bootstrapping.BootstrapEngine;
import edu.upc.dtak.aran.operators.bootstrapping.CsvConnector;
import edu.upc.dtak.aran.operators.bootstrapping.WrapperGenerator;
import edu.upc.dtak.aran.operators.queryengine.DuckDbExecutor;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalogOperator;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser;
import edu.upc.dtak.aran.operators.queryengine.plan.OqlPlanner;
import edu.upc.dtak.aran.operators.queryengine.plan.PlanExecutor;
import edu.upc.dtak.aran.operators.schemaintegration.SchemaIntegrationOperator;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.apache.calcite.rel.RelNode;
import org.apache.jena.rdf.model.Model;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Two projects of one organisation, each with a class labelled {@code Papers} over a source of its
 * own, compiled, promoted and queried through the real pipeline — bootstrap, schema integration,
 * the catalog read off each project's live graph, and DuckDB. Before each project had a live schema
 * of its own, the second compile replaced the first project's classes, or was refused for minting
 * the same IRI. No Docker: the file connector is pure and the graph store is in memory.
 */
@DisplayName("Two projects' schemas live side by side: same labels, own rows, own versions, no joins across")
class ProjectSchemasSideBySideTest {

    private static final String NS = "http://www.essi.upc.edu/DTIM/NextiaDI/";
    private static final String TENANT = UUID.randomUUID().toString();
    private static final UUID USER = UUID.randomUUID();

    private final TenantContext tenant = new TenantContext(TENANT);
    private final ObjectMapper om = new ObjectMapper();
    private final InMemoryGraphStore store = new InMemoryGraphStore();
    private final SchemaIntegrationOperator integration =
            new SchemaIntegrationOperator(store, om, mock(DatasetRepository.class));
    private final List<Path> tempFiles = new ArrayList<>();
    private final Map<String, Path> snapshots = new HashMap<>();

    private final UUID projectA = UUID.randomUUID();
    private final UUID projectB = UUID.randomUUID();
    private final String papersA = UUID.randomUUID().toString();
    private final String booksA = UUID.randomUUID().toString();
    private final String papersB = UUID.randomUUID().toString();

    @AfterEach
    void cleanUp() throws IOException {
        for (Path p : tempFiles) {
            Files.deleteIfExists(p);
        }
    }

    @Test
    @DisplayName("same-labelled classes compile, publish and answer each project's own rows")
    void sameLabelsSideBySide() throws Exception {
        bootstrap(papersA, "papers", "title\nAlpha\nBeta\n");
        bootstrap(papersB, "papers", "title\nGamma\n");

        GraphVersion a1 = promote(projectA, compile(projectA, List.of(papersA), papersA));
        GraphVersion b1 = promote(projectB, compile(projectB, List.of(papersB), papersB));

        assertThat(a1.versionNumber()).as("numbering starts at 1 in each project").isEqualTo(1);
        assertThat(b1.versionNumber()).isEqualTo(1);
        assertThat(rows(projectA, "SELECT Papers.title FROM Papers"))
                .containsExactlyInAnyOrder(List.of("Alpha"), List.of("Beta"));
        assertThat(rows(projectB, "SELECT Papers.title FROM Papers"))
                .containsExactlyInAnyOrder(List.<Object>of("Gamma"));
    }

    @Test
    @DisplayName("a promote in B leaves A's live schema, version and rows as they were")
    void aPromoteInBLeavesA() throws Exception {
        bootstrap(papersA, "papers", "title\nAlpha\n");
        bootstrap(papersB, "papers", "title\nGamma\n");
        GraphVersion a1 = promote(projectA, compile(projectA, List.of(papersA), papersA));
        promote(projectB, compile(projectB, List.of(papersB), papersB));

        GraphVersion b2 = promote(projectB, compile(projectB, List.of(papersB), papersB));

        assertThat(b2.versionNumber()).isEqualTo(2);
        assertThat(store.currentVersion(tenant, projectA).id()).isEqualTo(a1.id());
        assertThat(rows(projectA, "SELECT Papers.title FROM Papers")).containsExactly(List.<Object>of("Alpha"));
    }

    @Test
    @DisplayName("no query joins across projects: a class only another project has is not in this one's schema")
    void noCrossProjectJoin() throws Exception {
        bootstrap(papersA, "papers", "title\nAlpha\n");
        bootstrap(booksA, "books", "title\nOdyssey\n");
        bootstrap(papersB, "papers", "title\nGamma\n");
        promote(projectA, compile(projectA, List.of(papersA), papersA));
        promote(projectB, compile(projectB, List.of(papersB, booksA), papersB, booksA));

        MappingCatalog a = catalog(projectA);
        assertThat(a.classes().keySet()).noneMatch(iri -> iri.endsWith("/Books"));
        assertThatThrownBy(() -> rows(projectA, "SELECT Books.bookTitle FROM Books"))
                .as("project A's schema has no Books, whatever project B promoted")
                .hasMessageContaining("Books");
    }

    // ── helpers ─────────────────────────────────────────────────────────────

    private void bootstrap(String datasetId, String name, String csv) throws IOException {
        Path file = Files.createTempFile("aran-side-" + name + "-", ".csv");
        tempFiles.add(file);
        Files.writeString(file, csv);
        snapshots.put(datasetId, file);
        SourceDescriptor descriptor = SourceDescriptor.ofFile(datasetId, name, "snap-" + datasetId, null,
                name + ".csv", null, csv.getBytes(StandardCharsets.UTF_8));
        Model schema = new CsvConnector().introspect(descriptor).rdfs();
        WrapperGenerator.attachPerClassWrappers(schema);
        store.addTriples(tenant, BootstrapEngine.sourceGraphUri(datasetId), schema);
    }

    /** A compile in {@code project} labelling each named dataset's class after its own name, capitalised. */
    private OperatorResult compile(UUID project, List<String> datasets, String... promoted) throws Exception {
        List<Map<String, String>> alignments = new ArrayList<>();
        for (String datasetId : promoted) {
            String name = snapshots.get(datasetId).getFileName().toString().startsWith("aran-side-papers")
                    ? "papers" : "books";
            String cls = NS + "source/" + datasetId + "/" + name;
            String label = Character.toUpperCase(name.charAt(0)) + name.substring(1);
            // A class aligned with itself promotes it under the label, as a one-source class.
            alignments.add(align(cls, cls, label, "class"));
            alignments.add(align(cls + "/title", cls + "/title", name.equals("papers") ? "title" : "bookTitle",
                    "datatype"));
        }
        Map<String, String> params = new LinkedHashMap<>();
        params.put("sourceDatasetIds", om.writeValueAsString(datasets));
        params.put("alignments", om.writeValueAsString(alignments));
        params.put("modelId", UUID.randomUUID().toString());
        params.put("projectId", project.toString());
        OperatorResult result = integration.execute(new OperatorRequest(TENANT, USER, "compile", params));
        assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();
        return result;
    }

    private GraphVersion promote(UUID project, OperatorResult compiled) {
        return store.promote(tenant, project, UUID.fromString(compiled.data().get("draftVersionId")),
                new AuditedActor(USER));
    }

    private MappingCatalog catalog(UUID project) {
        return new MappingCatalogOperator(store, null).getCatalog(tenant, project);
    }

    private List<List<Object>> rows(UUID project, String oql) throws Exception {
        MappingCatalog catalog = catalog(project);
        DuckDbExecutor.SnapshotResolver resolver = ds ->
                SnapshotFormats.readExpression("CSV", snapshots.get(ds).toAbsolutePath().toString());
        RelNode logical = new OqlPlanner(catalog).lower(OqlParser.parse(oql));
        String sql = PlanExecutor.toSqlFromOptimized(PlanExecutor.optimize(logical));
        try (DuckDbExecutor exec = new DuckDbExecutor(catalog, resolver)) {
            exec.prepare();
            return exec.run(sql).rows();
        }
    }
}
