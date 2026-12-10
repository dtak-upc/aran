package edu.upc.dtak.aran.operators.bootstrapping;

import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;
import org.jspecify.annotations.NullMarked;

import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * The triples a flat source writes for its one class and each of its columns — CSV, parquet, a
 * relational table, an Iceberg table and an object read through DESCRIBE. The drift fingerprinter,
 * the wrapper builder and the mapping catalog all read exactly these, so five hand-written copies
 * could drift apart one kind at a time. {@code JsonBootstrap} writes child classes and
 * {@code [*]} references and keeps its own emission.
 */
@NullMarked
final class SourceGraphs {

    private SourceGraphs() {}

    /**
     * The dataset's {@code rdfs:Class}, labelled with the dataset name, carrying a
     * {@link WrapperVocab.Shape#FLAT} wrapper context. A live kind passes an empty
     * {@code snapshotId} and the relation it reads as {@code iterator}.
     */
    static Resource flatSourceClass(Model model, String datasetId, String datasetName,
                                    String snapshotId, String format, String iterator) {
        Resource cls = model.createResource(BootstrapEngine.sourceClassIri(datasetId, datasetName));
        model.add(cls, RDF.type, RDFS.Class);
        model.add(cls, RDFS.label, datasetName);
        WrapperVocab.attachClassWrapper(model, cls, datasetId, snapshotId, format, iterator,
                WrapperVocab.Shape.FLAT);
        return cls;
    }

    /** One column of {@code cls}; its label and its {@code sourceRef} are both {@code name}. */
    static void sourceProperty(Model model, Resource cls, String datasetId, String datasetName,
                               String name, Resource range) {
        Resource prop = model.createResource(propertyIri(model, datasetId, datasetName, name));
        model.add(prop, RDF.type, RDF.Property);
        model.add(prop, RDFS.label, name);
        model.add(prop, RDFS.domain, cls);
        model.add(prop, RDFS.range, range);
        model.add(prop, WrapperVocab.SOURCE_REF, name);
    }

    /**
     * The IRI for the field {@code name} of the class at {@code path}, unique within that class.
     *
     * <p>{@code Names.iriFragment} maps every character outside {@code [A-Za-z0-9._-]} to
     * {@code _}, so {@code Город} and {@code Улица}, or {@code a b} and {@code a_b}, give one IRI.
     * Minted plainly, the two columns became one property with two {@code sourceRef}s and the
     * wrapper projected both under one alias, losing a column. The first keeps the plain IRI; a
     * later one gets {@code _2}, {@code _3}, … — the first IRI no property of the model holds yet.
     * An IRI is taken when one differing from it only in case is held, because DuckDB compares
     * identifiers without case. The label is what tells "taken by another field" from "the same
     * field twice": property IRIs of one class share its path, and every property is labelled
     * with its own name.
     *
     * @throws IllegalStateException when the class already has a field called {@code name}: a
     *         query could not tell the two apart
     */
    static String propertyIri(Model model, String datasetId, String path, String name) {
        String base = BootstrapEngine.sourcePropertyIri(datasetId, path, name);
        // DuckDB identifiers are case-insensitive, and the wrapper aliases each column by its IRI:
        // A_b beside a_b is one alias to the engine, and a read by it returned the wrong column.
        String classPrefix = base.substring(0, base.lastIndexOf('/') + 1);
        Map<String, String> labelByTakenIri = new HashMap<>();
        model.listSubjectsWithProperty(RDFS.label).forEach(r -> {
            if (r.isURIResource() && r.getURI().startsWith(classPrefix)) {
                labelByTakenIri.put(r.getURI().toLowerCase(Locale.ROOT),
                        r.getProperty(RDFS.label).getString());
            }
        });
        for (int n = 1; ; n++) {
            String iri = n == 1 ? base : base + "_" + n;
            String label = labelByTakenIri.get(iri.toLowerCase(Locale.ROOT));
            if (label == null) {
                return iri;
            }
            if (label.equals(name)) {
                throw new IllegalStateException("the class '" + path + "' of dataset " + datasetId
                        + " has two fields named '" + name + "'. A query could not tell them"
                        + " apart, so Aran refuses the source. Rename one of them.");
            }
        }
    }
}
