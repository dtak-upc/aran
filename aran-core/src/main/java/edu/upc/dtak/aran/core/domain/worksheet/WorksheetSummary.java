package edu.upc.dtak.aran.core.domain.worksheet;

import java.time.Instant;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;

/**
 * A worksheet as a listing shows it — everything but its tabs. A listing never reads the tabs
 * document: fifty tabs of 64 KB each is a few megabytes per worksheet, and a project's list should
 * not cost the sum of them.
 */
@NullMarked
public record WorksheetSummary(
        UUID id,
        UUID projectId,
        UUID ownerId,
        String title,
        long version,
        Instant createdAt,
        Instant updatedAt
) {
}
