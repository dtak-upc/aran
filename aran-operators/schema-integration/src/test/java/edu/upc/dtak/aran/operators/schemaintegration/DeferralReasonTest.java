package edu.upc.dtak.aran.operators.schemaintegration;

import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Audit J4-F8: "Property alignments made before the class alignment compile to 'Unused alignments
 * (2)' with no reason." The integrator already evaluates the condition it defers on; these pin
 * that it now says which one, in words a person can act on, and — when the fix is a class
 * alignment — names the two classes it would join, so the UI can offer to create it.
 */
@DisplayName("SchemaIntegrator — why an alignment was deferred (J4-F8)")
class DeferralReasonTest {

    private static final String A = "http://source-a/";
    private static final String B = "http://source-b/";

    private final SchemaIntegrator integrator = new SchemaIntegrator();

    @Test
    @DisplayName("a property alignment whose classes are not aligned names both classes and the fix")
    void propertyBeforeItsClassAlignment() {
        Model a = source(A + "Paper", A + "title");
        Model b = source(B + "Article", B + "name");
        UUID id = UUID.randomUUID();
        var tracked = new SchemaIntegrator.TrackedAlignment(id,
                new Alignment(A + "title", B + "name", "title", Alignment.Type.DATATYPE));

        SchemaIntegrator.IntegrationResult r = integrator.integrate(a, b, List.of(tracked), List.of());

        assertThat(r.deferred()).containsExactly(tracked);
        SchemaIntegrator.Deferral why = r.deferralOf(tracked);
        assertThat(why.reason())
                .contains("Paper").contains("Article")
                .contains("class alignment");
        assertThat(why.classA()).isEqualTo(A + "Paper");
        assertThat(why.classB()).isEqualTo(B + "Article");
    }

    @Test
    @DisplayName("an end that is in no source graph says so, and names no classes to align")
    void anEndThatIsNotInAnySourceGraph() {
        Model a = source(A + "Paper", A + "title");
        var tracked = new SchemaIntegrator.TrackedAlignment(UUID.randomUUID(),
                new Alignment(A + "Paper", "http://source-c/Ghost", "Paper", Alignment.Type.CLASS));

        SchemaIntegrator.IntegrationResult r = integrator.integrate(a, ModelFactory.createDefaultModel(),
                List.of(tracked), List.of());

        SchemaIntegrator.Deferral why = r.deferralOf(tracked);
        assertThat(why.reason()).contains("Ghost").contains("enrol");
        assertThat(why.classA()).isNull();
        assertThat(why.classB()).isNull();
    }

    @Test
    @DisplayName("an object property whose ranges are not one integrated class says it is the ranges")
    void objectPropertyWhoseRangesDiffer() {
        Model a = source(A + "Paper", A + "title");
        addClass(a, A + "Venue");
        objectProperty(a, A + "venue", A + "Paper", A + "Venue");
        Model b = source(B + "Article", B + "name");
        addClass(b, B + "Journal");
        objectProperty(b, B + "journal", B + "Article", B + "Journal");
        var classes = new SchemaIntegrator.TrackedAlignment(UUID.randomUUID(),
                new Alignment(A + "Paper", B + "Article", "Paper", Alignment.Type.CLASS));
        var object = new SchemaIntegrator.TrackedAlignment(UUID.randomUUID(),
                new Alignment(A + "venue", B + "journal", "publishedIn", Alignment.Type.OBJECT));

        SchemaIntegrator.IntegrationResult r = integrator.integrate(a, b, List.of(classes, object), List.of());

        assertThat(r.applied()).containsExactly(classes);
        SchemaIntegrator.Deferral why = r.deferralOf(object);
        assertThat(why.reason()).contains("Venue").contains("Journal").contains("range");
        assertThat(why.classA()).isEqualTo(A + "Venue");
        assertThat(why.classB()).isEqualTo(B + "Journal");
    }

    @Test
    @DisplayName("every deferred alignment has a reason, in the order they were deferred")
    void everyDeferralHasAReason() {
        Model a = source(A + "Paper", A + "title");
        Model b = source(B + "Article", B + "name");
        var one = new SchemaIntegrator.TrackedAlignment(UUID.randomUUID(),
                new Alignment(A + "title", B + "name", "title", Alignment.Type.DATATYPE));
        var two = new SchemaIntegrator.TrackedAlignment(UUID.randomUUID(),
                new Alignment(A + "Nope", B + "Nada", "X", Alignment.Type.CLASS));

        SchemaIntegrator.IntegrationResult r = integrator.integrate(a, b, List.of(one, two), List.of());

        assertThat(r.deferrals()).hasSameSizeAs(r.deferred());
        assertThat(r.deferrals()).allSatisfy(d -> assertThat(d.reason()).isNotBlank());
    }

    private static Model source(String classIri, String propIri) {
        Model m = ModelFactory.createDefaultModel();
        addClass(m, classIri);
        Resource p = m.createResource(propIri);
        m.add(p, RDF.type, RDF.Property);
        m.add(p, RDFS.domain, m.createResource(classIri));
        return m;
    }

    private static void addClass(Model m, String iri) {
        m.add(m.createResource(iri), RDF.type, RDFS.Class);
    }

    private static void objectProperty(Model m, String iri, String domain, String range) {
        Resource p = m.createResource(iri);
        m.add(p, RDF.type, RDF.Property);
        m.add(p, RDFS.domain, m.createResource(domain));
        m.add(p, RDFS.range, m.createResource(range));
    }
}
