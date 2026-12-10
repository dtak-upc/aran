package edu.upc.dtak.aran.core.domain;

import java.time.Instant;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;

/**
 * A project member: the row that lets a {@link User} read a {@link Project} and, by its
 * {@link ProjectRole}, change it or manage its members.
 *
 * <p>The project's creator is added as its {@link ProjectRole#ADMIN} at creation time. The pair
 * {@code (projectId, userId)} is unique.
 */
@NullMarked
public record ProjectMember(
        UUID id,
        UUID projectId,
        UUID userId,
        Instant addedAt,
        ProjectRole role
) {
}
