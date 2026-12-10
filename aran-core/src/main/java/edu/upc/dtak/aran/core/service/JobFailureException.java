package edu.upc.dtak.aran.core.service;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import org.jspecify.annotations.NullMarked;

/**
 * A job task failing with a caller-meaningful code.
 *
 * <p>{@link JobService} records this code and message on the job row as they are, so the
 * message is written for whoever reads the job. Any exception that is not thrown on purpose
 * ({@link UserFacingError}) is recorded as the generic code and sentence instead.
 *
 * <p>A failure may also name what it is about in {@link #detail()}, so a client can link to the
 * dataset, class or alignment to fix instead of leaving the person to find it from an IRI in the
 * sentence. The detail is stored on the job beside the sentence and read by anyone who reads the
 * job's project, so it holds ids only — never a label, a value or a row — and keys outside
 * {@link #DETAIL_KEYS} are dropped here, where every failure passes.
 */
@NullMarked
public class JobFailureException extends RuntimeException {
    @java.io.Serial
    private static final long serialVersionUID = 1L;

    /** The keys a failure's detail may carry; {@code columns} is a comma-separated list of column names. */
    public static final Set<String> DETAIL_KEYS = Set.of("datasetId", "classIri", "otherClassIri",
            "propertyIri", "otherPropertyIri", "integratedClassIri", "mappingId", "columns");

    private final String errorCode;
    private final transient Map<String, String> detail;

    public JobFailureException(String errorCode, String message) {
        this(errorCode, message, Map.of());
    }

    public JobFailureException(String errorCode, String message, Map<String, String> detail) {
        super(message);
        this.errorCode = errorCode;
        this.detail = detailOf(detail);
    }

    /** The entries of {@code data} a failure's detail may carry; the rest is dropped. */
    public static Map<String, String> detailOf(Map<String, String> data) {
        Map<String, String> kept = new LinkedHashMap<>(data);
        kept.keySet().retainAll(DETAIL_KEYS);
        return Map.copyOf(kept);
    }

    public String errorCode() {
        return errorCode;
    }

    public Map<String, String> detail() {
        return detail;
    }
}
