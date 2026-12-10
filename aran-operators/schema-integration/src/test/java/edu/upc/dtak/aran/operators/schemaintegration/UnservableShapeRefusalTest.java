package edu.upc.dtak.aran.operators.schemaintegration;

import static edu.upc.dtak.aran.operators.schemaintegration.TestGraphs.cls;
import static edu.upc.dtak.aran.operators.schemaintegration.TestGraphs.dtp;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import edu.upc.dtak.aran.core.domain.NxVocab;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Two shapes the query engine cannot serve are refused by the integration every compile,
 * incremental step and Check runs: two source classes of one dataset under one integrated class
 * (their views share one name), and two columns of one source class under one integrated
 * property (the class's view has one column for it). {@code CollidingSourceShapesTest} in the
 * query engine shows what each did when it was let through.
 */
@DisplayName("Integration refuses shapes the views cannot hold")
class UnservableShapeRefusalTest {

    private static final String DS = "11111111-1111-1111-1111-111111111111";
    private static final String DOC = NxVocab.SOURCE_NS + DS + "/";
    private static final String OTHER = NxVocab.SOURCE_NS + "22222222-2222-2222-2222-222222222222/";

    private final SchemaIntegrator integrator = new SchemaIntegrator();

    /**
     * One JSON dataset named {@code papers}, as bootstrap leaves it: its top-level class labelled
     * with the dataset's name, and two arrays of objects, each a class labelled with its key.
     */
    private static Model jsonDataset() {
        Model m = ModelFactory.createDefaultModel();
        for (String path : List.of("papers", "papers.authors", "papers.reviewers")) {
            m.add(m.createResource(DOC + path), RDF.type, RDFS.Class);
            m.add(m.createResource(DOC + path), RDFS.label, path.substring(path.lastIndexOf('.') + 1));
            m.add(m.createResource(DOC + path), m.createProperty(NxVocab.DATASET_ID), DS);
        }
        dtp(m, DOC + "papers.authors/name", DOC + "papers.authors");
        dtp(m, DOC + "papers.reviewers/name", DOC + "papers.reviewers");
        return m;
    }

    @Test
    @DisplayName("two classes of one dataset aligned into one class are refused, naming both and the dataset")
    void twoClassesOfOneDatasetInOneAlignment() {
        List<Alignment> alignments = List.of(new Alignment(DOC + "papers.authors",
                DOC + "papers.reviewers", "Person", Alignment.Type.CLASS));

        assertThatThrownBy(() -> integrator.integrate(jsonDataset(), ModelFactory.createDefaultModel(),
                alignments))
                .isInstanceOf(MappingValidationException.class)
                .hasMessageEndingWith("'papers.authors' and 'papers.reviewers' are both classes of dataset"
                        + " 'papers', and one integrated class cannot take two classes of one dataset in"
                        + " this release.");
    }

    @Test
    @DisplayName("the second class of a dataset folded in through another source's class is refused too")
    void twoClassesOfOneDatasetThroughAThirdClass() {
        Model other = ModelFactory.createDefaultModel();
        cls(other, OTHER + "people");
        other.add(other.createResource(OTHER + "people"), other.createProperty(NxVocab.DATASET_ID), "other");
        List<Alignment> alignments = List.of(
                new Alignment(DOC + "papers.authors", OTHER + "people", "Person", Alignment.Type.CLASS),
                new Alignment(OTHER + "people", DOC + "papers.reviewers", "Person", Alignment.Type.CLASS));

        assertThatThrownBy(() -> integrator.integrate(jsonDataset(), other, alignments))
                .isInstanceOf(MappingValidationException.class)
                .hasMessageContaining("'papers.authors' and 'papers.reviewers' are both classes of dataset 'papers'");
    }

    @Test
    @DisplayName("two classes of two datasets still integrate")
    void classesOfTwoDatasets() {
        Model other = ModelFactory.createDefaultModel();
        cls(other, OTHER + "people");
        other.add(other.createResource(OTHER + "people"), other.createProperty(NxVocab.DATASET_ID), "other");

        assertThatCode(() -> integrator.integrate(jsonDataset(), other, List.of(new Alignment(
                DOC + "papers.authors", OTHER + "people", "Person", Alignment.Type.CLASS))))
                .doesNotThrowAnyException();
    }

    /** Source A with first_name and last_name, source B with name; A and B aligned as P. */
    private static Model twoSources() {
        Model m = ModelFactory.createDefaultModel();
        cls(m, DOC + "A");
        cls(m, OTHER + "B");
        dtp(m, DOC + "A/first_name", DOC + "A");
        dtp(m, DOC + "A/last_name", DOC + "A");
        dtp(m, OTHER + "B/name", OTHER + "B");
        return m;
    }

    @Test
    @DisplayName("a second column of one source class under one integrated property is refused, naming both")
    void twoColumnsOfOneClass() {
        List<Alignment> alignments = List.of(
                new Alignment(DOC + "A", OTHER + "B", "P", Alignment.Type.CLASS),
                new Alignment(DOC + "A/first_name", OTHER + "B/name", "name", Alignment.Type.DATATYPE),
                new Alignment(DOC + "A/last_name", OTHER + "B/name", "name", Alignment.Type.DATATYPE));

        assertThatThrownBy(() -> integrator.integrate(twoSources(), ModelFactory.createDefaultModel(),
                alignments))
                .isInstanceOf(MappingValidationException.class)
                .hasMessageEndingWith("'first_name' and 'last_name' are both columns of class 'A', and one"
                        + " integrated property cannot take two columns of one source class.");
    }

    @Test
    @DisplayName("one column of each source class under one integrated property still integrates")
    void oneColumnOfEachClass() {
        List<Alignment> alignments = List.of(
                new Alignment(DOC + "A", OTHER + "B", "P", Alignment.Type.CLASS),
                new Alignment(DOC + "A/first_name", OTHER + "B/name", "name", Alignment.Type.DATATYPE));

        assertThat(integrator.integrate(twoSources(), ModelFactory.createDefaultModel(), alignments)
                .unused()).isEmpty();
    }

    @Test
    @DisplayName("a join whose label names a property that already holds a column of the same class is refused")
    void secondColumnOfOneClassThroughAJoin() {
        Model m = twoSources();
        String third = NxVocab.SOURCE_NS + "33333333-3333-3333-3333-333333333333/";
        cls(m, third + "D");
        dtp(m, third + "D/key", third + "D");
        List<Alignment> alignments = List.of(
                new Alignment(DOC + "A", OTHER + "B", "P", Alignment.Type.CLASS),
                new Alignment(DOC + "A/first_name", OTHER + "B/name", "name", Alignment.Type.DATATYPE),
                new Alignment(DOC + "A/last_name", third + "D/key", "name|hasD|forward", Alignment.Type.JOIN));

        assertThatThrownBy(() -> integrator.integrate(m, ModelFactory.createDefaultModel(), alignments))
                .isInstanceOf(MappingValidationException.class)
                .hasMessageEndingWith("'first_name' and 'last_name' are both columns of class 'A', and one"
                        + " integrated property cannot take two columns of one source class.");
    }

    @Test
    @DisplayName("a self-join of an integrated class puts two columns of one class under its label, and is refused")
    void selfJoin() {
        List<Alignment> alignments = List.of(
                new Alignment(DOC + "A", OTHER + "B", "P", Alignment.Type.CLASS),
                new Alignment(DOC + "A/first_name", DOC + "A/last_name", "nameKey|sameName|forward",
                        Alignment.Type.JOIN));

        assertThatThrownBy(() -> integrator.integrate(twoSources(), ModelFactory.createDefaultModel(),
                alignments))
                .isInstanceOf(MappingValidationException.class)
                .hasMessageContaining("'first_name' and 'last_name' are both columns of class 'A'");
    }

    @Test
    @DisplayName("a join sharing a datatype alignment's label with one column per class still integrates")
    void joinSharingALabelWithOneColumnPerClass() {
        Model m = twoSources();
        String third = NxVocab.SOURCE_NS + "33333333-3333-3333-3333-333333333333/";
        cls(m, third + "D");
        dtp(m, third + "D/key", third + "D");
        List<Alignment> alignments = List.of(
                new Alignment(DOC + "A", OTHER + "B", "P", Alignment.Type.CLASS),
                new Alignment(DOC + "A/first_name", OTHER + "B/name", "name", Alignment.Type.DATATYPE),
                new Alignment(DOC + "A/first_name", third + "D/key", "name|hasD|forward", Alignment.Type.JOIN));

        assertThat(integrator.integrate(m, ModelFactory.createDefaultModel(), alignments).unused()).isEmpty();
    }

    // ── the ids a refusal carries, so the person is taken to what to fix ─────────────────

    private static SchemaIntegrator.TrackedAlignment tracked(UUID id, Alignment a) {
        return new SchemaIntegrator.TrackedAlignment(id, a);
    }

    @Test
    @DisplayName("two classes of one dataset: the refusal names the alignment, the dataset and both classes by id")
    void twoClassesOfOneDatasetCarryTheirIds() {
        UUID mapping = UUID.randomUUID();
        List<SchemaIntegrator.TrackedAlignment> alignments = List.of(tracked(mapping, new Alignment(
                DOC + "papers.authors", DOC + "papers.reviewers", "Person", Alignment.Type.CLASS)));

        assertThatThrownBy(() -> integrator.integrate(jsonDataset(), ModelFactory.createDefaultModel(),
                alignments, List.of()))
                .isInstanceOfSatisfying(MappingValidationException.class, e -> assertThat(e.detail())
                        .containsExactlyInAnyOrderEntriesOf(Map.of(
                                "mappingId", mapping.toString(),
                                "datasetId", DS,
                                "classIri", DOC + "papers.authors",
                                "otherClassIri", DOC + "papers.reviewers")));
    }

    @Test
    @DisplayName("two columns of one class: the refusal names the alignment, the class and both columns by id")
    void twoColumnsOfOneClassCarryTheirIds() {
        UUID last = UUID.randomUUID();
        List<SchemaIntegrator.TrackedAlignment> alignments = List.of(
                tracked(UUID.randomUUID(), new Alignment(DOC + "A", OTHER + "B", "P", Alignment.Type.CLASS)),
                tracked(UUID.randomUUID(), new Alignment(DOC + "A/first_name", OTHER + "B/name", "name",
                        Alignment.Type.DATATYPE)),
                tracked(last, new Alignment(DOC + "A/last_name", OTHER + "B/name", "name",
                        Alignment.Type.DATATYPE)));

        assertThatThrownBy(() -> integrator.integrate(twoSources(), ModelFactory.createDefaultModel(),
                alignments, List.of()))
                .isInstanceOfSatisfying(MappingValidationException.class, e -> assertThat(e.detail())
                        .containsExactlyInAnyOrderEntriesOf(Map.of(
                                "mappingId", last.toString(),
                                "classIri", DOC + "A",
                                "propertyIri", DOC + "A/first_name",
                                "otherPropertyIri", DOC + "A/last_name")));
    }

    @Test
    @DisplayName("an alignment refused before any phase runs names itself too")
    void aStructuralRefusalNamesItsAlignment() {
        UUID mapping = UUID.randomUUID();
        List<SchemaIntegrator.TrackedAlignment> alignments = List.of(tracked(mapping, new Alignment(
                DOC + "A/first_name", OTHER + "B", "P", Alignment.Type.CLASS)));

        assertThatThrownBy(() -> integrator.integrate(twoSources(), ModelFactory.createDefaultModel(),
                alignments, List.of()))
                .isInstanceOfSatisfying(MappingValidationException.class, e -> {
                    assertThat(e).hasMessageEndingWith(DOC + "A/first_name is not an rdfs:Class");
                    assertThat(e.detail()).containsExactly(Map.entry("mappingId", mapping.toString()));
                });
    }
}
