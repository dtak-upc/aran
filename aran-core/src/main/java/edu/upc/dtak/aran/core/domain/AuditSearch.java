package edu.upc.dtak.aran.core.domain;

import java.time.Instant;
import java.util.Collection;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * One page of the audit log, asked for — what {@link AuditPort#search} answers (UI audit J7-F9,
 * J1-F11).
 *
 * <p>Newest first, ordered by {@code (occurredAt, id)} so two lines recorded in the same instant
 * keep one order across pages: a keyset ({@code beforeAt}, {@code beforeId}) instead of an offset,
 * because the log only grows at the head and an offset page would shift under a reader who is
 * paging back while something is recorded.
 *
 * @param projectIds the projects whose lines are wanted — lines targeting the project itself or
 *                   carrying it as their {@code projectId} metadata — or {@code null} for the
 *                   whole tenant's log. An empty collection matches nothing, which is what a
 *                   member who sees no project gets; it is never read as "no filter".
 * @param actions    exact action identifiers; empty means any
 * @param actorId    only lines this user performed
 * @param from       inclusive lower bound on when the line was recorded
 * @param to         exclusive upper bound
 * @param beforeAt   keyset: only lines strictly before {@code (beforeAt, beforeId)}
 * @param limit      at most this many lines; the adapter returns exactly what it is asked for, so
 *                   a caller that wants to know whether there are more asks for one extra
 */
@NullMarked
public record AuditSearch(
        @Nullable Collection<UUID> projectIds,
        Collection<String> actions,
        @Nullable UUID actorId,
        @Nullable Instant from,
        @Nullable Instant to,
        @Nullable Instant beforeAt,
        @Nullable UUID beforeId,
        int limit
) {
    public AuditSearch {
        if (limit < 1) {
            throw new IllegalArgumentException("limit must be at least 1");
        }
        if ((beforeAt == null) != (beforeId == null)) {
            throw new IllegalArgumentException("a keyset needs both beforeAt and beforeId");
        }
    }
}
