package edu.upc.dtak.aran.operators.schemaintegration;

import edu.upc.dtak.aran.core.domain.NxVocab;
import org.jspecify.annotations.NullMarked;

/**
 * Vocabulary IRIs for the integration metamodel extension defined in
 * Flores et al. (2024), §5. Following the paper, an integrated class or
 * property is identified by carrying both its rdf:type to {@code rdfs:Class}
 * / {@code rdf:Property} <em>and</em> an additional rdf:type to
 * {@link #INTEGRATED_RESOURCE}.
 */
@NullMarked
public final class IntegrationVocab {

    public static final String NS = NxVocab.NS;

    /** Marker type for any integrated class or property. */
    public static final String INTEGRATED_RESOURCE = NxVocab.INTEGRATED_RESOURCE;

    /** Marker linking an integrated datatype-property to its join-object-property representation. */
    public static final String JOIN_PROPERTY = NS + "JoinProperty";

    /** Namespace for newly-minted integrated-resource IRIs. */
    public static final String INTEGRATION_NS = NS + "integration/";

    public static final String JOIN_ON_LEFT = NS + "joinOnLeft";
    public static final String JOIN_ON_RIGHT = NS + "joinOnRight";
    public static final String PROVENANCE = NxVocab.PROVENANCE;
    public static final String SUB_CLASS_OF = NxVocab.SUB_CLASS_OF;
    public static final String SUB_PROPERTY_OF = NxVocab.SUB_PROPERTY_OF;

    /**
     * A source class's wrapper SQL, written at bootstrap. Compile overwrites it with the model's
     * wrapper, and the leaf-class depth check keys on it.
     */
    public static final String WRAPPER_SQL = NxVocab.WRAPPER_SQL;

    /**
     * Phase 3A's verify-wrapper verdict for {@link #WRAPPER_SQL}, stamped next to it at compile
     * so a consumer never has to join across two separate writes to see both. The query engine's
     * catalog reads it back and treats an absent triple as OPAQUE.
     */
    public static final String WRAPPER_EXPANSION = NxVocab.WRAPPER_EXPANSION;

    /**
     * Marker triple predicate: {@code <urn:aran:schema:project:{id}> nx:integrationModel "{modelId}"} records
     * which integration model owns an integrated graph, so an incremental step can refuse to build
     * on a base graph owned by a different model (multiple models per tenant).
     */
    public static final String INTEGRATION_MODEL = NS + "integrationModel";

    private IntegrationVocab() {}
}
