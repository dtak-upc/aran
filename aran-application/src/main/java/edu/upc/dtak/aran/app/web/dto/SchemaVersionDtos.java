package edu.upc.dtak.aran.app.web.dto;

import edu.upc.dtak.aran.core.domain.GraphVersion;
import java.time.Instant;
import org.jspecify.annotations.Nullable;

/**
 * Data-transfer objects for the schema-versions API (M7): history rows and the
 * promote-with-notes / rollback responses.
 */
public final class SchemaVersionDtos {

    private SchemaVersionDtos() {
    }

    /**
     * One row of the versions history. {@code createdByName} is the author's display name (UI
     * Tier C1, J4-F18: the history showed an id), null when the account is gone. {@code
     * canRollBack} is the server's answer to "would a rollback to this version by the caller be
     * accepted", so the page does not re-derive the rule. {@code canPromote} answers the same of a
     * promote, and {@code promoteRefusal} says why not when it is false: a draft a newer compile
     * replaced, a version already promoted, or a caller without the editor role.
     */
    public record VersionSummary(
            String id,
            // The project whose live schema this version belongs to.
            String projectId,
            int versionNumber,
            String status,
            Instant createdAt,
            @Nullable String createdBy,
            @Nullable String createdByName,
            @Nullable Instant promotedAt,
            @Nullable String notes,
            boolean canRollBack,
            boolean canPromote,
            @Nullable String promoteRefusal) {

        public static VersionSummary from(GraphVersion v, @Nullable String createdByName, boolean canRollBack,
                                          @Nullable String promoteRefusal) {
            return new VersionSummary(
                    v.id().toString(),
                    v.projectId().toString(),
                    v.versionNumber(),
                    v.status(),
                    v.createdAt(),
                    v.createdBy() != null ? v.createdBy().toString() : null,
                    createdByName,
                    v.promotedAt(),
                    v.notes(),
                    canRollBack,
                    promoteRefusal == null,
                    promoteRefusal);
        }
    }

    /** Optional promotion notes carried on the promote request body. */
    public record PromoteRequest(@Nullable String notes) {
    }

    /** Response for generic schema promotion. */
    public record PromoteResponse(
            String id,
            int versionNumber,
            String status,
            @Nullable String notes) {
        public static PromoteResponse from(GraphVersion v) {
            return new PromoteResponse(
                    v.id().toString(),
                    v.versionNumber(),
                    v.status(),
                    v.notes());
        }
    }
}
