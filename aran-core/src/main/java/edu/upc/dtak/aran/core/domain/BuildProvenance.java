package edu.upc.dtak.aran.core.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * What a MATERIALIZED product's last successful build actually read (UI Tier D6, audit J6-F16): the
 * stored {@code build_provenance} document (V52), parsed. The query engine writes it at build time
 * — see {@link DataProduct#buildProvenance()} for why it has to be recorded then — and the products
 * API serves it; this is the one place its shape is read.
 *
 * <p><b>One shape, one definition.</b> The query engine builds these records and stores
 * {@link #toJson()}; the products API reads the stored text back with {@link #parse}. Both halves
 * live here, on the same field-name constants, because the engine used to keep a second
 * {@code BuildProvenance} of its own whose document the reader merely hoped to match — a renamed
 * field on one side would have turned every stored record into "not recorded" with nothing failing.
 * {@code BuildProvenanceTest} writes and reads back to pin it.
 *
 * <p>Parsing never throws: a stored document this cannot read is <em>no provenance</em>, not a 500
 * on every product list. What it reads is only what the document says — an absent field stays
 * absent — so a page never states a fact the build did not record.
 *
 * @param planning the optimizer's account of the build's plan; null when the document carries none
 * @param leaves   one per dataset the plan read, in first-read order
 */
@NullMarked
public record BuildProvenance(@Nullable Planning planning, List<Leaf> leaves) {

    private static final ObjectMapper JSON = new ObjectMapper();

    /** The value of {@link Leaf#read()} for a source read where it lives. */
    public static final String LIVE = "LIVE";
    /** The value of {@link Leaf#read()} for a lake copy. */
    public static final String COPY = "COPY";
    /** The value of {@link Leaf#read()} when the dataset's row could not be read, so how it was read is not claimed. */
    public static final String UNKNOWN = "UNKNOWN";

    // The document's field names: the one place the writer and the reader agree on them.
    private static final String PLANNING = "planning";
    private static final String LEAVES = "leaves";
    private static final String DEGRADATION = "degradation";
    private static final String TRIPPED = "tripped";
    private static final String PRODUCTIONS = "productions";
    private static final String BUDGET = "budget";
    private static final String DATASET_ID = "datasetId";
    private static final String DATASET_NAME = "datasetName";
    private static final String REPOSITORY_NAME = "repositoryName";
    private static final String READ = "read";
    private static final String SNAPSHOT_ID = "snapshotId";
    private static final String COPY_AT = "copyAt";
    private static final String REASON = "reason";
    private static final String UNAVAILABLE = "unavailable";

    /**
     * @param degraded    whether the plan the build ran is not the one the optimizer would have chosen
     *                    given unlimited time (its budget ran out): a correct plan, possibly a slower one
     * @param degradation {@code NONE}, {@code BEST_SO_FAR} or {@code STRUCTURAL_FALLBACK}
     * @param tripped     which guard ended planning early ({@code PRODUCTION_BUDGET}, {@code WALL_CLOCK}), or null
     * @param productions rule productions counted before planning ended
     * @param budget      the production budget that applied ({@code <= 0}: none)
     */
    public record Planning(boolean degraded, @Nullable String degradation, @Nullable String tripped,
                           long productions, long budget) {

        /**
         * A planning account whose {@code degraded} flag is derived from {@code degradation} — the
         * one rule, shared by the engine that writes it and the reader: any rung but {@code NONE}
         * is degraded, and an account that names no rung claims nothing, so it is not.
         */
        public static Planning of(@Nullable String degradation, @Nullable String tripped, long productions, long budget) {
            return new Planning(degradation != null && !"NONE".equals(degradation), degradation, tripped,
                    productions, budget);
        }
    }

    /**
     * @param read       {@link #LIVE}, {@link #COPY} or {@code UNKNOWN} (the dataset's row could not be read)
     * @param snapshotId for a copy, the lake snapshot that was read
     * @param copyAt     for a copy, when it was taken; null when that is not recorded — a snapshot-served
     *                   leaf reads the copy the ACTIVE graph pinned, whose own age is stored nowhere once
     *                   the dataset row has moved on
     * @param reason     placement's own words when it chose between live and a copy
     */
    public record Leaf(String datasetId, @Nullable String datasetName, @Nullable String repositoryName,
                       String read, @Nullable String snapshotId, @Nullable Instant copyAt, @Nullable String reason) {

        /** A dataset whose row could not be read: it is listed, and nothing is claimed about how it was read. */
        public static Leaf unknown(String datasetId) {
            return new Leaf(datasetId, null, null, UNKNOWN, null, null, null);
        }
    }

    public BuildProvenance {
        leaves = List.copyOf(leaves);
    }

    /**
     * The document the build stores ({@code data_product.build_provenance}): {@code {planning,
     * leaves[]}}, an absent value written as an explicit {@code null} so a reader can tell "no copy
     * age" from a field the writer forgot. The inverse of {@link #parse}.
     */
    public String toJson() {
        ObjectNode doc = JSON.createObjectNode();
        if (planning == null) {
            doc.putNull(PLANNING);
        } else {
            ObjectNode p = doc.putObject(PLANNING);
            p.put(PRODUCTIONS, planning.productions());
            p.put(BUDGET, planning.budget());
            p.put(DEGRADATION, planning.degradation());
            p.put(TRIPPED, planning.tripped());
        }
        ArrayNode out = doc.putArray(LEAVES);
        for (Leaf leaf : leaves) {
            ObjectNode l = out.addObject();
            l.put(DATASET_ID, leaf.datasetId());
            l.put(DATASET_NAME, leaf.datasetName());
            l.put(REPOSITORY_NAME, leaf.repositoryName());
            l.put(READ, leaf.read());
            l.put(SNAPSHOT_ID, leaf.snapshotId());
            l.put(COPY_AT, leaf.copyAt() == null ? null : leaf.copyAt().toString());
            l.put(REASON, leaf.reason());
        }
        return doc.toString();
    }

    /**
     * What a build stores when it ran but could not say what it read (UD2.B2): {@code
     * {"unavailable":true,"reason":…}}. Stored instead of nothing because a build's record belongs
     * to the build whose rows are served — leaving the previous build's in place would describe
     * rows that are gone, and a null reads as "built before builds recorded this", which this is
     * not. {@link #parse} reads it as no provenance; {@link #isUnavailable} is how a page tells it
     * from a product that was never recorded.
     *
     * @param reason a sentence for the audit trail; never exception text
     */
    public static String unavailableDocument(String reason) {
        ObjectNode doc = JSON.createObjectNode();
        doc.put(UNAVAILABLE, true);
        doc.put(REASON, reason);
        return doc.toString();
    }

    /** Whether the stored document is an {@link #unavailableDocument}: the build tried and could not record. */
    public static boolean isUnavailable(@Nullable String json) {
        if (json == null || json.isBlank()) {
            return false;
        }
        try {
            JsonNode root = JSON.readTree(json);
            return root != null && root.isObject() && root.path(UNAVAILABLE).asBoolean(false);
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * The stored document, or null when there is none, it is not one this reads, or it is an
     * {@linkplain #unavailableDocument unavailable} marker (which has no leaves to read — an empty
     * account would claim the build read nothing).
     */
    public static @Nullable BuildProvenance parse(@Nullable String json) {
        if (json == null || json.isBlank()) {
            return null;
        }
        try {
            JsonNode root = JSON.readTree(json);
            if (root == null || !root.isObject() || root.path(UNAVAILABLE).asBoolean(false)) {
                return null;
            }
            List<Leaf> leaves = new ArrayList<>();
            for (JsonNode l : root.path(LEAVES)) {
                String datasetId = text(l, DATASET_ID);
                if (datasetId == null) {
                    continue;
                }
                String read = text(l, READ);
                leaves.add(new Leaf(datasetId, text(l, DATASET_NAME), text(l, REPOSITORY_NAME),
                        read == null ? UNKNOWN : read, text(l, SNAPSHOT_ID), instant(l, COPY_AT), text(l, REASON)));
            }
            JsonNode p = root.path(PLANNING);
            Planning planning = p.isObject()
                    ? Planning.of(text(p, DEGRADATION), text(p, TRIPPED), p.path(PRODUCTIONS).asLong(0),
                            p.path(BUDGET).asLong(0))
                    : null;
            return new BuildProvenance(planning, leaves);
        } catch (Exception e) {
            return null;
        }
    }

    private static @Nullable String text(JsonNode node, String field) {
        JsonNode v = node.path(field);
        return v.isMissingNode() || v.isNull() ? null : v.asText();
    }

    private static @Nullable Instant instant(JsonNode node, String field) {
        String raw = text(node, field);
        if (raw == null) {
            return null;
        }
        try {
            return Instant.parse(raw);
        } catch (DateTimeParseException e) {
            return null;
        }
    }
}
