package edu.upc.dtak.aran.core.domain;

import java.util.UUID;
import org.jspecify.annotations.NullMarked;

/**
 * The named graphs a tenant's {@link GraphStore} holds, and the read that returns one whole. Each
 * URI names a graph already persisted in every deployment's Fuseki dataset, so a changed spelling
 * would orphan that data rather than rename it.
 *
 * <p>Strings only: every module that names a graph can see aran-core, and aran-core's Jena use is
 * frozen (H-5).
 */
@NullMarked
public final class SchemaGraphs {

    /** Prefix of a project's live schema graph; see {@link #active(UUID)}. */
    public static final String ACTIVE_PREFIX = "urn:aran:schema:project:";

    /** One graph per schema version, written at draft time and never mutated afterwards. */
    public static final String VERSION_PREFIX = "urn:aran:schema:version:";

    /** One graph per dataset, holding the source schema its bootstrap introspected. */
    public static final String SOURCE_PREFIX = "urn:aran:source:";

    private SchemaGraphs() {}

    /**
     * A project's live integrated schema: what a promote writes and every query of the project
     * plans over. One per project, so two projects publish side by side; the id is a UUID so no
     * caller splices text of its own into the SPARQL that names the graph.
     */
    public static String active(UUID projectId) {
        return ACTIVE_PREFIX + projectId;
    }

    public static String version(UUID versionId) {
        return version(versionId.toString());
    }

    /**
     * Takes the id as the caller received it: {@link UUID#fromString} also accepts spellings its
     * {@code toString} does not produce, and a route echoes the URI it read from its own path text.
     */
    public static String version(String versionId) {
        return VERSION_PREFIX + versionId;
    }

    public static String source(UUID datasetId) {
        return source(datasetId.toString());
    }

    /** Takes the id as the caller received it, for the reason {@link #version(String)} gives. */
    public static String source(String datasetId) {
        return SOURCE_PREFIX + datasetId;
    }

    /**
     * The CONSTRUCT returning every triple of {@code graphUri} (an empty model when the graph does
     * not exist).
     */
    public static String constructAll(String graphUri) {
        return "CONSTRUCT { ?s ?p ?o } WHERE { GRAPH <" + graphUri + "> { ?s ?p ?o } }";
    }
}
