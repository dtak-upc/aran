package edu.upc.dtak.aran.operators.schemaintegration;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * Thrown when an {@link Alignment} is structurally invalid against the M-compliance
 * rules of Flores et al. (2024) §5.1 — e.g. a CLASS alignment whose targets are
 * properties, or a property alignment whose property lacks a domain. This is a hard
 * validation failure, distinct from an alignment that is merely deferred because its
 * prerequisites are not yet integrated.
 *
 * <p>{@link #detail()} names by id what the refusal is about — the alignment, and the dataset,
 * classes or columns it found — so a client can take the person to it. The sentence stays the
 * contract a reader sees; the detail never carries a label.
 */
@NullMarked
public final class MappingValidationException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    private final transient Map<String, String> detail;

    public MappingValidationException(Alignment alignment, String reason) {
        this(alignment, reason, Map.of());
    }

    public MappingValidationException(Alignment alignment, String reason, Map<String, String> detail) {
        this("Invalid " + alignment.type() + " alignment (" + alignment.label() + "): " + reason, detail);
    }

    private MappingValidationException(String message, Map<String, String> detail) {
        super(message);
        this.detail = Map.copyOf(detail);
    }

    public Map<String, String> detail() {
        return detail;
    }

    /**
     * This refusal, naming the alignment it was thrown for. The helpers that refuse do not know
     * the stored alignment's id; the loop that called them does, so it adds it here.
     */
    MappingValidationException forMapping(@Nullable UUID mappingId) {
        if (mappingId == null || detail.containsKey("mappingId")) {
            return this;
        }
        Map<String, String> named = new LinkedHashMap<>(detail);
        named.put("mappingId", mappingId.toString());
        MappingValidationException e = new MappingValidationException(getMessage(), named);
        e.setStackTrace(getStackTrace());
        return e;
    }
}
