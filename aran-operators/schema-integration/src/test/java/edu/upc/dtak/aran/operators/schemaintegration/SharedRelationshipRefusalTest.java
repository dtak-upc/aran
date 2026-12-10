package edu.upc.dtak.aran.operators.schemaintegration;

import static edu.upc.dtak.aran.operators.schemaintegration.TestGraphs.cls;
import static edu.upc.dtak.aran.operators.schemaintegration.TestGraphs.dtp;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.rdf.model.Property;
import org.apache.jena.rdf.model.RDFNode;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.vocabulary.RDFS;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * A query traverses a join by its relationship name, and the catalog gives one row per
 * relationship only when that relationship has one datatype property (the join's label), one
 * class on its left and one on its right. Anything else compiled and then every query over the
 * relationship was refused as ambiguous, so the compile refuses it instead.
 */
@DisplayName("A relationship name names one join")
class SharedRelationshipRefusalTest {

    private static final String C = "http://src-c/";
    private static final String S = "http://src-s/";
    private static final String K = "http://src-k/";
    private static final String C2 = "http://src-c2/";
    private static final String IR = IntegrationVocab.INTEGRATION_NS;

    private final SchemaIntegrator integrator = new SchemaIntegrator();

    /** customers(custCountry), suppliers(suppCountry), countries(code), each its own source. */
    private static Model sources() {
        Model m = ModelFactory.createDefaultModel();
        cls(m, C + "customers");
        dtp(m, C + "customers/custCountry", C + "customers");
        cls(m, S + "suppliers");
        dtp(m, S + "suppliers/suppCountry", S + "suppliers");
        cls(m, K + "countries");
        dtp(m, K + "countries/code", K + "countries");
        return m;
    }

    private static Alignment join(String from, String label) {
        return new Alignment(from, K + "countries/code", label, Alignment.Type.JOIN);
    }

    @Test
    @DisplayName("two joins of different labels sharing a relationship name are refused, naming the first")
    void differentLabelsSameRelationship() {
        List<Alignment> alignments = List.of(
                join(C + "customers/custCountry", "custCountry|hasCountry|forward"),
                join(S + "suppliers/suppCountry", "suppCountry|hasCountry|forward"));

        assertThatThrownBy(() -> integrator.integrate(sources(), ModelFactory.createDefaultModel(), alignments))
                .isInstanceOf(MappingValidationException.class)
                .hasMessage("Invalid JOIN alignment (suppCountry|hasCountry|forward): the relationship"
                        + " name 'hasCountry' is already the relationship of the join labeled"
                        + " 'custCountry', and two joins can share a relationship name only when"
                        + " they share a label and connect the same two classes in the same"
                        + " direction — give this join another relationship name.");
    }

    @Test
    @DisplayName("one label and relationship over another pair of classes is refused, naming the pair it joins")
    void sameLabelOtherClasses() {
        List<Alignment> alignments = List.of(
                join(C + "customers/custCountry", "country|hasCountry|forward"),
                join(S + "suppliers/suppCountry", "country|hasCountry|forward"));

        assertThatThrownBy(() -> integrator.integrate(sources(), ModelFactory.createDefaultModel(), alignments))
                .isInstanceOf(MappingValidationException.class)
                .hasMessage("Invalid JOIN alignment (country|hasCountry|forward): the relationship"
                        + " name 'hasCountry' already joins Int_customers to Int_countries, and two"
                        + " joins can share a relationship name only when they share a label and"
                        + " connect the same two classes in the same direction — give this join"
                        + " another relationship name.");
    }

    @Test
    @DisplayName("one label and relationship in the other direction is refused")
    void sameLabelOtherDirection() {
        List<Alignment> alignments = List.of(
                join(C + "customers/custCountry", "country|hasCountry|forward"),
                join(C + "customers/custCountry", "country|hasCountry|backward"));

        assertThatThrownBy(() -> integrator.integrate(sources(), ModelFactory.createDefaultModel(), alignments))
                .isInstanceOf(MappingValidationException.class)
                .hasMessageContaining("already joins Int_customers to Int_countries");
    }

    @Test
    @DisplayName("several sources of one integrated class on one join edge keep one relationship, one pair and one label")
    void sourcesOfOneClassOnOneEdge() {
        Model m = sources();
        cls(m, C2 + "customers");
        dtp(m, C2 + "customers/country", C2 + "customers");
        // The second source's join is written from the right: "backward" makes it the same edge.
        List<Alignment> alignments = List.of(
                new Alignment(C + "customers", C2 + "customers", "Customer", Alignment.Type.CLASS),
                join(C + "customers/custCountry", "country|hasCountry|forward"),
                new Alignment(K + "countries/code", C2 + "customers/country",
                        "country|hasCountry|backward", Alignment.Type.JOIN));

        Model g = integrator.integrate(m, ModelFactory.createDefaultModel(), alignments).graph();

        assertOneEdge(g, IR + "Customer");
    }

    @Test
    @DisplayName("an incremental add onto a graph that already holds the relationship keeps one edge")
    void incrementalAddOntoTheSameEdge() {
        SchemaIntegrator.IntegrationResult first = integrator.integrate(sources(), ModelFactory.createDefaultModel(),
                List.of(join(C + "customers/custCountry", "country|hasCountry|forward")));
        Model second = ModelFactory.createDefaultModel();
        cls(second, C2 + "customers");
        dtp(second, C2 + "customers/country", C2 + "customers");

        Model g = integrator.integrate(first.graph(), second, List.of(
                new SchemaIntegrator.TrackedAlignment(null,
                        new Alignment(C2 + "customers", C + "customers", "Customer", Alignment.Type.CLASS)),
                new SchemaIntegrator.TrackedAlignment(null,
                        join(C2 + "customers/country", "country|hasCountry|forward"))), List.of()).graph();

        assertOneEdge(g, IR + "Int_customers");
    }

    private static void assertOneEdge(Model g, String left) {
        Resource pS = g.createResource(IR + "hasCountry");
        Property link = g.createProperty(IntegrationVocab.JOIN_PROPERTY);
        assertThat(g.listObjectsOfProperty(pS, RDFS.domain).toList()).extracting(RDFNode::toString)
                .containsExactly(left);
        assertThat(g.listObjectsOfProperty(pS, RDFS.range).toList()).extracting(RDFNode::toString)
                .containsExactly(IR + "Int_countries");
        assertThat(g.listSubjectsWithProperty(link, pS).toList()).extracting(Resource::getURI)
                .containsExactly(IR + "country");
    }
}
