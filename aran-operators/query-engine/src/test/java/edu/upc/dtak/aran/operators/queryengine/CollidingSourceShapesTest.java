package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.testing.TestProjects;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.spi.ILoggingEvent;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.NxVocab;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.testing.LogCapture;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.rdf.model.Statement;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;
import org.apache.jena.vocabulary.XSD;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Two shapes the engine cannot serve, read through the real catalogue and DDL. They are why
 * alignment refuses them: the {@code w_} and {@code u_} view names are keyed by dataset and
 * integrated class, and an integrated class's view has one column per integrated property.
 */
@DisplayName("Shapes the views cannot hold: two classes of one dataset, two columns of one class")
class CollidingSourceShapesTest {

    private static final String DATASET = "ds1";
    private static final String SRC = NxVocab.SOURCE_NS + DATASET + "/";
    private static final String INT = NxVocab.NS + "integration/";

    private static Model graph(List<Statement> statements) {
        Model m = ModelFactory.createDefaultModel();
        m.add(statements);
        return m;
    }

    private static MappingCatalog catalogOf(Model m) {
        GraphStore graphStore = mock(GraphStore.class);
        when(graphStore.currentVersion(any(), any())).thenReturn(new GraphVersion(UUID.randomUUID(),
                UUID.randomUUID(), TestProjects.DEFAULT, 1, "ACTIVE", Instant.now(), UUID.randomUUID(), Instant.now(), "t"));
        when(graphStore.query(any(), anyString())).thenReturn(m);
        return new MappingCatalogOperator(graphStore, null)
                .getCatalog(new TenantContext(UUID.randomUUID().toString()), TestProjects.DEFAULT);
    }

    /** A source class of {@link #DATASET} under {@code intClass}, as bootstrap and alignment leave it. */
    private static void sourceClass(Model m, String srcClass, Resource intClass, String wrapper) {
        Resource cls = m.createResource(srcClass);
        m.add(cls, RDF.type, RDFS.Class);
        m.add(cls, m.createProperty(NxVocab.DATASET_ID), DATASET);
        m.add(cls, m.createProperty(NxVocab.WRAPPER_SQL), wrapper);
        m.add(cls, RDFS.subClassOf, intClass);
    }

    private static void column(Model m, String prop, String srcClass, Resource intProp) {
        Resource p = m.createResource(prop);
        m.add(p, RDF.type, RDF.Property);
        m.add(p, RDFS.domain, m.createResource(srcClass));
        m.add(p, RDFS.range, XSD.xstring);
        m.add(p, RDFS.subPropertyOf, intProp);
    }

    private static Resource integrated(Model m, String iri, Resource type) {
        Resource r = m.createResource(iri);
        m.add(r, RDF.type, m.createResource(NxVocab.INTEGRATED_RESOURCE));
        m.add(r, RDF.type, type);
        return r;
    }

    @Test
    @DisplayName("two classes of one JSON dataset under one class get one w_ and one u_ name: the second"
            + " view replaces the first, which the int_ view still reads")
    void twoClassesOfOneDatasetShareOneViewName() {
        // The finding's minimal case: {"authors": [{"name": …}], "reviewers": [{"name": …}]},
        // classes authors and reviewers aligned as Person, both name columns aligned as name.
        Model m = ModelFactory.createDefaultModel();
        Resource person = integrated(m, INT + "Person", RDFS.Class);
        Resource name = integrated(m, INT + "name", RDF.Property);
        String authors = SRC + "doc.authors";
        String reviewers = SRC + "doc.reviewers";
        sourceClass(m, authors, person, "SELECT a.name AS \"" + authors + "/name\" FROM ${SNAPSHOT}");
        sourceClass(m, reviewers, person, "SELECT r.name AS \"" + reviewers + "/name\" FROM ${SNAPSHOT}");
        column(m, authors + "/name", authors, name);
        column(m, reviewers + "/name", reviewers, name);

        MappingCatalog catalog = catalogOf(m);
        List<String> ddl = DuckDbExecutor.buildDdl(catalog, ds -> "read_json('x.json')");

        assertThat(catalog.classes().get(person.getURI()).sources())
                .extracting(MappingCatalog.SourceView::datasetId).containsExactly(DATASET, DATASET);
        String wrapperView = ViewNames.wrapperView(DATASET, person.getURI());
        String member = ViewNames.unionMember(DATASET, person.getURI());
        assertThat(ddl.stream().filter(s -> s.startsWith("CREATE OR REPLACE VIEW " + wrapperView + " ")))
                .as("both wrappers are created under one name, so the second replaces the first")
                .hasSize(2);
        assertThat(ddl.stream().filter(s -> s.startsWith("CREATE OR REPLACE VIEW " + member + " ")))
                .hasSize(2);
        assertThat(ddl.stream().filter(s -> s.startsWith("CREATE OR REPLACE VIEW "
                        + ViewNames.intView(person.getURI()) + " ")).findFirst().orElseThrow())
                .as("int_ unions two projections over the one surviving wrapper view")
                .contains("FROM " + wrapperView + " UNION ALL ")
                .endsWith("FROM " + wrapperView);
    }

    private static List<Statement> twoColumnsOfOneClass() {
        Model m = ModelFactory.createDefaultModel();
        Resource person = integrated(m, INT + "P", RDFS.Class);
        Resource name = integrated(m, INT + "name", RDF.Property);
        String a = SRC + "A";
        sourceClass(m, a, person, "SELECT * FROM ${SNAPSHOT}");
        column(m, a + "/first_name", a, name);
        column(m, a + "/last_name", a, name);
        return m.listStatements().toList();
    }

    @Test
    @DisplayName("two columns of one class under one property: the catalogue serves the first by IRI"
            + " whatever order the graph holds them in, and says which it left out")
    void twoColumnsOfOneClassReadTheSameEveryTime() {
        List<Statement> statements = twoColumnsOfOneClass();
        List<Statement> reversed = new ArrayList<>(statements);
        java.util.Collections.reverse(reversed);

        List<String> served = new ArrayList<>();
        List<ILoggingEvent> events = LogCapture.capture(MappingCatalogOperator.class, () -> {
            for (List<Statement> order : List.of(statements, reversed)) {
                MappingCatalog.SourceView view = catalogOf(graph(order)).classes()
                        .get(INT + "P").sources().get(0);
                served.add(view.columnMap().get(INT + "name"));
            }
        });

        assertThat(served).containsExactly(SRC + "A/first_name", SRC + "A/first_name");
        LogCapture.assertWarned(events, INT + "name", SRC + "A/last_name", SRC + "A/first_name");
    }
}
