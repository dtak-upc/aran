package edu.upc.dtak.aran.core.domain;

import org.jspecify.annotations.NullMarked;

/**
 * The NextiaDI ({@code nx:}) vocabulary terms aran-core reads from the schema graphs. The operators
 * that write them — bootstrapping's {@code WrapperVocab}, schema-integration's
 * {@code IntegrationVocab} — take their namespace and these terms from here, since aran-core
 * cannot depend on either. A drifted copy would not fail: every pattern over it would match
 * nothing, and each reader would return an empty answer that looks like a clean one.
 *
 * <p>Strings, not Jena properties: aran-core's Jena use is frozen (H-5).
 */
@NullMarked
public final class NxVocab {

    public static final String NS = "http://www.essi.upc.edu/DTIM/NextiaDI/";

    /**
     * Every source-class and source-property IRI of a dataset is minted under
     * {@code SOURCE_NS + datasetId + "/"}, so that prefix selects exactly one dataset's IRIs.
     */
    public static final String SOURCE_NS = NS + "source/";

    public static final String WRAPPER_SQL = NS + "wrapperSql";

    /**
     * Stamped beside {@link #WRAPPER_SQL} at compile only when the wrapper has a verify verdict;
     * absent on a source never verified, which a reader must take as "not EXPANDED" rather than as
     * an error.
     */
    public static final String WRAPPER_EXPANSION = NS + "wrapperExpansion";

    public static final String DATASET_ID = NS + "datasetId";
    public static final String PROVENANCE = NS + "provenance";
    public static final String SOURCE_REF = NS + "sourceRef";
    public static final String SUB_CLASS_OF = NS + "subClassOf";
    public static final String SUB_PROPERTY_OF = NS + "subPropertyOf";
    public static final String INTEGRATED_RESOURCE = NS + "IntegratedResource";

    private NxVocab() {}
}
