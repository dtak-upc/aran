package edu.upc.dtak.aran.app.testsupport;

import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.NxVocab;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.util.Names;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.Property;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.rdf.model.ResourceFactory;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;

/**
 * Reads of a bootstrapped source graph, for tests that align, compile and query what a bootstrap
 * wrote. Every IRI is read off the graph rather than rebuilt from {@code BootstrapEngine}'s
 * minting rule, which is package-private, and which a test re-spelling would silently stop
 * tracking.
 */
public final class SourceGraphs {

    private static final Property WRAPPER_SQL = ResourceFactory.createProperty(NxVocab.WRAPPER_SQL);

    private SourceGraphs() {
    }

    public static Model sourceGraphOf(GraphStore graphStore, TenantContext tenant, UUID datasetId) {
        return graphStore.query(tenant, SchemaGraphs.constructAll(SchemaGraphs.source(datasetId)));
    }

    public static String wrapperSqlOf(Model source) {
        return source.listObjectsOfProperty(WRAPPER_SQL).toList().stream()
                .map(node -> node.asLiteral().getString())
                .findFirst()
                .orElseThrow(() -> new AssertionError("no nx:wrapperSql on the source graph"));
    }

    /** The source class — what verify-wrapper's callers pass — is the wrapper's subject. */
    public static String sourceClassIriOf(Model source) {
        return source.listSubjectsWithProperty(WRAPPER_SQL).toList().stream()
                .map(Resource::getURI)
                .findFirst()
                .orElseThrow(() -> new AssertionError("no nx:wrapperSql on the source graph"));
    }

    public static String classIriOf(Model source) {
        return source.listResourcesWithProperty(RDF.type, RDFS.Class).toList().getFirst().getURI();
    }

    public static String propertyIriOf(Model source, String column) {
        return source.listResourcesWithProperty(RDFS.label, column)
                .filterKeep(r -> source.contains(r, RDF.type, RDF.Property))
                .toList().stream()
                .map(Resource::getURI)
                .findFirst()
                .orElseThrow(() -> new AssertionError("no source property for column " + column));
    }

    /**
     * The integrated property backing a source column, as OQL must spell it. {@code columnMap}
     * maps integrated-property IRI → <em>source-property</em> IRI (not the physical name), so the
     * match is on the value's local name.
     */
    public static String propertyNamed(MappingCatalog.IntegratedClass cls, String column) {
        return cls.sources().stream()
                .flatMap(sv -> sv.columnMap().entrySet().stream())
                .filter(e -> Names.localName(e.getValue()).equalsIgnoreCase(column))
                .map(e -> Names.localName(e.getKey()))
                .findFirst()
                .orElseThrow(() -> new AssertionError("no integrated property for column " + column));
    }

    /** One entry of a compile request's {@code alignments}, between two source-graph nodes. */
    public static Map<String, String> align(String iriA, String iriB, String label, String type) {
        Map<String, String> row = new LinkedHashMap<>();
        row.put("iriA", iriA);
        row.put("iriB", iriB);
        row.put("label", label);
        row.put("type", type);
        return row;
    }
}
