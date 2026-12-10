package edu.upc.dtak.aran.core.domain;

import java.time.Instant;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * A new version of an uploaded dataset, held because applying its schema would break a mapping
 * already compiled into the active schema (V50, audit J2-F23).
 *
 * <p>Held, not attached: the dataset keeps serving its current copy until a person applies this
 * one (after repairing the mappings, or anyway) or discards it. One per dataset — a second upload
 * while one is held replaces it, because the review is of what the source looks like now.
 *
 * @param snapshotId the lake snapshot holding the uploaded bytes
 * @param filename   the uploaded file's own name, for format detection (F14) and for the review
 *                   to say which file it is about; null when the client sent none
 * @param uploadedBy null once the uploader's account is gone (the file still needs a decision)
 */
@NullMarked
public record PendingDatasetVersion(
        UUID datasetId,
        UUID tenantId,
        String snapshotId,
        @Nullable String filename,
        Instant uploadedAt,
        @Nullable UUID uploadedBy
) {
    public PendingDatasetVersion {
        if (snapshotId == null || snapshotId.isBlank()) {
            throw new IllegalArgumentException("a pending version needs the snapshot it holds");
        }
    }
}
