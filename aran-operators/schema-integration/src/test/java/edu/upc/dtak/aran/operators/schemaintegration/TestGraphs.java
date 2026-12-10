package edu.upc.dtak.aran.operators.schemaintegration;

import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;

/**
 * Source-graph builders the schema-integration tests share. Every node carries the
 * {@code rdfs:label} bootstrap gives it — its local name — because the integrator mints
 * integrated IRIs from labels.
 */
final class TestGraphs {

    private TestGraphs() {}

    static void cls(Model m, String iri) {
        m.add(m.createResource(iri), RDF.type, RDFS.Class);
        m.add(m.createResource(iri), RDFS.label, local(iri));
    }

    /** A class that is already integrated: it carries the {@code IntegratedResource} marker. */
    static void integratedCls(Model m, String iri) {
        cls(m, iri);
        m.add(m.createResource(iri), RDF.type, m.createResource(IntegrationVocab.INTEGRATED_RESOURCE));
    }

    static void dtp(Model m, String iri, String domain) {
        Resource p = m.createResource(iri);
        m.add(p, RDF.type, RDF.Property);
        m.add(p, RDFS.domain, m.createResource(domain));
        m.add(p, RDFS.label, local(iri));
    }

    static void obp(Model m, String iri, String domain, String range) {
        dtp(m, iri, domain);
        m.add(m.createResource(iri), RDFS.range, m.createResource(range));
    }

    /**
     * The text after the last '/' or '#'. Not {@code Names.localName}, which also cuts at ':', so a
     * {@code urn:} IRI would get another label and so another minted integrated IRI.
     */
    static String local(String iri) {
        return iri.substring(Math.max(iri.lastIndexOf('/'), iri.lastIndexOf('#')) + 1);
    }
}
